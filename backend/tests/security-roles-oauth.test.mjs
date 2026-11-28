import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthService } from '../src/services/auth.service.js';
import { AdminService } from '../src/services/admin.service.ts';
import { OAuthService } from '../src/services/oauth.service.js';
import { OAuthController } from '../src/controllers/oauth.controller.js';
import { PermissionsService } from '../src/services/permissions.service.js';
import { registerSchema } from '../src/validators/auth.schemas.js';
import { MysqlRateLimitStore } from '../src/utils/rate-limit-store.util.js';
import { OAuthEphemeralStore } from '../src/utils/oauth-store.util.js';
import { loadEnv } from '../src/config/env.config.js';
import { assertSafeTestDatabaseConfig } from './test-db.guard.mjs';
import { createHash } from 'node:crypto';

function testEnv(overrides = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    PORT: '3000',
    MYSQL_PUBLIC_URL: 'mysql://user:pass@localhost:3306/venti',
    JWT_ACCESS_SECRET: 'b'.repeat(48),
    SMTP_HOST: 'localhost',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_FROM: 'no-reply@venti.local',
    WEB_OAUTH_REDIRECT_URL: 'http://localhost:8081/oauth-callback',
    APP_DEEP_LINK: 'venti://oauth-callback',
    GOOGLE_CLIENT_ID: 'gid',
    GOOGLE_CLIENT_SECRET: 'gsec',
    GOOGLE_CALLBACK_URL: 'https://api.example.com/auth/oauth/google/callback',
    ...overrides,
  });
}

test('Registro público asigna exclusivamente COMPRADOR y deriva roles profesionales a profile_requests PENDING', async () => {
  const env = testEnv();
  const initializedRoles = [];
  const profileRequests = [];
  const sentMails = [];

  const fakeRepo = {
    findUserByEmail: async () => null,
    createUser: async (input) => ({
      id: '101',
      first_name: input.first_name,
      last_name: input.last_name,
      email: input.email,
      phone: input.phone,
      email_verified_at: null,
      is_active: true,
    }),
    initializeUser: async (_id, role) => { initializedRoles.push(role); },
    createProfileRequestOnRegister: async (userId, role) => {
      profileRequests.push({ userId, role });
      return '501';
    },
    roles: async () => ['COMPRADOR'],
    invalidateUserTokens: async () => {},
    insertToken: async () => {},
  };
  const fakeDb = { transaction: async (fn) => fn(fakeRepo), read: async (fn) => fn(fakeRepo) };
  const auth = new AuthService(fakeDb, env, { sign: () => 'jwt', expiresIn: 900 }, { enqueue: m => sentMails.push(m) });

  // 1. Registro estándar como COMPRADOR
  const resBuyer = await auth.register({
    first_name: 'Juan',
    last_name: 'Pérez',
    email: 'juan@example.com',
    password: 'ClaveSegura1234',
    role: 'COMPRADOR',
  });
  assert.deepEqual(resBuyer.roles, ['COMPRADOR']);
  assert.equal(resBuyer.requested_role, null);

  // 2. Registro intentando solicitar ORGANIZADOR -> solo recibe COMPRADOR + solicitud PENDING
  const resOrg = await auth.register({
    first_name: 'Lucía',
    last_name: 'Gómez',
    email: 'lucia@example.com',
    password: 'ClaveSegura1234',
    role: 'ORGANIZADOR',
    phone: '+542235550101',
  });
  assert.deepEqual(resOrg.roles, ['COMPRADOR']);
  assert.equal(resOrg.requested_role, 'ORGANIZADOR');
  assert.deepEqual(initializedRoles, ['COMPRADOR', 'COMPRADOR']);
  assert.deepEqual(profileRequests, [{ userId: '101', role: 'ORGANIZADOR' }]);
  assert.equal(sentMails.length, 2);

  // 3. Intento directo de registrar ADMIN o GUEST rechazado por esquema Zod
  assert.equal(registerSchema.safeParse({
    first_name: 'Admin', last_name: 'Fake', email: 'a@b.com', password: 'ClaveSegura1234', role: 'ADMIN',
  }).success, false);
  assert.equal(registerSchema.safeParse({
    first_name: 'Guest', last_name: 'Fake', email: 'g@b.com', password: 'ClaveSegura1234', role: 'GUEST',
  }).success, false);
});

