-- Migración SQL nueva (Etapa 2): Persistencia compartida para flujos OAuth y rate limiting en entorno serverless (Vercel).
-- IMPORTANTE: Este archivo está versionado para su revisión/aplicación manual controlada en MySQL 8.4 (Aiven).
-- NO ejecutar automáticamente desde tests ni scripts de desarrollo.
--
-- Precondiciones:
--   * Base de datos `venti` con MySQL 8.0+ / 8.4+ e InnoDB.
-- Impacto:
--   * Agrega dos tablas auxiliares sin alterar claves foráneas ni datos existentes en tablas de dominio.
--   * Habilita almacenamiento compartido entre instancias serverless para tokens OAuth temporales (solo SHA-256)
--     y contadores globales de rate limiting.
-- Rollback manual:
--   DROP TABLE IF EXISTS `rate_limits`;
--   DROP TABLE IF EXISTS `oauth_ephemeral_tokens`;

USE venti;

-- 1. Tokens efímeros OAuth (FLOW y HANDOFF): solo se almacena el hash SHA-256 del token y TTL corto.
CREATE TABLE IF NOT EXISTS `oauth_ephemeral_tokens` (
  `token_hash` CHAR(64) NOT NULL,
  `kind` ENUM('FLOW', 'HANDOFF') NOT NULL,
  `payload` JSON NOT NULL,
  `expires_at` DATETIME NOT NULL,
  `consumed_at` DATETIME DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`token_hash`),
  KEY `idx_oauth_ephemeral_kind_exp` (`kind`, `expires_at`),
  CONSTRAINT `chk_oauth_ephemeral_hash` CHECK (CHAR_LENGTH(`token_hash`) = 64)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Contadores compartidos para express-rate-limit (mitiga límites por instancia en Vercel Serverless).
CREATE TABLE IF NOT EXISTS `rate_limits` (
  `bucket_key` VARCHAR(160) NOT NULL,
  `hits` INT UNSIGNED NOT NULL DEFAULT 1,
  `reset_at` DATETIME NOT NULL,
  PRIMARY KEY (`bucket_key`),
  KEY `idx_rate_limits_reset` (`reset_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

