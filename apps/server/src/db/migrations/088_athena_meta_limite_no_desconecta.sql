-- Meta respondió «demasiadas consultas» y se tomó como permiso vencido: la conexión quedó marcada como caída y dejó de
-- leerse. Ese aviso es pasajero, así que se quita la marca para que vuelva a leer sola.
UPDATE athena_meta SET failing_since = NULL WHERE failing_since IS NOT NULL AND (status ILIKE '%too many calls%' OR status ILIKE '%request limit%');
