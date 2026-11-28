# Guía de Defensa Académica — Proyecto Venti

Esta guía está preparada para responder preguntas exigentes de tribunal sobre arquitectura, base de datos, seguridad, concurrencia, decisiones de diseño y demostración en vivo.

---

## 1. Pitch estructurado de presentación (3–5 minutos)

1. **Problema y dominio**: Venti centraliza en un único ecosistema tres caras de la industria de eventos en vivo: el organizador que arma recitales y gestiona staff/estadísticas, los establecimientos y proveedores de servicios que cotizan/alquilan espacios o prestaciones, y los compradores con entradas digitales QR protegidas y derecho de arrepentimiento.
2. **Arquitectura técnica**: Frontend unificado React Native + Expo SDK 57 (Web en Vercel + APK nativo vía EAS), API Node.js + Express 5 + TypeScript desplegada en Vercel Serverless, y MySQL 8.4 en Aiven como fuente única de verdad transaccional.
3. **Puntos fuertes diferenciales**:
   - Control de concurrencia real en InnoDB (`FOR UPDATE` en orden determinista + reintentos `ER_LOCK_DEADLOCK` + idempotencia con `Idempotency-Key`).
   - Seguridad adaptada a serverless sin estado en memoria compartido: tokens OAuth PKCE/CSRF efímeros en `oauth_ephemeral_tokens` (hash SHA-256 + consumo atómico) y `express-rate-limit` compartido en `rate_limits` con política fail-closed (`503`) en producción.
   - Cumplimiento normativo local (Ley 24.240 / CCyC art. 1110 / Disp. 954/2025) con botón de arrepentimiento por entrada individual y liberación inmediata de stock.
   - Integridad relacional 3FN reforzada en motor mediante FKs compuestas y cláusulas `CHECK`.

---

## 2. Posibles preguntas difíciles del tribunal y respuestas técnicas exactas

### P1. ¿Por qué no usar Redis para rate limiting y estado OAuth en Vercel Serverless?
**Respuesta**: En Vercel Serverless cada invocación puede ejecutarse en un contenedor aislado distinto; un `Map` en memoria no comparte estado entre instancias ni sobrevive cold starts. Como el sistema ya cuenta con una conexión gestionada y transaccional a MySQL 8.4 en Aiven, implementar `OAuthEphemeralStore` (`oauth_ephemeral_tokens`) y `MysqlRateLimitStore` (`rate_limits`) sobre InnoDB resuelve consistencia multi-instancia con atomicidad `FOR UPDATE` / `ON DUPLICATE KEY UPDATE` sin agregar un nuevo servicio externo ni costos/credenciales operativas adicionales. En producción (`NODE_ENV=production`), ambos almacenes fallan cerrado (`503 SECURITY_STORAGE_UNAVAILABLE`) ante fallas de tabla o conectividad en lugar de degradar silenciosamente a memoria.

### P2. ¿Cómo garantizan que dos usuarios no compren la misma última entrada ni reserven el mismo horario de sala simultáneamente?
**Respuesta**:
- **Entradas**: Dentro de `db.transaction`, `CommerceService.create` bloquea primero el concierto (`FOR UPDATE`) y luego cada `ticket_type` ordenado ascendentemente por ID para eliminar deadlocks por cruce de locks. Recién con el lock tomado calcula `committed` (entradas confirmadas válidas/usadas + órdenes pendientes no expiradas) e inserta la orden. Además exige `Idempotency-Key` con hash del pedido para absorber reintentos de red móviles.
- **Reservas de salas**: `MarketplaceService` bloquea el espacio/establecimiento, verifica solapamientos contra `venue_occupancies` y bloques horarios activos, y envuelve las escrituras críticas en `retryDeadlock` ante `ER_LOCK_DEADLOCK`. Todo fue probado en concurrencia real (`Promise.allSettled`) contra MySQL 8.0.46.

