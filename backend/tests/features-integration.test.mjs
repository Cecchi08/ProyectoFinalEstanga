import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { loadEnv } from '../src/config/env.config.js';
import { createPool, MysqlDatabase } from '../src/config/db.config.js';
import { createApp } from '../src/app.js';
import { AccessTokens } from '../src/utils/jwt.util.js';
import { MysqlAuthRepository } from '../src/repositories/mysql.repository.js';
import { evaluateTicketWithdrawal, isConcertPast } from '../src/utils/withdrawal.util.ts';

class NoopMailer {
    constructor() { this.sent = []; }
    enqueue(msg) { this.sent.push(msg); }
}

test('Lógica pura de historial y arrepentimiento (Ley 24.240 / CCyC art. 1110 / Disp. 954/2025)', () => {
    const now = new Date('2026-12-01T15:00:00.000Z');

    // Dentro de 10 días corridos y faltan > 24h -> elegible
    const ok = evaluateTicketWithdrawal({
        ticketStatus: 'VALID',
        usedAt: null,
        ticketCreatedAt: '2026-11-28T15:00:00.000Z',
        purchaseStatus: 'CONFIRMED',
        purchaseConfirmedAt: '2026-11-28T15:00:00.000Z',
        concertStatus: 'PUBLISHED',
        concertStart: '2026-12-10T20:00:00.000Z',
        concertEnd: '2026-12-10T23:00:00.000Z',
        now,
    });
    assert.equal(ok.eligible, true);
    assert.equal(ok.category, 'LEGAL_WITHDRAWAL');

    // Faltan < 24h aunque compró hoy -> bloqueado por Disp. 954/2025
    const tooClose = evaluateTicketWithdrawal({
        ticketStatus: 'VALID',
        usedAt: null,
        ticketCreatedAt: '2026-12-01T14:00:00.000Z',
        purchaseStatus: 'CONFIRMED',
        purchaseConfirmedAt: '2026-12-01T14:00:00.000Z',
        concertStatus: 'PUBLISHED',
        concertStart: '2026-12-02T10:00:00.000Z',
        now,
    });
    assert.equal(tooClose.eligible, false);
    assert.equal(tooClose.category, 'TOO_CLOSE_TO_EVENT');

    // Compró hace > 10 días aunque el evento sea en 20 días -> vencido
    const expired = evaluateTicketWithdrawal({
        ticketStatus: 'VALID',
        usedAt: null,
        ticketCreatedAt: '2026-11-20T14:00:00.000Z',
        purchaseStatus: 'CONFIRMED',
        purchaseConfirmedAt: '2026-11-20T14:00:00.000Z',
        concertStatus: 'PUBLISHED',
        concertStart: '2026-12-20T20:00:00.000Z',
        now,
    });
    assert.equal(expired.eligible, false);
    assert.equal(expired.category, 'WINDOW_EXPIRED');

    // Evento cancelado no aplica regla de 10 días ni categoría LEGAL_WITHDRAWAL
    const cancelledEvent = evaluateTicketWithdrawal({
        ticketStatus: 'VALID',
        usedAt: null,
        ticketCreatedAt: '2026-10-01T14:00:00.000Z',
        purchaseStatus: 'CONFIRMED',
        purchaseConfirmedAt: '2026-10-01T14:00:00.000Z',
        concertStatus: 'CANCELLED',
        concertStart: '2026-12-20T20:00:00.000Z',
        now,
    });
    assert.equal(cancelledEvent.eligible, false);
    assert.equal(cancelledEvent.category, 'EVENT_CANCELLED');

    // Eventos multi-día y fechas nulas/inválidas
    assert.equal(isConcertPast({ status: 'PUBLISHED', start_datetime: '2026-12-01T10:00:00.000Z', end_datetime: '2026-12-03T23:00:00.000Z' }, now), false);
    assert.equal(isConcertPast({ status: 'PUBLISHED', start_datetime: '2026-11-28T10:00:00.000Z', end_datetime: '2026-11-30T23:00:00.000Z' }, now), true);
    assert.equal(isConcertPast({ status: 'FINISHED', start_datetime: '2026-12-20T10:00:00.000Z' }, now), true);
    assert.equal(isConcertPast({ status: 'PUBLISHED', start_datetime: 'invalid-date' }, now), true);
});

