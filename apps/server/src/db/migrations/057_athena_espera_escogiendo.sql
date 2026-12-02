-- Cuando el cliente está escogiendo (manda fotos de lo que quiere, una tras otra), Athena espera antes de responder.
ALTER TABLE athena_conversations ADD COLUMN hold_until timestamptz;  -- hasta cuándo espera
ALTER TABLE athena_conversations ADD COLUMN hold_at timestamptz;     -- el último mensaje del cliente, al que se responde al terminar la espera
CREATE INDEX athena_conversations_hold ON athena_conversations (hold_until) WHERE hold_until IS NOT NULL;
