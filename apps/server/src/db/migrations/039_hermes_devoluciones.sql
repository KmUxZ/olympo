-- Hermes · devoluciones rectificadas: el paquete devuelto ya llegó y alguien del equipo pistoleó su guía para confirmarlo.
ALTER TABLE hermes_orders ADD COLUMN return_received_at timestamptz;
ALTER TABLE hermes_orders ADD COLUMN return_received_by text NOT NULL DEFAULT '';
