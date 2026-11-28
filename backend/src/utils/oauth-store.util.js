import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from './app-error.util.js';
import { EphemeralStore } from './ephemeral.util.js';
import { hashToken, randomToken } from './token.util.js';

/**
 * Firma un payload breve con HMAC-SHA256 usando el secreto configurado para validarlo
 * entre instancias serverless cuando la tabla persistente aún no esté disponible.
 * @param {unknown} payload Datos serializables a firmar.
 * @param {string} secret Clave secreta HMAC.
 * @returns {string} Cadena `base64url.firma`.
 */
export function signStatelessPayload(payload, secret) {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
}

/**
 * Verifica y decodifica un payload firmado por {@link signStatelessPayload}.
 * @param {string} token Cadena `base64url.firma`.
 * @param {string} secret Clave secreta HMAC.
 * @returns {Record<string, unknown> | null} Payload validado o `null` si expiró o es inválido.
 */
export function verifyStatelessPayload(token, secret) {
    if (typeof token !== 'string' || !token.includes('.')) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expected = createHmac('sha256', secret).update(encoded).digest('base64url');
    const actualBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
        return null;
    }
    try {
        const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
        if (!parsed || typeof parsed !== 'object') return null;
        if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) return null;
        return parsed;
    } catch {
        return null;
    }
}

/**
 * Almacén efímero compartido para flujos y códigos de intercambio OAuth (`FLOW` y `HANDOFF`).
 * En entornos productivos (`NODE_ENV=production`) persiste hashes SHA-256 en MySQL (`oauth_ephemeral_tokens`)
 * con consumo atómico de un solo uso y **falla cerrado (`503`)** si la tabla no existe o falla MySQL,
 * salvo habilitación explícita por compatibilidad (`allowMemoryFallback: true`).
 * En desarrollo local y pruebas unitarias sin base de datos usa el respaldo en memoria con advertencia.
 */
export class OAuthEphemeralStore {
    /** @type {import('../config/db.config.js').MysqlDatabase | null} */
    db;
    /** @type {'FLOW' | 'HANDOFF'} */
    kind;
    /** @type {number} */
    ttlMs;
    /** @type {boolean} */
    allowMemoryFallback;
    /** @type {EphemeralStore} */
    fallback;
    /** @type {boolean} */
    warnedMissingTable = false;

    /**
     * @param {import('../config/db.config.js').MysqlDatabase | null | undefined} db Instancia de base de datos o null en tests unitarios.
     * @param {'FLOW' | 'HANDOFF'} kind Tipo de token almacenado.
     * @param {number} ttlMs Tiempo de vida en milisegundos.
     * @param {{ allowMemoryFallback?: boolean }} [options] Política de respaldo ante tabla ausente.
     */
    constructor(db, kind, ttlMs, options = {}) {
        this.db = db && typeof db.transaction === 'function' ? db : null;
        this.kind = kind;
        this.ttlMs = ttlMs;
        this.allowMemoryFallback = options.allowMemoryFallback ?? process.env.NODE_ENV !== 'production';
        this.fallback = new EphemeralStore(ttlMs);
    }

    /**
     * Almacena un payload temporal y devuelve el token opaco sin hashear (64 hex).
     * Solo el hash SHA-256 del token se persiste en base de datos.
     * @param {Record<string, unknown>} value Datos asociados al flujo o handoff.
     * @returns {Promise<string>} Token aleatorio de 64 caracteres hexadecimales.
     */
    async put(value) {
        if (!this.db) {
            return this.fallback.put(value);
        }
        const token = randomToken();
        const tokenHash = hashToken(token);
        const ttlSec = Math.max(1, Math.ceil(this.ttlMs / 1000));
        try {
            await this.db.transaction(async (repo) => {
                await repo.connection.execute(
                    `INSERT INTO oauth_ephemeral_tokens (token_hash, kind, payload, expires_at)
                     VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND))`,
                    [tokenHash, this.kind, JSON.stringify(value), ttlSec],
                );
            });
            // Limpieza acotada fuera de la transacción de alta para evitar contención por rangos expirados.
            if (Math.random() < 0.1 && typeof this.db.read === 'function') {
                void this.db.read((repo) => repo.connection.execute(
                    `DELETE FROM oauth_ephemeral_tokens WHERE kind = ? AND expires_at <= UTC_TIMESTAMP() ORDER BY expires_at LIMIT 50`,
                    [this.kind],
                )).catch(() => {});
            }
            return token;
        } catch (error) {
            if (isMissingTableError(error) && this.allowMemoryFallback) {
                this.logMissingTableWarning();
                return this.fallback.put(value);
            }
            throw this.toStorageError(error);
        }
    }

