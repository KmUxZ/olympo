-- Hermes · línea (tienda) de cada pedido, como viene en la hoja importada (p. ej. «TU COMPRA SEGURA»).
-- Al generar la guía en LogiGho, el pedido sale por la tienda que se llama igual.
ALTER TABLE hermes_orders ADD COLUMN store_name text NOT NULL DEFAULT '';
