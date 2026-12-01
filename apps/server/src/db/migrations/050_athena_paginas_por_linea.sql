-- Athena · una línea de WhatsApp atiende varias «páginas» del formulario de ventas (cada una, una tienda o un producto).
-- Los productos del catálogo que tengan una de esas páginas son los que se ofrecen en la línea.
ALTER TABLE athena_lines ADD COLUMN form_pages jsonb NOT NULL DEFAULT '[]'::jsonb;
UPDATE athena_lines SET form_pages = jsonb_build_array(form_page) WHERE form_page <> '';
