-- Cuándo una persona cerró el chat (para que el barrido y el ciclo no lo reabran sin un mensaje nuevo del cliente)
-- y cuándo alguien lo abrió en la bandeja (el «visto» se comparte entre computadores, no queda en uno solo).
ALTER TABLE athena_conversations ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE athena_conversations ADD COLUMN IF NOT EXISTS seen_at timestamptz;
UPDATE athena_conversations c SET closed_at = x.at
  FROM (SELECT conversation_id, max(created_at) AS at FROM athena_messages WHERE role = 'sistema' AND body LIKE '% cerró la conversación.' GROUP BY 1) x
 WHERE x.conversation_id = c.id AND c.closed_at IS NULL;
