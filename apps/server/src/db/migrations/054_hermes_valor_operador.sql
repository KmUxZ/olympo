-- Hermes · valor de la orden según el operador (Hoko). Se consulta una vez al enlazar el pedido, para avisar
-- cuando no coincide con el valor que Hermes le dice al cliente. NULL en operator_total = no se pudo saber.
ALTER TABLE hermes_orders ADD COLUMN operator_total integer;
ALTER TABLE hermes_orders ADD COLUMN operator_total_at timestamptz;