test('Aprobación/rechazo administrativo de profile_requests y bloqueo de auto-activación privilegiada', async () => {
  const granted = [];
  const audits = [];
  const reqState = { id: '9', user_id: '40', role_id: '4', status: 'PENDING' };

  const fakeConnection = {
    execute: async (sql, params) => {
      const normalized = sql.trim().replace(/\s+/g, ' ');
      if (normalized.startsWith('SELECT id, code FROM roles WHERE code = ?')) {
        return [[{ id: '4', code: String(params[0]) }]];
      }
      if (normalized.startsWith('SELECT id, code FROM roles WHERE id = ?')) {
        return [[{ id: '4', code: 'ORGANIZADOR' }]];
      }
      if (normalized.startsWith('SELECT id, email, status, is_guest')) {
        return [[{ id: '40', email: 'org@example.com', status: 'ACTIVE', is_guest: 0, email_verified_at: new Date() }]];
      }
      if (normalized.startsWith('SELECT id, user_id, role_id, status FROM profile_requests WHERE id = ?')) {
        return [[{ ...reqState }]];
      }
      if (normalized.startsWith('INSERT IGNORE INTO user_roles')) {
        granted.push(params);
        return [{ affectedRows: 1 }];
      }
      if (normalized.startsWith('UPDATE profile_requests SET status = ?')) {
        reqState.status = String(params[0]);
        return [{ affectedRows: 1 }];
      }
      if (normalized.startsWith('INSERT INTO admin_audit_log')) {
        audits.push(params);
        return [{ affectedRows: 1 }];
      }
      if (normalized.includes('profile_requests pr')) {
        return [[{ id: '9', user_id: '40', role: 'ORGANIZADOR', status: reqState.status }]];
      }
      return [[]];
    },
  };
  const fakeDb = {
    read: async (fn) => fn({ connection: fakeConnection }),
    transaction: async (fn) => fn({ connection: fakeConnection }),
  };
  const adminSvc = new AdminService(fakeDb);

  // Auto-activar ORGANIZADOR por endpoint /me/profiles debe fallar con 403 ADMIN_APPROVAL_REQUIRED
  await assert.rejects(
    () => adminSvc.activate('ORGANIZADOR', { id: '40', roles: ['COMPRADOR'], permissions: [] }),
    (err) => err?.code === 'ADMIN_APPROVAL_REQUIRED' && err?.status === 403,
  );

  // ADMIN aprueba la solicitud
  const approved = await adminSvc.approveProfileRequest('9', 'Documentación verificada', { id: '1', roles: ['ADMIN'], permissions: ['users.manage'] });
  assert.equal(approved.status, 'APPROVED');
  assert.equal(granted.length, 1);
  assert.ok(audits.some(a => a[1] === 'ROLE_GRANTED'));
  assert.ok(audits.some(a => a[1] === 'PROFILE_REQUEST_APPROVED'));

  // ADMIN rechaza una segunda solicitud
  reqState.status = 'PENDING';
  const rejected = await adminSvc.rejectProfileRequest('9', 'Falta documentación', { id: '1', roles: ['ADMIN'], permissions: ['users.manage'] });
  assert.equal(rejected.status, 'REJECTED');
  assert.ok(audits.some(a => a[1] === 'PROFILE_REQUEST_REJECTED'));
});

