-- Retomas: mensajes fijos que Athena le manda al cliente que dejó de responder.
ALTER TABLE athena_settings ADD COLUMN followups jsonb NOT NULL DEFAULT '{}'::jsonb;           -- encendido, horario, tiempos y textos
ALTER TABLE athena_conversations ADD COLUMN followups_sent int NOT NULL DEFAULT 0;          -- cuántas retomas lleva desde el último mensaje del cliente
ALTER TABLE athena_conversations ADD COLUMN followup_at timestamptz;                       -- cuándo salió la última
