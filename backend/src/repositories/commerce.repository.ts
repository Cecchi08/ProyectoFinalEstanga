import { randomBytes } from 'node:crypto';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Row, Value, TicketRow, ConcertRow } from '../types/management.types.ts';
import type { PurchaseQuery, TicketQuery } from '../validators/commerce.schemas.ts';
import { NotificationsRepository } from './notifications.repository.ts';
import { ticketTypeSelect } from './management.repository.ts';
import { audit, type AuditEntry } from './audit.repository.ts';
import { PromotionsRepository } from './promotions.repository.ts';
import type { PromotionRow } from '../utils/promotion.util.ts';

export interface OrderKeyRow extends Row { id: string; request_hash: string | null }
export interface PurchaseRow extends Row {
    id: string;
    user_id: string;
    status: string;
    expires_at: Date | null;
    total: string;
    currency: string;
    promotion_id: string | null;
    promotion_code: string | null;
    subtotal: string | null;
    discount: string | null;
}
export type { PromotionRow };
export interface ItemRow extends Row { id: string; ticket_type_id: string; concert_id: string; quantity: number; unit_price: string }
export interface ScanRow extends Row { id: string; purchase_id: string; concert_id: string; status: string; used_at: Date | null }
export type ScanResult = 'ACCEPTED' | 'ALREADY_USED' | 'CANCELLED' | 'WRONG_CONCERT' | 'NOT_FOUND';

// La API mantiene el vocabulario "purchase" (compra); el esquema guarda órdenes en `orders`.
const effectiveStatus = `CASE WHEN o.status = 'PENDING' AND (o.expires_at IS NULL OR o.expires_at <= NOW())
    THEN 'EXPIRED' ELSE o.status END`;
const purchaseSelect = `SELECT o.id, o.public_code, o.user_id, ${effectiveStatus} AS status, o.expires_at, o.confirmed_at, o.cancelled_at,
    o.refund_status, o.refunded_at, o.created_at, o.total_amount AS total, o.currency,
    COALESCE(o.subtotal_amount, o.total_amount) AS subtotal, o.discount_amount AS discount, o.promotion_code,
    (SELECT c.id FROM order_items oi JOIN concerts c ON c.id = oi.concert_id WHERE oi.order_id = o.id LIMIT 1) AS concert_id,
    (SELECT c.title FROM order_items oi JOIN concerts c ON c.id = oi.concert_id WHERE oi.order_id = o.id LIMIT 1) AS concert_name,
    (SELECT c.status FROM order_items oi JOIN concerts c ON c.id = oi.concert_id WHERE oi.order_id = o.id LIMIT 1) AS concert_status,
    (SELECT c.artist_name FROM order_items oi JOIN concerts c ON c.id = oi.concert_id WHERE oi.order_id = o.id LIMIT 1) AS artist_name,
    (SELECT c.venue_name FROM order_items oi JOIN concerts c ON c.id = oi.concert_id WHERE oi.order_id = o.id LIMIT 1) AS venue_name,
    (SELECT e.id FROM order_items oi JOIN concerts c ON c.id = oi.concert_id LEFT JOIN venues v ON v.id = c.venue_id LEFT JOIN establishments e ON e.id = v.establishment_id WHERE oi.order_id = o.id LIMIT 1) AS establishment_id,
    (SELECT COALESCE(e.name, c.venue_name) FROM order_items oi JOIN concerts c ON c.id = oi.concert_id LEFT JOIN venues v ON v.id = c.venue_id LEFT JOIN establishments e ON e.id = v.establishment_id WHERE oi.order_id = o.id LIMIT 1) AS establishment_name,
    (SELECT c.starts_at FROM order_items oi JOIN concerts c ON c.id = oi.concert_id WHERE oi.order_id = o.id LIMIT 1) AS start_datetime,
    (SELECT c.ends_at FROM order_items oi JOIN concerts c ON c.id = oi.concert_id WHERE oi.order_id = o.id LIMIT 1) AS end_datetime,
    (SELECT MAX(al.created_at) FROM order_items oi JOIN admin_audit_log al ON al.entity_type = 'CONCERT' AND al.entity_id = oi.concert_id AND al.action = 'CONCERT_RESCHEDULED' WHERE oi.order_id = o.id) AS rescheduled_at
    FROM orders o`;
const ticketJoins = `FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id JOIN orders o ON o.id = oi.order_id
    JOIN ticket_types tt ON tt.id = t.ticket_type_id JOIN concerts c ON c.id = t.concert_id`;
