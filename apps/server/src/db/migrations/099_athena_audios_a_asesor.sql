-- Athena · «Pasar los audios de una a un asesor»: por empresa y apagado al principio. Encendido, cuando un cliente manda un audio
-- el chat pasa a una persona sin que Athena le responda ni le pida escribirlo.
ALTER TABLE athena_settings ADD COLUMN IF NOT EXISTS audio_to_human boolean NOT NULL DEFAULT false;
