-- Un mismo producto se puede vender desde varias páginas (por ejemplo, tres páginas de camisetas básicas con nombres distintos).
-- form_page sigue siendo la principal: con ella se registra la venta cuando no se sabe por cuál anuncio llegó el cliente.
-- extra_pages guarda las demás, cada una con sus enlaces de anuncio: [{ "page": "Basico store", "links": ["fb.me/abc"] }].
-- ad_links sigue teniendo TODOS los enlaces del producto (los de la principal y los de las demás).
ALTER TABLE athena_products ADD COLUMN extra_pages jsonb NOT NULL DEFAULT '[]'::jsonb;
