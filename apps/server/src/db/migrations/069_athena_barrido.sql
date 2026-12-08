-- Barrido por turnos: a las horas que se pongan en cada línea, Athena retoma los chats donde el cliente
-- quedó esperando respuesta (por ejemplo, porque la vendedora terminó su turno sin contestarle).
ALTER TABLE athena_lines ADD COLUMN IF NOT EXISTS sweep_times text[] NOT NULL DEFAULT '{}';   -- horas locales HH:MM
ALTER TABLE athena_lines ADD COLUMN IF NOT EXISTS sweep_done_at timestamptz;                  -- último barrido hecho (o desde cuándo cuentan)
ALTER TABLE athena_lines ADD COLUMN IF NOT EXISTS sweep_status text NOT NULL DEFAULT '';      -- lo que pasó en el último barrido
