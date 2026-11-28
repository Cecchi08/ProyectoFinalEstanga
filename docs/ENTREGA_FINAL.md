# Entrega Final — Proyecto Venti

## 1. Resumen ejecutivo

**Venti** es una plataforma integral multiplataforma (Web y Mobile Android/iOS con React Native + Expo Router, API Serverless Node.js + Express + TypeScript y base de datos relacional MySQL 8.4 alojada en Aiven) orientada a la gestión de recitales y eventos musicales, compra de entradas con validación QR en puerta, arrendamiento de espacios y contratación de servicios complementarios bajo control de acceso basado en roles y permisos (RBAC).

Durante la etapa final de cierre técnico:
- Se validó la totalidad de la suite unitaria, de integración, concurrencia ACID, seguridad RBAC/OAuth 2.0 y cumplimiento 3FN contra una instancia local aislada de MySQL 8.0.46 (`127.0.0.1:33316`, base `venti_test`), detectando y corrigiendo tres defectos reales que solo emergen contra motor relacional real.
- Se generó un respaldo lógico completo y verificado de la base en producción Aiven (`venti`) y se aplicaron en forma controlada las dos migraciones pendientes (`20261127_serverless_oauth_and_ratelimit.sql` y `20261127_normalizacion_integridad_3fn.sql`), previa verificación en cero (`0`) de las cinco consultas de prevalidación de anomalías.
- Se validaron compilación TypeScript, linting sin advertencias, tests unitarios y exportación de bundles Web y nativos Android/iOS del frontend, y se inició en EAS Cloud la compilación del APK Android `preview` correspondiente al código corregido.

---

## 2. Estado de cierre por componente

| Componente | Estado técnico verificado | Alcance y aclaraciones |
| :--- | :--- | :--- |
| **Base de datos Aiven (`venti`)** | **Migrada y verificada** | Respaldo previo completo (`venti_backup_20261127.sql`). 62 tablas base + 1 vista + 5 rutinas. 8 restricciones nuevas de integridad 3FN verificadas en `information_schema`. `npm run db:check` exitoso. |
| **Backend (Node.js + Express + TS)** | **Validado localmente** | `check` (`tsc --noEmit` + 29 JS), `lint` (0 warnings), `build`, 23/23 tests en suites locales con MySQL 8 real, 9/9 pruebas de concurrencia InnoDB/3FN y 4/4 bloques de aceptación HTTP E2E aprobados. |
| **Frontend Web / Mobile (Expo SDK 57)** | **Validado localmente** | `typecheck`, `lint` (0 warnings), 10/10 tests unitarios, `expo export --platform web` (`dist/`, 984 módulos) y `build:native` Android/iOS (`dist-native/`, bytecode Hermes `.hbc`) aprobados. |
| **Aplicación Android (APK)** | **Build en progreso en EAS** | Build ID `2d345950-3e4c-4d12-a291-7f37689e5a78` (`preview`, APK, Keystore Expo configurado). Requiere esperar finalización en cola EAS para descargar el `.apk` final actualizado e instalarlo en dispositivo físico (`adb` no disponible en este entorno). |
| **Despliegue Vercel Serverless** | **Pendiente de publicación del repo** | Por restricción de alcance no se ejecutaron `git commit`, `git push` ni despliegues a Vercel. Producción en `https://proyecto-final-estanga.vercel.app` requiere redespliegue con los cambios locales para activar las correcciones de código. |

---

## 3. Cambios incorporados tras la validación en MySQL 8 real

La ejecución contra un motor InnoDB real permitió descubrir y corregir tres problemas críticos antes de cerrar la entrega:
1. **`backend/src/repositories/management.repository.ts` y `backend/src/repositories/commerce.repository.ts`**: corregida la cláusula `JOIN orders o ON o.id = oi.order_item_id` (columna inexistente en `order_items`) por `o.id = oi.order_id` en el cálculo de stock comprometido por órdenes `PENDING` vigentes. Sin esta corrección, cualquier creación o listado de recitales/entradas fallaba con `ER_BAD_FIELD_ERROR`.
2. **`backend/src/repositories/sync.repository.ts`**: ampliada la firma `CRC32` de `concerts` en `/sync/versions` para incluir los atributos editables del recital (`title`, `artist_name`, `venue_name`, `address_line`, `description`, `image_url`, `starts_at`, `ends_at`), garantizando detección inmediata incluso ante ediciones realizadas dentro del mismo segundo (`DATETIME` sin precisión sub-segundo).
3. **`backend/src/utils/oauth-store.util.js`**: parametrizado por defecto `accepts = () => true` en `OAuthEphemeralStore.take()`, evitando que invocaciones directas sin predicado contra la tabla real `oauth_ephemeral_tokens` lancen `TypeError` traducido a `503 SECURITY_STORAGE_UNAVAILABLE`.

---

## 4. Artefactos y evidencia generada

- **Respaldo Aiven**: `backups/venti_backup_20261127.sql` (`222 591` bytes, `2 012` líneas, `60` tablas, `1` vista, `5` rutinas, `600` filas, ignorado por `.gitignore`).
- **Migraciones aplicadas en `venti`**:
  - `backend/migrations/20261127_serverless_oauth_and_ratelimit.sql` (`oauth_ephemeral_tokens`, `rate_limits`).
  - `backend/migrations/20261127_normalizacion_integridad_3fn.sql` (3 índices `UNIQUE` compuestos, 3 `FOREIGN KEY` compuestas y 2 restricciones `CHECK`).
- **Documentación académica (`docs/`)**:
  - `docs/ENTREGA_FINAL.md`
  - `docs/INFORME_DE_PRUEBAS.md`
  - `docs/DOCUMENTACION_TECNICA.md`
  - `docs/GUIA_DE_DEFENSA.md`
  - `docs/CHECKLIST_ENTREGA.md`

---

## 5. Acciones pendientes exclusivas del equipo antes de la defensa en vivo

1. Revisar el diff de trabajo y confirmar `git commit` + `git push` sobre la rama autorizada cuando el equipo decida publicar.
2. Redesplegar el backend y frontend en **Vercel** para que `proyecto-final-estanga.vercel.app` sirva el código actualizado junto con las tablas ya migradas en Aiven.
3. Verificar y descargar el `.apk` del build EAS `2d345950-3e4c-4d12-a291-7f37689e5a78` una vez que finalice su compilación remota e instalarlo en un dispositivo Android físico para prueba manual de cámara QR, login Google/Facebook/GitHub y flujo de compras.

