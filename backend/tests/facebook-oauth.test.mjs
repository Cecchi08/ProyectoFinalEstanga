import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { loadEnv } from '../src/config/env.config.js';
import { oauthConfig } from '../src/config/oauth.config.js';
import { OAuthService } from '../src/services/oauth.service.js';
import { HttpOAuthProviderClient } from '../src/services/oauth-provider.service.js';
import { OAuthController } from '../src/controllers/oauth.controller.js';
import { AuthService } from '../src/services/auth.service.js';
import { oauthCallbackSchema } from '../src/validators/auth.schemas.js';

function baseEnv(overrides = {}) {
  return {
    NODE_ENV: 'test',
    PORT: '3000',
    MYSQL_PUBLIC_URL: 'mysql://user:pass@localhost:3306/venti',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    SMTP_HOST: 'localhost',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_FROM: 'no-reply@venti.local',
    GOOGLE_CLIENT_ID: 'google-client-id',
    GOOGLE_CLIENT_SECRET: 'google-client-secret',
    GOOGLE_CALLBACK_URL: 'https://proyecto-final-estanga.vercel.app/auth/oauth/google/callback',
    GITHUB_CLIENT_ID: 'github-client-id',
    GITHUB_CLIENT_SECRET: 'github-client-secret',
    GITHUB_CALLBACK_URL: 'https://proyecto-final-estanga.vercel.app/auth/oauth/github/callback',
    FACEBOOK_CLIENT_ID: 'fb-client-id',
    FACEBOOK_CLIENT_SECRET: 'fb-client-secret',
    FACEBOOK_CALLBACK_URL: 'https://proyecto-final-estanga.vercel.app/auth/oauth/facebook/callback',
    FACEBOOK_GRAPH_VERSION: 'v23.0',
    ...overrides,
  };
}

test('loadEnv acepta FACEBOOK_CONFIG_ID válido y rechaza valores inválidos sin exponer el valor', () => {
  const valid = loadEnv(baseEnv({ FACEBOOK_CONFIG_ID: '  123456789012345  ' }));
  assert.equal(valid.FACEBOOK_CONFIG_ID, '123456789012345');

  const secretLike = 'invalid config with spaces';
  assert.throws(
    () => loadEnv(baseEnv({ FACEBOOK_CONFIG_ID: secretLike })),
    (err) => err instanceof Error && err.message.includes('FACEBOOK_CONFIG_ID') && !err.message.includes(secretLike),
  );
});

test('Facebook Login for Business: envía config_id, omite scope y conserva redirect_uri, state y auth_type', async () => {
  const env = loadEnv(baseEnv({ FACEBOOK_CONFIG_ID: '987654321098765' }));
  const service = new OAuthService(env, {}, {});
  const { url, browser } = await service.start('facebook', 'web');
  assert.ok(browser);

  const parsed = new URL(url);
  assert.equal(`${parsed.origin}${parsed.pathname}`, 'https://www.facebook.com/v23.0/dialog/oauth');
  assert.equal(parsed.searchParams.get('client_id'), 'fb-client-id');
  assert.equal(parsed.searchParams.get('redirect_uri'), 'https://proyecto-final-estanga.vercel.app/auth/oauth/facebook/callback');
  assert.equal(parsed.searchParams.get('response_type'), 'code');
  assert.equal(parsed.searchParams.get('config_id'), '987654321098765');
  assert.equal(parsed.searchParams.get('auth_type'), 'reauthenticate');
  assert.ok(parsed.searchParams.get('state'));
  assert.equal(parsed.searchParams.has('scope'), false);
  assert.equal(parsed.searchParams.has('code_challenge'), false);
});

test('Facebook Login estándar (sin FACEBOOK_CONFIG_ID): conserva scope=email,public_profile y no envía config_id', async () => {
  const env = loadEnv(baseEnv({ FACEBOOK_CONFIG_ID: '' }));
  const cfg = oauthConfig(env, 'facebook');
  assert.equal(cfg.scope, 'email,public_profile');
  assert.equal(cfg.configId, undefined);

  const service = new OAuthService(env, {}, {});
  const { url } = await service.start('facebook', 'web');
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('scope'), 'email,public_profile');
  assert.equal(parsed.searchParams.has('config_id'), false);
});