test('Permisos contextuales de concert_staff distinguen entre dueño, staff asignado y tercero sin permiso', async () => {
  const perms = new PermissionsService({
    read: async (fn) => fn({
      concertOwner: async (cid) => (cid === '10' ? '5' : null),
      staffAssigned: async (cid, uid) => cid === '10' && uid === '22',
    }),
  });

  // Dueño puede acceder como owner o staff
  await perms.concert({ id: '5', roles: ['ORGANIZADOR'], permissions: ['concerts.manage'] }, '10', 'owner');
  // Staff asignado puede acceder a scope 'staff', nunca 'owner'
  await perms.concert({ id: '22', roles: ['COMPRADOR'], permissions: ['tickets.validate'] }, '10', 'staff');
  await assert.rejects(
    () => perms.concert({ id: '22', roles: ['COMPRADOR'], permissions: ['tickets.validate'] }, '10', 'owner'),
    (err) => err?.status === 403,
  );
  // Tercero sin asignación queda bloqueado
  await assert.rejects(
    () => perms.concert({ id: '99', roles: ['COMPRADOR'], permissions: [] }, '10', 'staff'),
    (err) => err?.status === 403,
  );
});

test('OAuth multi-instancia simulado: persistencia compartida MySQL previene replay de state y handoff entre lambdas', async () => {
  const env = testEnv();
  const sharedTable = new Map();

  const makeMockDb = () => ({
    transaction: async (fn) => {
      const conn = {
        execute: async (sql, params = []) => {
          const norm = sql.trim().replace(/\s+/g, ' ');
          if (norm.startsWith('DELETE FROM oauth_ephemeral_tokens')) {
            return [{ affectedRows: 0 }];
          }
          if (norm.startsWith('INSERT INTO oauth_ephemeral_tokens')) {
            const [hash, kind, payload, ttlSec] = params;
            sharedTable.set(hash, {
              kind,
              payload,
              expires_at: new Date(Date.now() + Number(ttlSec) * 1000),
              consumed_at: null,
            });
            return [{ affectedRows: 1 }];
          }
          if (norm.startsWith('SELECT payload, expires_at, consumed_at')) {
            const [hash, kind] = params;
            const row = sharedTable.get(hash);
            if (!row || row.kind !== kind) return [[]];
            const isExpired = new Date(row.expires_at).getTime() <= Date.now() ? 1 : 0;
            return [[{ ...row, is_expired: isExpired }]];
          }
          if (norm.startsWith('UPDATE oauth_ephemeral_tokens SET consumed_at')) {
            const [hash, kind] = params;
            const row = sharedTable.get(hash);
            if (row && row.kind === kind && row.consumed_at === null) {
              row.consumed_at = new Date();
              return [{ affectedRows: 1 }];
            }
            return [{ affectedRows: 0 }];
          }
          return [[]];
        },
      };
      return fn({ connection: conn });
    },
  });

  const sharedDb = makeMockDb();
  const fakeAuth = {
    oauthIdentity: async () => '77',
    oauthSession: async (uid) => ({ user: { id: uid }, roles: ['COMPRADOR'], accessToken: 'acc', refreshToken: 'b'.repeat(64) }),
  };
  const fakeProvider = {
    identity: async () => ({ provider: 'google', subject: 'sub-77', email: 'u@example.com', emailVerified: true, firstName: 'U', lastName: 'T' }),
  };

  // Tres instancias independientes de OAuthService simulando 3 lambdas distintas de Vercel
  const lambdaStart = new OAuthService(env, fakeAuth, fakeProvider, sharedDb);
  const lambdaCallback = new OAuthService(env, fakeAuth, fakeProvider, sharedDb);
  const lambdaExchange = new OAuthService(env, fakeAuth, fakeProvider, sharedDb);

  const verifier = 'v'.repeat(50);
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  const started = await lambdaStart.start('google', 'web', challenge);
  const state = new URL(started.url).searchParams.get('state');
  // Verificar que nunca se guarda el token plano en BD (solo SHA-256)
  assert.equal(sharedTable.has(state), false);

  const cb = await lambdaCallback.callback('google', state, started.browser, 'provider-code');
  const handoffCode = new URL(cb.redirect).searchParams.get('code');
  assert.ok(handoffCode);

  // Replay de state debe fallar
  await assert.rejects(
    () => lambdaCallback.callback('google', state, started.browser, 'provider-code'),
    (err) => err?.code === 'OAUTH_STATE_INVALID',
  );

  // Lambda 3 completa el exchange
  const session = await lambdaExchange.exchange(handoffCode, verifier);
  assert.equal(session.user.id, '77');

  // Replay del código handoff debe fallar con 401
  await assert.rejects(
    () => lambdaExchange.exchange(handoffCode, verifier),
    (err) => err?.code === 'OAUTH_EXCHANGE_INVALID',
  );
});

