-- Athena · el mensaje exacto que se le manda al cliente cuando no hay cobertura en su ciudad o cuando ahí solo se entrega
-- a domicilio. {ciudad} se cambia por el lugar. Vacío = Athena lo dice con sus palabras.
ALTER TABLE athena_settings ADD COLUMN no_coverage_message text NOT NULL DEFAULT '';
ALTER TABLE athena_settings ADD COLUMN home_only_message text NOT NULL DEFAULT '';
