-- Athena · «asignar sin dudar»: por empresa y apagado al principio. Encendido, cada anuncio queda asignado al producto que
-- más se le parece por lo que vende y por el precio, y si Meta no deja leer el anuncio se usa el mensaje con el que llega el cliente.
ALTER TABLE athena_settings ADD COLUMN IF NOT EXISTS ads_sure boolean NOT NULL DEFAULT false;