test('Validación de state, CSRF browser cookie, intercambio de code y obtención de perfil/email de Facebook', async () => {
  const env = loadEnv(baseEnv({ FACEBOOK_CONFIG_ID: '987654321098765' }));
  const calls = [];
  const fakeFetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    calls.push({ url: urlStr, init });
    if (urlStr.includes('/oauth/access_token')) {
      return new Response(JSON.stringify({ access_token: 'fb-access-token-123' }), { status: 200 });
    }
    if (urlStr.includes('/me')) {
      return new Response(JSON.stringify({ id: '1000123456', first_name: 'Lucía', last_name: 'Benítez', email: 'lucia@example.com' }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${urlStr}`);
  };

  const client = new HttpOAuthProviderClient(env, fakeFetch);
  let capturedIdentity = null;
  const fakeAuth = {
    oauthIdentity: async (identity) => { capturedIdentity = identity; return 42; },
    oauthSession: async (userId) => ({ userId, accessToken: 'jwt' }),
  };
  const service = new OAuthService(env, fakeAuth, client);
  const { url, browser } = await service.start('facebook', 'web');
  const state = new URL(url).searchParams.get('state');

  // CSRF: browser inválido debe fallar con OAUTH_STATE_INVALID
  await assert.rejects(
    () => service.callback('facebook', state, 'wrong-browser', 'auth-code-1'),
    (err) => err?.code === 'OAUTH_STATE_INVALID',
  );

  // Nuevo flujo válido
  const flow2 = await service.start('facebook', 'web');
  const state2 = new URL(flow2.url).searchParams.get('state');
  const result = await service.callback('facebook', state2, flow2.browser, 'auth-code-2');
  assert.deepEqual(result, { session: { userId: 42, accessToken: 'jwt' } });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://graph.facebook.com/v23.0/oauth/access_token');
  const tokenBody = calls[0].init.body;
  assert.equal(tokenBody.get('client_id'), 'fb-client-id');
  assert.equal(tokenBody.get('client_secret'), 'fb-client-secret');
  assert.equal(tokenBody.get('redirect_uri'), 'https://proyecto-final-estanga.vercel.app/auth/oauth/facebook/callback');
  assert.equal(tokenBody.get('code'), 'auth-code-2');
  assert.equal(tokenBody.get('grant_type'), 'authorization_code');
  assert.equal(tokenBody.has('code_verifier'), false);

  const meUrl = new URL(calls[1].url);
  assert.equal(`${meUrl.origin}${meUrl.pathname}`, 'https://graph.facebook.com/v23.0/me');
  assert.equal(meUrl.searchParams.get('fields'), 'id,first_name,last_name,email');
  const expectedProof = createHmac('sha256', 'fb-client-secret').update('fb-access-token-123').digest('hex');
  assert.equal(meUrl.searchParams.get('appsecret_proof'), expectedProof);

  assert.deepEqual(capturedIdentity, {
    provider: 'facebook',
    subject: '1000123456',
    email: 'lucia@example.com',
    emailVerified: false,
    firstName: 'Lucía',
    lastName: 'Benítez',
  });
});

test('Manejo seguro de errores de Meta en callback y en token exchange', async () => {
  const env = loadEnv(baseEnv({ FACEBOOK_CONFIG_ID: '987654321098765' }));
  const parsedQuery = oauthCallbackSchema.parse({
    state: 'a'.repeat(64),
    error: 'access_denied',
    error_code: '200',
    error_description: 'Permissions error',
    error_reason: 'user_denied',
  });
  assert.equal(parsedQuery.error, 'access_denied');
  assert.equal(parsedQuery.error_code, '200');

  const failingFetch = async () => new Response(
    JSON.stringify({ error: { message: 'Invalid verification code format.', type: 'OAuthException', code: 100 } }),
    { status: 400 },
  );
  const client = new HttpOAuthProviderClient(env, failingFetch);
  await assert.rejects(
    () => client.identity('facebook', 'bad-code', 'verifier'),
    (err) => err?.code === 'OAUTH_PROVIDER_ERROR' && !err.message.includes('fb-client-secret'),
  );
});

test('Google y GitHub no sufren regresiones en URL de autorización', async () => {
  const env = loadEnv(baseEnv({ FACEBOOK_CONFIG_ID: '987654321098765' }));
  const service = new OAuthService(env, {}, {});

  const googleUrl = new URL((await service.start('google', 'web')).url);
  assert.equal(googleUrl.searchParams.get('scope'), 'openid email profile');
  assert.equal(googleUrl.searchParams.get('prompt'), 'select_account');
  assert.equal(googleUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(googleUrl.searchParams.has('config_id'), false);

  const githubUrl = new URL((await service.start('github', 'web')).url);
  assert.equal(githubUrl.searchParams.get('scope'), 'read:user user:email');
  assert.equal(githubUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(githubUrl.searchParams.has('config_id'), false);
});

test('db.config.js conserva la configuración de conexión MySQL sin alteraciones', () => {
  const dbConfigSrc = readFileSync(new URL('../src/config/db.config.js', import.meta.url), 'utf8');
  assert.ok(dbConfigSrc.includes('MYSQL_PUBLIC_URL'));
  assert.ok(dbConfigSrc.includes('export function databaseConfig'));
});

test('OAuthController usa sameSite=none, secure=true, httpOnly=true solo en producción y conserva cookies por proveedor', async () => {
  const prodCtrl = new OAuthController(
    { start: async () => ({ url: 'https://example.com/auth', browser: 'browser-tok', signedFlow: null }), callback: async () => ({ redirect: 'https://app.example.com/cb' }) },
    { NODE_ENV: 'production', WEB_OAUTH_REDIRECT_URL: 'http://localhost:8081/oauth-callback', APP_DEEP_LINK: 'venti://oauth-callback' },
  );
  assert.deepEqual(prodCtrl.cookie, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    path: '/',
    maxAge: 600000,
  });

  const devCtrl = new OAuthController({}, { NODE_ENV: 'development' });
  assert.deepEqual(devCtrl.cookie, {
    httpOnly: true,
    secure: false,
    sameSite: 'lax',
    path: '/',
    maxAge: 600000,
  });

  for (const provider of ['facebook', 'google', 'github']) {
    const setCookies = [];
    const clearedCookies = [];
    const res = {
      cookie: (name, value, opts) => setCookies.push({ name, value, opts }),
      clearCookie: (name, opts) => clearedCookies.push({ name, opts }),
      redirect: () => {},
    };
    await prodCtrl.start({ params: { provider }, query: { mode: 'web' } }, res);
    assert.equal(setCookies[0].name, `venti_oauth_${provider}`);
    assert.equal(setCookies[0].opts.sameSite, 'none');
    assert.equal(setCookies[0].opts.secure, true);
    assert.equal(setCookies[0].opts.httpOnly, true);

    await prodCtrl.callback(
      { method: 'GET', params: { provider }, query: { state: 'a'.repeat(64), code: 'c1' }, headers: { cookie: `venti_oauth_${provider}=browser-tok; venti_oauth_mode_${provider}=web` } },
      res,
    );
    assert.equal(clearedCookies[0].name, `venti_oauth_${provider}`);
    assert.equal(clearedCookies[0].opts.sameSite, 'none');
    assert.equal(clearedCookies[0].opts.secure, true);
  }
});

test('AuthService bloquea auto-vinculación cuando el email no está verificado y vincula solo cuando proveedor y cuenta están verificados', async () => {
  const env = loadEnv(baseEnv({ FACEBOOK_CONFIG_ID: '987654321098765' }));

  // 1. Proveedor NO verificó el email (Facebook / GitHub primario sin verificar) sobre cuenta existente -> OAUTH_LINK_REQUIRED
  for (const provider of ['facebook', 'github']) {
    let markedVerified = false;
    const linked = [];
    const existingUser = {
      id: '77',
      email: 'usuario@example.com',
      first_name: 'Ana',
      last_name: 'Pérez',
      is_active: true,
      email_verified_at: new Date(),
    };
    const fakeRepo = {
      oauthUser: async () => null,
      findUserByEmail: async () => existingUser,
      findUserById: async () => existingUser,
      markVerified: async () => { markedVerified = true; },
      invalidateUserTokens: async () => {},
      linkOAuth: async (userId, prov, subject) => { linked.push({ userId, prov, subject }); },
      access: async () => ({ roles: ['COMPRADOR'], permissions: ['tickets.purchase'] }),
      roles: async () => ['COMPRADOR'],
      insertToken: async () => {},
      recordLogin: async () => new Date(),
    };
    const fakeDb = { transaction: async (fn) => fn(fakeRepo), read: async (fn) => fn(fakeRepo) };
    const authService = new AuthService(fakeDb, env, { sign: () => 'jwt', expiresIn: 900 }, { enqueue: () => {} });

    await assert.rejects(
      () => authService.oauthIdentity({
        provider,
        subject: `${provider}-sub-77`,
        email: 'usuario@example.com',
        emailVerified: false,
        firstName: 'Ana',
        lastName: 'Pérez',
      }),
      (err) => err?.code === 'OAUTH_LINK_REQUIRED',
    );
    assert.equal(markedVerified, false);
    assert.equal(linked.length, 0);
  }

  // 2. Cuenta local SIN verificar + proveedor SÍ verificó -> rechaza auto-vinculación (anti-takeover de cuenta local pendiente)
  {
    const existingUnverified = {
      id: '78',
      email: 'pendiente@example.com',
      first_name: 'Ana',
      last_name: 'Pérez',
      is_active: true,
      email_verified_at: null,
    };
    const fakeRepo = {
      oauthUser: async () => null,
      findUserByEmail: async () => existingUnverified,
      findUserById: async () => existingUnverified,
      markVerified: async () => { throw new Error('No debe ejecutarse markVerified'); },
      linkOAuth: async () => { throw new Error('No debe vincular'); },
    };
    const fakeDb = { transaction: async (fn) => fn(fakeRepo), read: async (fn) => fn(fakeRepo) };
    const authService = new AuthService(fakeDb, env, { sign: () => 'jwt', expiresIn: 900 }, { enqueue: () => {} });
    await assert.rejects(
      () => authService.oauthIdentity({
        provider: 'google',
        subject: 'google-sub-78',
        email: 'pendiente@example.com',
        emailVerified: true,
        firstName: 'Ana',
        lastName: 'Pérez',
      }),
      (err) => err?.code === 'OAUTH_LINK_REQUIRED',
    );
  }

  // 3. Cuenta local verificada Y proveedor verificado -> vincula de manera segura y emite sesión
  {
    const linked = [];
    const verifiedUser = {
      id: '79',
      email: 'legitima@example.com',
      first_name: 'Ana',
      last_name: 'Pérez',
      is_active: true,
      email_verified_at: new Date(),
    };
    const fakeRepo = {
      oauthUser: async () => null,
      findUserByEmail: async () => verifiedUser,
      findUserById: async () => verifiedUser,
      markVerified: async () => {},
      invalidateUserTokens: async () => {},
      linkOAuth: async (userId, prov, subject) => { linked.push({ userId, prov, subject }); },
      access: async () => ({ roles: ['COMPRADOR'], permissions: ['tickets.purchase'] }),
      roles: async () => ['COMPRADOR'],
      insertToken: async () => {},
      recordLogin: async () => new Date(),
    };
    const fakeDb = { transaction: async (fn) => fn(fakeRepo), read: async (fn) => fn(fakeRepo) };
    const authService = new AuthService(fakeDb, env, { sign: () => 'fake-jwt-access-token', expiresIn: 900 }, { enqueue: () => {} });
    const userId = await authService.oauthIdentity({
      provider: 'google',
      subject: 'google-sub-79',
      email: 'legitima@example.com',
      emailVerified: true,
      firstName: 'Ana',
      lastName: 'Pérez',
    });
    assert.equal(userId, '79');
    assert.deepEqual(linked, [{ userId: '79', prov: 'google', subject: 'google-sub-79' }]);
    const session = await authService.oauthSession(userId);
    assert.equal(session.accessToken, 'fake-jwt-access-token');
    assert.ok(session.refreshToken);
  }
});
