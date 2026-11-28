import test from 'node:test';
import assert from 'node:assert/strict';
import { MarketplaceService } from '../src/services/marketplace.service.ts';
import { CommerceService } from '../src/services/commerce.service.ts';
import { StatisticsRepository } from '../src/repositories/statistics.repository.ts';

/**
 * Simulador transaccional en memoria para validar la lógica de reservas, concurrencia de holds,
 * stock comprometido ante retiros parciales y cálculo neto de estadísticas sin conectar a Aiven.
 */
test('Reservas: creación, solapamiento, concurrencia, bloqueo, confirmación, cancelación, expiración y rollback con historial', async () => {
  const state = {
    venues: new Map([['10', { id: '10', establishment_id: '5', organization_id: '2', name: 'Sala 1', currency: 'ARS', hold_minutes: 15, min_booking_minutes: 60, price_per_hour: '1000.00', status: 'PUBLISHED' }]]),
    reservations: new Map(),
    occupancies: [],
    blocks: [],
    payments: [],
    history: [],
    nextId: 100,
    transactionRolledBack: false,
  };

  let inTx = false;
  let snapshot = null;

  const makeDb = () => ({
    read: async (fn) => fn({ connection: makeConn() }),
    transaction: async (fn) => {
      inTx = true;
      snapshot = structuredClone({
        reservations: Array.from(state.reservations.entries()),
        occupancies: state.occupancies,
        blocks: state.blocks,
        payments: state.payments,
        history: state.history,
        nextId: state.nextId,
      });
      try {
        const res = await fn({ connection: makeConn() });
        inTx = false;
        return res;
      } catch (err) {
        inTx = false;
        state.transactionRolledBack = true;
        state.reservations = new Map(snapshot.reservations);
        state.occupancies = snapshot.occupancies;
        state.blocks = snapshot.blocks;
        state.payments = snapshot.payments;
        state.history = snapshot.history;
        state.nextId = snapshot.nextId;
        throw err;
      }
    },
  });

  const overlaps = (aStart, aEnd, bStart, bEnd) => new Date(aStart) < new Date(bEnd) && new Date(aEnd) > new Date(bStart);

  const makeConn = () => ({
    execute: async (sql, params = []) => {
      const s = sql.trim().replace(/\s+/g, ' ');
      if (s.includes('SELECT v.id') && s.includes('FROM venues v') && s.includes("v.status = 'PUBLISHED'")) {
        return [[{ id: '10' }]];
      }
      if (s.includes('FROM venues v JOIN venue_types')) {
        const v = state.venues.get(String(params[0]));
        return [v ? [{ ...v, establishment_name: 'Est 5', address_line: 'Av 1', city_id: '1', city_name: 'MdP', capacity_standing: 300 }] : []];
      }
      if (s.startsWith('SELECT establishment_id, currency, hold_minutes FROM venues')) {
        const v = state.venues.get(String(params[0]));
        return [v ? [{ establishment_id: v.establishment_id, currency: v.currency, hold_minutes: v.hold_minutes }] : []];
      }
      if (s.startsWith('SELECT id FROM establishments WHERE id = ? FOR UPDATE')) {
        return [[{ id: String(params[0]) }]];
      }
      if (s.startsWith('SELECT establishment_id FROM reservations WHERE id = ?')) {
        const r = state.reservations.get(String(params[0]));
        return [r ? [{ establishment_id: r.establishment_id }] : []];
      }
      if (s.startsWith('SELECT id FROM reservations WHERE establishment_id = ? AND status_code = \'HOLD\'')) {
        const estId = String(params[0]);
        const expired = Array.from(state.reservations.values()).filter(
          r => r.establishment_id === estId && r.status_code === 'HOLD' && r.hold_expires_at.getTime() <= Date.now(),
        );
        return [expired.map(r => ({ id: r.id }))];
      }
      if (s.includes('FROM reservation_occupancies o') && s.includes('COUNT(*) AS total')) {
        const [estId, endsAt, startsAt, , excludeId, isExcl, venueId] = params;
        const hits = state.occupancies.filter(o => {
          const r = state.reservations.get(o.reservation_id);
          if (!r || !['HOLD', 'CONFIRMED', 'COMPLETED'].includes(r.status_code)) return false;
          if (r.status_code === 'HOLD' && r.hold_expires_at.getTime() <= Date.now()) return false;
          if (excludeId && o.reservation_id === String(excludeId)) return false;
          if (o.establishment_id !== String(estId)) return false;
          if (!overlaps(o.starts_at, o.ends_at, startsAt, endsAt)) return false;
          return Number(isExcl) === 1 || o.occupancy_mode_code === 'ESTABLISHMENT' || o.venue_id === String(venueId);
        });
        return [[{ total: hits.length }]];
      }
      if (s.includes('FROM venue_blocks b') && s.includes('COUNT(*) AS total')) {
        const [estId, endsAt, startsAt, isExcl, venueId] = params;
        const hits = state.blocks.filter(b =>
          b.establishment_id === String(estId) &&
          overlaps(b.starts_at, b.ends_at, startsAt, endsAt) &&
          (Number(isExcl) === 1 || b.venue_id === null || b.venue_id === String(venueId)),
        );
        return [[{ total: hits.length }]];
      }
      if (s.startsWith('SELECT UPPER(HEX(RANDOM_BYTES')) {
        return [[{ code: `HEX${++state.nextId}` }]];
      }
      if (s.startsWith('INSERT INTO reservations')) {
        const id = String(++state.nextId);
        const [public_code, venue_id, establishment_id, user_id, quote_id, occupancy_mode_code, event_name, expected_attendance, setup_start_at, event_start_at, event_end_at, teardown_end_at, holdMinutes, total_amount, currency] = params;
        const row = {
          id, public_code, venue_id: String(venue_id), establishment_id: String(establishment_id), user_id: String(user_id),
          quote_id, status_code: 'HOLD', occupancy_mode_code, event_name, expected_attendance,
          setup_start_at: new Date(setup_start_at), event_start_at: new Date(event_start_at),
          event_end_at: new Date(event_end_at), teardown_end_at: new Date(teardown_end_at),
          hold_expires_at: new Date(Date.now() + Number(holdMinutes) * 60_000),
          total_amount, currency, confirmed_at: null, cancelled_at: null, expired_at: null, notes: null,
        };
        state.reservations.set(id, row);
        state.lastId = id;
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id')) {
        return [[{ id: state.lastId }]];
      }
      if (s.startsWith('INSERT INTO reservation_occupancies')) {
        const phaseMatch = s.match(/'(SETUP|EVENT|TEARDOWN)'/);
        const phase = phaseMatch ? phaseMatch[1] : 'EVENT';
        const [reservation_id, venue_id, establishment_id, occupancy_mode_code, starts_at, ends_at] = params;
        state.occupancies.push({ reservation_id: String(reservation_id), venue_id: String(venue_id), establishment_id: String(establishment_id), occupancy_mode_code, phase, starts_at: new Date(starts_at), ends_at: new Date(ends_at) });
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('INSERT INTO reservation_status_history')) {
        const [reservation_id, from_status, to_status, changed_by_user_id] = params;
        state.history.push({ reservation_id: String(reservation_id), from_status, to_status, changed_by_user_id, changed_at: new Date() });
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('INSERT INTO venue_blocks')) {
        const id = String(++state.nextId);
        const colMatch = s.match(/INSERT INTO venue_blocks \(([^)]+)\)/);
        const cols = colMatch ? colMatch[1].split(',').map(c => c.trim()) : [];
        const row = { id, venue_id: null };
        cols.forEach((c, idx) => { row[c] = params[idx]; });
        state.blocks.push({
          id,
          reason: row.reason,
          description: row.description ?? null,
          starts_at: new Date(row.starts_at),
          ends_at: new Date(row.ends_at),
          establishment_id: String(row.establishment_id),
          created_by_user_id: row.created_by_user_id,
          venue_id: row.venue_id != null ? String(row.venue_id) : null,
        });
        state.lastId = id;
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('INSERT INTO notifications')) return [{ affectedRows: 1 }];
      if (s.startsWith('INSERT INTO payments')) {
        const id = String(++state.nextId);
        const [reservation_id, payer_user_id, amount, currency, status, simulated_reference] = params;
        state.payments.push({ id, reservation_id: String(reservation_id), payer_user_id, amount, currency, status, provider: 'SIMULATED', is_simulated: 1, simulated_reference, processed_at: new Date(), created_at: new Date() });
        state.lastId = id;
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('SELECT status_code, total_amount')) {
        const r = state.reservations.get(String(params[0]));
        return [r ? [{ ...r, expired_now: r.hold_expires_at && r.hold_expires_at.getTime() <= Date.now() ? 1 : 0 }] : []];
      }
      if (s.startsWith('SELECT COUNT(*) AS total FROM payments')) {
        return [[{ total: state.payments.filter(p => p.reservation_id === String(params[0]) && p.status === 'APPROVED').length }]];
      }
      if (s.startsWith('SELECT r.id, r.user_id, r.venue_id')) {
        const r = state.reservations.get(String(params[0]));
        if (!r) return [[]];
        const status = r.status_code === 'HOLD' && r.hold_expires_at.getTime() <= Date.now() ? 'EXPIRED' : r.status_code;
        return [[{ ...r, status }]];
      }
      if (s.includes('FROM reservations r JOIN venues v')) {
        const r = state.reservations.get(String(params[0]));
        if (!r) return [[]];
        const status = r.status_code === 'HOLD' && r.hold_expires_at.getTime() <= Date.now() ? 'EXPIRED' : r.status_code;
        const paid = state.payments.some(p => p.reservation_id === r.id && p.status === 'APPROVED') ? 1 : 0;
        return [[{ ...r, venue_name: 'Sala 1', establishment_name: 'Est 5', organization_id: '2', occupancy_mode: r.occupancy_mode_code, status, requires_venue_acceptance: r.quote_id === null ? 1 : 0, paid, awaiting_venue: status === 'HOLD' && r.quote_id === null && paid ? 1 : 0 }]];
      }
      if (s.startsWith('SELECT member_role FROM organization_members')) {
        return [String(params[1]) === '2' ? [{ member_role: 'OWNER' }] : []];
      }
      if (s.startsWith('SELECT phase, starts_at, ends_at FROM reservation_occupancies')) {
        return [state.occupancies.filter(o => o.reservation_id === String(params[0]))];
      }
      if (s.startsWith('SELECT from_status, to_status, changed_by_user_id, changed_at FROM reservation_status_history')) {
        return [state.history.filter(h => h.reservation_id === String(params[0]))];
      }
      if (s.startsWith('SELECT id, amount, currency, status, provider')) {
        return [state.payments.filter(p => p.reservation_id === String(params[0]))];
      }
      if (s.startsWith('SELECT id, reservation_id, amount')) {
        return [state.payments.filter(p => p.id === String(params[0]))];
      }
      if (s.startsWith('UPDATE reservations SET status_code = \'CONFIRMED\'')) {
        const r = state.reservations.get(String(params[0]));
        if (r && r.status_code === 'HOLD') {
          r.status_code = 'CONFIRMED';
          r.confirmed_at = new Date();
          return [{ affectedRows: 1 }];
        }
        return [{ affectedRows: 0 }];
      }
      if (s.startsWith('UPDATE reservations SET status_code = \'CANCELLED\'')) {
        const [actorId, reason, id] = params;
        const r = state.reservations.get(String(id));
        if (r) {
          r.status_code = 'CANCELLED';
          r.cancelled_at = new Date();
          r.cancelled_by_user_id = actorId;
          r.cancellation_reason = reason;
          return [{ affectedRows: 1 }];
        }
        return [{ affectedRows: 0 }];
      }
      if (s.startsWith('UPDATE reservations SET status_code = \'EXPIRED\'')) {
        const r = state.reservations.get(String(params[0]));
        if (r) {
          r.status_code = 'EXPIRED';
          r.expired_at = new Date();
          return [{ affectedRows: 1 }];
        }
        return [{ affectedRows: 0 }];
      }
      if (s.startsWith('UPDATE reservations SET hold_expires_at')) {
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('UPDATE payments SET status = \'REFUNDED\'')) {
        let count = 0;
        for (const p of state.payments) {
          if (p.reservation_id === String(params[0]) && p.status === 'APPROVED') {
            p.status = 'REFUNDED';
            count++;
          }
        }
        return [{ affectedRows: count }];
      }
      if (s.startsWith('SELECT * FROM establishments WHERE id = ?')) {
        return [[{ id: '5', organization_id: '2', name: 'Est 5' }]];
      }
      if (s.startsWith('SELECT * FROM venue_blocks WHERE id = ?')) {
        return [state.blocks.filter(b => b.id === String(params[0]))];
      }
      if (s.startsWith('SELECT id, title AS name, status FROM concerts')) return [[]];
      if (s.startsWith('INSERT INTO admin_audit_log')) return [{ affectedRows: 1 }];
      return [[]];
    },
  });

  const svc = new MarketplaceService(makeDb());
  const buyer = { id: '50', roles: ['ORGANIZADOR'], permissions: ['marketplace.reservations.create'] };
  const owner = { id: '2', roles: ['VENUE'], permissions: ['marketplace.establishments.manage', 'marketplace.reservations.manage'] };

  const start1 = new Date(Date.now() + 72 * 3600_000);
  const end1 = new Date(start1.getTime() + 2 * 3600_000);

  // 1. Creación de HOLD + historial inicial registrado sin triggers externos
  const hold1 = await svc.createReservation({
    venue_id: '10',
    occupancy_mode: 'VENUE',
    event_name: 'Noche Acústica',
    event_start_at: start1,
    event_end_at: end1,
  }, buyer);
  assert.equal(hold1.status, 'HOLD');
  assert.equal(hold1.history.length, 1);
  assert.equal(hold1.history[0].to_status, 'HOLD');

  // 2. Conflicto/Solapamiento y Rollback: segunda reserva superpuesta falla con 409 SLOT_CONFLICT y revierte todo
  await assert.rejects(
    () => svc.createReservation({
      venue_id: '10',
      occupancy_mode: 'VENUE',
      event_name: 'Otro Show Superpuesto',
      event_start_at: new Date(start1.getTime() + 1800_000),
      event_end_at: new Date(end1.getTime() + 1800_000),
    }, buyer),
    (err) => err?.code === 'SLOT_CONFLICT' && err?.status === 409,
  );
  assert.equal(state.transactionRolledBack, true);
  assert.equal(state.reservations.size, 1);

  // 3. Bloqueo sobre franja ya ocupada también rechaza SLOT_CONFLICT
  await assert.rejects(
    () => svc.createBlock('5', { venue_id: '10', reason: 'MAINTENANCE', starts_at: start1, ends_at: end1 }, owner),
    (err) => err?.code === 'SLOT_CONFLICT' && err?.status === 409,
  );

  // 4. Pago simulado aprobado + aceptación directa del proveedor -> actualiza confirmed_at e historial
  await svc.pay(hold1.id, 'APPROVED', buyer);
  const confirmed = await svc.acceptReservation(hold1.id, owner);
  assert.equal(confirmed.status, 'CONFIRMED');
  assert.ok(confirmed.confirmed_at);
  assert.equal(confirmed.history.map(h => h.to_status).join('->'), 'HOLD->CONFIRMED');

  // 5. Cancelación del cliente -> actualiza cancelled_at, reembolsa pago y registra historial
  const cancelled = await svc.cancelReservation(hold1.id, 'Cambio de fecha', buyer);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.ok(cancelled.cancelled_at);
  assert.equal(cancelled.payments[0].status, 'REFUNDED');
  assert.equal(cancelled.history.map(h => h.to_status).join('->'), 'HOLD->CONFIRMED->CANCELLED');

  // 6. Hold expirado: al intentar pagar persiste EXPIRED + expired_at + historial y rechaza con HOLD_EXPIRED
  const hold2 = await svc.createReservation({
    venue_id: '10',
    occupancy_mode: 'VENUE',
    event_name: 'Show Expirable',
    event_start_at: start1,
    event_end_at: end1,
  }, buyer);
  state.reservations.get(hold2.id).hold_expires_at = new Date(Date.now() - 5000);
  await assert.rejects(() => svc.pay(hold2.id, 'APPROVED', buyer), (err) => err?.code === 'HOLD_EXPIRED');
  const expiredRow = state.reservations.get(hold2.id);
  assert.equal(expiredRow.status_code, 'EXPIRED');
  assert.ok(expiredRow.expired_at);
  assert.equal(state.history.some(h => h.reservation_id === hold2.id && h.to_status === 'EXPIRED'), true);
  assert.equal(inTx, false);
});

