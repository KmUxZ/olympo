-- Athena · bandeja «Mis chats» del vendedor: quién tomó la conversación, por usuario (taken_by guarda solo el nombre).
ALTER TABLE athena_conversations ADD COLUMN taken_by_user uuid REFERENCES core_users(id) ON DELETE SET NULL;
CREATE INDEX athena_conversations_taken_by_user_idx ON athena_conversations (company_id, taken_by_user) WHERE taken_by_user IS NOT NULL;
CREATE INDEX athena_conversations_attention_idx ON athena_conversations (company_id) WHERE attention;
