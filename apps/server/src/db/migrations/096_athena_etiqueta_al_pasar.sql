-- Etiqueta de Pancake que Athena le pone a un chat cuando se lo pasa a una persona, para que el equipo lo encuentre
-- filtrando por ella. Vacío = no pone ninguna (solo lo deja como no leído, como antes).
ALTER TABLE athena_lines ADD COLUMN IF NOT EXISTS handoff_tag text NOT NULL DEFAULT '';