test('Stock, retiros parciales, concurrencia y Estadísticas netas mantienen consistencia contable completa', async () => {
  // Verifica la SQL generada por CommerceRepository.committed() y StatisticsRepository.summary()
  // además de simular compra normal, compra con descuento, retiro parcial, nueva compra y concurrencia.
  const executedSql = [];
  const types = new Map([['1', { id: '1', concert_id: '10', price: '1000.00', stock_total: 2, quantity_sold: 0, sale_start: null, sale_end: null, max_per_purchase: 5 }]]);
  const orders = new Map();
  const orderItems = [];
  const tickets = [];
  const promotions = new Map([['VENTI20', { id: '5', code: 'VENTI20', description: '20% OFF', discount_type: 'PERCENTAGE', discount_value: '20.00', min_order_amount: '0.00', concert_id: '10', max_uses: 10, current_uses: 0, status: 'ACTIVE', valid_from: new Date(Date.now() - 3600_000), valid_until: new Date(Date.now() + 86400_000) }]]);
  let seq = 1;

  // Simula lock optimista/secuencial de ticket_types para probar dos compras concurrentes por últimas unidades
  let lockChain = Promise.resolve();
  const makeDb = () => ({
    read: async (fn) => fn({ connection: makeConn() }),
    transaction: async (fn) => {
      let release;
      const prev = lockChain;
      lockChain = new Promise(r => { release = r; });
      await prev;
      try { return await fn({ connection: makeConn() }); }
      finally { release(); }
    },
  });

  const makeConn = () => ({
    execute: async (sql, params = []) => {
      const s = sql.trim().replace(/\s+/g, ' ');
      executedSql.push(s);
      if (s.includes('FROM ticket_types WHERE id = ?')) {
        const row = types.get(String(params[0]));
        return [row ? [{ ...row }] : []];
      }
      if (s.startsWith('SELECT id, organizer_user_id AS organizer_id')) {
        return [[{ id: '10', organizer_id: '2', name: 'Festival', status: 'PUBLISHED', start_datetime: new Date(Date.now() + 20 * 86400_000), end_datetime: null }]];
      }
      if (s.startsWith('SELECT id, request_hash FROM orders')) {
        const hit = Array.from(orders.values()).find(o => o.user_id === String(params[0]) && o.idempotency_key === params[1]);
        return [hit ? [hit] : []];
      }
      if (s.startsWith('SELECT NOW() AS now')) return [[{ now: new Date() }]];
      if (s.includes('FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id JOIN orders o ON o.id = oi.order_id WHERE t.ticket_type_id = ?')) {
        // Implementa exactamente la nueva fórmula SQL de CommerceRepository.committed()
        const tId = String(params[0]);
        const confirmedActive = tickets.filter(t => t.ticket_type_id === tId && orders.get(t.order_id)?.status === 'CONFIRMED' && ['VALID', 'USED'].includes(t.status)).length;
        const pendingQty = orderItems.filter(oi => oi.ticket_type_id === tId && orders.get(oi.order_id)?.status === 'PENDING' && orders.get(oi.order_id).expires_at.getTime() > Date.now()).reduce((acc, oi) => acc + oi.quantity, 0);
        return [[{ quantity: confirmedActive + pendingQty }]];
      }
      if (s.includes('FROM promotions WHERE code = ?') || s.includes('FROM promotions WHERE id = ?')) {
        const key = String(params[0]);
        const found = promotions.get(key) ?? Array.from(promotions.values()).find(p => p.id === key);
        return [found ? [{ ...found }] : []];
      }
      if (s.startsWith('INSERT INTO orders')) {
        const id = String(++seq);
        const [public_code, expires_at, idempotency_key, request_hash, user_id] = params;
        orders.set(id, { id, public_code, user_id: String(user_id), status: 'PENDING', expires_at: new Date(expires_at), idempotency_key, request_hash, subtotal_amount: '0.00', discount_amount: '0.00', total_amount: '0.00', promotion_id: null, promotion_code: null, currency: 'ARS', confirmed_at: null, created_at: new Date(), refund_status: 'NONE' });
        stateLastId = id;
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id')) return [[{ id: stateLastId }]];
      if (s.startsWith('INSERT INTO order_items')) {
        const id = String(++seq);
        const [order_id, ticket_type_id, concert_id, quantity, unit_price] = params;
        orderItems.push({ id, order_id: String(order_id), ticket_type_id: String(ticket_type_id), concert_id: String(concert_id), quantity: Number(quantity), unit_price: String(unit_price), line_total: (Number(quantity) * Number(unit_price)).toFixed(2) });
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('UPDATE orders o SET o.subtotal_amount')) {
        const [disc, promoId, promoCode, , oid] = params;
        const o = orders.get(String(oid));
        const sub = orderItems.filter(oi => oi.order_id === o.id).reduce((acc, oi) => acc + Number(oi.line_total), 0);
        o.subtotal_amount = sub.toFixed(2);
        o.discount_amount = String(disc);
        o.promotion_id = promoId ? String(promoId) : null;
        o.promotion_code = promoCode ?? null;
        o.total_amount = (sub - Number(disc)).toFixed(2);
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('SELECT o.id, o.public_code')) {
        const o = orders.get(String(params[0]));
        if (!o) return [[]];
        return [[{ ...o, total: o.total_amount, subtotal: o.subtotal_amount, discount: o.discount_amount, concert_id: '10', concert_name: 'Festival', concert_status: 'PUBLISHED', start_datetime: new Date(Date.now() + 20 * 86400_000) }]];
      }
      if (s.startsWith('SELECT oi.id, oi.ticket_type_id')) {
        return [orderItems.filter(oi => oi.order_id === String(params[0])).map(oi => ({ ...oi, ticket_type_name: 'General' }))];
      }
      if (s.startsWith('SELECT id, user_id, status')) {
        const o = orders.get(String(params[0]));
        return [o ? [{ ...o, total: o.total_amount, subtotal: o.subtotal_amount }] : []];
      }
      if (s.startsWith('SELECT id, used_at FROM tickets WHERE order_item_id IN')) {
        const oid = String(params[0]);
        return [tickets.filter(t => t.order_id === oid)];
      }
      if (s.startsWith('SELECT id, released_at FROM promotion_redemptions')) return [[]];
      if (s.startsWith('UPDATE promotions SET current_uses = current_uses + 1')) return [{ affectedRows: 1 }];
      if (s.startsWith('INSERT INTO promotion_redemptions')) return [{ affectedRows: 1 }];
      if (s.startsWith('UPDATE orders SET status = \'CONFIRMED\'')) {
        const o = orders.get(String(params[0]));
        if (o && o.status === 'PENDING') { o.status = 'CONFIRMED'; o.confirmed_at = new Date(); return [{ affectedRows: 1 }]; }
        return [{ affectedRows: 0 }];
      }
      if (s.startsWith('UPDATE ticket_types SET quantity_sold = quantity_sold +')) {
        types.get(String(params[1])).quantity_sold += Number(params[0]);
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('INSERT INTO tickets')) {
        const id = String(++seq);
        const [order_item_id, concert_id, ticket_type_id, owner_user_id, qr_token] = params;
        const oi = orderItems.find(i => i.id === String(order_item_id));
        tickets.push({ id, order_item_id: String(order_item_id), order_id: oi.order_id, concert_id: String(concert_id), ticket_type_id: String(ticket_type_id), owner_user_id, qr_token, status: 'VALID', used_at: null, created_at: new Date(), unit_price: oi.unit_price });
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('INSERT INTO order_payments')) { stateLastId = String(++seq); return [{ affectedRows: 1 }]; }
      if (s.startsWith('SELECT id, amount, currency, status, provider')) return [[]];
      if (s.startsWith('SELECT t.id, t.order_item_id AS purchase_item_id')) {
        const t = tickets.find(x => x.id === String(params[0]));
        if (!t) return [[]];
        const o = orders.get(t.order_id);
        return [[{ ...t, purchase_id: o.id, purchase_status: o.status, purchase_confirmed_at: o.confirmed_at, purchase_created_at: o.created_at, concert_status: 'PUBLISHED', start_datetime: new Date(Date.now() + 20 * 86400_000), end_datetime: null, unit_price: t.unit_price, item_quantity: 2 }]];
      }
      if (s.startsWith('SELECT t.id, t.order_item_id, t.concert_id')) {
        const t = tickets.find(x => x.id === String(params[0]));
        return [t ? [{ ...t, purchase_id: t.order_id }] : []];
      }
      if (s.startsWith('SELECT id FROM admin_audit_log')) return [[]];
      if (s.startsWith('UPDATE tickets SET status = \'CANCELLED\' WHERE id = ?')) {
        const t = tickets.find(x => x.id === String(params[0]) && x.status === 'VALID');
        if (t) { t.status = 'CANCELLED'; return [{ affectedRows: 1 }]; }
        return [{ affectedRows: 0 }];
      }
      if (s.startsWith('UPDATE ticket_types SET quantity_sold = GREATEST(0')) {
        const tt = types.get(String(params[1]));
        tt.quantity_sold = Math.max(0, tt.quantity_sold - Number(params[0]));
        return [{ affectedRows: 1 }];
      }
      if (s.startsWith('SELECT COUNT(*) AS total FROM tickets t JOIN order_items')) {
        const oid = String(params[0]);
        return [[{ total: tickets.filter(t => t.order_id === oid && ['VALID', 'USED'].includes(t.status)).length }]];
      }
      if (s.startsWith('INSERT INTO notifications') || s.startsWith('INSERT INTO admin_audit_log')) return [{ affectedRows: 1 }];
      return [[]];
    },
  });
  let stateLastId = '0';

  const commerce = new CommerceService(makeDb());
  const buyer1 = { id: '101', roles: ['COMPRADOR'], permissions: ['tickets.purchase'] };
  const buyer2 = { id: '102', roles: ['COMPRADOR'], permissions: ['tickets.purchase'] };

  // 1. Compra con 2 entradas y cupón 20% OFF (agota las 2 unidades disponibles -> stock_total=2)
  const p1 = await commerce.create({ concertId: '10', items: [{ ticketTypeId: '1', quantity: 2 }], promotionCode: 'VENTI20' }, buyer1, 'key-1');
  assert.equal(p1.purchase.total, '1600.00'); // 2000 - 20%
  await commerce.transition(p1.purchase.id, 'confirm', buyer1, 'APPROVED');
  assert.equal(types.get('1').quantity_sold, 2);

  // 2. Stock agotado -> nuevo intento rechaza con 409 INSUFFICIENT_STOCK
  await assert.rejects(
    () => commerce.create({ concertId: '10', items: [{ ticketTypeId: '1', quantity: 1 }] }, buyer2, 'key-2'),
    (err) => err?.code === 'INSUFFICIENT_STOCK' && err?.status === 409,
  );

  // 3. Retiro parcial de 1 entrada de buyer1 -> libera exactamente 1 cupo en committed() aunque orden siga CONFIRMED
  const firstTicketId = tickets[0].id;
  const withdrawn = await commerce.withdrawTicket(firstTicketId, buyer1, 'No puedo asistir');
  assert.equal(withdrawn.status, 'CANCELLED');
  assert.equal(types.get('1').quantity_sold, 1);

  // 4. Dos compradores compiten concurrentemente por esa última unidad liberada tras el retiro parcial
  const [raceA, raceB] = await Promise.allSettled([
    commerce.create({ concertId: '10', items: [{ ticketTypeId: '1', quantity: 1 }] }, buyer2, 'key-race-a'),
    commerce.create({ concertId: '10', items: [{ ticketTypeId: '1', quantity: 1 }] }, { id: '103', roles: ['COMPRADOR'], permissions: ['tickets.purchase'] }, 'key-race-b'),
  ]);
  const fulfilled = [raceA, raceB].filter(r => r.status === 'fulfilled');
  const rejected = [raceA, raceB].filter(r => r.status === 'rejected');
  assert.equal(fulfilled.length, 1, 'Solo una de las compras concurrentes debe quedarse con la última entrada');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'INSUFFICIENT_STOCK');

  // 5. Verificar SQL de StatisticsRepository (excluye CANCELLED, prorratea total_amount con descuento)
  const statsConn = {
    execute: async (sql) => {
      const s = sql.trim().replace(/\s+/g, ' ');
      if (s.includes("SUM(t.status IN ('VALID', 'USED'))") && s.includes('confirmed_purchases')) {
        // Simulamos el estado actual: 1 entrada VALID de la compra con 20% ($800 netos) + 0 entradas CANCELLED en suma
        return [[{ tickets_sold: 1, revenue: '800.00', confirmed_purchases: 1, tickets_used: 0, tickets_pending: 1, tickets_cancelled: 1 }]];
      }
      if (s.includes('AS capacity')) return [[{ capacity: 2 }]];
      if (s.includes('AS active_concerts')) return [[{ concerts: 1, active_concerts: 1 }]];
      if (s.includes('GROUP BY DATE_FORMAT')) return [[{ date: '2026-11-27', tickets_sold: 1, revenue: '800.00' }]];
      if (s.includes('GROUP BY status')) return [[{ status: 'CONFIRMED', purchases: 1 }, { status: 'PENDING', purchases: 1 }]];
      return [[]];
    },
  };
  const stats = await new StatisticsRepository(statsConn).summary({ concert_id: '10' });
  assert.equal(stats.tickets_sold, 1);
  assert.equal(stats.tickets_sold, stats.tickets_used + stats.tickets_pending);
  assert.equal(stats.revenue, '800.00');
  assert.equal(stats.occupancy_percent, 50);
  assert.ok(executedSql.some(q => q.includes("t.status IN ('VALID', 'USED')")));
});
