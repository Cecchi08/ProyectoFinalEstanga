import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { HttpClient, normalizeApiBase } from '../src/services/http.ts';
import {
  getCachedResource,
  setCachedResource,
  setSessionScope,
  setSyncFetcher,
  subscribeDomains,
  syncNow,
} from '../src/services/syncEngine.ts';
import { storage as webStorage } from '../src/services/storage.web.ts';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const esbuild = require('esbuild');

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '..');
const DIST_DIR = path.join(FRONTEND_ROOT, 'dist');

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => {
      map.set(k, v);
    },
    remove: async (k) => {
      map.delete(k);
    },
    dump: () => Object.fromEntries(map),
  };
}

function findSystemBrowser() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}

function startStaticDistServer() {
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.ttf': 'font/ttf',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
  };
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    let filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = fs.existsSync(`${filePath}.html`) ? `${filePath}.html` : path.join(DIST_DIR, 'index.html');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function createApiRouterMock(baseUrl, options = {}) {
  const state = {
    activeUser: 'userA',
    logoutCalls: 0,
    refreshCalls: 0,
    offlineLogout: false,
    failMeForUser: false,
    concertsFetchedBy: [],
    ...options,
  };

  const users = {
    userA: {
      user: { id: 'user-a', email: 'comprador@venti.app', first_name: 'Ana', last_name: 'Gómez' },
      roles: ['COMPRADOR'],
      permissions: ['concerts.read', 'tickets.read'],
      accessToken: 'acc-a',
      refreshToken: 'r'.repeat(64),
    },
    userB: {
      user: { id: 'user-b', email: 'admin@venti.app', first_name: 'Carlos', last_name: 'Admin' },
      roles: ['ADMIN'],
      permissions: ['concerts.read', 'concerts.manage', 'concerts.manage_all', 'users.manage'],
      accessToken: 'acc-b',
      refreshToken: 'z'.repeat(64),
    },
  };

  const handler = async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith(baseUrl)) return route.continue();

    if (req.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type,Authorization',
        },
      });
    }

    const u = new URL(url);
    const json = (data, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify(data),
      });

    if (u.pathname.endsWith('/auth/login')) {
      const body = JSON.parse(req.postData() || '{}');
      state.activeUser = body.email === 'admin@venti.app' ? 'userB' : 'userA';
      return json({ success: true, data: users[state.activeUser] });
    }
    if (u.pathname.endsWith('/auth/refresh')) {
      state.refreshCalls++;
      return json({ success: true, data: users[state.activeUser] });
    }
    if (u.pathname.endsWith('/auth/me')) {
      const authHeader = req.headers().authorization || '';
      const current = authHeader.includes('acc-b') ? users.userB : users.userA;
      return json({
        success: true,
        data: { user: current.user, roles: current.roles, permissions: current.permissions },
      });
    }
    if (u.pathname.endsWith('/auth/logout')) {
      state.logoutCalls++;
      if (state.offlineLogout) {
        return route.abort('failed');
      }
      return json({ success: true, data: { message: 'ok' } });
    }
    if (u.pathname.endsWith('/sync/versions')) {
      return json({ success: true, data: { versions: {}, server_time: new Date().toISOString() } });
    }
    if (u.pathname.endsWith('/concerts')) {
      const authHeader = req.headers().authorization || '';
      state.concertsFetchedBy.push(authHeader.includes('acc-b') ? 'userB' : 'userA');
      return json({
        success: true,
        data: [
          {
            id: authHeader.includes('acc-b') ? 'c-admin' : 'c-public',
            title: authHeader.includes('acc-b') ? 'Concierto Admin Exclusivo' : 'Festival Nocturno',
            status: 'PUBLISHED',
            starts_at: new Date(Date.now() + 86_400_000).toISOString(),
            ends_at: new Date(Date.now() + 172_800_000).toISOString(),
            venue_name: 'Estadio Venti',
            city_name: 'Mar del Plata',
            min_price: 5000,
          },
        ],
        pagination: { page: 1, limit: 12, total: 1, totalPages: 1 },
      });
    }
    if (u.pathname.endsWith('/preferences')) {
      return json({ success: true, data: { recommendations_enabled: true, notifications_enabled: true } });
    }
    if (
      u.pathname.endsWith('/notifications') ||
      u.pathname.endsWith('/staff/assignments') ||
      u.pathname.endsWith('/purchases/me') ||
      u.pathname.endsWith('/tickets/me')
    ) {
      return json({ success: true, data: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 1 } });
    }
    return json({ success: true, data: {} });
  };

  return { state, handler };
}

