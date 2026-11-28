# Documentación Técnica — Proyecto Venti

## 1. Arquitectura general

**Venti** adopta una arquitectura cliente-servidor desacoplada pensada para despliegue serverless en Vercel, app móvil híbrida con Expo y persistencia transaccional en MySQL 8.4 (Aiven):

```text
[ Cliente Web (Expo Web / Vercel) ]   [ App Mobile Android / iOS (Expo / EAS) ]
                 |                                      |
                 +------------------+-------------------+
                                    | HTTP/JSON (HTTPS + Bearer JWT / Refresh Token / PKCE)
                                    v
             [ Backend Express 5 Serverless (Vercel: backend/api/index.js) ]
                 |  - Helmet, CORS, Rate Limit compartido (rate_limits)
                 |  - OAuth 2.0 multi-instancia (oauth_ephemeral_tokens)
                 |  - Validación Zod + RBAC granular por permisos
                 v
                 [ Repositorios mysql2/promise (Transacciones ACID + FOR UPDATE) ]
                                    | TLS / MYSQL_PUBLIC_URL
                                    v
                       [ MySQL 8.4 Aiven (base `venti`) ]
```

---

## 2. Estructura real del repositorio

### 2.1 Backend (`backend/`)
- **`api/index.js`**: adaptador de entrada para Vercel Serverless; carga `src/server.js` de forma segura capturando fallos de inicialización.
- **`src/app.js`**: configura Express 5 (`trust proxy = 1`), `helmet`, CORS, límite JSON `16kb`, instancia servicios y monta en `/api/*` y raíz todos los enrutadores de dominio.
- **`src/config/`**: validación estricta de entorno con Zod (`env.config.js`), pool MySQL (`db.config.js` basado exclusivamente en `MYSQL_PUBLIC_URL` y TLS) y proveedores OAuth (`oauth.config.js`).
- **`src/middlewares/`**: autenticación JWT (`auth.middleware.js`), validación Zod (`validation.middleware.js`) y manejo centralizado de errores (`error.middleware.js`).
- **`src/routes/`**: `auth.routes.js`, `management.routes.ts`, `commerce.routes.ts`, `participation.routes.ts`, `recommendations.routes.ts`, `notifications.routes.ts`, `statistics.routes.ts`, `marketplace.routes.ts`, `admin.routes.ts`, `artists.routes.ts`, `services.routes.ts`, `sync.routes.ts`.
- **`src/controllers/`**, **`src/services/`**, **`src/repositories/`**, **`src/validators/`**: separación en capas (Controlador HTTP -> Reglas de negocio y límites de transacción ACID -> Consultas parametrizadas SQL -> Esquemas Zod).
- **`src/utils/`**:
  - `oauth-store.util.js`: `OAuthEphemeralStore` con almacenamiento de hashes SHA-256 en `oauth_ephemeral_tokens`, reloj autoritativo `UTC_TIMESTAMP()` y bloqueo `FOR UPDATE` para consumo único atómico.
  - `rate-limit-store.util.js`: `MysqlRateLimitStore` compatible con `express-rate-limit` v8 sobre `rate_limits` mediante `INSERT ... ON DUPLICATE KEY UPDATE` atómico.
  - `access.util.js`, `jwt.util.js`, `money.util.ts`, `promotion.util.ts`, `qr.util.ts`, `withdrawal.util.ts`, `token.util.js`, `app-error.util.js`.
- **`migrations/`**:
  - `20261127_serverless_oauth_and_ratelimit.sql`
  - `20261127_normalizacion_integridad_3fn.sql`
- **`scripts/`**: utilidades operativas (`db-check.js`, `db-backup.mjs`, `db-migrate.mjs`, `check.js`, `demo-seed.mjs`, `demo-unseed.mjs`).

### 2.2 Frontend (`frontend/`)
- **`app/`**: enrutamiento basado en archivos con Expo Router (`_layout.tsx`, `index.tsx`, `(auth)/`, `(app)/`, `+not-found.tsx`).
- **`src/contexts/`**: gestión de estado de sesión (`AuthContext.tsx`), preferencias/tema (`PreferencesContext.tsx`) y notificaciones (`NotificationsContext.tsx`).
- **`src/services/`**: cliente HTTP con manejo automático de refresh tokens y desfase horario del servidor (`http.ts`), y motor de sincronización incremental por versiones de dominio (`syncEngine.ts` contra `POST /sync/versions`).
- **`src/features/`**: módulos funcionales de `admin/`, `artists/`, `auth/`, `concerts/`, `discover/`, `marketplace/`, `notifications/`, `organizer/`, `purchases/`, `services/`, `staff/`, `statistics/`, `tickets/`.
- **`src/components/`**: arquitectura visual común (`Shell.tsx`, `Root.tsx`, `AuthLayout.tsx`, `DateTimeField.tsx`, `Select.tsx`, `theme.ts`, `ui/index.tsx`).

---

## 3. Modelo de seguridad y control de acceso (RBAC + OAuth)

