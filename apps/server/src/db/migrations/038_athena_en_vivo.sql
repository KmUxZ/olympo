-- Athena · en vivo: responde de verdad por WhatsApp (a través de Pancake) las conversaciones nuevas de la página conectada.
ALTER TABLE athena_settings ADD COLUMN live_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE athena_settings ADD COLUMN live_since timestamptz;                   -- desde cuándo: lo que empezó antes no se responde
ALTER TABLE athena_settings ADD COLUMN live_from text NOT NULL DEFAULT '';       -- horario en que toma conversaciones nuevas (HH:MM, hora local); vacío = todo el día
ALTER TABLE athena_settings ADD COLUMN live_to text NOT NULL DEFAULT '';
ALTER TABLE athena_conversations ADD COLUMN is_live boolean NOT NULL DEFAULT false;
ALTER TABLE athena_conversations ADD COLUMN reply_lock timestamptz;              -- evita que dos servidores respondan el mismo turno
