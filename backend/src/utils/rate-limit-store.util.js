import { AppError } from './app-error.util.js';

/**
 * Almacén compatible con `express-rate-limit` v8 respaldado por MySQL (`rate_limits`)
 * para compartir límites entre instancias serverless en Vercel.
 *
 * En producción (`NODE_ENV=production`) falla cerrado con `503 SECURITY_STORAGE_UNAVAILABLE` si
 * la tabla `rate_limits` aún no existe o si falla la conexión MySQL, salvo habilitación explícita
 * de compatibilidad (`allowMemoryFallback: true`). En desarrollo local y pruebas unitarias sin BD
 * utiliza respaldo en memoria por proceso con advertencia explícita.
 */
export class MysqlRateLimitStore {
    /** @type {import('../config/db.config.js').MysqlDatabase | null} */
    db;
    /** @type {string} */
    prefix;
    /** @type {boolean} */
    allowMemoryFallback;
    /** @type {number} */
    windowMs = 60_000;
    /** @type {Map<string, { totalHits: number, resetMs: number }>} */
    memory = new Map();
    /** @type {boolean} */
    warnedMissingTable = false;

    /**
     * @param {import('../config/db.config.js').MysqlDatabase | null | undefined} db Instancia MysqlDatabase o null.
     * @param {string} prefix Prefijo lógico del limitador (ej. `auth`, `auth-strict`, `promo`).
     * @param {{ allowMemoryFallback?: boolean }} [options] Política de respaldo ante tabla ausente.
     */
    constructor(db, prefix, options = {}) {
        this.db = db && typeof db.transaction === 'function' ? db : null;
        this.prefix = prefix;
        this.allowMemoryFallback = options.allowMemoryFallback ?? process.env.NODE_ENV !== 'production';
    }

    /**
     * Inicializa la duración de ventana configurada en el middleware `rateLimit`.
     * @param {{ windowMs: number }} options Opciones del limitador Express.
     */
    init(options) {
        this.windowMs = Math.max(1000, Number(options.windowMs) || 60_000);
    }

    /**
     * @param {string} key
     * @returns {string}
     */
    bucketKey(key) {
        const raw = `${this.prefix}:${key}`;
        return raw.length <= 160 ? raw : raw.slice(0, 160);
    }

    /**
     * Incrementa atómicamente el contador del cliente en MySQL usando `UTC_TIMESTAMP()` como reloj único
     * (compatible con MySQL 8.4 sin `VALUES()` deprecado) y devuelve hits totales + fecha de reinicio.
     * @param {string} key Identificador de cliente (IP o `user:<id>`).
     * @returns {Promise<{ totalHits: number, resetTime: Date }>} Estado actual de la ventana.
     */
    async increment(key) {
        const bucket = this.bucketKey(key);
        if (!this.db) {
            return this.incrementMemory(bucket);
        }
        const windowSec = Math.max(1, Math.ceil(this.windowMs / 1000));
        try {
            const result = await this.db.transaction(async (repo) => {
                // Reinicia el bucket si venció o lo incrementa atómicamente manteniendo el bloqueo X de fila hasta el SELECT.
                await repo.connection.execute(
                    `INSERT INTO rate_limits (bucket_key, hits, reset_at)
                     VALUES (?, 1, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND))
                     ON DUPLICATE KEY UPDATE
                       hits = IF(reset_at <= UTC_TIMESTAMP(), 1, hits + 1),
                       reset_at = IF(reset_at <= UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND), reset_at)`,
                    [bucket, windowSec, windowSec],
                );
                const [rows] = await repo.connection.execute(
                    `SELECT hits, reset_at FROM rate_limits WHERE bucket_key = ?`,
                    [bucket],
                );
                const row = rows[0];
                return {
                    totalHits: Number(row?.hits ?? 1),
                    resetTime: row?.reset_at ? new Date(row.reset_at) : new Date(Date.now() + windowSec * 1000),
                };
            });
            // Poda periódica acotada para evitar acumulación ilimitada de buckets vencidos.
            if (Math.random() < 0.05 && typeof this.db.read === 'function') {
                void this.db.read((repo) => repo.connection.execute(
                    `DELETE FROM rate_limits WHERE reset_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR) LIMIT 100`,
                )).catch(() => {});
            }
            return result;
        } catch (error) {
            if (isMissingTableError(error) && this.allowMemoryFallback) {
                this.logMissingTableWarning();
                return this.incrementMemory(bucket);
            }
            throw this.toStorageError(error);
        }
    }

