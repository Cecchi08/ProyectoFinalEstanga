import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpClient, normalizeApiBase } from '../src/services/http.ts';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => { map.set(k, v); },
    remove: async (k) => { map.delete(k); },
    dump: () => Object.fromEntries(map),
  };
}

test('HttpClient.restore conserva el refresh token ante error de red o 502/503 temporal', async () => {
  const refreshTok = 'a'.repeat(64);

  // 1. Error de transporte / red (fetch rechaza)
  {
    const storage = memoryStorage({ 'venti.refresh': refreshTok });
    const client = new HttpClient('http://localhost:3000', storage, async () => {
      throw new TypeError('Failed to fetch');
    });
    await assert.rejects(() => client.restore(), (e) => e?.code === 'NETWORK_ERROR');
    assert.equal(storage.dump()['venti.refresh'], refreshTok, 'No debe borrarse el refresh token ante falta de red');
  }

  // 2. Servicio temporalmente caído (502 / 503)
  for (const status of [502, 503]) {
    const storage = memoryStorage({ 'venti.refresh': refreshTok });
    const client = new HttpClient('http://localhost:3000', storage, async () =>
      new Response(JSON.stringify({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Bad Gateway' } }), { status }),
    );
    await assert.rejects(() => client.restore(), (e) => e?.status === status);
    assert.equal(storage.dump()['venti.refresh'], refreshTok, `HTTP ${status} no debe borrar la sesión local`);
  }
});

test('HttpClient limpia el refresh token únicamente ante rechazo explícito 401/403 o logout voluntario', async () => {
  const refreshTok = 'b'.repeat(64);

  // 1. Refresh inválido -> backend responde 401 -> se limpia storage y sesión
  {
    const storage = memoryStorage({ 'venti.refresh': refreshTok });
    const sessions = [];
    const client = new HttpClient('http://localhost:3000', storage, async () =>
      new Response(JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Token inválido' } }), { status: 401 }),
    );
    client.onSession = (s) => sessions.push(s);
    await assert.rejects(() => client.restore(), (e) => e?.status === 401);
    assert.equal(storage.dump()['venti.refresh'], undefined, '401 explícito debe limpiar el refresh token');
    assert.equal(sessions.at(-1), null);
  }

  // 2. Concurrencia durante refresh 401: múltiples llamadas simultáneas disparan 1 solo /auth/refresh
  {
    const oldSession = { user: { id: '1' }, roles: ['COMPRADOR'], accessToken: 'old-acc', refreshToken: refreshTok };
    const storage = memoryStorage({ 'venti.refresh': refreshTok });
    let refreshCalls = 0;
    const client = new HttpClient('http://localhost:3000', storage, async (url, init) => {
      const target = String(url);
      if (target.endsWith('/auth/refresh')) {
        refreshCalls++;
        await new Promise(r => setTimeout(r, 15));
        return new Response(JSON.stringify({
          success: true,
          data: { user: { id: '1' }, roles: ['COMPRADOR'], accessToken: 'new-acc', refreshToken: 'c'.repeat(64) },
        }), { status: 200 });
      }
      const authHeader = init?.headers?.Authorization;
      if (authHeader === 'Bearer old-acc') {
        return new Response(JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Expired' } }), { status: 401 });
      }
      return new Response(JSON.stringify({ success: true, data: { ok: true } }), { status: 200 });
    });
    await client.accept(oldSession);
    const [r1, r2] = await Promise.all([
      client.request('/concerts'),
      client.request('/purchases/me'),
    ]);
    assert.equal(r1.success, true);
    assert.equal(r2.success, true);
    assert.equal(refreshCalls, 1, 'Solicitudes concurrentes deben compartir el mismo flight de refresh');
    assert.equal(storage.dump()['venti.refresh'], 'c'.repeat(64));

    // 3. Logout voluntario limpia storage y llama a /auth/logout
    let logoutCalled = false;
    client['transport'] = async (url) => {
      if (String(url).endsWith('/auth/logout')) logoutCalled = true;
      return new Response(JSON.stringify({ success: true, data: { message: 'ok' } }), { status: 200 });
    };
    await client.logout();
    assert.equal(logoutCalled, true);
    assert.equal(storage.dump()['venti.refresh'], undefined);
  }
});

test('normalizeApiBase preserva puertos explícitos de localhost/127.0.0.1, LAN y URLs de producción', () => {
  // Web corriendo en localhost:8081 con API en localhost:4000 -> NO debe degradar a :3000
  assert.equal(normalizeApiBase('http://localhost:4000', 'http://localhost:3000', 'localhost', '8081'), 'http://localhost:4000');
  assert.equal(normalizeApiBase('http://127.0.0.1:4000', 'http://localhost:3000', '127.0.0.1', '8081'), 'http://127.0.0.1:4000');
  // Si coincide host Y puerto del propio frontend en dev web -> fallback al backend por defecto
  assert.equal(normalizeApiBase('http://localhost:8081', 'http://localhost:3000', 'localhost', '8081'), 'http://localhost:3000');
  // IP LAN y producción Vercel siempre preservadas
  assert.equal(normalizeApiBase('http://192.168.1.50:3000', 'http://localhost:3000', 'localhost', '8081'), 'http://192.168.1.50:3000');
  assert.equal(normalizeApiBase('https://proyecto-final-estanga.vercel.app', 'http://localhost:3000', 'venti-web.vercel.app', ''), 'https://proyecto-final-estanga.vercel.app');
  // Si en Vercel alguien apuntó EXPO_PUBLIC_API_URL a su propio dominio frontend Vercel -> fallback
  assert.equal(normalizeApiBase('https://venti-web.vercel.app', 'http://localhost:3000', 'venti-web.vercel.app', ''), 'http://localhost:3000');
});

