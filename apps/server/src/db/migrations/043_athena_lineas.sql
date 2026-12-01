-- Athena · líneas: cada WhatsApp (página de Pancake) que atiende Athena, con su conexión, su modo y lo que vende.
-- La línea que ya estaba conectada en los ajustes pasa a ser la primera, sin perder nada.
CREATE TABLE athena_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES core_companies(id),
  name               text NOT NULL DEFAULT '',
  pancake_page_id    text NOT NULL DEFAULT '',
  pancake_token      text,                             -- token de la página, cifrado
  shadow_enabled     boolean NOT NULL DEFAULT false,
  shadow_since       timestamptz,
  shadow_cursor      timestamptz,
  shadow_checked_at  timestamptz,
  shadow_status      text NOT NULL DEFAULT '',
  shadow_daily_limit integer NOT NULL DEFAULT 50,
  live_enabled       boolean NOT NULL DEFAULT false,
  live_since         timestamptz,
  live_from          text NOT NULL DEFAULT '',
  live_to            text NOT NULL DEFAULT '',
  live_over_staff    boolean NOT NULL DEFAULT false,
  welcome_message    text NOT NULL DEFAULT '',         -- vacío = el de los ajustes generales
  form_page          text NOT NULL DEFAULT '',         -- opción de «Página» con la que registra sus ventas; vacío = la general
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX athena_lines_page ON athena_lines (company_id, pancake_page_id) WHERE pancake_page_id <> '';
INSERT INTO athena_lines (company_id, name, pancake_page_id, pancake_token, shadow_enabled, shadow_since, shadow_cursor, shadow_checked_at, shadow_status, shadow_daily_limit,
                          live_enabled, live_since, live_from, live_to, live_over_staff)
SELECT company_id, 'Línea principal', pancake_page_id, pancake_token, shadow_enabled, shadow_since, shadow_cursor, shadow_checked_at, shadow_status, shadow_daily_limit,
       live_enabled, live_since, live_from, live_to, live_over_staff
  FROM athena_settings WHERE pancake_page_id <> '';
ALTER TABLE athena_conversations ADD COLUMN line_id uuid REFERENCES athena_lines(id);
UPDATE athena_conversations c SET line_id = l.id FROM athena_lines l WHERE l.company_id = c.company_id AND c.external_id IS NOT NULL AND c.external_id LIKE l.pancake_page_id || '\_%' ESCAPE '\';
CREATE INDEX athena_conversations_line ON athena_conversations (line_id);
-- Productos: en qué líneas se ofrecen. Vacío = en todas.
ALTER TABLE athena_products ADD COLUMN line_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