### 3.1 Autenticación e intercambio de sesión
- **Access Token**: JWT firmado de corta duración (`15m` por defecto).
- **Refresh Token**: token opaco rotado en cada `/auth/refresh`, persistido por hash en `auth_refresh_tokens` y revocable en `/auth/logout` o ante reutilización/compromiso.
- **Registro público (`/auth/register`)**: asigna **exclusivamente** el rol `COMPRADOR`. Si el usuario solicita roles operativos (`ORGANIZADOR`, `ESTABLECIMIENTO`, `EMPRESA_SERVICIOS`), la solicitud se registra en `profile_requests` en estado `PENDING` para aprobación administrativa.
- **OAuth 2.0 + PKCE + Bindings entre instancias**: soporta Google, GitHub y Facebook (estándar y Login for Business con `FACEBOOK_CONFIG_ID`). Los flujos (`FLOW`) y códigos temporales (`HANDOFF`) persisten su hash SHA-256 en `oauth_ephemeral_tokens` con expiración por `UTC_TIMESTAMP()`. En `NODE_ENV=production`, ausencia de tabla o caída de MySQL falla cerrado con HTTP `503 SECURITY_STORAGE_UNAVAILABLE`. La auto-vinculación de cuentas OAuth por email se bloquea si cualquiera de las dos partes carece de verificación de correo.

### 3.2 Roles y permisos
- `COMPRADOR`: compra de entradas, historial propio, lectura/QR de entradas propias, botón de arrepentimiento y perfil/preferencias.
- `ARTISTA`: gestión de perfil artístico y respuesta a propuestas contractuales.
- `ORGANIZADOR`: creación/gestión de recitales, tipos de entrada, asignación de personal (`concert_staff`), solicitud de presupuestos/reservas y estadísticas propias.
- `ESTABLECIMIENTO`: organizaciones proveedoras de espacios, sedes, salas, bloqueos horarios, respuesta a presupuestos y gestión de reservas.
- `EMPRESA_SERVICIOS`: catálogo de servicios para eventos y presupuestos.
- `STAFF`: validación de ingresos QR (`tickets.validate`) restringida únicamente a los conciertos donde figure asignado en `concert_staff`.
- `ADMIN`: gestión de usuarios, aprobación de solicitudes comerciales, cupones globales, auditoría (`admin_audit_log`), estadísticas globales y vista de tickets de solo lectura (sin exponer `qr_token`).

---

## 4. Transaccionalidad ACID, concurrencia e integridad de datos (3FN)

1. **Reserva temporal y compra de entradas (`CommerceService`)**:
   - Orden determinista de bloqueos (`concerts` -> `ticket_types` ordenados ascendentemente -> `orders`) para prevenir deadlocks.
   - Idempotencia obligatoria mediante `Idempotency-Key` + `request_hash`.
   - El cupón se valida al reservar y se consume atómicamente solo al confirmar el pago (`CONFIRMED`). Si durante la espera el cupón vence o se agota, la orden pasa a `CANCELLED` liberando el stock inmediatamente.
   - El cálculo de stock comprometido suma tickets `VALID`/`USED` de órdenes `CONFIRMED` más cantidades de órdenes `PENDING` vigentes (`o.expires_at > NOW()`).
   - **Arrepentimiento parcial y total**: permite anular individualmente una entrada elegible, decrementa el stock vendido permitiendo su recompra, registra auditoría legal (`TICKET_WITHDRAWN`) y solo reembolsa la orden completa cuando no quedan tickets activos.
2. **Reservas de espacios (`MarketplaceService`)**:
   - Validación transaccional de franjas solapadas con bloqueo previo del establecimiento/espacio y reintento ante `ER_LOCK_DEADLOCK`.
   - Reclamación perezosa de `HOLD` vencido al intentar operar sobre la reserva, actualizando `status_code = 'EXPIRED'`, pago a `REFUNDED` y registro en `reservation_status_history`.
3. **Normalización e integridad física (3FN en MySQL 8.4)**:
   - `tickets` vinculado por clave compuesta `(order_item_id, ticket_type_id, concert_id)` a `order_items` (`fk_tickets_order_item_strict`).
   - `service_quotes` vinculado por `(offering_id, organization_id)` a `service_offerings` (`fk_service_quotes_offering_org`).
   - `orders` vinculado por `(promotion_id, promotion_code)` a `promotions` (`fk_orders_promotion_id_code`).
   - Restricciones `CHECK` en `quote_items` y `service_quote_items` exigiendo `line_total = ROUND(quantity * unit_price, 2)`.
   - Los snapshots históricos intencionales (`orders.buyer_email`, `orders.buyer_name`, `concerts.venue_name`, `concerts.address_line`) preservan la inmutabilidad de comprobantes emitidos y eventos en sedes externas ante ediciones posteriores del perfil o del catálogo.

---

## 5. Sincronización en tiempo real entre sesiones (`SyncEngine`)

- `POST /sync/versions` ejecuta una consulta agregada sin escrituras que combina conteos, timestamps máximos y hashes `BIT_XOR(CRC32(...))` segmentados por alcance público y por dominio privado del usuario autenticado.
- En el cliente, `SyncEngine` sondea periódicamente y también reacciona inmediatamente después de cada mutación HTTP (`isMutationRequest`, excluyendo `/promotions/validate`), aislando cachés entre cambios de usuario mediante `setSessionScope` para evitar contaminación cruzada al cambiar de cuenta.

