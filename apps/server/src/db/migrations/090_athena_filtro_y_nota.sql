-- Athena · aprendizajes con filtro: una lección espera «en observación» hasta que el mismo patrón se ve en varios chats con venta.
-- Y nota en sombra: qué tan bien habría respondido Athena frente a lo que respondió el vendedor.
ALTER TABLE athena_lessons DROP CONSTRAINT IF EXISTS athena_lessons_status_check;
ALTER TABLE athena_lessons ADD CONSTRAINT athena_lessons_status_check CHECK (status IN ('observacion', 'propuesta', 'aprobada', 'descartada'));
-- Las lecciones de antes no guardaban en qué chats se vieron: a esas no se les exige evidencia.
ALTER TABLE athena_lessons ADD COLUMN IF NOT EXISTS needs_evidence boolean NOT NULL DEFAULT false;
ALTER TABLE athena_lessons ADD COLUMN IF NOT EXISTS filter_reason text NOT NULL DEFAULT '';   -- por qué la frenó el filtro; vacío = no la frenó

-- En qué chats se vio cada lección y quién los atendió.
CREATE TABLE IF NOT EXISTS athena_lesson_evidence (
  lesson_id        uuid NOT NULL REFERENCES athena_lessons(id) ON DELETE CASCADE,
  conversation_id  uuid NOT NULL REFERENCES athena_conversations(id) ON DELETE CASCADE,
  seller           text NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lesson_id, conversation_id)
);

-- Una fila por respuesta de sombra comparada con la del vendedor. Los textos van sin teléfonos ni correos.
CREATE TABLE IF NOT EXISTS athena_shadow_grades (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES core_companies(id),
  line_id          uuid REFERENCES athena_lines(id) ON DELETE CASCADE,
  conversation_id  uuid NOT NULL REFERENCES athena_conversations(id) ON DELETE CASCADE,
  message_id       uuid NOT NULL UNIQUE REFERENCES athena_messages(id) ON DELETE CASCADE,
  topic            text NOT NULL DEFAULT 'otro',
  verdict          text NOT NULL CHECK (verdict IN ('igual', 'mejor', 'peor', 'grave', 'sin_comparar')),
  seller_grave     boolean NOT NULL DEFAULT false,   -- el vendedor inventó un precio o prometió algo que no es: de ese chat no se aprende
  reason           text NOT NULL DEFAULT '',
  customer_text    text NOT NULL DEFAULT '',
  athena_text      text NOT NULL DEFAULT '',
  seller_text      text NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS athena_shadow_grades_line ON athena_shadow_grades (company_id, line_id, created_at);
CREATE INDEX IF NOT EXISTS athena_shadow_grades_chat ON athena_shadow_grades (conversation_id) WHERE seller_grave;

ALTER TABLE athena_lines ADD COLUMN IF NOT EXISTS grade_at timestamptz;                  -- última nota en sombra
ALTER TABLE athena_lines ADD COLUMN IF NOT EXISTS grade_status text NOT NULL DEFAULT '';
