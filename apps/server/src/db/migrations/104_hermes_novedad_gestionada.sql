-- Novedades que alguien ya gestionó con la transportadora: qué solución se dio, cuándo y quién la anotó.
-- No cambia el estado del pedido: solo sirve para no volver a gestionar lo mismo.
ALTER TABLE hermes_orders ADD COLUMN IF NOT EXISTS novelty_handled_at timestamptz;
ALTER TABLE hermes_orders ADD COLUMN IF NOT EXISTS novelty_solution text NOT NULL DEFAULT '';
ALTER TABLE hermes_orders ADD COLUMN IF NOT EXISTS novelty_handled_by text NOT NULL DEFAULT '';
