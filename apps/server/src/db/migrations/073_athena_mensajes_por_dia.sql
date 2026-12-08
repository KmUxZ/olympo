-- Athena · el gasto del día, la velocidad y la salud leen «los mensajes de esta empresa desde hoy».
-- Sin este índice esa lectura recorre todos los mensajes de la empresa en cada respuesta.
CREATE INDEX IF NOT EXISTS athena_messages_company_day ON athena_messages (company_id, created_at);
