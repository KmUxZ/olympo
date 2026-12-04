-- Línea que solo atiende ciertos productos: Athena toma el chat si llegó por el anuncio de uno de ellos; los demás quedan para el equipo.
-- Vacío = atiende todos, como siempre.
ALTER TABLE athena_lines ADD COLUMN live_products jsonb NOT NULL DEFAULT '[]'::jsonb;
