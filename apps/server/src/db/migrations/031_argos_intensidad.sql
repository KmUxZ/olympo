-- Argos · intensidad: segundos con teclado o ratón dentro del turno (sin contar pausas no es posible aquí: se usa
-- el total del turno, que es lo que hay guardado). Se calcula para los turnos ya cerrados que aún conservan su
-- actividad por minuto; los más antiguos, ya depurados, quedan sin el dato.
UPDATE argos_shifts s
   SET summary = s.summary || jsonb_build_object('activeSeconds', t.secs)
  FROM (
    SELECT shift_id, sum(LEAST(60, per_minute))::int AS secs
      FROM (SELECT shift_id, minute_start, sum(active_seconds) AS per_minute FROM argos_activity_minutes GROUP BY shift_id, minute_start) m
     GROUP BY shift_id
  ) t
 WHERE t.shift_id = s.id AND s.status = 'ended' AND s.summary IS NOT NULL AND NOT (s.summary ? 'activeSeconds');
