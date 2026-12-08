-- Athena · aprendizajes: lecciones que Athena saca de ver cómo responde el vendedor en los chats reales.
-- Nacen como «propuesta»; solo las que un administrador aprueba entran en lo que Athena aplica en esa línea.
CREATE TABLE athena_lessons (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES core_companies(id),
  line_id     uuid REFERENCES athena_lines(id) ON DELETE CASCADE,
  situation   text NOT NULL DEFAULT '',       -- cuándo aplica: «cuando el cliente pregunta si es original»
  lesson      text NOT NULL,                  -- qué hacer, en una instrucción
  example     text NOT NULL DEFAULT '',       -- un pedazo de chat que lo muestra, sin datos personales
  status      text NOT NULL DEFAULT 'propuesta' CHECK (status IN ('propuesta', 'aprobada', 'descartada')),
  decided_by  text NOT NULL DEFAULT '',
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX athena_lessons_line ON athena_lessons (company_id, line_id, status);

-- Cada análisis: cuántos chats leyó, cuántas lecciones propuso y cuánto costó (cuenta en el gasto del día).
CREATE TABLE athena_lesson_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES core_companies(id),
  line_id     uuid REFERENCES athena_lines(id) ON DELETE CASCADE,
  chats       integer NOT NULL DEFAULT 0,
  lessons     integer NOT NULL DEFAULT 0,
  cost        numeric NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX athena_lesson_runs_company ON athena_lesson_runs (company_id, created_at);

ALTER TABLE athena_lines ADD COLUMN IF NOT EXISTS learn_at timestamptz;                  -- último análisis
ALTER TABLE athena_lines ADD COLUMN IF NOT EXISTS learn_status text NOT NULL DEFAULT ''; -- qué pasó en el último
ALTER TABLE athena_conversations ADD COLUMN IF NOT EXISTS learned_at timestamptz;        -- cada chat se estudia una sola vez