test('Integración end-to-end: Mis entradas, Arrepentimiento, Eventos Cancelados/Reprogramados, Admin Tickets seguro, Login tracking y Sync', async () => {
    const env = loadEnv();
    const pool = createPool({ ...process.env, DB_CONNECTION_LIMIT: 2 });
    const database = new MysqlDatabase(pool);
    const mailer = new NoopMailer();
    const app = createApp({ env, database, mailer });
    const tokens = new AccessTokens(env);

    const createdConcertIds = [];
    const createdOrderIds = [];
    let tempBuyerId = null;

    try {
        const [adminRows] = await pool.query(
            `SELECT u.id FROM users u
             JOIN user_roles ur ON ur.user_id = u.id
             JOIN roles r ON r.id = ur.role_id
             WHERE r.code = 'ADMIN' AND u.status = 'ACTIVE' AND u.is_guest = 0
             ORDER BY u.id LIMIT 1`,
        );
        const [cityRows] = await pool.query('SELECT id FROM cities ORDER BY id LIMIT 1');
        const [genreRows] = await pool.query('SELECT id FROM genres ORDER BY id LIMIT 1');
        assert.ok(adminRows.length > 0, 'Se requiere un ADMIN activo');
        assert.ok(cityRows.length > 0 && genreRows.length > 0);

        const adminId = String(adminRows[0].id);
        const cityId = String(cityRows[0].id);
        const genreId = String(genreRows[0].id);
        const adminAccess = await database.read(repo => new MysqlAuthRepository(repo.connection).access(adminId));
        const adminToken = tokens.sign(adminId, adminAccess.roles);

        // 1. Crear comprador temporal para probar last_login_at (NULL -> login -> poblado) y aislar sus entradas
        const tag = `${Date.now().toString(36).slice(-6)}`.toUpperCase();
        const buyerEmail = `audit.buyer.${tag.toLowerCase()}@venti-test.local`;
        const buyerPassword = `TestPass!${tag}9`;
        const passwordHash = await bcrypt.hash(buyerPassword, 10);
        const createdBuyer = await database.transaction(async (repo) => {
            const u = await repo.createUser({
                first_name: 'Comprador',
                last_name: `Prueba ${tag}`,
                email: buyerEmail,
                phone: null,
                password_hash: passwordHash,
                email_verified_at: new Date(),
            });
            await repo.initializeUser(u.id, 'COMPRADOR');
            return u;
        });
        tempBuyerId = createdBuyer.id;

        // Verificar que antes de loguearse last_login_at es null en admin detail
        const adminUserBefore = await request(app)
            .post(`/admin/users/${tempBuyerId}`)
            .set('Authorization', `Bearer ${adminToken}`);
        assert.equal(adminUserBefore.status, 200);
        assert.equal(adminUserBefore.body.data.last_login_at, null);

        // Login real -> last_login_at debe actualizarse inmediatamente
        const loginRes = await request(app)
            .post('/auth/login')
            .send({ email: buyerEmail, password: buyerPassword });
        assert.equal(loginRes.status, 200);
        assert.ok(loginRes.body.data.user.last_login_at, 'last_login_at debe registrarse en login');
        const buyerToken = loginRes.body.data.accessToken;

        const adminUserAfter = await request(app)
            .post(`/admin/users/${tempBuyerId}`)
            .set('Authorization', `Bearer ${adminToken}`);
        assert.equal(adminUserAfter.status, 200);
        assert.ok(adminUserAfter.body.data.last_login_at, 'Admin debe ver last_login_at actualizado');

        // 2. Crear conciertos de prueba: Far (+40d), Near (+10d), Close12h (+12h), Cancelable (+15d), MultiDayPast (-5d -> -4d)
        const createFutureConcert = async (name, startOffsetMs, endOffsetMs) => {
            const start = new Date(Date.now() + startOffsetMs).toISOString();
            const end = endOffsetMs != null ? new Date(Date.now() + endOffsetMs).toISOString() : undefined;
            const res = await request(app)
                .post('/concerts/create')
                .set('Authorization', `Bearer ${adminToken}`)
                .send({
                    name,
                    artist_name: `Artista ${tag}`,
                    venue_name: `Sala ${tag}`,
                    city_id: cityId,
                    start_datetime: start,
                    ...(end ? { end_datetime: end } : {}),
                    genre_ids: [genreId],
                    ticket_types: [{ name: 'General', price: 2500, stock_total: 20 }],
                });
            assert.equal(res.status, 201, JSON.stringify(res.body));
            const concertId = String(res.body.data.id);
            createdConcertIds.push(concertId);
            const pub = await request(app)
                .post(`/concerts/${concertId}/publish`)
                .set('Authorization', `Bearer ${adminToken}`)
                .send({});
            assert.equal(pub.status, 200, JSON.stringify(pub.body));
            return pub.body.data;
        };

        const concertFar = await createFutureConcert(`Far ${tag}`, 40 * 86400000, 40 * 86400000 + 7200000);
        const concertNear = await createFutureConcert(`Near ${tag}`, 10 * 86400000, 10 * 86400000 + 7200000);
        const concertClose = await createFutureConcert(`Close ${tag}`, 12 * 3600000, 14 * 3600000);
        const concertCancel = await createFutureConcert(`ToCancel ${tag}`, 15 * 86400000, 15 * 86400000 + 7200000);
        const concertPast = await createFutureConcert(`Past ${tag}`, 5 * 86400000, 5 * 86400000 + 7200000);

        const buyTickets = async (concert, quantity) => {
            const ttId = String(concert.ticket_types[0].id);
            const key = `test-${tag}-${concert.id}-${quantity}-${Math.random().toString(36).slice(2, 8)}`;
            const orderRes = await request(app)
                .post('/purchases')
                .set('Authorization', `Bearer ${buyerToken}`)
                .set('Idempotency-Key', key)
                .send({ concertId: concert.id, items: [{ ticketTypeId: ttId, quantity }] });
            assert.equal(orderRes.status, 201, JSON.stringify(orderRes.body));
            const orderId = String(orderRes.body.data.id);
            createdOrderIds.push(orderId);
            const confirmRes = await request(app)
                .post(`/purchases/${orderId}/confirm`)
                .set('Authorization', `Bearer ${buyerToken}`)
                .send({ outcome: 'APPROVED' });
            assert.equal(confirmRes.status, 200, JSON.stringify(confirmRes.body));
            return orderId;
        };

        const orderFar = await buyTickets(concertFar, 1);
        const orderNear = await buyTickets(concertNear, 2);
        const orderClose = await buyTickets(concertClose, 1);
        const orderCancel = await buyTickets(concertCancel, 1);
        const orderPast = await buyTickets(concertPast, 1);

        // Mover concertPast a fechas pasadas en MySQL para probar Historial y bloqueo de validación QR
        await pool.query(
            `UPDATE concerts SET starts_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 DAY), ends_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 4 DAY) WHERE id = ?`,
            [concertPast.id],
        );

        // 3. Verificar ordenamiento cronológico en Próximas e Historial en GET /tickets
        const upRes = await request(app)
            .get('/tickets?section=upcoming&limit=50')
            .set('Authorization', `Bearer ${buyerToken}`);
        assert.equal(upRes.status, 200);
        const upIds = upRes.body.data.map(t => String(t.concert_id));
        assert.ok(!upIds.includes(String(concertPast.id)), 'Concierto pasado NO debe figurar en Próximas entradas');
        assert.ok(upIds.indexOf(String(concertClose.id)) < upIds.indexOf(String(concertNear.id)));
        assert.ok(upIds.indexOf(String(concertNear.id)) < upIds.indexOf(String(concertFar.id)));

        const histRes = await request(app)
            .get('/tickets?section=history&limit=50')
            .set('Authorization', `Bearer ${buyerToken}`);
        assert.equal(histRes.status, 200);
        assert.equal(histRes.body.data.length, 1);
        const pastTicket = histRes.body.data[0];
        assert.equal(String(pastTicket.concert_id), String(concertPast.id));
        assert.equal(pastTicket.is_past, true);
        assert.equal(pastTicket.is_usable, false);

        // Bloqueo de validación QR para evento pasado
        const validatePast = await request(app)
            .post('/tickets/validate')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ concertId: concertPast.id, qrToken: pastTicket.qr_token });
        assert.equal(validatePast.status, 409);
        assert.equal(validatePast.body.error.code, 'CONCERT_ENDED');

        // 4. Botón de arrepentimiento: validación de plazos y procesamiento parcial / total
        const nearTickets = upRes.body.data.filter(t => String(t.concert_id) === String(concertNear.id));
        assert.equal(nearTickets.length, 2);
        const nearT1 = nearTickets[0];
        const nearT2 = nearTickets[1];
        const closeTicket = upRes.body.data.find(t => String(t.concert_id) === String(concertClose.id));
        assert.equal(nearT1.withdrawal.eligible, true);
        assert.equal(closeTicket.withdrawal.eligible, false);
        assert.equal(closeTicket.withdrawal.category, 'TOO_CLOSE_TO_EVENT');

        // Intento con <24h antes del show -> 409
        const withdrawCloseRes = await request(app)
            .post(`/tickets/${closeTicket.id}/withdraw`)
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({});
        assert.equal(withdrawCloseRes.status, 409);
        assert.equal(withdrawCloseRes.body.error.code, 'WITHDRAWAL_TOO_CLOSE_TO_EVENT');

        // Capturar versión de sync antes de arrepentimiento
        const syncAdminBefore = await request(app).post('/sync/versions').set('Authorization', `Bearer ${adminToken}`);
        const syncBuyerBefore = await request(app).post('/sync/versions').set('Authorization', `Bearer ${buyerToken}`);

        // Retiro de 1 de 2 entradas de orderNear -> entrada 1 anulada, orden sigue CONFIRMED para entrada 2
        const withdrawT1 = await request(app)
            .post(`/tickets/${nearT1.id}/withdraw`)
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({});
        assert.equal(withdrawT1.status, 200, JSON.stringify(withdrawT1.body));
        assert.equal(withdrawT1.body.data.status, 'CANCELLED');
        assert.equal(withdrawT1.body.data.purchase_status, 'CONFIRMED');

        // Sync detectó el cambio inmediatamente en ambas sesiones
        const syncAdminAfter = await request(app).post('/sync/versions').set('Authorization', `Bearer ${adminToken}`);
        const syncBuyerAfter = await request(app).post('/sync/versions').set('Authorization', `Bearer ${buyerToken}`);
        assert.notEqual(syncAdminAfter.body.data.versions.admin_users, syncAdminBefore.body.data.versions.admin_users);
        assert.notEqual(syncBuyerAfter.body.data.versions.tickets, syncBuyerBefore.body.data.versions.tickets);

        // No permite doble solicitud sobre entrada 1
        const withdrawT1Again = await request(app)
            .post(`/tickets/${nearT1.id}/withdraw`)
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({});
        assert.equal(withdrawT1Again.status, 409);
        assert.equal(withdrawT1Again.body.error.code, 'ALREADY_WITHDRAWN');

        // QR de entrada 1 ya no valida; QR de entrada 2 SÍ valida
        const validateT1 = await request(app)
            .post('/tickets/validate')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ concertId: concertNear.id, qrToken: nearT1.qr_token });
        assert.equal(validateT1.status, 409);
        assert.equal(validateT1.body.error.code, 'CANCELLED');

        const validateT2 = await request(app)
            .post('/tickets/validate')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ concertId: concertNear.id, qrToken: nearT2.qr_token });
        assert.equal(validateT2.status, 200);
        assert.equal(validateT2.body.data.status, 'USED');

        // Entrada USED no admite arrepentimiento
        const withdrawUsed = await request(app)
            .post(`/tickets/${nearT2.id}/withdraw`)
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({});
        assert.equal(withdrawUsed.status, 409);
        assert.equal(withdrawUsed.body.error.code, 'TICKET_ALREADY_USED');

        // Simular compra > 10 días corridos en orderFar y verificar rechazo WINDOW_EXPIRED
        const farTicket = upRes.body.data.find(t => String(t.concert_id) === String(concertFar.id));
        await pool.query(
            `UPDATE orders SET confirmed_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 12 DAY), created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 12 DAY) WHERE id = ?`,
            [orderFar],
        );
        await pool.query(`UPDATE tickets SET created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 12 DAY) WHERE id = ?`, [farTicket.id]);
        const withdrawFarExpired = await request(app)
            .post(`/tickets/${farTicket.id}/withdraw`)
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({});
        assert.equal(withdrawFarExpired.status, 409);
        assert.equal(withdrawFarExpired.body.error.code, 'WITHDRAWAL_WINDOW_EXPIRED');

        // 5. Reprogramación y cancelación de evento
        const newNearStart = new Date(Date.now() + 12 * 86400000).toISOString();
        const newNearEnd = new Date(Date.now() + 12 * 86400000 + 7200000).toISOString();
        const rescheduleRes = await request(app)
            .post(`/concerts/${concertNear.id}/update`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ start_datetime: newNearStart, end_datetime: newNearEnd });
        assert.equal(rescheduleRes.status, 200, JSON.stringify(rescheduleRes.body));

        const cancelEventRes = await request(app)
            .post(`/concerts/${concertCancel.id}/cancel`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({});
        assert.equal(cancelEventRes.status, 200);

        const cancelEventTicket = upRes.body.data.find(t => String(t.concert_id) === String(concertCancel.id));
        // Evento cancelado rechaza botón de arrepentimiento y redirige a flujo de evento cancelado
        const withdrawOnCancelledEvent = await request(app)
            .post(`/tickets/${cancelEventTicket.id}/withdraw`)
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({});
        assert.equal(withdrawOnCancelledEvent.status, 409);
        assert.equal(withdrawOnCancelledEvent.body.error.code, 'EVENT_CANCELLED');

        // Devolución por evento cancelado funciona aún si >10 días (exento de límite)
        await pool.query(
            `UPDATE orders SET confirmed_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 20 DAY), created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 20 DAY) WHERE id = ?`,
            [orderCancel],
        );
        const eventCancelRefund = await request(app)
            .post(`/purchases/${orderCancel}/cancel`)
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({});
        assert.equal(eventCancelRefund.status, 200);
        assert.equal(eventCancelRefund.body.data.status, 'CANCELLED');
        assert.equal(eventCancelRefund.body.data.refund_status, 'REFUNDED');

        // 6. Seguridad Admin User Tickets: 403 para no-admin, 200 para admin SIN exponer qr_token
        const forbiddenAdminTickets = await request(app)
            .post(`/admin/users/${tempBuyerId}/tickets`)
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({});
        assert.equal(forbiddenAdminTickets.status, 403);

        const adminTicketsRes = await request(app)
            .post(`/admin/users/${tempBuyerId}/tickets?section=all&limit=50`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({});
        assert.equal(adminTicketsRes.status, 200);
        assert.ok(adminTicketsRes.body.data.length >= 6);
        const serializedAdmin = JSON.stringify(adminTicketsRes.body);
        assert.ok(!serializedAdmin.includes('qr_token'), 'La vista admin NUNCA debe incluir el campo qr_token');
        assert.ok(!serializedAdmin.includes(nearT1.qr_token), 'La vista admin NUNCA debe filtrar un qr_token real');
        assert.ok(!serializedAdmin.includes(farTicket.qr_token), 'La vista admin NUNCA debe filtrar un qr_token real');
        assert.ok(adminTicketsRes.body.summary.upcoming_total >= 1);
        assert.ok(adminTicketsRes.body.summary.history_total >= 1);
        // Solo confirmar orderNear/orderClose/orderPast siguen intactos
        void orderNear;
        void orderClose;
        void orderPast;
    } finally {
        for (const oid of createdOrderIds) {
            await pool.query(`DELETE tv FROM ticket_validations tv JOIN tickets t ON t.id = tv.ticket_id JOIN order_items oi ON oi.id = t.order_item_id WHERE oi.order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE t FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id WHERE oi.order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE FROM order_payments WHERE order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE FROM notifications WHERE order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE FROM order_items WHERE order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE FROM orders WHERE id = ?`, [oid]).catch(() => {});
        }
        for (const cid of createdConcertIds) {
            await pool.query(`DELETE FROM notifications WHERE concert_id = ?`, [cid]).catch(() => {});
            await pool.query(`DELETE FROM concert_genres WHERE concert_id = ?`, [cid]).catch(() => {});
            await pool.query(`DELETE FROM ticket_types WHERE concert_id = ?`, [cid]).catch(() => {});
            await pool.query(`DELETE FROM admin_audit_log WHERE entity_type = 'CONCERT' AND entity_id = ?`, [cid]).catch(() => {});
            await pool.query(`DELETE FROM concerts WHERE id = ?`, [cid]).catch(() => {});
        }
        if (tempBuyerId) {
            await pool.query(`DELETE FROM notifications WHERE user_id = ?`, [tempBuyerId]).catch(() => {});
            await pool.query(`DELETE FROM admin_audit_log WHERE target_user_id = ? OR actor_user_id = ?`, [tempBuyerId, tempBuyerId]).catch(() => {});
            await pool.query(`DELETE FROM auth_refresh_tokens WHERE user_id = ?`, [tempBuyerId]).catch(() => {});
            await pool.query(`DELETE FROM user_preferences WHERE user_id = ?`, [tempBuyerId]).catch(() => {});
            await pool.query(`DELETE FROM user_roles WHERE user_id = ?`, [tempBuyerId]).catch(() => {});
            await pool.query(`DELETE FROM users WHERE id = ?`, [tempBuyerId]).catch(() => {});
        }
        await pool.end();
    }
});

