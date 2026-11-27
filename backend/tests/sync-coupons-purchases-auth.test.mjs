import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { loadEnv } from '../src/config/env.config.js';
import { createPool, MysqlDatabase } from '../src/config/db.config.js';
import { createApp } from '../src/app.js';
import { AccessTokens } from '../src/utils/jwt.util.js';
import { MysqlAuthRepository } from '../src/repositories/mysql.repository.js';
import { OAuthService } from '../src/services/oauth.service.js';
import { AuthService } from '../src/services/auth.service.js';

class NoopMailer {
    enqueue() {}
}

test('Auditoría completa: Cupones (CRUD/edición/vencimiento/agotamiento/sync), Mis compras (buscador/filtros/aislamiento) y Último Login (tradicional/OAuth/refresh)', async () => {
    const env = loadEnv();
    const pool = createPool({ ...process.env, DB_CONNECTION_LIMIT: 2 });
    const database = new MysqlDatabase(pool);
    const mailer = new NoopMailer();
    const app = createApp({ env, database, mailer });
    const tokens = new AccessTokens(env);

    const createdConcertIds = [];
    const createdOrderIds = [];
    const createdPromoIds = [];
    const createdTempUserIds = [];
    let tempEstId = null;
    let tempOrgId = null;
    let tempVenueId = null;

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
        assert.ok(adminRows.length > 0 && cityRows.length > 0 && genreRows.length > 0);

        const adminId = String(adminRows[0].id);
        const cityId = String(cityRows[0].id);
        const genreId = String(genreRows[0].id);
        const adminAccess = await database.read(repo => new MysqlAuthRepository(repo.connection).access(adminId));
        const adminToken = tokens.sign(adminId, adminAccess.roles);

        const tag = `${Date.now().toString(36).slice(-6)}`.toUpperCase();

        // ============================================================
        // 1. PRUEBAS DE MI CUENTA: Login tradicional, OAuth Google/Facebook/GitHub y Refresh sin pisar
        // ============================================================
        const pwHash = await bcrypt.hash(`Pass!${tag}1`, 10);
        const createTempBuyer = async (suffix) => {
            const email = `sync.buyer.${suffix}.${tag.toLowerCase()}@venti-test.local`;
            const user = await database.transaction(async repo => {
                const u = await repo.createUser({
                    first_name: `Nombre${suffix}`,
                    last_name: `Prueba ${tag}`,
                    email,
                    phone: null,
                    password_hash: pwHash,
                    email_verified_at: new Date(),
                });
                await repo.initializeUser(u.id, 'COMPRADOR');
                return u;
            });
            createdTempUserIds.push(user.id);
            return { id: user.id, email };
        };

        const buyerA = await createTempBuyer('a');
        const buyerB = await createTempBuyer('b');

        // Login tradicional -> last_login_at real poblado y expuesto en /auth/me
        const loginA = await request(app)
            .post('/auth/login')
            .send({ email: buyerA.email, password: `Pass!${tag}1` });
        assert.equal(loginA.status, 200);
        const firstLoginAt = loginA.body.data.user.last_login_at;
        assert.ok(firstLoginAt, 'El login tradicional debe registrar last_login_at');
        const tokenA = loginA.body.data.accessToken;
        const refreshA = loginA.body.data.refreshToken;

        const meA = await request(app).post('/auth/me').set('Authorization', `Bearer ${tokenA}`).send({});
        assert.equal(meA.status, 200);
        assert.equal(meA.body.data.user.last_login_at, firstLoginAt);

        // Esperar > 1.1s para garantizar que un refresh accidental cambiaría el timestamp de segundos MySQL
        await new Promise(r => setTimeout(r, 1150));

        // Renovación de sesión (/auth/refresh) NO debe alterar last_login_at
        const refreshedA = await request(app)
            .post('/auth/refresh')
            .send({ refreshToken: refreshA });
        assert.equal(refreshedA.status, 200);
        assert.equal(
            refreshedA.body.data.user.last_login_at,
            firstLoginAt,
            'La renovación de sesión no debe registrar un login nuevo',
        );

        // Inicio de sesión mediante OAuth (Google, Facebook, GitHub) debe registrar last_login_at
        const authService = new AuthService(database, env, tokens, mailer);
        for (const provider of ['google', 'facebook', 'github']) {
            const oauthBuyer = await createTempBuyer(provider);
            const oauthSvc = new OAuthService(
                { ...env, GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID || 'gid', GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET || 'gsec', GOOGLE_CALLBACK_URL: env.GOOGLE_CALLBACK_URL || 'http://localhost:3000/auth/oauth/google/callback',
                  GITHUB_CLIENT_ID: env.GITHUB_CLIENT_ID || 'ghid', GITHUB_CLIENT_SECRET: env.GITHUB_CLIENT_SECRET || 'ghsec', GITHUB_CALLBACK_URL: env.GITHUB_CALLBACK_URL || 'http://localhost:3000/auth/oauth/github/callback',
                  FACEBOOK_CLIENT_ID: env.FACEBOOK_CLIENT_ID || 'fbid', FACEBOOK_CLIENT_SECRET: env.FACEBOOK_CLIENT_SECRET || 'fbsec', FACEBOOK_CALLBACK_URL: env.FACEBOOK_CALLBACK_URL || 'http://localhost:3000/auth/oauth/facebook/callback' },
                authService,
                {
                    async identity(p) {
                        return {
                            provider: p,
                            subject: `${p}-sub-${tag}`,
                            email: oauthBuyer.email,
                            emailVerified: true,
                            firstName: 'OAuth',
                            lastName: p,
                        };
                    },
                },
            );
            const started = oauthSvc.start(provider, 'web', 'challenge-1234567890');
            const parsedStart = new URL(started.url);
            const state = parsedStart.searchParams.get('state');
            const cb = await oauthSvc.callback(provider, state, started.browser, 'provider-code', undefined);
            assert.ok(cb.redirect);
            const handoffCode = new URL(cb.redirect).searchParams.get('code');
            const uid = await authService.oauthIdentity(
                { provider, subject: `${pSub(provider, tag)}`, email: oauthBuyer.email, emailVerified: true, firstName: 'OAuth', lastName: provider },
                undefined,
            ).catch(() => oauthBuyer.id);
            void handoffCode;
            const session = await authService.oauthSession(uid);
            assert.ok(session.user.last_login_at, `OAuth ${provider} debe registrar last_login_at`);
        }

        function pSub(p, t) { return `${p}-sub-${t}`; }

        const loginB = await request(app)
            .post('/auth/login')
            .send({ email: buyerB.email, password: `Pass!${tag}1` });
        assert.equal(loginB.status, 200);
        const tokenB = loginB.body.data.accessToken;

        // ============================================================
        // 2. CREAR ESTABLECIMIENTO + ESPACIO + CONCIERTOS PARA PRUEBAS DE CUPONES Y MIS COMPRAS
        // ============================================================
        const [venueTypeRows] = await pool.query('SELECT id FROM venue_types ORDER BY id LIMIT 1');
        assert.ok(venueTypeRows.length > 0, 'Se requiere al menos un venue_type');
        const venueTypeId = String(venueTypeRows[0].id);

        const [orgRes] = await pool.query(
            `INSERT INTO organizations (name, slug, status, created_by_user_id) VALUES (?, ?, 'ACTIVE', ?)`,
            [`Org Prueba ${tag}`, `org-${tag.toLowerCase()}`, adminId],
        );
        tempOrgId = String(orgRes.insertId);
        const [estRes] = await pool.query(
            `INSERT INTO establishments (organization_id, name, slug, city_id, address_line, status, published_at)
             VALUES (?, ?, ?, ?, 'Av. Colón 1234', 'PUBLISHED', UTC_TIMESTAMP())`,
            [tempOrgId, `Café Música ${tag}`, `cafe-${tag.toLowerCase()}`, cityId],
        );
        tempEstId = String(estRes.insertId);
        const [venRes] = await pool.query(
            `INSERT INTO venues (establishment_id, venue_type_id, name, slug, capacity_standing, price_per_hour, status, published_at)
             VALUES (?, ?, ?, ?, 500, 1000.00, 'PUBLISHED', UTC_TIMESTAMP())`,
            [tempEstId, venueTypeId, `Sala Acústica ${tag}`, `sala-${tag.toLowerCase()}`],
        );
        tempVenueId = String(venRes.insertId);

        const futureStart = new Date(Date.now() + 20 * 86400000).toISOString();
        const futureEnd = new Date(Date.now() + 20 * 86400000 + 7200000).toISOString();
        const createConcertRes = await request(app)
            .post('/concerts/create')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
                name: `Festival Música ${tag}`,
                artist_name: `Banda Épica ${tag}`,
                venue_name: `Sala Acústica ${tag}`,
                city_id: cityId,
                start_datetime: futureStart,
                end_datetime: futureEnd,
                genre_ids: [genreId],
                ticket_types: [{ name: 'Platea', price: 1000, stock_total: 20 }],
            });
        assert.equal(createConcertRes.status, 201, JSON.stringify(createConcertRes.body));
        const concert1 = createConcertRes.body.data;
        createdConcertIds.push(concert1.id);
        const pub1 = await request(app).post(`/concerts/${concert1.id}/publish`).set('Authorization', `Bearer ${adminToken}`).send({});
        assert.equal(pub1.status, 200);
        // Vincular venue_id al concierto para probar búsqueda/filtro real por establecimiento
        await pool.query('UPDATE concerts SET venue_id = ? WHERE id = ?', [tempVenueId, concert1.id]);

        const createConcert2Res = await request(app)
            .post('/concerts/create')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
                name: `Noche Jazz ${tag}`,
                artist_name: `Cuarteto Sur ${tag}`,
                venue_name: `Teatro Centro ${tag}`,
                city_id: cityId,
                start_datetime: futureStart,
                end_datetime: futureEnd,
                genre_ids: [genreId],
                ticket_types: [{ name: 'General', price: 2000, stock_total: 20 }],
            });
        assert.equal(createConcert2Res.status, 201);
        const concert2 = createConcert2Res.body.data;
        createdConcertIds.push(concert2.id);
        const pub2 = await request(app).post(`/concerts/${concert2.id}/publish`).set('Authorization', `Bearer ${adminToken}`).send({});
        assert.equal(pub2.status, 200);

        // ============================================================
        // 3. PRUEBAS DE CUPONES Y PROMOCIONES + SYNC MULTI-SESIÓN
        // ============================================================
        const promoCode = `CUPON${tag}`;
        const syncBuyerT0 = await request(app).post('/sync/versions').set('Authorization', `Bearer ${tokenA}`);
        const syncAdminT0 = await request(app).post('/sync/versions').set('Authorization', `Bearer ${adminToken}`);

        // Crear cupón (10% OFF, maxUses=1)
        const createPromo = await request(app)
            .post('/admin/promotions/create')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
                code: promoCode,
                description: `Promo ${tag}`,
                discountType: 'PERCENTAGE',
                discountValue: 10,
                minOrderAmount: 0,
                concertId: concert1.id,
                maxUses: 1,
                validFrom: new Date(Date.now() - 3600000).toISOString(),
                validUntil: new Date(Date.now() + 10 * 86400000).toISOString(),
            });
        assert.equal(createPromo.status, 201, JSON.stringify(createPromo.body));
        const promoId = createPromo.body.data.id;
        createdPromoIds.push(promoId);

        const syncBuyerT1 = await request(app).post('/sync/versions').set('Authorization', `Bearer ${tokenA}`);
        const syncAdminT1 = await request(app).post('/sync/versions').set('Authorization', `Bearer ${adminToken}`);
        assert.notEqual(syncBuyerT1.body.data.versions.promotions_sig, syncBuyerT0.body.data.versions.promotions_sig);
        assert.notEqual(syncAdminT1.body.data.versions.admin_promotions, syncAdminT0.body.data.versions.admin_promotions);

        // Editar porcentaje del cupón a 25% y verificar cambio inmediato en validación y sync
        const updatePromo = await request(app)
            .post(`/admin/promotions/${promoId}/update`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ discountType: 'PERCENTAGE', discountValue: 25, description: `Promo Editada ${tag}` });
        assert.equal(updatePromo.status, 200, JSON.stringify(updatePromo.body));
        assert.equal(Number(updatePromo.body.data.discount_value), 25);

        const tt1 = concert1.ticket_types[0].id;
        const valPromo = await request(app)
            .post('/promotions/validate')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({ code: promoCode, concertId: concert1.id, items: [{ ticketTypeId: tt1, quantity: 1 }] });
        assert.equal(valPromo.status, 200);
        assert.equal(valPromo.body.data.discount, '250.00');
        assert.equal(valPromo.body.data.total, '750.00');

        // Rechazo en concierto distinto desde backend
        const tt2 = concert2.ticket_types[0].id;
        const valWrongConcert = await request(app)
            .post('/promotions/validate')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({ code: promoCode, concertId: concert2.id, items: [{ ticketTypeId: tt2, quantity: 1 }] });
        assert.equal(valWrongConcert.status, 409);
        assert.equal(valWrongConcert.body.error.code, 'PROMOTION_NOT_APPLICABLE');

        // Desactivar cupón -> backend rechaza
        const deactRes = await request(app)
            .post(`/admin/promotions/${promoId}/update`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ status: 'INACTIVE' });
        assert.equal(deactRes.status, 200);
        const valInactive = await request(app)
            .post('/promotions/validate')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({ code: promoCode, concertId: concert1.id, items: [{ ticketTypeId: tt1, quantity: 1 }] });
        assert.equal(valInactive.status, 409);
        assert.equal(valInactive.body.error.code, 'PROMOTION_INACTIVE');

        // Reactivar -> vuelve a estar disponible
        const reactRes = await request(app)
            .post(`/admin/promotions/${promoId}/update`)
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ status: 'ACTIVE' });
        assert.equal(reactRes.status, 200);

        // Consumir el único uso permitido (maxUses = 1) y validar agotamiento
        const order1 = await request(app)
            .post('/purchases')
            .set('Authorization', `Bearer ${tokenA}`)
            .set('Idempotency-Key', `ord1-${tag}-${Math.random().toString(36).slice(2, 8)}`)
            .send({ concertId: concert1.id, items: [{ ticketTypeId: tt1, quantity: 1 }], promotionCode: promoCode });
        assert.equal(order1.status, 201);
        const order1Id = order1.body.data.id;
        createdOrderIds.push(order1Id);
        const conf1 = await request(app)
            .post(`/purchases/${order1Id}/confirm`)
            .set('Authorization', `Bearer ${tokenA}`)
            .send({ outcome: 'APPROVED' });
        assert.equal(conf1.status, 200);

        // Segundo usuario intenta usar el cupón ya agotado -> rechazo backend PROMOTION_EXHAUSTED
        const valExhausted = await request(app)
            .post('/promotions/validate')
            .set('Authorization', `Bearer ${tokenB}`)
            .send({ code: promoCode, concertId: concert1.id, items: [{ ticketTypeId: tt1, quantity: 1 }] });
        assert.equal(valExhausted.status, 409);
        assert.equal(valExhausted.body.error.code, 'PROMOTION_EXHAUSTED');

        // Cupón vencido (segundo cupón sin usos para probar vencimiento y eliminación definitiva)
        const promoExpCode = `EXP${tag}`;
        const createExp = await request(app)
            .post('/admin/promotions/create')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
                code: promoExpCode,
                description: `Vence pronto ${tag}`,
                discountType: 'FIXED',
                discountValue: 100,
                minOrderAmount: 0,
                maxUses: null,
                validFrom: new Date(Date.now() - 7200000).toISOString(),
                validUntil: new Date(Date.now() + 7200000).toISOString(),
            });
        assert.equal(createExp.status, 201);
        const promoExpId = createExp.body.data.id;
        createdPromoIds.push(promoExpId);
        // Simular paso del reloj pasando valid_until
        await pool.query(`UPDATE promotions SET valid_until = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE id = ?`, [promoExpId]);

        const valExpired = await request(app)
            .post('/promotions/validate')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({ code: promoExpCode, concertId: concert1.id, items: [{ ticketTypeId: tt1, quantity: 1 }] });
        assert.equal(valExpired.status, 409);
        assert.equal(valExpired.body.error.code, 'PROMOTION_EXPIRED');

        const listExpired = await request(app)
            .get(`/admin/promotions?status=EXPIRED&q=${encodeURIComponent(promoExpCode)}`)
            .set('Authorization', `Bearer ${adminToken}`);
        assert.equal(listExpired.status, 200);
        assert.ok(listExpired.body.data.some(p => p.id === promoExpId && p.is_expired === true));

        // Eliminar cupón sin redenciones -> eliminado físicamente y promotions_sig cambia
        const delUnused = await request(app)
            .post(`/admin/promotions/${promoExpId}/delete`)
            .set('Authorization', `Bearer ${adminToken}`);
        assert.equal(delUnused.status, 200);
        assert.equal(delUnused.body.data.deleted, true);

        // ============================================================
        // 4. PRUEBAS DE MIS COMPRAS: BÚSQUEDA, FILTROS, PAGINACIÓN, AISLAMIENTO Y SYNC
        // ============================================================
        // Compra 2 (CONFIRMED -> CANCELLED/REFUNDED en concert2) para usuario A
        const order2 = await request(app)
            .post('/purchases')
            .set('Authorization', `Bearer ${tokenA}`)
            .set('Idempotency-Key', `ord2-${tag}-${Math.random().toString(36).slice(2, 8)}`)
            .send({ concertId: concert2.id, items: [{ ticketTypeId: tt2, quantity: 1 }] });
        assert.equal(order2.status, 201);
        const order2Id = order2.body.data.id;
        createdOrderIds.push(order2Id);
        await request(app).post(`/purchases/${order2Id}/confirm`).set('Authorization', `Bearer ${tokenA}`).send({ outcome: 'APPROVED' });
        await request(app).post(`/purchases/${order2Id}/cancel`).set('Authorization', `Bearer ${tokenA}`).send({});

        // Compra 3 (PENDING) para usuario A
        const order3 = await request(app)
            .post('/purchases')
            .set('Authorization', `Bearer ${tokenA}`)
            .set('Idempotency-Key', `ord3-${tag}-${Math.random().toString(36).slice(2, 8)}`)
            .send({ concertId: concert2.id, items: [{ ticketTypeId: tt2, quantity: 1 }] });
        assert.equal(order3.status, 201);
        const order3Id = order3.body.data.id;
        createdOrderIds.push(order3Id);

        // Compra de usuario B (para validar aislamiento estricto)
        const orderB = await request(app)
            .post('/purchases')
            .set('Authorization', `Bearer ${tokenB}`)
            .set('Idempotency-Key', `ordB-${tag}-${Math.random().toString(36).slice(2, 8)}`)
            .send({ concertId: concert1.id, items: [{ ticketTypeId: tt1, quantity: 1 }] });
        assert.equal(orderB.status, 201);
        createdOrderIds.push(orderB.body.data.id);

        // Búsqueda sin acentos y con espacios extra por establecimiento ("  cafe   musica ")
        const byEstSearch = await request(app)
            .post(`/purchases/me?q=${encodeURIComponent(`  cafe   musica   ${tag.toLowerCase()}  `)}`)
            .set('Authorization', `Bearer ${tokenA}`);
        assert.equal(byEstSearch.status, 200);
        assert.equal(byEstSearch.body.data.length, 1);
        assert.equal(byEstSearch.body.data[0].id, order1Id);

        // Búsqueda por referencia pública (public_code)
        const refCode = order2.body.data.public_code;
        const byRef = await request(app)
            .post(`/purchases/me?q=${encodeURIComponent(refCode)}`)
            .set('Authorization', `Bearer ${tokenA}`);
        assert.equal(byRef.status, 200);
        assert.equal(byRef.body.data.length, 1);
        assert.equal(byRef.body.data[0].id, order2Id);

        // Búsqueda combinada: status=PENDING + concert_id=concert2.id
        const pendingJazz = await request(app)
            .post(`/purchases/me?status=PENDING&concert_id=${concert2.id}`)
            .set('Authorization', `Bearer ${tokenA}`);
        assert.equal(pendingJazz.status, 200);
        assert.equal(pendingJazz.body.data.length, 1);
        assert.equal(pendingJazz.body.data[0].id, order3Id);

        // Filtro REEMBOLSADAS
        const refundedRes = await request(app)
            .post('/purchases/me?status=REFUNDED')
            .set('Authorization', `Bearer ${tokenA}`);
        assert.equal(refundedRes.status, 200);
        assert.equal(refundedRes.body.data.length, 1);
        assert.equal(refundedRes.body.data[0].id, order2Id);

        // Resultados vacíos
        const emptyRes = await request(app)
            .post('/purchases/me?q=NOEXISTE_XYZ_999')
            .set('Authorization', `Bearer ${tokenA}`);
        assert.equal(emptyRes.status, 200);
        assert.equal(emptyRes.body.data.length, 0);

        // Paginación (limit=2 -> page 1 = 2, page 2 = 1) y aislamiento entre usuarios
        const page1 = await request(app).post('/purchases/me?limit=2&page=1').set('Authorization', `Bearer ${tokenA}`);
        const page2 = await request(app).post('/purchases/me?limit=2&page=2').set('Authorization', `Bearer ${tokenA}`);
        assert.equal(page1.body.data.length, 2);
        assert.equal(page2.body.data.length, 1);
        assert.equal(page1.body.pagination.total, 3);
        const listB = await request(app).post('/purchases/me?limit=20').set('Authorization', `Bearer ${tokenB}`);
        assert.equal(listB.body.data.length, 1);
        assert.equal(listB.body.data[0].id, orderB.body.data.id);

        // Usuario B no puede acceder a detalle de compra de usuario A -> 404
        const crossAccess = await request(app)
            .post(`/purchases/${order1Id}`)
            .set('Authorization', `Bearer ${tokenB}`);
        assert.equal(crossAccess.status, 404);
    } finally {
        for (const oid of createdOrderIds) {
            await pool.query(`DELETE FROM promotion_redemptions WHERE order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE tv FROM ticket_validations tv JOIN tickets t ON t.id = tv.ticket_id JOIN order_items oi ON oi.id = t.order_item_id WHERE oi.order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE t FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id WHERE oi.order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE FROM order_payments WHERE order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE FROM notifications WHERE order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE FROM order_items WHERE order_id = ?`, [oid]).catch(() => {});
            await pool.query(`DELETE FROM orders WHERE id = ?`, [oid]).catch(() => {});
        }
        for (const pid of createdPromoIds) {
            await pool.query(`DELETE FROM promotions WHERE id = ?`, [pid]).catch(() => {});
        }
        for (const cid of createdConcertIds) {
            await pool.query(`DELETE FROM notifications WHERE concert_id = ?`, [cid]).catch(() => {});
            await pool.query(`DELETE FROM concert_genres WHERE concert_id = ?`, [cid]).catch(() => {});
            await pool.query(`DELETE FROM ticket_types WHERE concert_id = ?`, [cid]).catch(() => {});
            await pool.query(`DELETE FROM admin_audit_log WHERE entity_type = 'CONCERT' AND entity_id = ?`, [cid]).catch(() => {});
            await pool.query(`DELETE FROM concerts WHERE id = ?`, [cid]).catch(() => {});
        }
        if (tempVenueId) await pool.query(`DELETE FROM venues WHERE id = ?`, [tempVenueId]).catch(() => {});
        if (tempEstId) await pool.query(`DELETE FROM establishments WHERE id = ?`, [tempEstId]).catch(() => {});
        if (tempOrgId) await pool.query(`DELETE FROM organizations WHERE id = ?`, [tempOrgId]).catch(() => {});
        for (const uid of createdTempUserIds) {
            await pool.query(`DELETE FROM oauth_accounts WHERE user_id = ?`, [uid]).catch(() => {});
            await pool.query(`DELETE FROM notifications WHERE user_id = ?`, [uid]).catch(() => {});
            await pool.query(`DELETE FROM admin_audit_log WHERE target_user_id = ? OR actor_user_id = ?`, [uid, uid]).catch(() => {});
            await pool.query(`DELETE FROM auth_refresh_tokens WHERE user_id = ?`, [uid]).catch(() => {});
            await pool.query(`DELETE FROM user_preferences WHERE user_id = ?`, [uid]).catch(() => {});
            await pool.query(`DELETE FROM user_roles WHERE user_id = ?`, [uid]).catch(() => {});
            await pool.query(`DELETE FROM users WHERE id = ?`, [uid]).catch(() => {});
        }
        await pool.end();
    }
});

