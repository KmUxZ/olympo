-- Athena · anuncios que no se encontraban en Meta: los de Instagram, los que llevan a un código de publicación (pfbid) y los reels.

-- El código de la publicación de Instagram de cada anuncio («instagram.com/p/CÓDIGO»), para cruzar los enlaces de Instagram.
ALTER TABLE athena_meta_creatives ADD COLUMN IF NOT EXISTS ig_code text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS athena_meta_creatives_ig ON athena_meta_creatives (company_id, ig_code) WHERE ig_code <> '';

-- Lo que respondió Meta al preguntarle por un enlace que no se pudo cruzar con los números (se pregunta una sola vez).
ALTER TABLE athena_ad_links ADD COLUMN IF NOT EXISTS meta_note text NOT NULL DEFAULT '';

-- Lo leído antes no traía el código de Instagram: se vuelve a leer todo.
DELETE FROM athena_meta_creatives;
UPDATE athena_meta SET synced_at = NULL;
-- Los anuncios que no se encontraron se vuelven a buscar (lo asignado o sugerido se queda).
UPDATE athena_ad_info SET tries = 0, checked_at = now() - interval '1 day' WHERE status IN ('no_encontrado', 'sin_texto') AND decision IN ('nada', 'sugerido');
