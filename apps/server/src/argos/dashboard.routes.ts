import type { FastifyInstance } from 'fastify';
import { db, inIds } from '../db/db.ts';
import { guard, visibleUserIds } from '../core/http.ts';
import { startOfLocalDay } from '../core/time.ts';
import { ACTIVE_FULL_SECONDS, computeSummary } from './summary.ts';
import { effectiveSchedule, rosterToday } from './roster.ts';

/**
 * Estados en vivo. Se basan en evidencia, no en suposiciones:
 *  - actividad_observada: hubo eventos de entrada en una herramienta autorizada dentro de la ventana reciente.
 *  - sin_actividad_observada: la extensión está conectada pero no hubo eventos. NO significa que no esté trabajando.
 *  - en_pausa: pausa declarada por la persona.
 *  - sin_senal: la extensión dejó de sincronizar (sin conexión, navegador cerrado o equipo suspendido).
 *  - fuera_de_turno: no hay turno abierto.
 */
/** Porcentaje de segundos con teclado o ratón sobre el tiempo trabajado. `null` si aún no hay un minuto completo. */
export const intensityOf = (activeSeconds: number, workedMs: number): number | null =>
  workedMs >= 60_000 ? Math.max(0, Math.min(100, Math.round((activeSeconds / (workedMs / 1000)) * 100))) : null;

export type LiveState = 'actividad_observada' | 'sin_actividad_observada' | 'en_pausa' | 'sin_senal' | 'fuera_de_turno';

interface Schedule {
  weekdays: number[];
  startTime: string;
  endTime: string;
}

export function isScheduledNow(schedule: Schedule | undefined, timezone: string, now = new Date()): boolean {
  if (!schedule) return false;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  } catch {
    return false;
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  const time = `${get('hour')}:${get('minute')}`;
  const { weekdays, startTime, endTime } = schedule;
  if (startTime <= endTime) return weekdays.includes(day) && time >= startTime && time < endTime;
  // Turno que cruza la medianoche.
  return (weekdays.includes(day) && time >= startTime) || (weekdays.includes((day + 6) % 7) && time < endTime);
}

