-- Al conectar una línea, Athena lee los anuncios de los chats de los últimos 7 días: aquí queda lo que encontró.
ALTER TABLE athena_lines ADD COLUMN IF NOT EXISTS ads_backfill_status text NOT NULL DEFAULT '';