test('Facebook usuario nuevo sin email verificado crea cuenta COMPRADOR y OAuthController redirige errores al frontend sin mostrar JSON', async () => {
  const env = testEnv({
    FACEBOOK_CLIENT_ID: 'fb',
    FACEBOOK_CLIENT_SECRET: 'fbsec',
    FACEBOOK_CALLBACK_URL: 'https://api.example.com/auth/oauth/facebook/callback',
  });
  const mails = [];
  const createdUsers = [];
  const fakeRepo = {
    oauthUser: async () => null,
    findUserByEmail: async () => null,
    createUser: async (u) => { const row = { id: '300', ...u, is_active: true }; createdUsers.push(row); return row; },
    initializeUser: async () => {},
    linkOAuth: async () => {},
    invalidateUserTokens: async () => {},
    insertToken: async () => {},
  };
  const fakeDb = { transaction: async (fn) => fn(fakeRepo), read: async (fn) => fn(fakeRepo) };
  const auth = new AuthService(fakeDb, env, { sign: () => 'jwt', expiresIn: 900 }, { enqueue: m => mails.push(m) });

  const oauthSvc = new OAuthService(env, auth, {
    identity: async () => ({
      provider: 'facebook', subject: 'fb-new-300', email: 'nuevo.fb@example.com', emailVerified: false, firstName: 'Sol', lastName: 'Ramos',
    }),
  });
  const ctrl = new OAuthController(oauthSvc, env);

  const cookies = new Map();
  let redirectTarget = '';
  const startRes = {
    cookie: (n, v) => cookies.set(n, v),
    redirect: (_s, u) => { redirectTarget = u; },
  };
  await ctrl.start({ params: { provider: 'facebook' }, query: { mode: 'web', codeChallenge: 'a'.repeat(43) } }, startRes);
  const state = new URL(redirectTarget).searchParams.get('state');

  let cbRedirect = '';
  const cbRes = {
    clearCookie: () => {},
    redirect: (_s, u) => { cbRedirect = u; },
    json: () => { throw new Error('No debe devolver JSON crudo en callback de navegador'); },
  };
  await ctrl.callback({
    method: 'GET',
    params: { provider: 'facebook' },
    query: { state, code: 'fb-code-1' },
    headers: { cookie: Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ') },
  }, cbRes);

  const parsedCb = new URL(cbRedirect);
  assert.equal(`${parsedCb.origin}${parsedCb.pathname}`, 'http://localhost:8081/oauth-callback');
  assert.equal(parsedCb.searchParams.get('error'), 'EMAIL_VERIFICATION_REQUIRED');
  assert.equal(parsedCb.searchParams.get('email'), 'nuevo.fb@example.com');
  assert.equal(createdUsers.length, 1);
  assert.equal(mails.length, 1);
});

test('MysqlRateLimitStore funciona con respaldo en memoria ante ausencia de tabla y aplica ventana configurable', async () => {
  const store = new MysqlRateLimitStore(null, 'auth');
  store.init({ windowMs: 60_000 });
  const r1 = await store.increment('127.0.0.1');
  const r2 = await store.increment('127.0.0.1');
  assert.equal(r1.totalHits, 1);
  assert.equal(r2.totalHits, 2);
  await store.decrement('127.0.0.1');
  const r3 = await store.increment('127.0.0.1');
  assert.equal(r3.totalHits, 2);
  await store.resetKey('127.0.0.1');
  const r4 = await store.increment('127.0.0.1');
  assert.equal(r4.totalHits, 1);
});

test('test-db.guard rechaza conexiones a Aiven, puerto 3306 o base venti y exige TEST_DB_* local aislado', () => {
  assert.throws(
    () => assertSafeTestDatabaseConfig({ MYSQL_PUBLIC_URL: 'mysql://avnadmin:secret@venti.aivencloud.com:20000/venti' }),
    /TEST_DB_GUARD/,
  );
  assert.throws(
    () => assertSafeTestDatabaseConfig({ TEST_DB_HOST: 'venti.aivencloud.com', TEST_DB_PORT: '33316', TEST_DB_USER: 'u', TEST_DB_NAME: 'venti_test' }),
    /Solo se permite MySQL local|solo se permite MySQL local/i,
  );
  assert.throws(
    () => assertSafeTestDatabaseConfig({ TEST_DB_HOST: '127.0.0.1', TEST_DB_PORT: '3306', TEST_DB_USER: 'u', TEST_DB_NAME: 'venti_test' }),
    /3306/,
  );
  assert.throws(
    () => assertSafeTestDatabaseConfig({ TEST_DB_HOST: '127.0.0.1', TEST_DB_PORT: '33316', TEST_DB_USER: 'u', TEST_DB_NAME: 'venti' }),
    /venti/,
  );
  const safe = assertSafeTestDatabaseConfig({
    TEST_DB_HOST: '127.0.0.1',
    TEST_DB_PORT: '33316',
    TEST_DB_USER: 'root',
    TEST_DB_PASSWORD: '',
    TEST_DB_NAME: 'venti_test_local',
  });
  assert.equal(safe.host, '127.0.0.1');
  assert.equal(safe.port, 33316);
  assert.equal(safe.database, 'venti_test_local');
});

test('OAuthEphemeralStore y MysqlRateLimitStore fallan cerrado (503) en producción ante tabla ausente o falla MySQL sin degradar silenciosamente', async () => {
  const missingTableDb = {
    transaction: async () => {
      const err = new Error("Table 'venti.oauth_ephemeral_tokens' doesn't exist");
      err.code = 'ER_NO_SUCH_TABLE';
      throw err;
    },
  };
  const connFailureDb = {
    transaction: async () => {
      const err = new Error('Connection lost');
      err.code = 'PROTOCOL_CONNECTION_LOST';
      throw err;
    },
  };

  // En producción (allowMemoryFallback: false), tabla ausente o falla de red lanzan 503 SECURITY_STORAGE_UNAVAILABLE
  const prodFlowStore = new OAuthEphemeralStore(missingTableDb, 'FLOW', 60_000, { allowMemoryFallback: false });
  await assert.rejects(
    () => prodFlowStore.put({ provider: 'google' }),
    (err) => err?.status === 503 && err?.code === 'SECURITY_STORAGE_UNAVAILABLE',
  );
  await assert.rejects(
    () => prodFlowStore.take('a'.repeat(64), () => true),
    (err) => err?.status === 503 && err?.code === 'SECURITY_STORAGE_UNAVAILABLE',
  );

  const prodRateStore = new MysqlRateLimitStore(missingTableDb, 'auth-strict', { allowMemoryFallback: false });
  prodRateStore.init({ windowMs: 60_000 });
  await assert.rejects(
    () => prodRateStore.increment('1.2.3.4'),
    (err) => err?.status === 503 && err?.code === 'SECURITY_STORAGE_UNAVAILABLE',
  );

  // Incluso con allowMemoryFallback: true (dev), un error real de conexión MySQL tampoco se oculta
  const devConnStore = new OAuthEphemeralStore(connFailureDb, 'HANDOFF', 60_000, { allowMemoryFallback: true });
  await assert.rejects(
    () => devConnStore.put({ userId: '1' }),
    (err) => err?.status === 503 && err?.code === 'SECURITY_STORAGE_UNAVAILABLE',
  );

  // En desarrollo explícito (allowMemoryFallback: true), ER_NO_SUCH_TABLE usa respaldo local con advertencia
  const devRateStore = new MysqlRateLimitStore(missingTableDb, 'auth-dev', { allowMemoryFallback: true });
  devRateStore.init({ windowMs: 60_000 });
  const hit = await devRateStore.increment('127.0.0.1');
  assert.equal(hit.totalHits, 1);
  assert.equal(devRateStore.warnedMissingTable, true);
});
