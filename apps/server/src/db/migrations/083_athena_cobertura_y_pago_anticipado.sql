-- Athena · reglas fijas de cada empresa al registrar una venta: lugares sin cobertura, lugares donde solo se entrega a domicilio
-- (no en oficina) y desde qué valor el pedido se paga por adelantado. Vacío / null = sin regla.
ALTER TABLE athena_settings ADD COLUMN no_coverage text NOT NULL DEFAULT '';
ALTER TABLE athena_settings ADD COLUMN home_only text NOT NULL DEFAULT '';
ALTER TABLE athena_settings ADD COLUMN prepay_from int;
