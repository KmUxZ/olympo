-- Athena · avisos de Pancake: cada línea tiene su dirección secreta para que Pancake avise cuando llega un mensaje,
-- en vez de que Athena pregunte cada pocos segundos.
ALTER TABLE athena_lines ADD COLUMN webhook_key text;
ALTER TABLE athena_lines ADD COLUMN webhook_at timestamptz;      -- cuándo llegó el último aviso
UPDATE athena_lines SET webhook_key = md5(random()::text || id::text) || md5(random()::text || clock_timestamp()::text) WHERE webhook_key IS NULL;
CREATE UNIQUE INDEX athena_lines_webhook ON athena_lines (webhook_key) WHERE webhook_key IS NOT NULL;
