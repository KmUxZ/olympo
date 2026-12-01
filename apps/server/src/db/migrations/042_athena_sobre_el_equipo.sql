-- Athena en vivo · opción para que también atienda los chats que ya respondió alguien del equipo desde Pancake.
ALTER TABLE athena_settings ADD COLUMN live_over_staff boolean NOT NULL DEFAULT false;
