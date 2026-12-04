-- Cuánto espera Athena tras un mensaje del cliente antes de responder (por si manda varios seguidos).
-- Vacío = el valor por defecto del servidor (2,5 segundos).
ALTER TABLE athena_settings ADD COLUMN reply_wait_seconds numeric(4, 1);
