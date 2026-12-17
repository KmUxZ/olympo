-- Hermes · desde cuándo la guía está en su estado actual de LogiGho, para avisarle al equipo si lleva días sin moverse.
-- Las que ya existen cuentan desde su despacho (no se sabe cuándo cambiaron por última vez).
ALTER TABLE hermes_orders ADD COLUMN guide_platform_at timestamptz;
UPDATE hermes_orders SET guide_platform_at = coalesce(dispatched_at, created_at) WHERE guide_platform <> '';
