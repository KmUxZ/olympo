import { resolveSettings } from '../config.ts';
import { purgeMcpCalls } from '../mcp/keys.ts';
import { db } from '../db/db.ts';
import { audit } from '../core/http.ts';
import { ACTIVE_FULL_SECONDS, closeShift, computeSummary } from './summary.ts';
import { evaluateAlarms } from './alarms.ts';
import { deliverQueued, runReminders } from '../hermes/bot.ts';
import { dispatchLinkedGuides } from '../hermes/hoko.ts';
import { logighoTick } from '../hermes/logigho.ts';
import { fillRequests } from '../hermes/request-sheet.ts';
import { LIVE_BACKLOG_MS, pollLive, pollShadow, shiftSweep } from '../athena/shadow.ts';
import { learnTick } from '../athena/learning.ts';
import { sweep as sweepFollowups } from '../athena/followups.ts';
import { sendAlerts } from '../athena/alerts.ts';
import { tick as metaAdsTick } from '../athena/meta-ads.ts';
import { pollInbound } from '../hermes/inbound.ts';
import { hourlyTick as salesReportTick, listen as listenSalesReport } from '../athena/sales-report.ts';

/**
 * Turnos ya cerrados cuyo resumen se calculó con una regla anterior del «tiempo activo»: se recalculan una vez,
 * mientras aún existe su actividad minuto a minuto, para que los reportes no mezclen dos formas de medir.
 */
export async function refreshOldSummaries(): Promise<void> {
  const { rows } = await db.query(
    `SELECT s.* FROM argos_shifts s
      WHERE s.status = 'ended' AND s.summary ? 'activeSeconds' AND coalesce((s.summary->>'activeRule')::int, 60) <> $1
        AND EXISTS (SELECT 1 FROM argos_activity_minutes a WHERE a.shift_id = s.id)
      ORDER BY s.started_at DESC LIMIT 500`,
    [ACTIVE_FULL_SECONDS],
  );
  for (const shift of rows) {
    const summary = await computeSummary(db, shift);
    await db.query(`UPDATE argos_shifts SET summary = $2::jsonb WHERE id = $1`, [shift.id, JSON.stringify(summary)]);
  }
}

/** Cierra turnos que quedaron abiertos sin señal (p. ej. se apagó el equipo sin finalizar el turno). */
export async function autoCloseStaleShifts(): Promise<number> {
  const { rows } = await db.query(
    `SELECT s.*, c.settings FROM argos_shifts s JOIN core_companies c ON c.id = s.company_id WHERE s.status = 'active'`,
  );
  let closed = 0;
  for (const shift of rows) {
    const { autoCloseHours } = resolveSettings(shift.settings);
    const lastSeen: Date = shift.last_sync_at ?? shift.started_at;
    if (Date.now() - lastSeen.getTime() < autoCloseHours * 3600_000) continue;
    // El turno se da por terminado en el último momento del que hay datos, no en la hora del cierre automático.
    await closeShift(db, shift, lastSeen, 'automatico', null);
    await audit(db, {
      companyId: shift.company_id, actorName: 'Sistema', action: 'turno.cierre_automatico', entityType: 'turno', entityId: shift.id,
      summary: `Turno cerrado automáticamente tras ${autoCloseHours} h sin señal`,
    });
    closed++;
  }
  return closed;
}

/**
 * Conservación de datos: elimina los registros por minuto más antiguos que el plazo de cada empresa.
 * Los resúmenes de turno (agregados) se conservan.
 */
export async function purgeOldActivity(): Promise<void> {
  await purgeMcpCalls();
  const { rows } = await db.query(`SELECT id, settings FROM core_companies`);
  for (const company of rows) {
    const { retentionDays } = resolveSettings(company.settings);
    const args = [company.id, String(retentionDays)];
    const a = await db.query(`DELETE FROM argos_activity_minutes WHERE company_id = $1 AND minute_start < now() - ($2 || ' days')::interval`, args);
    const p = await db.query(`DELETE FROM argos_presence_minutes WHERE company_id = $1 AND minute_start < now() - ($2 || ' days')::interval`, args);
    await db.query(`DELETE FROM core_sessions WHERE company_id = $1 AND (expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days')`, [company.id]);
    if (a.count + p.count > 0) {
      await audit(db, {
        companyId: company.id, actorName: 'Sistema', action: 'datos.depuracion', entityType: 'empresa', entityId: company.id,
        summary: `Depuración automática: ${a.count + p.count} registros de actividad con más de ${retentionDays} días`,
        metadata: { actividad: a.count, presencia: p.count, retentionDays },
      });
    }
  }
}

export function startJobs(log: { error: (o: unknown, msg?: string) => void }): () => void {
  const safe = (name: string, fn: () => Promise<unknown>) => () => fn().catch((err) => log.error(err, `tarea ${name} falló`));
  const timers = [
    setInterval(safe('cierre automático', autoCloseStaleShifts), 5 * 60_000),
    setInterval(safe('depuración', purgeOldActivity), 6 * 3600_000),
    setInterval(safe('alarmas', evaluateAlarms), 60_000),
    setInterval(safe('recordatorios de Hermes', runReminders), 60_000),
    setInterval(safe('guías pendientes de Hermes', dispatchLinkedGuides), 60_000),
    setInterval(safe('guías de LogiGho', logighoTick), Math.max(5000, Number(process.env.LOGIGHO_POLL_MS) || 30_000)),
    setInterval(safe('hoja de novedades de LogiGho', fillRequests), 10 * 60_000),
    setInterval(safe('sombra de Athena', pollShadow), 60_000),
    // Cada 5 segundos: las líneas sin avisos de Pancake dependen de esta consulta para enterarse de que el cliente escribió.
    setInterval(safe('Athena en vivo', pollLive), Math.max(2000, Number(process.env.ATHENA_LIVE_POLL_MS) || 5000)),
    setInterval(safe('avisos de Athena', sendAlerts), 60_000),
    setInterval(safe('anuncios de Meta', metaAdsTick), Math.max(5000, Number(process.env.ATHENA_META_TICK_MS) || 120_000)),
    setInterval(safe('retomas de Athena', sweepFollowups), 60_000),
    setInterval(safe('barrido por turnos de Athena', shiftSweep), 60_000),
    setInterval(safe('aprendizajes de Athena', learnTick), 10 * 60_000),
    setInterval(safe('cola de envíos de Hermes', deliverQueued), 5_000),
    setInterval(safe('consulta de mensajes de Hermes', pollInbound), 60_000),
    setInterval(safe('reporte de ventas', salesReportTick), 60_000),
  ];
  setTimeout(safe('cierre automático', autoCloseStaleShifts), 5_000);
  // Al arrancar, Athena en vivo vuelve a mirar las últimas horas: recoge a quien quedó esperando durante el reinicio.
  setTimeout(safe('repaso de Athena en vivo', () => db.query(`UPDATE athena_lines SET shadow_cursor = LEAST(shadow_cursor, now() - ($1 || ' milliseconds')::interval) WHERE live_enabled AND shadow_enabled`, [String(LIVE_BACKLOG_MS)])), 8_000);
  setTimeout(safe('depuración', purgeOldActivity), 15_000);
  setTimeout(safe('resúmenes de turnos', refreshOldSummaries), 20_000);
  // Reporte de ventas: escucha /reporte y /ventas en el grupo de Telegram. Apagado si no está configurado.
  const stopSalesReport = listenSalesReport(log);
  return () => { timers.forEach(clearInterval); stopSalesReport(); };
}
