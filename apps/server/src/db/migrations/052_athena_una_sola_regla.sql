-- Athena · una sola regla para saber qué se ofrece y con qué página se registra: anuncio → producto → página.
-- La línea solo dice qué páginas atiende. Lo que estaba marcado a mano en cada producto («líneas en las que se ofrece»)
-- pasa a las páginas de esas líneas, para que nada deje de ofrecerse.
UPDATE athena_lines l SET form_pages = (
  SELECT coalesce(jsonb_agg(DISTINCT x.page), '[]'::jsonb) FROM (
    SELECT jsonb_array_elements_text(l.form_pages) AS page
    UNION
    SELECT p.form_page FROM athena_products p WHERE p.company_id = l.company_id AND p.form_page <> '' AND p.line_ids ? l.id::text
  ) x)
 WHERE EXISTS (SELECT 1 FROM athena_products p WHERE p.company_id = l.company_id AND p.form_page <> '' AND p.line_ids ? l.id::text);
UPDATE athena_products SET line_ids = '[]'::jsonb WHERE line_ids <> '[]'::jsonb;
-- La página única y la bienvenida de la línea ya no se usan: la página va en el producto y la bienvenida también.
UPDATE athena_lines SET form_page = '', welcome_message = '' WHERE form_page <> '' OR welcome_message <> '';