const ticketSelect = `SELECT t.id, t.order_item_id AS purchase_item_id, t.owner_user_id, t.qr_token, t.status, t.used_at, t.created_at,
    o.id AS purchase_id, o.public_code AS purchase_public_code, ${effectiveStatus} AS purchase_status,
    o.confirmed_at AS purchase_confirmed_at, o.created_at AS purchase_created_at, o.cancelled_at AS purchase_cancelled_at,
    o.refund_status AS purchase_refund_status, o.refunded_at AS purchase_refunded_at,
    o.total_amount AS purchase_total, COALESCE(o.subtotal_amount, o.total_amount) AS purchase_subtotal,
    oi.unit_price, oi.quantity AS item_quantity,
    tt.id AS ticket_type_id, tt.name AS ticket_type_name,
    c.id AS concert_id, c.title AS concert_name, c.status AS concert_status, c.starts_at AS start_datetime, c.ends_at AS end_datetime,
    c.venue_id, c.venue_name, c.address_line AS venue_address,
    (SELECT MAX(al.created_at) FROM admin_audit_log al WHERE al.entity_type = 'CONCERT' AND al.entity_id = c.id AND al.action = 'CONCERT_RESCHEDULED') AS rescheduled_at,
    (SELECT al.details FROM admin_audit_log al WHERE ((al.entity_type = 'TICKET' AND al.entity_id = t.id AND al.action = 'TICKET_WITHDRAWN') OR (al.entity_type = 'ORDER' AND al.entity_id = o.id AND al.action = 'ORDER_REFUNDED')) ORDER BY al.id DESC LIMIT 1) AS cancellation_details,
    (SELECT al.created_at FROM admin_audit_log al WHERE ((al.entity_type = 'TICKET' AND al.entity_id = t.id AND al.action = 'TICKET_WITHDRAWN') OR (al.entity_type = 'ORDER' AND al.entity_id = o.id AND al.action = 'ORDER_REFUNDED')) ORDER BY al.id DESC LIMIT 1) AS cancellation_at
    ${ticketJoins}`;
const upcomingCondition = `(c.status <> 'FINISHED' AND COALESCE(c.ends_at, c.starts_at) >= UTC_TIMESTAMP())`;

