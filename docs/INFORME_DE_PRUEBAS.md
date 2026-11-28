# Informe de Pruebas — Proyecto Venti

Este documento consolida exclusivamente las pruebas efectivamente ejecutadas y verificadas en la etapa de cierre técnico sobre el estado real del repositorio.

---

## 1. Resumen numérico de ejecuciones finales

| Suite / Verificación | Entorno | Resultado |
| :--- | :--- | :--- |
| Backend `npm run check` (`tsc --noEmit && node scripts/check.js`) | Local | **PASS** (0 errores TS; 29 archivos JS válidos) |
| Backend `npm run lint` (`eslint --max-warnings 0`) | Local | **PASS** (0 errores, 0 warnings) |
| Backend `npm run build` (`check && tsc`) | Local | **PASS** (exit 0) |
| Backend `npm run db:check` (post-migraciones) | Aiven (`venti`) | **PASS** (`SELECT 1=1; base=venti.`) |
| 6 suites unitarias + integración HTTP (`--test-concurrency=1`) | MySQL 8.0.46 `127.0.0.1:33316` (`venti_test`) | **23/23 PASS** (0 fallos, 0 omitidos) |
| Validación de concurrencia InnoDB, 3FN y stores compartidos | MySQL 8.0.46 `127.0.0.1:33316` (`venti_test`) | **9/9 PASS** |
| Validación HTTP E2E de rutas públicas, JWT/refresh y RBAC | Express `createApp` + `venti_test` | **4/4 bloques PASS** |
| Prevalidación de anomalías 3FN (Sección 0) | Aiven (`venti`, modo `READ ONLY`) | **5/5 = `0` anomalías** |
| Verificación estructural post-migraciones | Aiven (`venti`, modo `READ ONLY`) | **PASS** (8 restricciones 3FN, 62 tablas + 1 vista, conteos intactos) |
| Frontend `npm run typecheck` (`tsc --noEmit`) | Local | **PASS** (0 errores) |
| Frontend `npm run lint` (`eslint --max-warnings 0`) | Local | **PASS** (0 errores, 0 warnings) |
| Frontend tests (`session-and-http.test.mjs`, `sync-engine.test.mjs`) | Local | **10/10 PASS** |
| Frontend `npm run build` (`expo export --platform web`) | Local | **PASS** (`dist/`, 984 módulos) |
| Frontend `npm run build:native` (`android` + `ios`) | Local | **PASS** (`dist-native/`, 1693 módulos Android / 1557 iOS) |
| Diagnóstico `npx expo-doctor` | Local | **20/21 PASS** (1 aviso de versiones patch SDK 57, sin modificar dependencias) |

---

## 2. Detalle de pruebas de backend e integración en MySQL 8 real

Se levantó una instancia MySQL 8.0.46 aislada en `127.0.0.1:33316` (`venti_test`) con el esquema exportado sin PII (únicamente catálogos referenciales) y ambas migraciones aplicadas antes de ejecutar las pruebas contra Aiven.

### 2.1 Cobertura de las 6 suites (`23/23 PASS`)
- `tests/facebook-oauth.test.mjs` (9 pruebas): `FACEBOOK_CONFIG_ID`, flujo Facebook Login for Business vs estándar, validación CSRF/state cookie, manejo de errores de Meta, Google/GitHub sin regresión, cookies `sameSite`/`secure` y bloqueo de auto-vinculación si el email no está verificado.
- `tests/features-integration.test.mjs` (2 pruebas): lógica legal de historial/arrepentimiento (Ley 24.240 / CCyC art. 1110 / Disp. 954/2025) e integración end-to-end de entradas, arrepentimiento, eventos cancelados/reprogramados, vista admin sin exposición de `qr_token`, `last_login_at` y sincronización.
- `tests/sync-and-filters.test.mjs` (1 prueba): filtros combinados de cartelera (`city_id`, `genre_id`, búsqueda `q`), CRUD en dos sesiones simultáneas y detección de cambios vía `/sync/versions`.
- `tests/sync-coupons-purchases-auth.test.mjs` (1 prueba): ciclo completo de cupones (creación, edición, vigencia, agotamiento, sync), aislamiento/filtros en Mis Compras y seguimiento de último login en login tradicional, OAuth y refresh.
- `tests/security-roles-oauth.test.mjs` (7 pruebas): registro público bloqueado estrictamente a `COMPRADOR` y derivación de roles comerciales a `profile_requests`, aprobación/rechazo admin, permisos contextuales de `concert_staff`, OAuth multi-instancia anti-replay sobre `oauth_ephemeral_tokens`, manejo de usuario Facebook sin email verificado, `MysqlRateLimitStore`, guardia `test-db.guard.mjs` y comportamiento fail-closed (`503`) en producción ante falla de BD/tabla.
- `tests/reservations-commerce-stats.test.mjs` (3 pruebas): consistencia de `HOLD` expirado, bloqueo concurrente de reservas y cálculos netos de estadísticas.

*Nota de ejecución*: cuando los archivos de test se lanzan en paralelo compartiendo una misma base local y una única IP (`127.0.0.1`), las llamadas simultáneas a `/auth/login` comparten la ventana de `rate_limits` (`auth-strict`, límite 10); la ejecución secuencial controlada (`--test-concurrency=1`) tras limpiar los buckets locales de prueba valida la totalidad de los 23 casos sin colisiones artificiales entre archivos de test.

