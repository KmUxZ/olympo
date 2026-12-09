-- Auditor de ventas de Athena: lo que decidió quien revisó una venta señalada (está bien o es repetida).
-- Las señales se calculan al abrir la pantalla; aquí solo se guarda la revisión de la persona.
CREATE TABLE IF NOT EXISTS athena_sale_reviews (
  conversation_id uuid PRIMARY KEY REFERENCES athena_conversations(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES core_companies(id) ON DELETE CASCADE,
  verdict text NOT NULL CHECK (verdict IN ('ok', 'repetida')),
  by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS athena_sale_reviews_company ON athena_sale_reviews (company_id);
