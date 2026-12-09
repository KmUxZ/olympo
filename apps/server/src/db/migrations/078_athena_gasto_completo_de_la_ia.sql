-- Athena · el gasto de la IA, completo, y el modelo económico por defecto.

-- Una empresa que no ha escogido modelo usa el económico (antes quedaba con el más caro sin que nadie lo decidiera).
-- Las empresas que ya tienen un modelo guardado no cambian.
ALTER TABLE athena_settings ALTER COLUMN model SET DEFAULT 'claude-haiku-5-5';

-- Consultas a la IA que no quedan en un mensaje del chat: decidir el producto de un anuncio, una respuesta que falló
-- o un turno en el que Athena no escribió nada. Cuentan para el gasto del día y su límite.
CREATE TABLE IF NOT EXISTS athena_ai_spend (
  id          bigserial PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES core_companies(id),
  kind        text NOT NULL,                 -- anuncio · fallida · sin_respuesta
  model       text NOT NULL DEFAULT '',
  cost        numeric NOT NULL DEFAULT 0,    -- dólares
  usage       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS athena_ai_spend_day ON athena_ai_spend (company_id, created_at);