    /**
     * Decrementa un hit en memoria o MySQL (usado cuando `skipFailedRequests`/`skipSuccessfulRequests` aplica).
     * @param {string} key Identificador de cliente.
     */
    async decrement(key) {
        const bucket = this.bucketKey(key);
        if (!this.db) {
            const entry = this.memory.get(bucket);
            if (entry && entry.totalHits > 0) entry.totalHits -= 1;
            return;
        }
        try {
            await this.db.transaction(async (repo) => {
                await repo.connection.execute(
                    `UPDATE rate_limits SET hits = GREATEST(0, hits - 1) WHERE bucket_key = ?`,
                    [bucket],
                );
            });
        } catch (error) {
            if (isMissingTableError(error) && this.allowMemoryFallback) {
                this.logMissingTableWarning();
                const entry = this.memory.get(bucket);
                if (entry && entry.totalHits > 0) entry.totalHits -= 1;
                return;
            }
            throw this.toStorageError(error);
        }
    }

    /**
     * Reinicia el contador de un cliente puntual.
     * @param {string} key Identificador de cliente.
     */
    async resetKey(key) {
        const bucket = this.bucketKey(key);
        this.memory.delete(bucket);
        if (!this.db) return;
        try {
            await this.db.transaction(async (repo) => {
                await repo.connection.execute(`DELETE FROM rate_limits WHERE bucket_key = ?`, [bucket]);
            });
        } catch (error) {
            if (isMissingTableError(error) && this.allowMemoryFallback) {
                this.logMissingTableWarning();
                return;
            }
            throw this.toStorageError(error);
        }
    }

    /**
     * Traduce fallos de persistencia/migración en error explícito 503 sin degradar silenciosamente en producción.
     * @param {unknown} error Error original de MySQL o AppError.
     */
    toStorageError(error) {
        if (error instanceof AppError) return error;
        const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'UNKNOWN';
        console.error(
            `[SECURITY_STORAGE_ERROR] Limitador "${this.prefix}" sin almacén compartido MySQL (code=${code}). `
            + `Aplicá backend/migrations/20261127_serverless_oauth_and_ratelimit.sql.`,
        );
        return new AppError(503, 'SECURITY_STORAGE_UNAVAILABLE', 'Servicio temporalmente no disponible. Reintentá más tarde.');
    }

    /**
     * Respaldo en memoria por instancia cuando no existe tabla compartida en MySQL.
     * @param {string} bucket Clave normalizada del contador.
     * @returns {{ totalHits: number, resetTime: Date }} Conteo local en memoria.
     */
    incrementMemory(bucket) {
        const now = Date.now();
        for (const [k, v] of this.memory) {
            if (v.resetMs <= now) this.memory.delete(k);
        }
        const current = this.memory.get(bucket);
        if (!current || current.resetMs <= now) {
            const resetMs = now + this.windowMs;
            this.memory.set(bucket, { totalHits: 1, resetMs });
            return { totalHits: 1, resetTime: new Date(resetMs) };
        }
        current.totalHits += 1;
        return { totalHits: current.totalHits, resetTime: new Date(current.resetMs) };
    }

    logMissingTableWarning() {
        if (!this.warnedMissingTable) {
            this.warnedMissingTable = true;
            console.warn(
                `[RATE_LIMIT_LOCAL_FALLBACK] La tabla rate_limits no existe aún en MySQL; `
                + `el limitador "${this.prefix}" opera únicamente en memoria por instancia (solo desarrollo/compatibilidad explícita).`,
            );
        }
    }
}

function isMissingTableError(error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ER_NO_SUCH_TABLE';
}

