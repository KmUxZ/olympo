-- Athena · valor del envío para Bogotá, cuando es distinto al del resto del país. Vacío = el mismo valor para todas las ciudades.
ALTER TABLE athena_settings ADD COLUMN shipping_cost_bogota int;
