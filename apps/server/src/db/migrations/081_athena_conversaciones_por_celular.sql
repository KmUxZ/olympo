-- Athena busca la conversación abierta de un celular en cada mensaje que llega: con miles de conversaciones,
-- sin este índice esa búsqueda recorría todas las de la empresa.
CREATE INDEX IF NOT EXISTS athena_conversations_phone ON athena_conversations (company_id, phone);