    /**
     * Valida y consume atómicamente un token de un solo uso usando el reloj autoritativo de MySQL (`UTC_TIMESTAMP()`).
     * @param {string} token Token recibido en callback o exchange.
     * @param {(value: unknown) => boolean} [accepts] Predicado opcional de verificación criptográfica/contexto.
     * @returns {Promise<unknown | null>} Payload si fue válido y consumido; de lo contrario `null`.
     */
    async take(token, accepts = () => true) {
        if (!this.db) {
            return this.fallback.take(token, accepts);
        }
        const tokenHash = hashToken(token);
        try {
            return await this.db.transaction(async (repo) => {
                const [rows] = await repo.connection.execute(
                    `SELECT payload, expires_at, consumed_at, (expires_at <= UTC_TIMESTAMP()) AS is_expired
                     FROM oauth_ephemeral_tokens
                     WHERE token_hash = ? AND kind = ?
                     FOR UPDATE`,
                    [tokenHash, this.kind],
                );
                const row = rows[0];
                if (!row) return null;
                if (row.consumed_at !== null || Number(row.is_expired) === 1 || new Date(row.expires_at).getTime() <= Date.now()) {
                    return null;
                }
                const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
                if (!accepts(payload)) {
                    return null;
                }
                const [res] = await repo.connection.execute(
                    `UPDATE oauth_ephemeral_tokens
                     SET consumed_at = UTC_TIMESTAMP()
                     WHERE token_hash = ? AND kind = ? AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP()`,
                    [tokenHash, this.kind],
                );
                if (res.affectedRows !== 1) return null;
                return payload;
            });
        } catch (error) {
            if (isMissingTableError(error) && this.allowMemoryFallback) {
                this.logMissingTableWarning();
                return this.fallback.take(token, accepts);
            }
            throw this.toStorageError(error);
        }
    }

    /**
     * Traduce fallos de persistencia/migración en un error explícito 503 sin degradar silenciosamente en producción.
     * @param {unknown} error Error original de MySQL o AppError.
     */
    toStorageError(error) {
        if (error instanceof AppError) return error;
        const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'UNKNOWN';
        console.error(
            `[SECURITY_STORAGE_ERROR] Almacén OAuth "${this.kind}" no disponible (code=${code}). `
            + `Verificá la conectividad MySQL y aplicá backend/migrations/20261127_serverless_oauth_and_ratelimit.sql.`,
        );
        return new AppError(503, 'SECURITY_STORAGE_UNAVAILABLE', 'El servicio de autenticación no está disponible en este momento. Reintentá más tarde.');
    }

    logMissingTableWarning() {
        if (!this.warnedMissingTable) {
            this.warnedMissingTable = true;
            console.warn(
                `[OAUTH_MIGRATION_PENDING] La tabla oauth_ephemeral_tokens no existe aún en MySQL; `
                + `usando respaldo en memoria local (solo desarrollo/compatibilidad explícita) para ${this.kind}. Aplicá backend/migrations/20261127_serverless_oauth_and_ratelimit.sql.`,
            );
        }
    }
}

function isMissingTableError(error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ER_NO_SUCH_TABLE';
}

export function oauthBusyError() {
    return new AppError(429, 'OAUTH_BUSY', 'Reintentá más tarde.');
}