export function dashboardRoutes(app: FastifyInstance): void {
  app.get('/api/argos/dashboard', guard('admin', 'supervisor'), async (req) => {
    const ctx = req.ctx;
    const now = new Date();
    const { staleSeconds, activityWindowMinutes } = ctx.company.settings;
    const ids = await visibleUserIds(ctx);
    const params: unknown[] = [ctx.companyId];
    let filter = '';
    if (ids) {
      params.push(JSON.stringify(ids));
      filter = `AND u.id ${inIds(2)}`;
    }

    const users = (
      await db.query(
        `SELECT u.id, u.name, u.team_id AS "teamId", t.name AS "teamName"
           FROM core_users u LEFT JOIN core_teams t ON t.id = u.team_id
          WHERE u.company_id = $1 AND u.role = 'seller' AND u.status = 'active' ${filter} ORDER BY u.name`,
        params,
      )
    ).rows;
    const userIds = JSON.stringify(users.map((u) => u.id));

    const [shifts, lines, schedules, incidents] = await Promise.all([
      db.query(`SELECT id, user_id, started_at, last_sync_at FROM argos_shifts WHERE status = 'active' AND user_id ${inIds(1)}`, [userIds]),
      db.query(`SELECT id, label, assigned_user_id FROM argos_lines WHERE active AND assigned_user_id ${inIds(1)} ORDER BY label`, [userIds]),
      db.query(`SELECT user_id, weekdays, start_time AS "startTime", end_time AS "endTime" FROM argos_schedules WHERE user_id ${inIds(1)}`, [userIds]),
      db.query(
        `SELECT i.id, i.user_id AS "userId", u.name AS "userName", i.type, i.description, i.status, i.created_at AS "createdAt"
           FROM argos_incidents i JOIN core_users u ON u.id = i.user_id
          WHERE i.status <> 'resuelta' AND i.user_id ${inIds(1)} ORDER BY i.created_at DESC`,
        [userIds],
      ),
    ]);
    const shiftIds = JSON.stringify(shifts.rows.map((s) => s.id));

    const [breaks, lastActivity, totals] = await Promise.all([
      db.query(`SELECT shift_id, reason, started_at, ended_at FROM argos_breaks WHERE shift_id ${inIds(1)}`, [shiftIds]),
      db.query(
        `SELECT DISTINCT ON (a.shift_id) a.shift_id, a.minute_start, t.name AS tool
           FROM argos_activity_minutes a JOIN argos_tools t ON t.id = a.tool_id
          WHERE a.active_seconds > 0 AND a.shift_id ${inIds(1)}
          ORDER BY a.shift_id, a.minute_start DESC, a.active_seconds DESC`,
        [shiftIds],
      ),
      db.query(
        `SELECT shift_id, count(*)::int AS observed, sum(LEAST(60, round(per_minute * 60.0 / ${ACTIVE_FULL_SECONDS})))::int AS active_seconds
           FROM (SELECT shift_id, minute_start, sum(active_seconds) AS per_minute FROM argos_activity_minutes
                  WHERE active_seconds > 0 AND shift_id ${inIds(1)} GROUP BY shift_id, minute_start) m
          GROUP BY shift_id`,
        [shiftIds],
      ),
    ]);

    // Minutos-persona con actividad observada por hora del día (hora local de la empresa).
    const hourlyRows = await db.query(
      `SELECT extract(hour FROM (a.minute_start AT TIME ZONE $4))::int AS hour, count(DISTINCT (a.shift_id, a.minute_start))::int AS minutes
         FROM argos_activity_minutes a
        WHERE a.company_id = $1 AND a.minute_start >= $2::timestamptz AND a.active_seconds > 0 AND a.user_id ${inIds(3)}
        GROUP BY 1`,
      [ctx.companyId, startOfLocalDay(ctx.company.timezone, now).toISOString(), userIds, ctx.company.timezone],
    );
    const hourly = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      observedMinutes: hourlyRows.rows.find((r) => r.hour === hour)?.minutes ?? 0,
    }));

    // Línea del día: los turnos de hoy de cada persona, minuto a minuto agrupados en tramos.
    const todays = await db.query(
      `SELECT * FROM argos_shifts WHERE company_id = $1 AND (started_at >= $2::timestamptz OR status = 'active') AND user_id ${inIds(3)} ORDER BY started_at LIMIT 80`,
      [ctx.companyId, startOfLocalDay(ctx.company.timezone, now).toISOString(), userIds],
    );
    const timelines: { userId: string; shiftId: string; status: string; segments: unknown }[] = [];
    for (const sh of todays.rows) {
      timelines.push({ userId: sh.user_id, shiftId: sh.id, status: sh.status, segments: sh.status === 'ended' && sh.summary ? sh.summary.timeline : (await computeSummary(db, sh, now)).timeline });
    }

    // En un día con malla, la malla manda sobre el horario fijo.
    const roster = await rosterToday(ctx.companyId, ctx.company.timezone, now);

    const counts: Record<LiveState, number> = { actividad_observada: 0, sin_actividad_observada: 0, en_pausa: 0, sin_senal: 0, fuera_de_turno: 0 };
    let notStarted = 0;

    const sellers = users.map((u) => {
      const shift = shifts.rows.find((s) => s.user_id === u.id);
      const schedule = effectiveSchedule(schedules.rows.find((s) => s.user_id === u.id), roster.entries.get(u.id), roster.weekday);
      const scheduledNow = isScheduledNow(schedule, ctx.company.timezone, now);
      const openIncidents = incidents.rows.filter((i) => i.userId === u.id).length;
      const base = {
        user: u,
        lines: lines.rows.filter((l) => l.assigned_user_id === u.id).map((l) => ({ id: l.id, label: l.label })),
        schedule: schedule ? { weekdays: schedule.weekdays, startTime: schedule.startTime, endTime: schedule.endTime } : null,
        scheduledNow,
        openIncidents,
      };
      if (!shift) {
        counts.fuera_de_turno++;
        if (scheduledNow) notStarted++;
        return { ...base, state: 'fuera_de_turno' as LiveState, since: null, shift: null, break: null, lastActivityAt: null, lastTool: null, lastDataAt: null, observedMinutes: 0, breakMinutes: 0 };
      }
      const shiftBreaks = breaks.rows.filter((b) => b.shift_id === shift.id);
      const open = shiftBreaks.find((b) => !b.ended_at);
      const last = lastActivity.rows.find((a) => a.shift_id === shift.id);
      const lastDataAt: Date = shift.last_sync_at ?? shift.started_at;
      const lastActivityAt: Date | null = last ? new Date(Math.min(last.minute_start.getTime() + 60_000, now.getTime())) : null; // el minuto en curso llega parcial

      let state: LiveState;
      let since: Date;
      if (now.getTime() - lastDataAt.getTime() > staleSeconds * 1000) {
        state = 'sin_senal';
        since = lastDataAt;
      } else if (open) {
        state = 'en_pausa';
        since = open.started_at;
      } else if (lastActivityAt && now.getTime() - lastActivityAt.getTime() <= activityWindowMinutes * 60_000) {
        state = 'actividad_observada';
        since = lastActivityAt;
      } else {
        state = 'sin_actividad_observada';
        since = lastActivityAt ?? shift.started_at;
      }
      counts[state]++;
      const breakMs = shiftBreaks.reduce((sum, b) => sum + ((b.ended_at ?? now).getTime() - b.started_at.getTime()), 0);
      return {
        ...base,
        state,
        since,
        shift: { id: shift.id, startedAt: shift.started_at },
        break: open ? { reason: open.reason, startedAt: open.started_at } : null,
        lastActivityAt,
        lastTool: last?.tool ?? null,
        lastDataAt,
        observedMinutes: totals.rows.find((t) => t.shift_id === shift.id)?.observed ?? 0,
        breakMinutes: Math.round(breakMs / 60_000),
        // Tiempo activo: parte del turno (sin pausas) con uso del equipo; un minuto cuenta completo desde medio minuto de teclado o ratón.
        intensity: intensityOf(totals.rows.find((t) => t.shift_id === shift.id)?.active_seconds ?? 0, now.getTime() - shift.started_at.getTime() - breakMs),
      };
    });

    // Actividad reciente: hechos declarados o registrados en las últimas 24 h (no métricas inferidas).
    const feedRows = await db.query(
      `SELECT * FROM (
         SELECT s.started_at AS at, 'turno_inicio' AS type, s.user_id, '' AS detail FROM argos_shifts s WHERE s.user_id ${inIds(1)}
         UNION ALL
         SELECT s.ended_at, 'turno_fin', s.user_id, coalesce(s.end_reason, '') FROM argos_shifts s WHERE s.ended_at IS NOT NULL AND s.user_id ${inIds(1)}
         UNION ALL
         SELECT b.started_at, 'pausa_inicio', b.user_id, b.reason FROM argos_breaks b WHERE b.user_id ${inIds(1)}
         UNION ALL
         SELECT b.ended_at, 'pausa_fin', b.user_id, b.reason FROM argos_breaks b WHERE b.ended_at IS NOT NULL AND b.user_id ${inIds(1)}
         UNION ALL
         SELECT i.created_at, 'novedad', i.user_id, i.type FROM argos_incidents i WHERE i.user_id ${inIds(1)}
       ) e WHERE e.at > now() - interval '24 hours' ORDER BY e.at DESC LIMIT 25`,
      [userIds],
    );
    const names = new Map(users.map((u) => [u.id, u.name]));

    return {
      serverTime: now,
      hourly,
      timelines,
      settings: { staleSeconds, activityWindowMinutes },
      counts: { ...counts, total: users.length, enTurno: users.length - counts.fuera_de_turno, sinIniciarProgramadas: notStarted, novedadesAbiertas: incidents.rows.length },
      sellers,
      openIncidents: incidents.rows,
      feed: feedRows.rows.map((f) => ({ at: f.at, type: f.type, userName: names.get(f.user_id) ?? '', detail: f.detail })),
    };
  });
}
