-- Athena · mensaje con el que pide los datos del pedido de una sola vez. Vacío = usa el mensaje por defecto.
ALTER TABLE athena_settings ADD COLUMN data_request text NOT NULL DEFAULT '';
