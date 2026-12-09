-- Enlaces de las hojas de cálculo donde caen las respuestas de los formularios de ventas. Athena las consulta antes de
-- registrar una venta: si ese celular ya tiene un pedido reciente (de ella o de un vendedor), no lo sube otra vez.
ALTER TABLE athena_settings ADD COLUMN IF NOT EXISTS form_home_sheet_url text NOT NULL DEFAULT '';
ALTER TABLE athena_settings ADD COLUMN IF NOT EXISTS form_office_sheet_url text NOT NULL DEFAULT '';
