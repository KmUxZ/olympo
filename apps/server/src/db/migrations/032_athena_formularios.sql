-- Athena · a dónde van las ventas que cierra: a Hermes (pedido) o al formulario de Google del equipo.
ALTER TABLE athena_settings ADD COLUMN order_destination text NOT NULL DEFAULT 'hermes' CHECK (order_destination IN ('hermes', 'formulario'));
ALTER TABLE athena_settings ADD COLUMN form_home_url   text NOT NULL DEFAULT '';   -- formulario de ventas a domicilio (País y Bogotá)
ALTER TABLE athena_settings ADD COLUMN form_home_id    text NOT NULL DEFAULT '';
ALTER TABLE athena_settings ADD COLUMN form_office_url text NOT NULL DEFAULT '';   -- formulario de ventas para recoger en oficina
ALTER TABLE athena_settings ADD COLUMN form_office_id  text NOT NULL DEFAULT '';
ALTER TABLE athena_settings ADD COLUMN form_seller     text NOT NULL DEFAULT 'Athena';  -- opción de «Vendedor» con la que firma
ALTER TABLE athena_settings ADD COLUMN form_page       text NOT NULL DEFAULT '';        -- opción de «Página» de sus ventas
-- Categoría del formulario a la que pertenece cada producto del catálogo.
ALTER TABLE athena_products ADD COLUMN category text NOT NULL DEFAULT '';
