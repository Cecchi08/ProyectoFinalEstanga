-- ============================================================================
-- Migración versionada: Normalización e Integridad Referencial 3FN — Venti
-- Fecha: 2026-11-27
-- IMPORTANTE: Este archivo NO debe ejecutarse automáticamente contra Aiven ni producción
-- sin respaldo previo, ventana de mantenimiento y validación de los checks de Sección 0.
-- NOTA DE IDEMPOTENCIA: En MySQL 8.4 las sentencias `ALTER TABLE ... ADD CONSTRAINT`
-- y `ADD CHECK` NO son idempotentes si se re-ejecutan; verificar primero Sección 0 = 0
-- y ejecutar una sola vez (ante fallo parcial, revertir manualmente con Sección 4).
-- ============================================================================

USE venti;

-- ----------------------------------------------------------------------------
-- SECCIÓN 0: PRE-VALIDACIÓN DE SOLO LECTURA (EJECUTAR ANTES DEL ALTER TABLE)
-- Todas las consultas deben devolver 0 filas/conteo = 0 antes de aplicar restricciones.
-- ----------------------------------------------------------------------------

-- 0.1 Verificar correspondencia estricta entre tickets y su order_item padre:
SELECT COUNT(*) AS anomalias_tickets_order_items
FROM tickets t
JOIN order_items oi ON oi.id = t.order_item_id
WHERE t.ticket_type_id <> oi.ticket_type_id OR t.concert_id <> oi.concert_id;

-- 0.2 Verificar correspondencia organización <-> servicio ofertado en service_quotes:
SELECT COUNT(*) AS anomalias_service_quotes_org
FROM service_quotes sq
JOIN service_offerings so ON so.id = sq.offering_id
WHERE sq.organization_id <> so.organization_id;

-- 0.3 Verificar coincidencia entre promotion_id y snapshot promotion_code en orders:
SELECT COUNT(*) AS anomalias_orders_promotions
FROM orders o
JOIN promotions p ON p.id = o.promotion_id
WHERE o.promotion_id IS NOT NULL AND o.promotion_code <> p.code;

-- 0.4 Verificar consistencia aritmética en quote_items y service_quote_items:
SELECT COUNT(*) AS anomalias_quote_items
FROM quote_items
WHERE line_total <> ROUND(quantity * unit_price, 2);

SELECT COUNT(*) AS anomalias_service_quote_items
FROM service_quote_items
WHERE line_total <> ROUND(quantity * unit_price, 2);

-- ----------------------------------------------------------------------------
-- SECCIÓN 1: CLAVES ÚNICAS COMPUESTAS Y FKS DE INTEGRIDAD ESTRICTA
-- ----------------------------------------------------------------------------

-- 1.1 Garantizar que cada ticket coincida siempre con el concert_id y ticket_type_id del order_item asociado:
ALTER TABLE order_items
    ADD CONSTRAINT uq_order_items_id_type_concert UNIQUE (id, ticket_type_id, concert_id);

ALTER TABLE tickets
    ADD CONSTRAINT fk_tickets_order_item_strict
        FOREIGN KEY (order_item_id, ticket_type_id, concert_id)
        REFERENCES order_items (id, ticket_type_id, concert_id)
        ON DELETE RESTRICT
        ON UPDATE RESTRICT;

-- 1.2 Garantizar que toda cotización de servicio apunte a un offering de la misma organización:
ALTER TABLE service_offerings
    ADD CONSTRAINT uq_service_offerings_id_org UNIQUE (id, organization_id);

ALTER TABLE service_quotes
    ADD CONSTRAINT fk_service_quotes_offering_org
        FOREIGN KEY (offering_id, organization_id)
        REFERENCES service_offerings (id, organization_id)
        ON DELETE RESTRICT
        ON UPDATE RESTRICT;

-- 1.3 Vincular estrictamente (promotion_id, promotion_code) con promotions (id, code) cuando promotion_id no es NULL:
ALTER TABLE promotions
    ADD CONSTRAINT uq_promotions_id_code UNIQUE (id, code);

ALTER TABLE orders
    ADD CONSTRAINT fk_orders_promotion_id_code
        FOREIGN KEY (promotion_id, promotion_code)
        REFERENCES promotions (id, code)
        ON DELETE RESTRICT
        ON UPDATE RESTRICT;

-- ----------------------------------------------------------------------------
-- SECCIÓN 2: REGLAS ARITMÉTICAS CHECK EN DETALLES DE PRESUPUESTOS
-- ----------------------------------------------------------------------------

ALTER TABLE quote_items
    ADD CONSTRAINT chk_quote_items_line_total
        CHECK (line_total = ROUND(quantity * unit_price, 2));

ALTER TABLE service_quote_items
    ADD CONSTRAINT chk_service_quote_items_line_total
        CHECK (line_total = ROUND(quantity * unit_price, 2));

-- ----------------------------------------------------------------------------
-- SECCIÓN 3: NOTAS DE DISEÑO SOBRE SNAPSHOTS HISTÓRICOS JUSTIFICADOS (3FN)
-- ----------------------------------------------------------------------------
-- 1) orders.buyer_email / orders.buyer_name: snapshot histórico inmutable del comprador
--    o invitado al emitir el comprobante; evita que ediciones de perfil alteren recibos históricos.
-- 2) concerts.venue_name / address_line / city_id: permite publicar eventos en locaciones
--    externas sin registro en venues y preserva la dirección pactada frente a cambios posteriores.

-- ----------------------------------------------------------------------------
-- SECCIÓN 4: PLAN DE REVERSIÓN (ROLLBACK MANUAL)
-- ----------------------------------------------------------------------------
-- ALTER TABLE service_quote_items DROP CHECK chk_service_quote_items_line_total;
-- ALTER TABLE quote_items DROP CHECK chk_quote_items_line_total;
-- ALTER TABLE orders DROP FOREIGN KEY fk_orders_promotion_id_code;
-- ALTER TABLE promotions DROP INDEX uq_promotions_id_code;
-- ALTER TABLE service_quotes DROP FOREIGN KEY fk_service_quotes_offering_org;
-- ALTER TABLE service_offerings DROP INDEX uq_service_offerings_id_org;
-- ALTER TABLE tickets DROP FOREIGN KEY fk_tickets_order_item_strict;
-- ALTER TABLE order_items DROP INDEX uq_order_items_id_type_concert;