async function loginAndOpenProfile(page, baseUrl, email = 'comprador@venti.app') {
  await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="email"], input[placeholder*="correo" i], input[placeholder*="email" i]').first().fill(email);
  await page.locator('input[type="password"]').first().fill('Password123!');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.waitForURL((u) => u.pathname === '/cartelera', { timeout: 10_000 });
  await page.getByText('Mi cuenta', { exact: false }).first().click();
  await page.waitForURL((u) => u.pathname === '/profile', { timeout: 10_000 });
  await page.getByText('Cerrar sesión', { exact: false }).first().waitFor({ timeout: 10_000 });
}

// =========================================================================
// PRUEBAS UNITARIAS Y DE CONTRATO (HttpClient, Storage, Sync, Hooks, Back)
// =========================================================================

test('PRUEBA 2 y 10 (HttpClient): logout sin conexión y clics repetidos limpian sesión local sin fallar ni duplicar requests', async () => {
  const storage = memoryStorage();
  let logoutAttempts = 0;
  const sessionEvents = [];

  const client = new HttpClient('http://localhost:3000', storage, async (url) => {
    if (String(url).endsWith('/auth/logout')) {
      logoutAttempts++;
      await new Promise((r) => setTimeout(r, 20));
      throw new TypeError('Network request failed');
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  });
  client.onSession = (s) => sessionEvents.push(s);

  await client.accept({
    user: { id: 'u1', email: 'ana@venti.app' },
    roles: ['COMPRADOR'],
    accessToken: 'acc-1',
    refreshToken: 'x'.repeat(64),
  });
  assert.equal(client.hasSession(), true);
  assert.equal(storage.dump()['venti.refresh'], 'x'.repeat(64));

  // PRUEBA 10 + PRUEBA 2: múltiples llamadas concurrentes offline al botón logout.
  await Promise.all([client.logout(), client.logout(), client.logout()]);

  assert.equal(logoutAttempts, 1, 'Los clics rápidos deben compartir un único vuelo de logout');
  assert.equal(client.hasSession(), false);
  assert.equal(storage.dump()['venti.refresh'], undefined);
  assert.equal(sessionEvents.at(-1), null);
});

test('PRUEBA 3 (HttpClient + syncEngine): solicitudes pendientes tras logout nunca restauran sesión ni caché previa', async () => {
  const storage = memoryStorage();
  let resolveSlowGet;
  let refreshCalledAfterLogout = false;
  const sessionHistory = [];

  const client = new HttpClient('http://localhost:3000', storage, async (url, init) => {
    const target = String(url);
    if (target.endsWith('/auth/logout')) {
      return new Response(JSON.stringify({ success: true, data: { message: 'ok' } }), { status: 200 });
    }
    if (target.endsWith('/auth/refresh')) {
      refreshCalledAfterLogout = true;
      return new Response(JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'revoked' } }), { status: 401 });
    }
    if (target.endsWith('/purchases/me')) {
      return new Promise((resolve) => {
        resolveSlowGet = () =>
          resolve(new Response(JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Expired' } }), { status: 401 }));
      });
    }
    if (init?.headers?.Authorization) {
      return new Response(JSON.stringify({ success: true, data: [{ id: 'p-1' }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  });
  client.onSession = (s) => {
    setSessionScope(s?.user.id ?? null);
    sessionHistory.push(s);
  };

  await client.accept({
    user: { id: 'u1', email: 'ana@venti.app' },
    roles: ['COMPRADOR'],
    accessToken: 'acc-1',
    refreshToken: 'k'.repeat(64),
  });
  setCachedResource('/purchases/me?page=1', { success: true, data: [{ id: 'secret-order' }] });

  // Dispara petición autenticada lenta antes de cerrar sesión.
  const pendingReq = client.request('/purchases/me');
  await new Promise((r) => setTimeout(r, 10));

  await client.logout();
  resolveSlowGet();

  await assert.rejects(() => pendingReq, (e) => e?.code === 'SESSION_CHANGED');
  assert.equal(refreshCalledAfterLogout, false, 'No debe intentar refresh con credenciales limpiadas');
  assert.equal(client.hasSession(), false);
  assert.equal(sessionHistory.at(-1), null);
  assert.equal(getCachedResource('/purchases/me?page=1'), null);
});

test('PRUEBA 8 (Plataformas): almacenamiento web y nativo soportan entornos restringidos y diferencias de plataforma sin errores', async () => {
  // Web SSR / window indefinido:
  assert.equal(await webStorage.get('venti.refresh'), null);
  await webStorage.remove('venti.refresh');

  // Web localStorage simulado lanzando SecurityError al remover:
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: () => 'tok',
      setItem: () => {},
      removeItem: () => {
        throw new Error('QuotaExceeded / SecurityError');
      },
    },
  };
  try {
    assert.equal(await webStorage.get('venti.refresh'), 'tok');
    await assert.doesNotReject(() => webStorage.remove('venti.refresh'));
  } finally {
    globalThis.window = prevWindow;
  }

  // Simulación de SecureStore nativo que falla en deleteItemAsync: clear() igual limpia sesión en memoria.
  const failingNativeStorage = {
    get: async () => 'native-tok',
    set: async () => {},
    remove: async () => {
      throw new Error('Android Keystore error');
    },
  };
  const nativeClient = new HttpClient('http://localhost:3000', failingNativeStorage, async () =>
    new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }),
  );
  await nativeClient.accept({
    user: { id: 'u-android' },
    roles: ['COMPRADOR'],
    accessToken: 'a1',
    refreshToken: 'native-tok',
  });
  await assert.doesNotReject(() => nativeClient.logout());
  assert.equal(nativeClient.hasSession(), false);

  // Verifica que storage.ts nativo protege deleteItemAsync ante fallos de keystore.
  const nativeStorageSrc = fs.readFileSync(path.join(FRONTEND_ROOT, 'src', 'services', 'storage.ts'), 'utf8');
  assert.match(nativeStorageSrc, /SecureStore\.deleteItemAsync/);
  assert.match(nativeStorageSrc, /catch/);
});

test('PRUEBA 5 (Contrato de Hooks y Navegación Android): Shell no viola reglas de hooks y limpia el stack con BackHandler/dismissAll', () => {
  const hookCallRe = /^use[A-Z0-9_]/;
  for (const rel of ['src/components/layout/Shell.tsx', 'src/components/layout/AuthLayout.tsx', 'src/components/layout/Root.tsx', 'app/_layout.tsx']) {
    const file = path.join(FRONTEND_ROOT, rel);
    const code = fs.readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    ts.forEachChild(sf, function walk(node) {
      if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && node.body && ts.isBlock(node.body)) {
        let earlyRet = null;
        for (const stmt of node.body.statements) {
          if (earlyRet === null && ts.isIfStatement(stmt)) {
            let hasRet = false;
            const check = (n) => {
              if (ts.isReturnStatement(n)) hasRet = true;
              else if (!ts.isFunctionLike(n)) ts.forEachChild(n, check);
            };
            check(stmt);
            if (hasRet) earlyRet = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
          }
          const scan = (n) => {
            ts.forEachChild(n, (c) => {
              if (ts.isFunctionLike(c)) return;
              if (ts.isCallExpression(c)) {
                const name = ts.isIdentifier(c.expression) ? c.expression.text : '';
                if (hookCallRe.test(name) && earlyRet !== null) {
                  assert.fail(`${rel}: hook ${name}() encontrado tras retorno condicional en línea ${earlyRet}`);
                }
              }
              scan(c);
            });
          };
          scan(stmt);
        }
      }
      ts.forEachChild(node, walk);
    });
  }

  const shellSrc = fs.readFileSync(path.join(FRONTEND_ROOT, 'src', 'components', 'layout', 'Shell.tsx'), 'utf8');
  assert.match(shellSrc, /router\.dismissAll\(\)/);
  assert.match(shellSrc, /router\.replace\("\/login"\)/);
  const authLayoutSrc = fs.readFileSync(path.join(FRONTEND_ROOT, 'src', 'components', 'layout', 'AuthLayout.tsx'), 'utf8');
  assert.match(authLayoutSrc, /BackHandler\.addEventListener\("hardwareBackPress"/);
  assert.match(authLayoutSrc, /BackHandler\.exitApp\(\)/);
});

// =========================================================================
// PRUEBAS E2E EN NAVEGADOR REAL (PRUEBAS 1, 2, 4, 5, 6, 7, 9, 10)
// =========================================================================

test('PRUEBAS E2E 1, 2, 4, 5, 6, 7, 9 y 10: flujo completo de logout, historial, rutas protegidas, cambio de usuario y recuperación', async (t) => {
  assert.ok(fs.existsSync(DIST_DIR), 'Se requiere frontend/dist compilado para verificar el bundle real de Expo Router');
  const executablePath = findSystemBrowser();
  if (!executablePath) {
    t.skip('No hay Chromium/Edge instalado en el entorno para E2E');
    return;
  }

  const { server, baseUrl } = await startStaticDistServer();
  const browser = await chromium.launch({ headless: true, executablePath });

  try {
    // PRUEBA 1 + PRUEBA 5 (historial Web) + PRUEBA 4 (navegación protegida) + PRUEBA 7 (persistencia tras cierre)
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const errors = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(e.message));

      const mock = createApiRouterMock(baseUrl);
      await page.route('**/*', mock.handler);

      await loginAndOpenProfile(page, baseUrl, 'comprador@venti.app');
      assert.ok(await page.evaluate(() => Boolean(window.localStorage.getItem('venti.refresh'))));

      await page.getByText('Cerrar sesión', { exact: false }).first().click();
      await page.waitForURL((u) => u.pathname === '/login', { timeout: 10_000 });
      await page.getByRole('button', { name: 'Ingresar' }).waitFor({ timeout: 5_000 });

      const bodyAfterLogout = await page.locator('body').innerText();
      assert.equal(bodyAfterLogout.includes('No pudimos mostrar esta pantalla'), false);
      assert.equal(errors.length, 0, `No debe haber errores de React/consola al cerrar sesión: ${errors.join(' | ')}`);
      assert.equal(mock.state.logoutCalls, 1);
      assert.equal(await page.evaluate(() => window.localStorage.getItem('venti.refresh')), null);

      // PRUEBA 5 (Web Back): intentar retroceder en el historial nunca debe reingresar a pantalla privada.
      await page.goBack().catch(() => {});
      await page.waitForTimeout(500);
      assert.equal(new URL(page.url()).pathname, '/login');
      assert.equal((await page.locator('body').innerText()).includes('Configuración sensible'), false);

      // PRUEBA 4: intentar acceder directamente a rutas privadas sin sesión redirige a /login.
      for (const privRoute of ['/profile', '/tickets', '/admin', '/organizer']) {
        await page.goto(`${baseUrl}${privRoute}`, { waitUntil: 'domcontentloaded' });
        await page.waitForURL((u) => u.pathname === '/login', { timeout: 8_000 });
        const txt = await page.locator('body').innerText();
        assert.equal(txt.includes('Configuración sensible'), false);
        assert.equal(txt.includes('Panel Admin'), false);
      }

      // PRUEBA 7: cerrar completamente la pestaña y abrir una nueva no debe restaurar sesión.
      await page.close();
      const refreshBeforeReopen = mock.state.refreshCalls;
      const reopened = await context.newPage();
      await reopened.route('**/*', mock.handler);
      await reopened.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
      await reopened.waitForURL((u) => u.pathname === '/login', { timeout: 8_000 });
      assert.equal(mock.state.refreshCalls, refreshBeforeReopen, 'No debe intentar restaurar sesión al reabrir');
      assert.equal(await reopened.evaluate(() => window.localStorage.getItem('venti.refresh')), null);

      await context.close();
    }

    // PRUEBA 2 (Logout sin conexión en UI) + PRUEBA 10 (clics rápidos en UI)
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const errors = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(e.message));

      const mock = createApiRouterMock(baseUrl, { offlineLogout: true });
      await page.route('**/*', mock.handler);

      await loginAndOpenProfile(page, baseUrl);
      const logoutBtn = page.getByText('Cerrar sesión', { exact: false }).first();
      // Simula doble toque rápido antes de desmontar la pantalla.
      await logoutBtn.click();
      await logoutBtn.click({ force: true }).catch(() => {});

      await page.waitForURL((u) => u.pathname === '/login', { timeout: 10_000 });
      await page.getByRole('button', { name: 'Ingresar' }).waitFor({ timeout: 5_000 });
      assert.equal((await page.locator('body').innerText()).includes('No pudimos mostrar esta pantalla'), false);
      assert.equal(await page.evaluate(() => window.localStorage.getItem('venti.refresh')), null);
      assert.equal(mock.state.logoutCalls, 1, 'Doble toque no debe duplicar llamadas a /auth/logout');
      await context.close();
    }

    // PRUEBA 9 (Cambio de usuario: A -> logout -> B sin fugas de datos ni roles previos)
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const mock = createApiRouterMock(baseUrl);
      await page.route('**/*', mock.handler);

      await loginAndOpenProfile(page, baseUrl, 'comprador@venti.app');
      assert.ok((await page.locator('body').innerText()).includes('comprador@venti.app'));

      await page.getByText('Cerrar sesión', { exact: false }).first().click();
      await page.waitForURL((u) => u.pathname === '/login', { timeout: 10_000 });

      await loginAndOpenProfile(page, baseUrl, 'admin@venti.app');
      const adminProfileText = await page.locator('body').innerText();
      assert.ok(adminProfileText.includes('admin@venti.app'));
      assert.equal(adminProfileText.includes('comprador@venti.app'), false, 'No debe quedar correo del usuario anterior');
      assert.ok(adminProfileText.includes('Panel Admin'), 'Debe cargar roles y accesos del nuevo usuario');
      await context.close();
    }

    // PRUEBA 6 (Reintento real de Try + ErrorBoundary tanto con sesión válida como tras perder sesión)
    {
      const bundled = await esbuild.build({
        stdin: {
          contents: `
            import React, { useState } from 'react';
            import { createRoot } from 'react-dom/client';
            import { Try } from ${JSON.stringify(path.join(FRONTEND_ROOT, 'node_modules/expo-router/build/views/Try.js'))};
            import { ErrorBoundary } from ${JSON.stringify(path.join(FRONTEND_ROOT, 'app/_layout.tsx'))};
            import { api } from ${JSON.stringify(path.join(FRONTEND_ROOT, 'src/services/api.ts'))};

            window.__ventiControl = {
              shouldCrash: true,
              setSession: async (active) => {
                if (active) {
                  await api.accept({ user: { id: 'u1' }, roles: ['COMPRADOR'], accessToken: 't', refreshToken: 'r'.repeat(64) });
                } else {
                  await api.clear();
                }
              },
              navigatedTo: null,
            };

            function FlakyScreen() {
              if (window.__ventiControl.shouldCrash) {
                throw new Error('Error transitorio de renderizado');
              }
              return React.createElement('div', { 'data-testid': 'recovered-screen' }, 'Pantalla recuperada');
            }

            createRoot(document.getElementById('root')).render(
              React.createElement(Try, { catch: ErrorBoundary }, React.createElement(FlakyScreen))
            );
          `,
          resolveDir: FRONTEND_ROOT,
          loader: 'jsx',
        },
        bundle: true,
        write: false,
        format: 'iife',
        platform: 'browser',
        resolveExtensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.js', '.json'],
        banner: { js: 'var process = { env: { NODE_ENV: "production" } };' },
        define: { __DEV__: 'false', 'process.env.NODE_ENV': '"production"' },
        plugins: [
          {
            name: 'expo-stubs',
            setup(build) {
              build.onResolve({ filter: /^react-native$/ }, () => ({ path: 'react-native-web', namespace: 'rnw' }));
              build.onLoad({ filter: /.*/, namespace: 'rnw' }, () => ({
                contents: `export * from ${JSON.stringify(path.join(FRONTEND_ROOT, 'node_modules/react-native-web/dist/index.js'))};`,
                resolveDir: FRONTEND_ROOT,
              }));
              build.onResolve({ filter: /^react-native-safe-area-context$/ }, () => ({ path: 'safe-area-stub', namespace: 'sac' }));
              build.onLoad({ filter: /.*/, namespace: 'sac' }, () => ({
                contents: `
                  import React from 'react';
                  export function SafeAreaProvider({ children }) { return React.createElement(React.Fragment, null, children); }
                  export function useSafeAreaInsets() { return { top: 0, bottom: 0, left: 0, right: 0 }; }
                `,
                resolveDir: FRONTEND_ROOT,
              }));
              build.onResolve({ filter: /^expo-constants$/ }, () => ({ path: 'expo-constants-stub', namespace: 'ec' }));
              build.onLoad({ filter: /.*/, namespace: 'ec' }, () => ({
                contents: `export default { expoConfig: { extra: {} } };`,
              }));
              build.onResolve({ filter: /^expo-router$/ }, () => ({ path: 'expo-router-stub', namespace: 'er' }));
              build.onLoad({ filter: /.*/, namespace: 'er' }, () => ({
                contents: `
                  export function Slot() { return null; }
                  export const router = {
                    canDismiss: () => true,
                    dismissAll: () => {},
                    replace: (to) => { window.__ventiControl.navigatedTo = to; },
                  };
                `,
              }));
              build.onResolve({ filter: /^expo-status-bar$/ }, () => ({ path: 'sb-stub', namespace: 'sb' }));
              build.onLoad({ filter: /.*/, namespace: 'sb' }, () => ({ contents: `export function StatusBar() { return null; }` }));
              build.onResolve({ filter: /^\.\.?\/.*Splash$/ }, () => ({ path: 'splash-stub', namespace: 'sp' }));
              build.onLoad({ filter: /.*/, namespace: 'sp' }, () => ({ contents: `export function hideAsync() {}` }));
            },
          },
        ],
      });

      const page = await browser.newPage();
      const ebErrors = [];
      page.on('pageerror', (e) => ebErrors.push(e.message));
      await page.route(`${baseUrl}/__eb_test`, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><body><div id="root"></div></body></html>',
        }),
      );
      await page.goto(`${baseUrl}/__eb_test`);
      await page.addScriptTag({ content: bundled.outputFiles[0].text });
      assert.deepEqual(ebErrors, []);

      // 1) Con sesión activa y fallo transitorio -> Reintentar recupera el componente en su lugar.
      await page.evaluate(() => window.__ventiControl.setSession(true));
      await page.getByText('No pudimos mostrar esta pantalla').waitFor({ timeout: 5_000 });
      await page.evaluate(() => {
        window.__ventiControl.shouldCrash = false;
      });
      await page.getByText('Reintentar').click();
      await page.locator('[data-testid="recovered-screen"]').waitFor({ timeout: 5_000 });
      assert.equal(await page.evaluate(() => window.__ventiControl.navigatedTo), null);

      // 2) Si perdió sesión en una ruta privada -> Reintentar conduce directamente a /login.
      await page.evaluate(async () => {
        await window.__ventiControl.setSession(false);
        window.__ventiControl.shouldCrash = true;
      });
      await page.goto(`${baseUrl}/__eb_test`);
      await page.addScriptTag({ content: bundled.outputFiles[0].text });
      await page.getByText('No pudimos mostrar esta pantalla').waitFor({ timeout: 5_000 });
      await page.evaluate(() => {
        window.__ventiControl.shouldCrash = false;
      });
      await page.getByText('Reintentar').click();
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => window.__ventiControl.navigatedTo), '/login');

      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
});

