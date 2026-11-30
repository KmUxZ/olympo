-- Athena · de qué anuncio llegó cada conversación y a qué producto corresponde cada anuncio.
ALTER TABLE athena_products ADD COLUMN ad_links jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE athena_conversations ADD COLUMN ad_link text NOT NULL DEFAULT '';
