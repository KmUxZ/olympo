-- Athena · mensaje de bienvenida por producto: lo primero que le dice al cliente cuando le presenta ese producto.
ALTER TABLE athena_products ADD COLUMN welcome_message text NOT NULL DEFAULT '';