### 2.2 Concurrencia InnoDB, deadlocks y restricciones 3FN (`9/9 PASS`)
Ejecución directa contra transacciones InnoDB en `venti_test` con pool concurrente (`connectionLimit: 12`):
1. **Reservas solapadas simultáneas (`Promise.allSettled`)**: exactamente 1 solicitud obtiene el `HOLD` y la segunda recibe `409 SLOT_CONFLICT`.
2. **Recuperación de `HOLD` vencido**: al intentar aceptar/pagar una reserva cuyo `hold_expires_at` caducó, el sistema transiciona a `EXPIRED`, marca el pago simulado en `REFUNDED` y guarda el cambio en `reservation_status_history`.
3. **Carrera aceptar vs. cancelar**: ambas operaciones serializadas mediante bloqueo `FOR UPDATE` mantienen invariante consistente (`status_code = CANCELLED`, pago `REFUNDED`).
4. **Reintento ante `ER_LOCK_DEADLOCK` (`retryDeadlock`)**: recuperación exitosa tras fallos simulados `errno 1213`.
5. **Stock y arrepentimiento parcial**: compra concurrente por las últimas 2 entradas adjudica 1 ganador y rechaza `409 INSUFFICIENT_STOCK` al competidor; el arrepentimiento parcial de 1 entrada cancela su QR y habilita su recompra real por otro usuario.
6. **Cupón de un solo uso**: confirmado a `current_uses = 1`, rechaza nuevos intentos con `409 PROMOTION_EXHAUSTED`.
7. **Estadísticas netas (`StatisticsService`)**: `tickets_sold = 2` descontando el ticket cancelado y sumando la recompra.
8. **Rechazo físico en MySQL 8 de anomalías 3FN**: rechazados con `ER_NO_REFERENCED_ROW_2` y `ER_CHECK_CONSTRAINT_VIOLATED` los intentos de insertar inconsistencias en `tickets`, `orders` (par `promotion_id`/`promotion_code`), `service_quotes` y `quote_items`.
9. **Almacenes compartidos OAuth / Rate Limit**: 5 llamadas paralelas a `OAuthEphemeralStore.take()` solo consumen 1 vez; 5 llamadas paralelas a `MysqlRateLimitStore.increment()` retornan hits exactos `[1, 2, 3, 4, 5]`.

### 2.3 Aceptación HTTP End-to-End (`4/4 bloques PASS`)
- Endpoints públicos (`/concerts?status=PUBLISHED`, `/artists`, `/marketplace/venues`, `/services/providers`, `/services/offerings`, `/sync/versions`) responden `200` sin autenticación.
- Flujo comprador (`/auth/login`, `/auth/me`, `/auth/me/update`, `/preferences`, `/preferences/update`) + rotación estricta de refresh token con rechazo `401` ante reintento del token viejo.
- Protección sin JWT (`401` en rutas privadas) y rechazo RBAC (`403` para `COMPRADOR` en `/admin/users`, `/admin/users/2/tickets`, `/admin/audit`, `/concerts/create`, `/organizer/statistics`, `/admin/statistics`).
- `/auth/logout` invalida de inmediato el refresh token vigente (`401` posterior).

---

## 3. Verificación en Aiven (pre y post migraciones)

1. **Respaldo previo**: `backups/venti_backup_20261127.sql` (`222 591` bytes, `600` filas en `60` tablas + `1` vista + `5` rutinas).
2. **Prevalidación de anomalías (Sección 0)**:
   - `anomalias_tickets_order_items = 0`
   - `anomalias_service_quotes_org = 0`
   - `anomalias_orders_promotions = 0`
   - `anomalias_quote_items = 0`
   - `anomalias_service_quote_items = 0`
3. **Migraciones aplicadas**:
   - `20261127_serverless_oauth_and_ratelimit.sql`: `5` sentencias OK.
   - `20261127_normalizacion_integridad_3fn.sql`: `22` sentencias OK.
4. **Verificación post-aplicación**:
   - Restricciones presentes en `information_schema.TABLE_CONSTRAINTS`: `uq_order_items_id_type_concert`, `fk_tickets_order_item_strict`, `uq_service_offerings_id_org`, `fk_service_quotes_offering_org`, `uq_promotions_id_code`, `fk_orders_promotion_id_code`, `chk_quote_items_line_total`, `chk_service_quote_items_line_total`.
   - Conteos de registros preservados sin alteraciones (`users=14`, `orders=6`, `order_items=7`, `tickets=11`, `concerts=12`, `promotions=3`, `reservations=1`, `quote_items=1`, `service_quotes=1`, `service_quote_items=1`).

---

## 4. Limitaciones explicitadas en pruebas

- **Dispositivo físico Android y runtime móvil**: no se dispone de `adb` ni emulador/teléfono Android conectado en este entorno; el flujo móvil nativo se verificó mediante `tsc`, `eslint`, tests unitarios, `expo export --platform android --platform ios` y disparo del build en EAS Cloud.
- **Producción Vercel**: no se ejecutó despliegue hacia Vercel ni pruebas destructivas contra producción.
- **OAuth externo en vivo**: los flujos contra Google, GitHub y Facebook se validaron mediante pruebas automatizadas con `OAuthProviderClient` simulado y cookies/almacén MySQL reales; la prueba interactiva con pantallas de login reales de Google/Meta/GitHub depende del entorno desplegado y credenciales productivas.

