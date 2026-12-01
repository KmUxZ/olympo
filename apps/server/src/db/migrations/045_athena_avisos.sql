-- Athena · avisos por WhatsApp: a qué números se avisa cuando una línea se cae o se alcanza el límite de gasto.
ALTER TABLE athena_settings ADD COLUMN alert_phones jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE athena_settings ADD COLUMN alert_line_id uuid;                          -- línea desde la que se envían; vacío = la primera que sirva
ALTER TABLE athena_settings ADD COLUMN alert_template_id text NOT NULL DEFAULT '';  -- plantilla aprobada, para cuando WhatsApp no deja mandar texto libre
ALTER TABLE athena_settings ADD COLUMN alert_state jsonb NOT NULL DEFAULT '{}'::jsonb;  -- avisos ya enviados y cuándo
ALTER TABLE athena_settings ADD COLUMN alert_status text NOT NULL DEFAULT '';
