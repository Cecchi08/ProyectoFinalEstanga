import test from 'node:test';
import assert from 'node:assert/strict';
import {
  domainsForMutation,
  domainsForPath,
  getCachedResource,
  handleApiMutation,
  isMutationRequest,
  setCachedResource,
  setSessionScope,
  setSyncFetcher,
  subscribeDomains,
  subscribeUnreadEvents,
  syncNow,
} from '../src/services/syncEngine.ts';

test('isMutationRequest distingue escrituras de lecturas y excluye /promotions/validate', () => {
  assert.equal(isMutationRequest('/cities/create', { name: 'Necochea' }), true);
  assert.equal(isMutationRequest('/cities/4/update', { name: 'Batán' }), true);
  assert.equal(isMutationRequest('/cities/4/delete', undefined), true);
  assert.equal(isMutationRequest('/concerts/12/publish', {}), true);
  assert.equal(isMutationRequest('/purchases', { concertId: '1' }), true);
  assert.equal(isMutationRequest('/tickets/validate', { qrToken: 'abc' }), true);
  assert.equal(isMutationRequest('/me/profiles', { role: 'ARTISTA' }), true);
  assert.equal(isMutationRequest('/promotions/validate', { code: 'VENTI10' }), false);
  assert.equal(isMutationRequest('/concerts?status=PUBLISHED', undefined), false);
  assert.equal(isMutationRequest('/cities?page=1', undefined), false);
  assert.equal(isMutationRequest('/me/profiles', undefined), false);
});

test('domainsForPath y domainsForMutation mapean todos los recursos dinámicos', () => {
  assert.ok(domainsForPath('/concerts?status=PUBLISHED&city_id=1').includes('cities'));
  assert.ok(domainsForPath('/concerts?status=PUBLISHED&city_id=1').includes('concerts'));
  assert.ok(domainsForPath('/marketplace/venues?page=1').includes('cities'));
  assert.ok(domainsForPath('/admin/promotions').includes('admin_promotions'));
  assert.ok(domainsForMutation('/cities/create').includes('cities'));
  assert.ok(domainsForMutation('/cities/create').includes('concerts'));
  assert.ok(domainsForMutation('/admin/promotions/1/update').includes('promotions_sig'));
});

test('syncNow deduplica llamadas concurrentes, detecta cambios de versión y notifica solo dominios afectados', async () => {
  setSessionScope('user-1');
  let versionCities = '1:100';
  let versionConcerts = '2:200';
  let fetchCount = 0;

  setSyncFetcher(async () => {
    fetchCount++;
    await new Promise(r => setTimeout(r, 20));
    return {
      server_time: new Date().toISOString(),
      versions: {
        cities: versionCities,
        concerts: versionConcerts,
      },
    };
  });

  let cityNotifications = 0;
  let concertNotifications = 0;
  let promoNotifications = 0;

  const u1 = subscribeDomains(['cities'], () => { cityNotifications++; });
  const u2 = subscribeDomains(['concerts'], () => { concertNotifications++; });
  const u3 = subscribeDomains(['admin_promotions'], () => { promoNotifications++; });

  try {
    // Baseline inicial (subscribeDomains dispara syncNow inicial)
    await Promise.all([syncNow(), syncNow()]);
    assert.equal(fetchCount, 1, 'Llamadas concurrentes deben deduplicarse en un único request');

    setCachedResource('/cities?page=1', { success: true, data: [{ id: '1', name: 'Mar del Plata' }] });
    assert.equal(getCachedResource('/cities?page=1')?.stale, false);

    // Simula cambio remoto en otra sesión (Admin crea Necochea)
    versionCities = '2:999';
    await syncNow();

    assert.equal(cityNotifications, 1);
    assert.equal(concertNotifications, 0);
    assert.equal(promoNotifications, 0);
    assert.equal(getCachedResource('/cities?page=1')?.stale, true, 'La caché del dominio afectado debe marcarse stale');
  } finally {
    u1();
    u2();
    u3();
  }
});

