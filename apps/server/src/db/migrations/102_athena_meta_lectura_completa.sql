-- Athena · Meta: las cuentas se leían a medias (se paraba en la primera página ya conocida) y, si el permiso dejaba de
-- alcanzar una cuenta, nadie se enteraba.

-- Las cuentas que antes se leían y ahora no, con los clientes que siguen llegando por sus anuncios: [{"id", "chats"}].
ALTER TABLE athena_meta ADD COLUMN IF NOT EXISTS lost_accounts jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Se vuelve a leer todo, y se buscan otra vez los anuncios que no se encontraron (lo asignado o sugerido se queda).
UPDATE athena_meta SET synced_at = NULL;
UPDATE athena_ad_info SET tries = 0, checked_at = now() - interval '1 day' WHERE status IN ('no_encontrado', 'sin_texto', 'error') AND decision IN ('', 'nada');
