-- Athena · fotos que se adjuntan como «cliente» en las conversaciones de prueba, para ensayar cómo responde a una imagen.
CREATE TABLE athena_chat_images (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES core_companies(id),
  conversation_id uuid NOT NULL REFERENCES athena_conversations(id) ON DELETE CASCADE,
  mime            text NOT NULL,
  data            text NOT NULL,          -- imagen en base64 (ya reducida en el navegador)
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX athena_chat_images_conversation ON athena_chat_images (conversation_id, created_at);