### P3. En `orders` y `concerts` existen columnas redundantes como `buyer_email`, `buyer_name` o `concerts.venue_name`. ¿Viola esto la Tercera Forma Normal (3FN)?
**Respuesta**: No, son **snapshots históricos justificados de dominio**. Si un comprador edita su nombre o email después de comprar, el comprobante emitido de la orden histórica no debe reescribirse retroactivamente. Del mismo modo, un concierto puede celebrarse en una locación externa no dada de alta en `venues`, o un venue puede cambiar su nombre/dirección meses después sin alterar la historia de conciertos pasados. En contraste, donde la redundancia sí podía provocar inconsistencias derivadas —como `(order_item_id, ticket_type_id, concert_id)` en `tickets`, `(offering_id, organization_id)` en `service_quotes`, `(promotion_id, promotion_code)` en `orders` y `line_total` en ítems de presupuesto— aplicamos restricciones físicas `FOREIGN KEY` compuestas y `CHECK` en Aiven (`20261127_normalizacion_integridad_3fn.sql`).

### P4. ¿Cómo evitan escalación de privilegios y accesos indebidos (IDOR / QR leaks)?
**Respuesta**:
- El registro público `/auth/register` asigna únicamente `COMPRADOR`; cualquier perfil comercial o de organizador pasa por `profile_requests` en estado `PENDING` hasta aprobación de un `ADMIN` auditada en `admin_audit_log`.
- El endpoint administrativo de entradas (`/admin/users/:id/tickets`) retorna solo metadatos operativos y omite `qr_token` para que ni un administrador pueda usar o copiar un QR ajeno.
- El rol `STAFF` solo puede validar QRs en conciertos donde exista una fila explícita en `concert_staff`, y las rutas privadas filtran recursos por `user_id` o membresía de organización verificada en backend.

### P5. ¿Cómo funciona la detección de cambios en tiempo real sin WebSockets?
**Respuesta**: Dado que Vercel Serverless Functions no mantienen conexiones WebSocket persistentes, implementamos un protocolo liviano de versionado por dominio (`POST /sync/versions` + `SyncEngine` en el cliente). El backend calcula huellas `COUNT + MAX(updated_at) + BIT_XOR(CRC32(...))` segmentadas por recurso (`concerts`, `marketplace`, `promotions_sig`, `purchases`, `tickets`, `me`, `notifications`, etc.) y el cliente invalida y refresca únicamente las vistas cuyos dominios cambiaron. Además, el CRC32 de conciertos incluye campos editables para no perder modificaciones ocurridas dentro del mismo segundo (`DATETIME`).

### P6. ¿Qué ocurre si vence una reserva temporal (`HOLD`) o se aplica un cupón que se agota antes de confirmar el pago?
**Respuesta**:
- Si un cupón se agota antes del paso `/purchases/:id/confirm`, el cupón aún no había incrementado `current_uses` (solo se consume al confirmar); `CommerceService.transition` marca la orden `CANCELLED` y libera inmediatamente las entradas sin esperar 15 minutos, informando al usuario con HTTP `409`.
- Si un `HOLD` de establecimiento caducó antes de pagarse o aceptarse, el backend realiza expiración perezosa transaccional (`EXPIRED`), reembolsa cualquier pago simulado asociado y registra la transición en `reservation_status_history`.

---

## 3. Guion sugerido de demostración paso a paso

1. **Cartelera pública y filtros**: ingresar sin sesión o como `COMPRADOR`, filtrar conciertos por ciudad/género/texto `q` y mostrar estado/capacidad.
2. **Registro, roles y seguridad**: mostrar que un registro estándar solo otorga `COMPRADOR` y que un rol comercial queda como solicitud pendiente en el panel de `ADMIN` (y cómo se aprueba con auditoría).
3. **Compra con cupón e idempotencia + QR + Arrepentimiento parcial**:
   - Comprar 2 entradas aplicando un cupón válido.
   - Confirmar pago simulado -> mostrar emisión de 2 QRs independientes.
   - Ejercer arrepentimiento parcial sobre 1 de las 2 entradas -> verificar que su QR queda `CANCELLED`, el otro sigue `VALID` y el stock disponible aumenta en 1.
4. **Sincronización multi-sesión**: con dos sesiones abiertas (ej. Organizador en Web y Comprador en APK/otra ventana), editar o cancelar un evento y mostrar la actualización automática por `SyncEngine`.
5. **Validación en puerta (Staff)**: escanear o validar el código de la entrada `VALID` como usuario asignado en `concert_staff` -> verificar transición a `USED` y rechazo ante segundo escaneo (`ALREADY_USED`) o ante evento cancelado.
6. **Marketplace / Espacios**: mostrar solicitud de reserva/presupuesto, bloqueo de solapamiento horario y panel de estadísticas netas.

