-- Athena · límite de gasto diario de la IA y aviso cuando una línea deja de leerse.
ALTER TABLE athena_settings ADD COLUMN daily_budget_usd numeric(10, 2) NOT NULL DEFAULT 0;   -- 0 = sin límite
ALTER TABLE athena_lines ADD COLUMN shadow_error_since timestamptz;                          -- desde cuándo falla la lectura; vacío = bien
