-- La pantalla de líneas cuenta, por cada línea, sus conversaciones y los chats que llegaron por anuncio.
-- Sin estos índices esos conteos recorrían las tablas completas y la pantalla tardaba varios segundos.
CREATE INDEX IF NOT EXISTS athena_ad_sightings_line ON athena_ad_sightings (line_id, chat_key);
CREATE INDEX IF NOT EXISTS athena_conversations_line_day ON athena_conversations (line_id, is_live, is_shadow, created_at);