export class CommerceRepository {
    readonly notifications: NotificationsRepository;
    readonly promotions: PromotionsRepository;
    constructor(private readonly connection: PoolConnection) {
        this.notifications = new NotificationsRepository(connection);
        this.promotions = new PromotionsRepository(connection);
    }
    async rows<T extends Row = Row>(sql: string, params: Value[] = []): Promise<T[]> {
        const [rows] = await this.connection.execute<RowDataPacket[]>(sql, params);
        return (rows as T[]).map(row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
            [key, value !== null && (key === 'id' || key.endsWith('_id')) ? String(value) : value])) as T);
    }
    async execute(sql: string, params: Value[] = []): Promise<number> {
        return (await this.connection.execute<ResultSetHeader>(sql, params))[0].affectedRows;
    }
    async now(): Promise<Date> { return (await this.rows('SELECT NOW() AS now'))[0].now as Date; }
    async type(id: string, lock = false): Promise<TicketRow | undefined> {
        return (await this.rows<TicketRow>(`${ticketTypeSelect} WHERE id = ?${lock ? ' FOR UPDATE' : ''}`, [id]))[0];
    }
    async concert(id: string): Promise<ConcertRow | undefined> {
        // Lock only the concert, not shared catalog rows; same parent-first order as Stage 3.
        return (await this.rows<ConcertRow>(`SELECT id, organizer_user_id AS organizer_id, title AS name, status,
            starts_at AS start_datetime, ends_at AS end_datetime FROM concerts WHERE id = ? FOR UPDATE`, [id]))[0];
    }
    /**
     * Calcula las unidades realmente comprometidas para un tipo de entrada:
     * - Entradas emitidas en estado `VALID` o `USED` pertenecientes a órdenes `CONFIRMED`
     *   (excluyendo entradas `CANCELLED` por arrepentimiento parcial o cancelación).
     * - Unidades reservadas temporalmente en órdenes `PENDING` todavía vigentes.
     * La primera lectura consistente ocurre después de bloquear concierto y tipo (`FOR UPDATE`).
     */
    async committed(typeId: string): Promise<number> {
        const row = (await this.rows(`SELECT
            (SELECT COUNT(*) FROM tickets t
             JOIN order_items oi ON oi.id = t.order_item_id
             JOIN orders o ON o.id = oi.order_id
             WHERE t.ticket_type_id = ? AND o.status = 'CONFIRMED' AND t.status IN ('VALID', 'USED'))
            +
            (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             WHERE oi.ticket_type_id = ? AND o.status = 'PENDING' AND o.expires_at > NOW()) AS quantity`, [typeId, typeId]))[0];
        return Number(row.quantity);
    }
    async reserve(userId: string, expires: Date, idempotencyKey: string, requestHash: string): Promise<string> {
        await this.execute(`INSERT INTO orders (public_code, user_id, buyer_email, buyer_name, status, expires_at, idempotency_key, request_hash)
            SELECT ?, id, email, NULLIF(TRIM(CONCAT_WS(' ', first_name, last_name)), ''), 'PENDING', ?, ?, ? FROM users WHERE id = ?`,
        [`O-${randomBytes(6).toString('hex').toUpperCase()}`, expires, idempotencyKey, requestHash, userId]);
        return String((await this.rows('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id'))[0].id);
    }
    // Scoped to the owner: another user's key never reaches this row.
    async byIdempotencyKey(userId: string, idempotencyKey: string, lock = false): Promise<OrderKeyRow | undefined> {
        return (await this.rows<OrderKeyRow>(`SELECT id, request_hash FROM orders WHERE user_id = ? AND idempotency_key = ?${lock ? ' FOR UPDATE' : ''}`, [userId, idempotencyKey]))[0];
    }
    async findPromotion(code: string, lock = false): Promise<PromotionRow | undefined> {
        return lock ? this.promotions.lock(code) : this.promotions.byCode(code);
    }
    async addItem(purchaseId: string, type: TicketRow, quantity: number): Promise<void> {
        await this.execute(`INSERT INTO order_items (order_id, ticket_type_id, concert_id, quantity, unit_price, line_total)
            VALUES (?, ?, ?, ?, ?, ? * ?)`, [purchaseId, type.id, type.concert_id, quantity, type.price, quantity, type.price]);
    }
    // One statement sets subtotal, discount and final total together, so chk_orders_amounts (subtotal - discount = total) holds.
    // discount is the amount computed by the service from the locked ticket prices; without a promotion it is 0.00 and no promotion is stored.
    async total(purchaseId: string, promotion?: { id: string; code: string; discount: string } | null): Promise<void> {
        await this.execute(`UPDATE orders o SET o.subtotal_amount = (SELECT COALESCE(SUM(oi.line_total), 0) FROM order_items oi WHERE oi.order_id = o.id),
            o.discount_amount = ?, o.promotion_id = ?, o.promotion_code = ?,
            o.total_amount = (SELECT COALESCE(SUM(oi.line_total), 0) FROM order_items oi WHERE oi.order_id = o.id) - ?
            WHERE o.id = ?`, [promotion?.discount ?? '0.00', promotion?.id ?? null, promotion?.code ?? null, promotion?.discount ?? '0.00', purchaseId]);
    }
    async purchase(id: string, ownerId?: string): Promise<PurchaseRow | undefined> {
        return (await this.rows<PurchaseRow>(`${purchaseSelect} WHERE o.id = ?${ownerId ? ' AND o.user_id = ?' : ''}`, ownerId ? [id, ownerId] : [id]))[0];
    }
    async lockPurchase(id: string): Promise<PurchaseRow | undefined> {
        return (await this.rows<PurchaseRow>(`SELECT id, user_id, status, expires_at, confirmed_at, created_at,
            total_amount AS total, COALESCE(subtotal_amount, total_amount) AS subtotal, currency, promotion_id, promotion_code
            FROM orders WHERE id = ? FOR UPDATE`, [id]))[0];
    }
    // Simulated payments only: an outcome and a reference, never card or bank data.
    async addPayment(purchase: PurchaseRow, payerId: string, status: 'APPROVED' | 'REJECTED'): Promise<string> {
        await this.execute(`INSERT INTO order_payments (order_id, payer_user_id, amount, currency, status, simulated_reference, processed_at)
            VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`, [purchase.id, payerId, purchase.total, purchase.currency, status,
            `SIM-${randomBytes(8).toString('hex').toUpperCase()}`]);
        return String((await this.rows('SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id'))[0].id);
    }
    async payments(purchaseId: string) {
        return (await this.rows(`SELECT id, amount, currency, status, provider, is_simulated, simulated_reference, processed_at, refunded_at, created_at
            FROM order_payments WHERE order_id = ? ORDER BY id`, [purchaseId])).map(payment => ({ ...payment, is_simulated: Boolean(payment.is_simulated) }));
    }
    // Cancelling a confirmed purchase returns its approved simulated payment. The order must already be CANCELLED (chk_orders_refunded).
    async refund(purchaseId: string): Promise<number> {
        const payments = await this.execute(`UPDATE order_payments SET status = 'REFUNDED', refunded_at = UTC_TIMESTAMP()
            WHERE order_id = ? AND status = 'APPROVED'`, [purchaseId]);
        await this.execute(`UPDATE orders SET refund_status = 'REFUNDED', refunded_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'CANCELLED'`, [purchaseId]);
        return payments;
    }
    audit(entry: AuditEntry) { return audit(this.connection, entry); }
    async items(id: string): Promise<ItemRow[]> {
        return this.rows<ItemRow>(`SELECT oi.id, oi.ticket_type_id, oi.quantity, oi.unit_price, oi.line_total, oi.concert_id,
            tt.name AS ticket_type_name, c.title AS concert_name, c.artist_name, c.venue_name, c.starts_at AS start_datetime
            FROM order_items oi JOIN ticket_types tt ON tt.id = oi.ticket_type_id LEFT JOIN concerts c ON c.id = oi.concert_id
            WHERE oi.order_id = ? ORDER BY oi.ticket_type_id`, [id]);
    }
    async purchases(userId: string, query: PurchaseQuery) {
        const where: string[] = ['o.user_id = ?'];
        const values: Value[] = [userId];
        if (query.q) {
            const terms = query.q.trim().split(/\s+/).filter(Boolean).slice(0, 6);
            for (const term of terms) {
                const pattern = `%${term}%`;
                where.push(`(
                    o.public_code LIKE ?
                    OR EXISTS (
                        SELECT 1 FROM order_items oi
                        JOIN concerts c ON c.id = oi.concert_id
                        LEFT JOIN venues v ON v.id = c.venue_id
                        LEFT JOIN establishments e ON e.id = v.establishment_id
                        WHERE oi.order_id = o.id
                          AND (
                            c.title LIKE ?
                            OR c.artist_name LIKE ?
                            OR COALESCE(c.venue_name, '') LIKE ?
                            OR COALESCE(v.name, '') LIKE ?
                            OR COALESCE(e.name, '') LIKE ?
                          )
                    )
                )`);
                values.push(pattern, pattern, pattern, pattern, pattern, pattern);
            }
        }
        if (query.status === 'CONFIRMED') {
            where.push("o.status = 'CONFIRMED'");
        } else if (query.status === 'PENDING') {
            where.push("o.status = 'PENDING' AND o.expires_at > NOW()");
        } else if (query.status === 'CANCELLED') {
            where.push("o.status = 'CANCELLED'");
        } else if (query.status === 'REFUNDED') {
            where.push("o.refund_status = 'REFUNDED'");
        } else if (query.status === 'EXPIRED') {
            where.push("(o.status = 'EXPIRED' OR (o.status = 'PENDING' AND (o.expires_at IS NULL OR o.expires_at <= NOW())))");
        }
        if (query.concert_id) {
            where.push('EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.concert_id = ?)');
            values.push(query.concert_id);
        }
        if (query.establishment_id) {
            where.push(`EXISTS (SELECT 1 FROM order_items oi JOIN concerts c ON c.id = oi.concert_id
                JOIN venues v ON v.id = c.venue_id WHERE oi.order_id = o.id AND v.establishment_id = ?)`);
            values.push(query.establishment_id);
        }
        if (query.date_from) {
            where.push('o.created_at >= ?');
            values.push(query.date_from);
        }
        if (query.date_to) {
            where.push('o.created_at <= ?');
            values.push(query.date_to);
        }
        const clause = where.join(' AND ');
        const total = Number((await this.rows(`SELECT COUNT(*) AS total FROM orders o WHERE ${clause}`, values))[0].total);
        const data = await this.rows(`${purchaseSelect} WHERE ${clause} ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?`,
            [...values, String(query.limit), String((query.page - 1) * query.limit)]);
        const concertsFacet = await this.rows(
            `SELECT DISTINCT c.id, c.title AS name FROM orders o
             JOIN order_items oi ON oi.order_id = o.id
             JOIN concerts c ON c.id = oi.concert_id
             WHERE o.user_id = ? ORDER BY c.title ASC, c.id ASC`,
            [userId],
        );
        const establishmentsFacet = await this.rows(
            `SELECT DISTINCT e.id, e.name FROM orders o
             JOIN order_items oi ON oi.order_id = o.id
             JOIN concerts c ON c.id = oi.concert_id
             JOIN venues v ON v.id = c.venue_id
             JOIN establishments e ON e.id = v.establishment_id
             WHERE o.user_id = ? ORDER BY e.name ASC, e.id ASC`,
            [userId],
        );
        return { data, total, facets: { concerts: concertsFacet, establishments: establishmentsFacet } };
    }
    async setPurchaseStatus(id: string, status: 'EXPIRED' | 'CANCELLED'): Promise<void> {
        // chk_orders_cancelled requires cancelled_at for CANCELLED.
        await this.execute(`UPDATE orders SET status = ?, cancelled_at = IF(? = 'CANCELLED', COALESCE(cancelled_at, NOW()), cancelled_at)
            WHERE id = ?`, [status, status, id]);
    }
    // Confirma una orden PENDING solo si su reserva temporal todavía no venció.
    async confirm(id: string): Promise<number> {
        return this.execute(`UPDATE orders SET status = 'CONFIRMED', confirmed_at = NOW()
            WHERE id = ? AND status = 'PENDING' AND expires_at > NOW()`, [id]);
    }
    // Mantiene sincronizado ticket_types.quantity_sold con las órdenes confirmadas (el caller posee el lock).
    async sold(item: ItemRow, sign: 1 | -1): Promise<void> {
        await this.execute('UPDATE ticket_types SET quantity_sold = quantity_sold + ? WHERE id = ?', [sign * item.quantity, item.ticket_type_id]);
    }
    // Persiste en MySQL (tabla `tickets`) la entrada emitida junto con su token QR único y estado VALID.
    async addTicket(item: ItemRow, ownerId: string, token: string): Promise<void> {
        await this.execute(`INSERT INTO tickets (order_item_id, concert_id, ticket_type_id, owner_user_id, qr_token, status)
            VALUES (?, ?, ?, ?, ?, 'VALID')`, [item.id, item.concert_id, item.ticket_type_id, ownerId, token]);
    }
    // Obtiene y bloquea las entradas asociadas a una orden para validar cancelaciones/reembolsos.
    async purchaseTickets(id: string): Promise<Row[]> {
        return this.rows(`SELECT id, used_at FROM tickets WHERE order_item_id IN
            (SELECT id FROM order_items WHERE order_id = ?) ORDER BY id FOR UPDATE`, [id]);
    }
    // Libera stock de una cantidad específica de entradas anuladas (el caller posee el lock).
    async releaseStockCount(ticketTypeId: string, count: number): Promise<void> {
        if (count <= 0) return;
        await this.execute('UPDATE ticket_types SET quantity_sold = GREATEST(0, CAST(quantity_sold AS SIGNED) - ?) WHERE id = ?', [count, ticketTypeId]);
    }
    async activeItemTicketCounts(orderId: string): Promise<Map<string, number>> {
        const rows = await this.rows<{ order_item_id: string; active_count: number }>(
            `SELECT t.order_item_id, COUNT(*) AS active_count FROM tickets t
             JOIN order_items oi ON oi.id = t.order_item_id
             WHERE oi.order_id = ? AND t.status <> 'CANCELLED'
             GROUP BY t.order_item_id`,
            [orderId],
        );
        return new Map(rows.map(row => [String(row.order_item_id), Number(row.active_count)]));
    }
    async activeOrderTicketCount(orderId: string): Promise<number> {
        const row = (await this.rows<{ total: number }>(
            `SELECT COUNT(*) AS total FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id
             WHERE oi.order_id = ? AND t.status IN ('VALID', 'USED')`,
            [orderId],
        ))[0];
        return Number(row?.total ?? 0);
    }
    async lockTicketForWithdrawal(id: string): Promise<Row | undefined> {
        return (await this.rows(
            `SELECT t.id, t.order_item_id, t.concert_id, t.ticket_type_id, t.owner_user_id, t.status, t.used_at, t.created_at,
                oi.order_id AS purchase_id, oi.unit_price, oi.quantity AS item_quantity
             FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id
             WHERE t.id = ? FOR UPDATE`,
            [id],
        ))[0];
    }
    async cancelSingleTicket(id: string): Promise<number> {
        return this.execute(`UPDATE tickets SET status = 'CANCELLED' WHERE id = ? AND status = 'VALID' AND used_at IS NULL`, [id]);
    }
    async hasTicketWithdrawalAudit(ticketId: string): Promise<boolean> {
        return (await this.rows(
            `SELECT id FROM admin_audit_log WHERE entity_type = 'TICKET' AND entity_id = ? AND action = 'TICKET_WITHDRAWN' LIMIT 1`,
            [ticketId],
        )).length > 0;
    }
    async insertSystemNotification(userId: string, orderId: string, concertId: string, title: string, message: string): Promise<void> {
        await this.execute(
            `INSERT INTO notifications (user_id, type, concert_id, order_id, title, body) VALUES (?, 'SYSTEM', ?, ?, ?, ?)`,
            [userId, concertId, orderId, title.slice(0, 200), message.slice(0, 1000)],
        );
    }
    // Anula todas las entradas/QR de una orden cancelada o reembolsada.
    async invalidateTickets(id: string): Promise<void> {
        await this.execute(`UPDATE tickets t JOIN order_items oi ON oi.id = t.order_item_id
            SET t.status = 'CANCELLED' WHERE oi.order_id = ?`, [id]);
    }
    // Lista paginada de entradas del usuario autenticado separada en próximas (cronológica) e historial (más recientes primero).
    async tickets(userId: string, query: TicketQuery) {
        const where: string[] = ['o.user_id = ?'];
        if (query.section === 'upcoming') where.push(upcomingCondition);
        if (query.section === 'history') where.push(`NOT ${upcomingCondition}`);
        const clause = where.join(' AND ');
        const total = Number((await this.rows(`SELECT COUNT(*) AS total ${ticketJoins} WHERE ${clause}`, [userId]))[0].total);
        const orderBy = query.section === 'upcoming'
            ? 'c.starts_at ASC, t.id ASC'
            : query.section === 'history'
              ? 'c.starts_at DESC, t.id DESC'
              : `${upcomingCondition} DESC, CASE WHEN ${upcomingCondition} THEN c.starts_at END ASC, c.starts_at DESC, t.id DESC`;
        const data = await this.rows(`${ticketSelect} WHERE ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
            [userId, String(query.limit), String((query.page - 1) * query.limit)]);
        return { data, total };
    }
    // Devuelve el detalle de una entrada puntual (filtrando por dueño cuando no es admin).
    async ticket(id: string, ownerId?: string): Promise<Row | undefined> {
        return (await this.rows(`${ticketSelect} WHERE t.id = ?${ownerId ? ' AND o.user_id = ?' : ''}`, ownerId ? [id, ownerId] : [id]))[0];
    }
    // Busca una entrada por su token QR escaneado para validarla en puerta.
    async scan(token: string): Promise<ScanRow | undefined> {
        return (await this.rows<ScanRow>(`SELECT t.id, oi.order_id AS purchase_id, t.concert_id, t.status, t.used_at
            FROM tickets t JOIN order_items oi ON oi.id = t.order_item_id WHERE t.qr_token = ?`, [token]))[0];
    }
    // Verifica si el usuario staff está asignado al concierto.
    async assigned(concertId: string, userId: string): Promise<boolean> {
        return (await this.rows('SELECT user_id FROM concert_staff WHERE concert_id = ? AND user_id = ? FOR SHARE', [concertId, userId])).length > 0;
    }
    // Marca la entrada como USED de forma atómica solo si seguía VALID y sin fecha de uso.
    async useTicket(id: string, userId: string): Promise<number> {
        return this.execute(`UPDATE tickets SET status = 'USED', used_at = NOW(), validated_by_user_id = ?
            WHERE id = ? AND status = 'VALID' AND used_at IS NULL`, [userId, id]);
    }
    // Registro de auditoría de cada escaneo QR, incluidos los rechazados; guarda únicamente el token escaneado.
    async logScan(concertId: string, ticketId: string | null, token: string, result: ScanResult, userId: string): Promise<void> {
        await this.execute(`INSERT INTO ticket_validations (ticket_id, concert_id, scanned_token, result, validated_by_user_id)
            SELECT ?, id, ?, ?, ? FROM concerts WHERE id = ?`, [ticketId, token.slice(0, 255), result, userId, concertId]);
    }
}
