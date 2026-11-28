# Checklist de Entrega Final — Proyecto Venti

## 1. Base de datos e infraestructura de datos (Aiven MySQL 8.4)
- [x] Respaldo lógico previo generado (`backups/venti_backup_20261127.sql`, `222 591` bytes, `600` filas, `60` tablas + `1` vista + `5` rutinas).
- [x] Migración `20261127_serverless_oauth_and_ratelimit.sql` aplicada y verificada (`oauth_ephemeral_tokens`, `rate_limits`).
- [x] Prevalidación Sección 0 de `20261127_normalizacion_integridad_3fn.sql`: los 5 conteos de anomalías devolvieron `0`.
- [x] Migración `20261127_normalizacion_integridad_3fn.sql` aplicada con éxito (`22` sentencias, 8 restricciones activas).
- [x] Verificación de integridad post-migración (`62` tablas base, `1` vista, conteos históricos intactos, `npm run db:check` OK).
- [x] Archivo `.env` intacto, sin exposición de credenciales ni `MYSQL_PUBLIC_URL` modificado.

## 2. Backend (Node.js + Express 5 + TypeScript)
- [x] Correcciones críticas aplicadas tras pruebas reales en MySQL 8 (`management.repository.ts`, `commerce.repository.ts`, `sync.repository.ts`, `oauth-store.util.js`).
- [x] `npm run check` (`tsc --noEmit && node scripts/check.js`) aprobado (0 errores).
- [x] `npm run lint` aprobado (0 warnings).
- [x] `npm run build` aprobado.
- [x] 6 suites de tests unitarios y de integración contra MySQL 8.0.46 local (`venti_test`): **23/23 PASS**.
- [x] Verificación de concurrencia InnoDB, reintento deadlock, stock/arrepentimiento parcial, cupones, stats netas, restricciones 3FN y stores compartidos: **9/9 PASS**.
- [x] Aceptación HTTP E2E (públicos, login/me/preferences, rotación refresh token, RBAC 401/403, logout): **4/4 bloques PASS**.

## 3. Frontend Web y Mobile (React Native + Expo SDK 57)
- [x] `TicketsScreen.tsx` y todas las modificaciones previas preservadas íntegramente.
- [x] `npm run typecheck` aprobado (0 errores).
- [x] `npm run lint` aprobado (0 warnings).
- [x] Tests unitarios (`session-and-http.test.mjs`, `sync-engine.test.mjs`): **10/10 PASS**.
- [x] `npm run build` (`expo export --platform web`) aprobado (`dist/`, 984 módulos).
- [x] `npm run build:native` (`android` + `ios`) aprobado (`dist-native/`, bundles `.hbc`).
- [x] `npx expo-doctor`: 20/21 checks aprobados (sin modificar dependencias ni versiones).
- [x] Configuración de `frontend/eas.json` (`EXPO_PUBLIC_API_URL: https://proyecto-final-estanga.vercel.app`) y `frontend/app.json` (`com.venti.app`, permiso mínimo `CAMERA`) verificada sin referencias a Railway en frontend/producción.
- [ ] **EAS Android APK final (`2d345950-3e4c-4d12-a291-7f37689e5a78`)**: build disparado y compilando en EAS Cloud; descargar el `.apk` al finalizar e instalar/probar en dispositivo Android físico. *(Existe también APK previo `0d031188` y `venti-preview.apk` de 129,8 MB del 8/11/2026 previo a los últimos cambios).*

## 4. Repositorio y despliegue (acciones pendientes del equipo)
- [x] Sin worktrees adicionales, sin cambios de rama (`main`), sin commits ni pushes automáticos, sin archivos de test/datos temporales en el repositorio.
- [x] Documentación final generada en `docs/`: `ENTREGA_FINAL.md`, `INFORME_DE_PRUEBAS.md`, `DOCUMENTACION_TECNICA.md`, `GUIA_DE_DEFENSA.md`, `CHECKLIST_ENTREGA.md`.
- [ ] Revisar `git status` / `git diff`, confirmar `commit` + `push` cuando corresponda y ejecutar el redespliegue en Vercel para publicar los últimos fixes de backend y frontend en `proyecto-final-estanga.vercel.app`.

