-- Hermes · bandejas de gestión: al revisar un chat, el equipo lo aparta para pedirle algo a la transportadora
-- (modificar un dato del envío o un nuevo intento de entrega) y luego descarga esa lista en Excel.
ALTER TABLE hermes_orders ADD COLUMN review_tag text NOT NULL DEFAULT '';
ALTER TABLE hermes_orders ADD COLUMN review_note text NOT NULL DEFAULT '';
ALTER TABLE hermes_orders ADD COLUMN review_by text NOT NULL DEFAULT '';
ALTER TABLE hermes_orders ADD COLUMN review_at timestamptz;
CREATE INDEX hermes_orders_review ON hermes_orders (company_id, review_tag) WHERE review_tag <> '';