test('PRUEBA 10, 11 y 12 (EAS preview, resolución de EXPO_PUBLIC_API_URL, login preview y artefactos web)', async () => {
  const easConfig = JSON.parse(fs.readFileSync(path.join(FRONTEND_ROOT, 'eas.json'), 'utf8'));
  const appConfig = JSON.parse(fs.readFileSync(path.join(FRONTEND_ROOT, 'app.json'), 'utf8'));

  assert.equal(easConfig.build.preview.channel, 'preview');
  assert.equal(easConfig.build.preview.environment, 'preview');
  assert.equal(easConfig.build.preview.env.EXPO_PUBLIC_API_URL, 'https://proyecto-final-estanga.vercel.app');
  assert.equal(appConfig.expo.version, '1.0.0');
  assert.equal(appConfig.expo.runtimeVersion.policy, 'appVersion');
  assert.equal(appConfig.expo.updates.enabled, true);
  assert.equal(appConfig.expo.updates.url, 'https://u.expo.dev/2f344811-5556-421e-aa91-60d4dfed8f7e');

  const expectedApi = easConfig.build.preview.env.EXPO_PUBLIC_API_URL;
  // Nativo Android APK: currentHost vacío debe conservar la URL del backend Vercel.
  assert.equal(normalizeApiBase(expectedApi, 'http://localhost:3000', ''), expectedApi);
  // Web alojada en Vercel frontend: distinto origen debe conservar la URL del backend Vercel.
  assert.equal(normalizeApiBase(expectedApi, 'http://localhost:3000', 'proyectofinalestanga-frontend.vercel.app'), expectedApi);
  // Ausencia de variable en EAS Update (causa del incidente OTA) cae a localhost:3000.
  assert.equal(normalizeApiBase(undefined, 'http://localhost:3000', ''), 'http://localhost:3000');

  // Login usando la URL resuelta del perfil preview.
  let requestedUrl = '';
  const previewClient = new HttpClient(
    normalizeApiBase(expectedApi, 'http://localhost:3000', ''),
    memoryStorage(),
    async (url) => {
      requestedUrl = String(url);
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            user: { id: 'u-prev', email: 'preview@venti.app' },
            roles: ['COMPRADOR'],
            accessToken: 'acc-prev',
            refreshToken: 'p'.repeat(64),
          },
        }),
        { status: 200 },
      );
    },
  );
  const res = await previewClient.request('/auth/login', {
    method: 'POST',
    body: { email: 'preview@venti.app', password: 'Password123!' },
    auth: false,
  });
  await previewClient.accept(res.data);
  assert.equal(requestedUrl, 'https://proyecto-final-estanga.vercel.app/auth/login');
  assert.equal(previewClient.hasSession(), true);

  // Verificación de exportación web (frontend/dist).
  assert.ok(fs.existsSync(path.join(DIST_DIR, 'index.html')), 'dist/index.html debe existir');
  assert.ok(fs.existsSync(path.join(DIST_DIR, 'metadata.json')), 'dist/metadata.json debe existir');
  const webJsDir = path.join(DIST_DIR, '_expo', 'static', 'js', 'web');
  assert.ok(fs.existsSync(webJsDir) && fs.readdirSync(webJsDir).some((f) => f.startsWith('entry-') && f.endsWith('.js')));
});
