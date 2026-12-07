-- En los anuncios de video, el enlace corto lleva el número del video y no el de la publicación:
-- se guardan los videos de cada anuncio para poder cruzarlos.
ALTER TABLE athena_meta_creatives ADD COLUMN IF NOT EXISTS video_ids text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS athena_meta_creatives_videos ON athena_meta_creatives USING gin (video_ids);

-- Lo leído antes no traía los videos ni los textos de los anuncios con varios textos: se vuelve a leer todo.
DELETE FROM athena_meta_creatives;
UPDATE athena_meta SET synced_at = NULL;
-- Y se vuelven a revisar los anuncios que no se encontraron (lo asignado o sugerido se queda).
DELETE FROM athena_ad_info WHERE decision = 'nada';
