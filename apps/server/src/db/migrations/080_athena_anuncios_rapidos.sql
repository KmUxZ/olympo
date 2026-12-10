-- La pantalla de Anuncios cuenta las ventas de cada anuncio. Sin este índice, cada cuenta recorría todas las conversaciones.
CREATE INDEX IF NOT EXISTS athena_conversations_ad_link ON athena_conversations (company_id, ad_link) WHERE ad_link <> '';
