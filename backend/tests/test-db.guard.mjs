import mysql from 'mysql2/promise';
import { loadEnv } from '../src/config/env.config.js';
import { MysqlDatabase } from '../src/config/db.config.js';

/**
 * Valida que las pruebas de integración apunten exclusivamente a una base MySQL local aislada (`TEST_DB_*`)
 * y aborte de inmediato si no están configuradas o si intentan conectar a Aiven, puerto 3306 o la base productiva `venti`.
 */
export function assertSafeTestDatabaseConfig(source = process.env) {
    const host = String(source.TEST_DB_HOST ?? '').trim();
    const portRaw = String(source.TEST_DB_PORT ?? '').trim();
    const user = String(source.TEST_DB_USER ?? '').trim();
    const password = source.TEST_DB_PASSWORD !== undefined ? String(source.TEST_DB_PASSWORD) : '';
    const database = String(source.TEST_DB_NAME ?? '').trim();

    if (!host || !portRaw || !user || !database) {
        throw new Error(
            '[TEST_DB_GUARD] Integración bloqueada: configurá TEST_DB_HOST, TEST_DB_PORT, TEST_DB_USER, TEST_DB_PASSWORD y TEST_DB_NAME apuntando a una base MySQL local aislada (venti_test*). Nunca se usa MYSQL_PUBLIC_URL ni Aiven.',
        );
    }

    if (!['127.0.0.1', 'localhost'].includes(host)) {
        throw new Error(`[TEST_DB_GUARD] Host "${host}" rechazado: solo se permite MySQL local (127.0.0.1 o localhost), nunca Aiven ni servidores remotos.`);
    }

    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 3306) {
        throw new Error(`[TEST_DB_GUARD] Puerto "${portRaw}" rechazado: indicá un puerto MySQL aislado distinto de 3306 (ej. 33316).`);
    }

    if (!/^venti_(?:test|demo)[a-z0-9_]*$/.test(database) || database === 'venti') {
        throw new Error(`[TEST_DB_GUARD] Base "${database}" rechazada: las pruebas deben apuntar a venti_test* o venti_demo*, nunca a "venti".`);
    }

    return { host, port, user, password, database };
}

/**
 * Crea un pool MySQL y la instancia `MysqlDatabase` conectados únicamente al entorno local validado `TEST_DB_*`.
 * Jamás lee ni propaga `MYSQL_PUBLIC_URL` hacia la base de datos.
 */
export function openSafeTestDatabase(source = process.env) {
    const target = assertSafeTestDatabaseConfig(source);
    const localTestUrl = `mysql://${encodeURIComponent(target.user)}:${encodeURIComponent(target.password)}@${target.host}:${target.port}/${encodeURIComponent(target.database)}`;
    const env = loadEnv({ ...source, MYSQL_PUBLIC_URL: localTestUrl, MYSQL_SSL_CA: '', MYSQL_SSL_CA_PATH: '' });
    const pool = mysql.createPool({
        host: target.host,
        port: target.port,
        user: target.user,
        password: target.password,
        database: target.database,
        connectionLimit: 2,
        timezone: 'Z',
        supportBigNumbers: true,
        bigNumberStrings: true,
    });
    const database = new MysqlDatabase(pool);
    return { env, pool, database, target };
}
