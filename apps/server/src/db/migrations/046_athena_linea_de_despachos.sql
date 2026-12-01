-- Athena · línea de despachos: en ella Athena no atiende a quien tiene un pedido en curso en Hermes, aunque Hermes no escriba por esa página.
ALTER TABLE athena_lines ADD COLUMN skip_hermes boolean NOT NULL DEFAULT false;
