-- Recargas de saldo de IA por empresa. El saldo se calcula: lo recargado menos lo que gastó su chatbot desde la primera recarga.
-- Un valor negativo es un ajuste (para cuadrar con lo que muestra la cuenta de Anthropic).
CREATE TABLE IF NOT EXISTS core_ai_topups (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES core_companies(id) ON DELETE CASCADE,
  amount_usd   numeric(10,2) NOT NULL CHECK (amount_usd <> 0),
  paid_on      date NOT NULL,
  note         text NOT NULL DEFAULT '',
  created_by   text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS core_ai_topups_company ON core_ai_topups (company_id, paid_on);
