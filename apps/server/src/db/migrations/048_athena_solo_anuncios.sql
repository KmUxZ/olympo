-- Athena · modo «solo leer anuncios»: la línea se lee únicamente para anotar desde qué anuncio llega cada cliente.
-- No prepara respuestas (no gasta IA) ni guarda la conversación: del chat solo queda una huella, sin el número del cliente.
ALTER TABLE athena_lines ADD COLUMN ads_only boolean NOT NULL DEFAULT false;
CREATE TABLE athena_ad_sightings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES core_companies(id),
  line_id     uuid REFERENCES athena_lines(id) ON DELETE SET NULL,
  link        text NOT NULL,
  chat_key    text NOT NULL,           -- huella del chat (no su número), para contar cada cliente una sola vez por anuncio
  seen_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX athena_ad_sightings_once ON athena_ad_sightings (company_id, chat_key, link);
CREATE INDEX athena_ad_sightings_link ON athena_ad_sightings (company_id, link);
INSERT INTO athena_ad_sightings (company_id, line_id, link, chat_key, seen_at)
SELECT company_id, line_id, ad_link, md5(coalesce(external_id, id::text)), created_at FROM athena_conversations WHERE ad_link <> '' AND NOT is_test
ON CONFLICT DO NOTHING;