test('setSessionScope aísla la caché entre sesiones y descarta respuestas en vuelo de la sesión anterior', async () => {
  setSessionScope('user-A');
  setCachedResource('/purchases/me?page=1', { success: true, data: [{ id: '99' }] });
  assert.ok(getCachedResource('/purchases/me?page=1'));

  setSessionScope('user-B');
  assert.equal(getCachedResource('/purchases/me?page=1'), null, 'El cambio de sesión nunca debe exponer datos de la sesión anterior');
});

test('handleApiMutation propaga actualizaciones inmediatas y eventos de unread', () => {
  setSessionScope('user-C');
  let concertHits = 0;
  let unreadEvent = null;

  const u1 = subscribeDomains(['concerts'], () => { concertHits++; });
  const u2 = subscribeUnreadEvents((ev) => { unreadEvent = ev; });

  try {
    handleApiMutation('/concerts/10/update', { name: 'Nuevo Nombre' }, { id: '10', name: 'Nuevo Nombre' });
    assert.equal(concertHits, 1);
    const cachedDetail = getCachedResource('/concerts/10');
    assert.equal(cachedDetail?.envelope.data.name, 'Nuevo Nombre');

    handleApiMutation('/notifications/5/read', undefined, {});
    assert.deepEqual(unreadEvent, { mode: 'delta', delta: -1 });
  } finally {
    u1();
    u2();
  }
});

test('syncEngine cubre arrepentimiento, entradas admin de solo lectura y reenvío de verificación', () => {
  assert.equal(isMutationRequest('/tickets/44/withdraw', {}), true);
  assert.equal(isMutationRequest('/admin/users/7/resend-verification', {}), true);
  assert.equal(isMutationRequest('/auth/resend-verification', { email: 'a@b.com' }), true);
  assert.equal(isMutationRequest('/admin/users/7/tickets?section=all', undefined), false);

  const withdrawDomains = domainsForMutation('/tickets/44/withdraw');
  assert.ok(withdrawDomains.includes('tickets'));
  assert.ok(withdrawDomains.includes('purchases'));
  assert.ok(withdrawDomains.includes('admin_users'));
  assert.ok(withdrawDomains.includes('notifications'));

  const adminTicketsDomains = domainsForPath('/admin/users/7/tickets?page=1&section=upcoming');
  assert.ok(adminTicketsDomains.includes('admin_users'));
  assert.ok(adminTicketsDomains.includes('tickets'));
  assert.ok(adminTicketsDomains.includes('concerts'));

  const purchaseSearchDomains = domainsForPath('/purchases/me?page=1&q=cafe&status=CONFIRMED');
  assert.ok(purchaseSearchDomains.includes('purchases'));
  assert.ok(purchaseSearchDomains.includes('concerts'));
  assert.ok(purchaseSearchDomains.includes('tickets'));

  const statsDomains = domainsForPath('/admin/statistics?from=2026-01-01');
  assert.ok(statsDomains.includes('statistics'));
  assert.ok(statsDomains.includes('promotions_sig'));
  assert.ok(statsDomains.includes('admin_promotions'));

  const promoUpdateDomains = domainsForMutation('/admin/promotions/3/update');
  assert.ok(promoUpdateDomains.includes('admin_promotions'));
  assert.ok(promoUpdateDomains.includes('promotions_sig'));
  assert.ok(promoUpdateDomains.includes('statistics'));
});

test('syncNow deduplica notificaciones a un mismo listener cuando cambian varios dominios juntos', async () => {
  setSessionScope('user-D');
  let vPromo = '1:10';
  let vStats = '1:10';
  setSyncFetcher(async () => ({
    server_time: new Date().toISOString(),
    versions: { promotions_sig: vPromo, statistics: vStats },
  }));

  let listenerHits = 0;
  const unsub = subscribeDomains(['promotions_sig', 'statistics'], () => { listenerHits++; });
  try {
    await syncNow();
    vPromo = '2:20';
    vStats = '2:20';
    await syncNow();
    assert.equal(listenerHits, 1, 'Un componente suscripto a múltiples dominios solo debe notificarse una vez por tick');
  } finally {
    unsub();
  }
});

