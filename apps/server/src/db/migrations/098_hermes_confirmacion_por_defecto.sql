-- Al cliente ya no se le pide confirmar por defecto: recibe los datos de su pedido y la guía puede salir de una vez.
-- La confirmación obligatoria solo la activa quien opera la plataforma. Lo que cada empresa ya tenía guardado no cambia.
ALTER TABLE hermes_settings ALTER COLUMN confirmation_mode SET DEFAULT 'informativa';
