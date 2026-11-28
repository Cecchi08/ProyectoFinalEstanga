import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { openSafeTestDatabase } from './test-db.guard.mjs';
import { createApp } from '../src/app.js';
import { AccessTokens } from '../src/utils/jwt.util.js';

class NoopMailer {
    enqueue() {}
}

test('Cartelera pública oculta conciertos vencidos (UTC) conservando vigentes, futuros e historial de entradas', async () => {
    const { env, pool, database } = openSafeTestDatabase(process.env);
    const app = createApp({ env, database, mailer: new NoopMailer() });
    const tokens = new AccessTokens(env);

    const createdConcertIds = [];
    const createdOrderIds = [];

    try {
        const [adminRows] = await pool.query(
            `SELECT u.id FROM users u
             JOIN user_roles ur ON ur.user_id = u.id
             JOIN roles r ON r.id = ur.role_id
             WHERE r.code = 'ADMIN' AND u.status = 'ACTIVE' AND u.is_guest = 0
             ORDER BY u.id LIMIT 1`,
        );
        const [buyerRows] = await pool.query(
            `SELECT u.id FROM users u
             JOIN user_roles ur ON ur.user_id = u.id
             JOIN roles r ON r.id = ur.role_id
             WHERE r.code = 'COMPRADOR' AND u.status = 'ACTIVE' AND u.is_guest = 0
               AND NOT EXISTS (
                 SELECT 1 FROM user_roles ur2 JOIN roles r2 ON r2.id = ur2.role_id
                 WHERE ur2.user_id = u.id AND r2.code IN ('ADMIN', 'ORGANIZADOR')
               )
             ORDER BY u.id LIMIT 1`,
        );
        const [cityRows] = await pool.query('SELECT id FROM cities ORDER BY id LIMIT 1');
        const [genreRows] = await pool.query('SELECT id FROM genres ORDER BY id LIMIT 1');
        assert.ok(adminRows.length && buyerRows.length && cityRows.length && genreRows.length);

        const adminId = String(adminRows[0].id);
        const buyerId = String(buyerRows[0].id);
        const cityId = String(cityRows[0].id);
        const genreId = String(genreRows[0].id);
        const adminToken = tokens.sign(adminId, ['ADMIN']);
        const buyerToken = tokens.sign(buyerId, ['COMPRADOR']);

        const tag = `Exp${Date.now()}`;
        const createPublished = async (titleSuffix, startOffsetMs, endOffsetMs) => {
            const startIso = new Date(Date.now() + startOffsetMs).toISOString();
            const endIso = endOffsetMs != null ? new Date(Date.now() + endOffsetMs).toISOString() : undefined;
            const createRes = await request(app)
                .post('/concerts/create')
                .set('Authorization', `Bearer ${adminToken}`)
                .send({
                    name: `${tag} ${titleSuffix}`,
                    artist_name: `Artista ${tag} ${titleSuffix}`,
                    venue_name: `Teatro ${tag}`,
                    city_id: cityId,
                    start_datetime: startIso,
                    ...(endIso ? { end_datetime: endIso } : {}),
                    genre_ids: [genreId],
                    ticket_types: [{ name: 'General', price: 1800, stock_total: 25 }],
                });
            assert.equal(createRes.status, 201, JSON.stringify(createRes.body));
            const concertId = String(createRes.body.data.id);
            createdConcertIds.push(concertId);
            const pubRes = await request(app)
                .post(`/concerts/${concertId}/publish`)
                .set('Authorization', `Bearer ${adminToken}`)
                .send({});
            assert.equal(pubRes.status, 200);
            return pubRes.body.data;
        };

        // 1. Futuro, 2. En curso vigente (empezó hace 1h, termina en +2h), 3. Finalizado con ends_at,
        // 4. Finalizado sin ends_at, 5. Cancelado futuro
        const cFuture = await createPublished('Futuro', 5 * 86400_000, 5 * 86400_000 + 7200_000);
        const cOngoing = await createPublished('Vigente', 60_000, 2 * 3600_000);
        const cEndedWithEnd = await createPublished('FinEnd', 2 * 86400_000, 2 * 86400_000 + 3600_000);
        const cEndedNoEnd = await createPublished('FinNoEnd', 3 * 86400_000, null);
        const cCancelled = await createPublished('Cancelado', 4 * 86400_000, null);

        // Comprador adquiere entrada para cEndedWithEnd antes de que pase a historial
        const orderRes = await request(app)
            .post('/purchases')
            .set('Authorization', `Bearer ${buyerToken}`)
            .set('Idempotency-Key', `exp-buy-${tag}`)
            .send({ concertId: cEndedWithEnd.id, items: [{ ticketTypeId: String(cEndedWithEnd.ticket_types[0].id), quantity: 1 }] });
        assert.equal(orderRes.status, 201);
        const orderId = String(orderRes.body.data.id);
        createdOrderIds.push(orderId);
        const confRes = await request(app)
            .post(`/purchases/${orderId}/confirm`)
            .set('Authorization', `Bearer ${buyerToken}`)
            .send({ outcome: 'APPROVED' });
        assert.equal(confRes.status, 200);

        const syncBefore = await request(app).post('/sync/versions').set('Authorization', `Bearer ${buyerToken}`);
        assert.equal(syncBefore.status, 200);

        // Movemos fechas en UTC para simular paso del tiempo sin esperar horas reales
        await pool.query(
            `UPDATE concerts SET starts_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR), ends_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 2 HOUR) WHERE id = ?`,
            [cOngoing.id],
        );
        await pool.query(
            `UPDATE concerts SET starts_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 4 HOUR), ends_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE) WHERE id = ?`,
            [cEndedWithEnd.id],
        );
        await pool.query(
            `UPDATE concerts SET starts_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE), ends_at = NULL WHERE id = ?`,
            [cEndedNoEnd.id],
        );
        const cancelRes = await request(app).post(`/concerts/${cCancelled.id}/cancel`).set('Authorization', `Bearer ${adminToken}`).send({});
        assert.equal(cancelRes.status, 200);

        // /sync/versions debe detectar el vencimiento por reloj sin haber modificado manualmente cEnded* vía API
        const syncAfter = await request(app).post('/sync/versions').set('Authorization', `Bearer ${buyerToken}`);
        assert.notEqual(syncAfter.body.data.versions.concerts, syncBefore.body.data.versions.concerts);

        // Cartelera pública y búsqueda como Comprador
        const buyerList = await request(app)
            .post(`/concerts?status=PUBLISHED&q=${encodeURIComponent(tag)}&limit=50`)
            .set('Authorization', `Bearer ${buyerToken}`);
        assert.equal(buyerList.status, 200);
        const buyerIds = buyerList.body.data.map(c => String(c.id));
        assert.ok(buyerIds.includes(String(cFuture.id)), 'Concierto futuro debe aparecer');
        assert.ok(buyerIds.includes(String(cOngoing.id)), 'Concierto en curso (vigente por end_datetime) debe aparecer');
        assert.ok(!buyerIds.includes(String(cEndedWithEnd.id)), 'Concierto con ends_at vencido no debe aparecer');
        assert.ok(!buyerIds.includes(String(cEndedNoEnd.id)), 'Concierto sin ends_at y starts_at vencido no debe aparecer');
        assert.ok(!buyerIds.includes(String(cCancelled.id)), 'Concierto cancelado no debe aparecer');

        // También sin autenticación y filtrando por género
        const anonByGenre = await request(app).post(`/concerts?genre_id=${genreId}&q=${encodeURIComponent(tag)}&limit=50`);
        assert.equal(anonByGenre.status, 200);
        const anonIds = anonByGenre.body.data.map(c => String(c.id));
        assert.deepEqual(anonIds.sort(), [String(cFuture.id), String(cOngoing.id)].sort());

        // Cartelera pública desde cuenta ADMIN usando active_only=true también oculta vencidos,
        // mientras que la vista de administración (/concerts sin active_only) los conserva intactos.
        const adminDiscover = await request(app)
            .post(`/concerts?status=PUBLISHED&active_only=true&q=${encodeURIComponent(tag)}&limit=50`)
            .set('Authorization', `Bearer ${adminToken}`);
        assert.deepEqual(adminDiscover.body.data.map(c => String(c.id)).sort(), [String(cFuture.id), String(cOngoing.id)].sort());

        const adminAll = await request(app)
            .post(`/concerts?q=${encodeURIComponent(tag)}&limit=50`)
            .set('Authorization', `Bearer ${adminToken}`);
        assert.equal(adminAll.body.data.length, 5, 'Administración debe seguir viendo todos los conciertos');

        // Entrada comprada de concierto ya finalizado debe seguir accesible en Historial
        const historyRes = await request(app)
            .get('/tickets?section=history&limit=50')
            .set('Authorization', `Bearer ${buyerToken}`);
        assert.equal(historyRes.status, 200);
        assert.ok(
            historyRes.body.data.some(t => String(t.concert_id) === String(cEndedWithEnd.id)),
            'La entrada histórica de un concierto ya finalizado debe seguir visible en Mis Entradas (Historial)',
        );
    } finally {
        for (const oid of createdOrderIds) {
            await pool.query('DELETE FROM tickets WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ?)', [oid]).catch(() => {});
            await pool.query('DELETE FROM order_payments WHERE order_id = ?', [oid]).catch(() => {});
            await pool.query('DELETE FROM order_items WHERE order_id = ?', [oid]).catch(() => {});
            await pool.query('DELETE FROM orders WHERE id = ?', [oid]).catch(() => {});
        }
        for (const cid of createdConcertIds) {
            await pool.query('DELETE FROM notifications WHERE concert_id = ?', [cid]).catch(() => {});
            await pool.query('DELETE FROM concert_genres WHERE concert_id = ?', [cid]).catch(() => {});
            await pool.query('DELETE FROM ticket_types WHERE concert_id = ?', [cid]).catch(() => {});
            await pool.query('DELETE FROM concerts WHERE id = ?', [cid]).catch(() => {});
        }
        await pool.end();
    }
});

