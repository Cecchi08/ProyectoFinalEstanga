# VENTI

Aplicación académica: marketplace de conciertos, espacios y servicios para eventos. Permite descubrir y publicar conciertos, comprar entradas con QR y controlar el ingreso. También permite reservar salas y escenarios y pedir cotizaciones a empresas de servicios (sonido, iluminación, seguridad…). Un mismo frontend funciona en Android, iOS y Web/Desktop. Los pagos son simulados: **no procesa pagos reales** ni pide datos de tarjeta.

## Funcionalidades y perfiles

La API autoriza **por permiso**. Cada cuenta tiene uno o más perfiles, y sus permisos se suman.

| Perfil | Funciones | Activación |
| --- | --- | --- |
| COMPRADOR | Registro, verificación, login/OAuth, recuperación, búsqueda con filtro de precio, compras con pago simulado y reembolso, entradas QR, Venti Discover y notificaciones. | Al registrarse |
| ARTISTA | Perfil de artista o banda (con integrantes), búsqueda de espacios, presupuestos y reservas de salas. Sus presentaciones aparecen en el perfil público. | Autoservicio en Mi cuenta → Mis perfiles |
| ORGANIZADOR | Conciertos propios con tipos de entrada y artistas en el cartel; staff por concierto; estadísticas propias; reservas de espacios y cotizaciones de servicios. | Un ADMIN |
| VENUE | Organizaciones, establecimientos, espacios y bloqueos. Responde presupuestos y acepta o rechaza reservas pagadas. | Un ADMIN |
| EMPRESA_SERVICIOS | Empresa de servicios, su catálogo, integrantes y respuesta a cotizaciones. | Un ADMIN |
| ADMIN | Usuarios, perfiles y suspensiones con auditoría; catálogos; estadísticas globales; verificación de empresas; control de ingreso de cualquier concierto. | Un ADMIN; el primero por SQL |

**Control de ingreso.** No depende de un perfil. El organizador asigna cuentas a un concierto desde el editor (`concert_staff`), y esas cuentas validan las entradas de ese concierto mientras esté publicado. Los perfiles que asigna un ADMIN se gestionan en `/admin/users`. Cada cambio queda en la auditoría (`/admin/audit`). Detalle en [Seguridad y autorización](docs/permissions.md) y [Perfiles, permisos y endpoints](docs/PERMISOS.md).

## Tecnologías y arquitectura

- React Native 0.86, React 19, Expo SDK 57, Expo Router y TypeScript estricto; almacenamiento seguro nativo y refresh token en almacenamiento local Web.
- Node.js, Express 5, MySQL 8+, mysql2, Zod, bcrypt y JWT. Backend mixto JS/TS: los módulos TypeScript usan `strict`; la autenticación conserva JavaScript.
- API REST → controladores → servicios/permisos → repositorios → MySQL. Compras, stock, pagos simulados, reservas, cotizaciones, notificaciones y validación QR usan transacciones.
- Discover calcula recomendaciones explicables con el historial de entradas, sin IA externa. Las notificaciones se consultan periódicamente; no son push.
- Tema visual Urbano Contemporáneo centralizado en `frontend/src/components/ui/theme.ts` y `palette.ts` (modos oscuro y claro con Amarillo Energético `#F5C542`). En Web también se expone como variables CSS `--venti-*`.

```text
backend/src/                Rutas, controladores, servicios, repositorios y validadores
backend/migrations/         Migraciones SQL versionadas (no se ejecutan automáticamente sobre producción)
backend/tests/              Pruebas unitarias y pruebas de integración aisladas por TEST_DB_*
backend/scripts/            Verificación de sintaxis/conexión y scripts de demo
frontend/app/               Rutas Expo Router
frontend/src/               Pantallas, componentes, tema, contextos y cliente HTTP
frontend/tests/             Pruebas unitarias del cliente (HTTP, sesión y sincronización)
```

## Inicio local

Requisitos: Node **22.13+** (validado con 24), npm, MySQL 8.0+/8.4 y SMTP de desarrollo o real. OAuth requiere credenciales propias y es opcional.

1. Configurar una base MySQL 8 con el esquema de Venti y aplicar manualmente las migraciones de `backend/migrations/` cuando corresponda (previo respaldo).
2. Ejecutar `cd backend; npm ci` y `cd frontend; npm ci`.
3. Copiar `backend/.env.example` a `backend/.env` y `frontend/.env.example` a `frontend/.env`. Configurar `MYSQL_PUBLIC_URL`, secreto JWT aleatorio, SMTP y URL de la API.
4. En una terminal: `cd backend`, `npm run build`, `npm start` (desarrollo: `npm run dev`).
5. En otra: `cd frontend`, `npm run web` para navegador o `npm start` para Expo. En teléfono, usar la IP LAN de la API; `localhost` apunta al propio dispositivo.

API local: `http://localhost:3000`; Web: `http://localhost:8081`. `.env.example` contiene todas las variables; los secretos nunca van en `EXPO_PUBLIC_*` ni en Git. Para APK usar una API HTTPS accesible desde el teléfono.

## Verificación

Instalar ambas carpetas primero: las herramientas de lint compartidas están en `frontend/devDependencies`. Las pruebas de integración MySQL (`features-integration.test.mjs`, `sync-and-filters.test.mjs`, `sync-coupons-purchases-auth.test.mjs`) están protegidas por `backend/tests/test-db.guard.mjs` y **exigen** configurar `TEST_DB_HOST=127.0.0.1`, `TEST_DB_PORT` (distinto de `3306`), `TEST_DB_USER`, `TEST_DB_PASSWORD` y `TEST_DB_NAME=venti_test*`; abortan automáticamente si se intenta apuntar a Aiven o a la base `venti`.

```text
backend:  npm run check
backend:  npm run db:check
backend:  npm run lint
backend:  node --import tsx --test tests/facebook-oauth.test.mjs tests/security-roles-oauth.test.mjs tests/reservations-commerce-stats.test.mjs
backend:  npm run build
frontend: npm run typecheck
frontend: npm run lint
frontend: node --experimental-strip-types --test tests/session-and-http.test.mjs tests/sync-engine.test.mjs
frontend: npm run build
```

`build:native` exporta bundles Android/iOS; no produce APK ni reemplaza una prueba física.

## Notas operativas y de seguridad

- El backend utiliza `MYSQL_PUBLIC_URL` como única fuente de conexión hacia MySQL.
- En entornos serverless (Vercel), los estados efímeros OAuth (`oauth_ephemeral_tokens`) y ventanas de rate limiting (`rate_limits`) requieren persistencia compartida en MySQL (`backend/migrations/20261127_serverless_oauth_and_ratelimit.sql`): en producción (`NODE_ENV=production`) fallan cerrado (`503`) si la tabla no existe salvo habilitación explícita con `ALLOW_INMEMORY_SECURITY_FALLBACK=true` (en desarrollo local mantienen respaldo en memoria).
- Access JWT de 15 minutos por defecto; logout, suspensión y reset revocan refresh tokens en MySQL.
- Con `REQUIRE_EMAIL_VERIFICATION=true` (valor por defecto), el login exige el email verificado. Producción requiere TLS, CORS exacto y `TRUST_PROXY_HOPS` acorde al proxy real.
