-- Athena en vivo · un cliente que vuelve a escribir después de más de un día se atiende como conversación nueva:
-- solo cuenta lo que escribió desde este momento.
ALTER TABLE athena_conversations ADD COLUMN live_from timestamptz;
