-- Llave de Anthropic de cada empresa: así lo que gasta el chatbot de una empresa queda separado del de las demás.
-- La llave va cifrada (como los tokens de Pancake y Meta); key_hint guarda solo el final para mostrarlo.
-- workspace_id: el espacio de Anthropic de la empresa, cuando se creó desde OLYMPO (sirve para leer su gasto real).
CREATE TABLE IF NOT EXISTS core_ai_keys (
  company_id      uuid PRIMARY KEY REFERENCES core_companies(id) ON DELETE CASCADE,
  api_key         text NOT NULL DEFAULT '',
  key_hint        text NOT NULL DEFAULT '',
  workspace_id    text NOT NULL DEFAULT '',
  workspace_name  text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT '',
  checked_at      timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
