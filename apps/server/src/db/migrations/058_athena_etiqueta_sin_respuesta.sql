-- Chats que ya tienen una etiqueta de Pancake (por ejemplo «venta»): Athena no les responde.
-- Solo lee lo que escribe el cliente y, si es un reclamo, lo deja para una persona.
ALTER TABLE athena_lines ADD COLUMN quiet_tag text NOT NULL DEFAULT '';   -- la etiqueta; vacío = la opción está apagada
ALTER TABLE athena_conversations ADD COLUMN quiet_at timestamptz;         -- desde cuándo se vio la etiqueta en este chat
