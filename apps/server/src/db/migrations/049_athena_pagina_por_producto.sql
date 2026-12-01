-- Athena · la «Página» del formulario de ventas se puede definir por producto: en una misma línea se venden
-- productos de páginas distintas. Vacío = la de la línea y, si tampoco tiene, la general.
ALTER TABLE athena_products ADD COLUMN form_page text NOT NULL DEFAULT '';
