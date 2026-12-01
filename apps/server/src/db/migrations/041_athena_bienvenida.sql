-- Athena · mensaje de bienvenida fijo: lo primero que le escribe al cliente, tal cual lo dejó la empresa.
ALTER TABLE athena_settings ADD COLUMN welcome_message text NOT NULL DEFAULT '';
