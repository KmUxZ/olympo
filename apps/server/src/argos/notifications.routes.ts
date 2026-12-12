// Contadores para el menú: alertas abiertas, mensajes sin leer y tareas pendientes de hoy.
import { healthOf } from '../athena/health.ts';
import { waitingFor } from '../athena/inbox.routes.ts';
import type { FastifyInstance } from 'fastify';
import { db } from '../db/db.ts';
import { guard, scopeSql } from '../core/http.ts';
import { startOfLocalDay } from '../core/time.ts';
import { agendaVisibility } from './agenda.routes.ts';
import { receivedSql } from './messages.routes.ts';

export function notificationRoutes(app: FastifyInstance): void {
  app.get('/api/argos/notifications', guard(), async (req) => {
    const ctx = req.ctx;

    let openAlerts = 0;
    let recentAlerts: { id: string; message: string }[] = [];
    if (ctx.role !== 'seller') {
      const params: unknown[] = [ctx.companyId];
      const scope = await scopeSql(ctx, 'a.user_id', params);
      const { rows } = await db.query(`SELECT a.id, a.message FROM argos_alerts a WHERE a.company_id = $1 AND a.resolved_at IS NULL AND a.ack_at IS NULL ${scope} ORDER BY a.started_at DESC LIMIT 20`, params);
      openAlerts = rows.length;
      recentAlerts = rows;
    }

    const mParams: unknown[] = [ctx.companyId];
    const received = await receivedSql(ctx, mParams);
    mParams.push(ctx.userId);
    const unread = await db.query(
      `SELECT count(*)::int AS n FROM argos_messages m
        WHERE m.company_id = $1 AND ${received}
          AND NOT EXISTS (SELECT 1 FROM argos_message_reads r WHERE r.message_id = m.id AND r.user_id = $${mParams.length})`,
      mParams,
    );

    // Pendientes hasta el final de hoy (incluye atrasados de los últimos 30 días).
    const dayStart = startOfLocalDay(ctx.company.timezone);
    const aParams: unknown[] = [ctx.companyId, new Date(dayStart.getTime() - 30 * 86400_000).toISOString(), new Date(dayStart.getTime() + 86400_000).toISOString()];
    const visible = await agendaVisibility(ctx, aParams);
    const tasks = await db.query(
      `SELECT count(*)::int AS n FROM argos_agenda a
        WHERE a.company_id = $1 AND a.status = 'pendiente' AND a.starts_at >= $2::timestamptz AND a.starts_at < $3::timestamptz ${visible}`,
      aParams,
    );

    // Pedidos de Hermes que esperan a una persona.
    const hParams: unknown[] = [ctx.companyId];
    let hScope = '';
    if (ctx.role === 'seller') {
      hParams.push(ctx.userId);
      hScope = ' AND seller_user_id = $2';
    }
    // Para la vendedora lo pendiente son las correcciones que le pidieron, no la atención de logística.
    const hermes = await db.query(`SELECT count(*)::int AS n FROM hermes_orders WHERE company_id = $1 AND ${ctx.role === 'seller' ? 'correction_requested_at IS NOT NULL' : 'attention'} ${hScope}`, hParams);

    // Para el vendedor: los chats que Athena pasó a una persona y nadie tomó, más los suyos en que el cliente volvió a escribir.
    const athena = ctx.role === 'seller' ? (ctx.company.products.includes('athena') ? await waitingFor(ctx) : 0) : (await db.query(`SELECT count(*)::int AS n FROM athena_conversations WHERE company_id = $1 AND attention AND NOT is_test`, [ctx.companyId])).rows[0].n;
    // Avisos de Athena: se alcanzó el límite de gasto o una línea dejó de leerse.
    const athenaWarnings = ctx.role === 'seller' || !ctx.company.products.includes('athena') ? 0 : (await healthOf(ctx.companyId).catch(() => ({ warnings: [] as string[] }))).warnings.length;

    // Zeus: seguimientos que vencen hoy o ya vencieron. La vendedora solo cuenta los suyos.
    const zParams: unknown[] = [ctx.companyId, ctx.company.timezone];
    if (ctx.role === 'seller') zParams.push(ctx.userId);
    const zeus = await db.query(
      `SELECT count(*)::int AS n FROM zeus_followups WHERE company_id = $1 AND status = 'pendiente' AND due_on <= to_char(now() AT TIME ZONE $2, 'YYYY-MM-DD')${ctx.role === 'seller' ? ' AND assigned_user_id = $3' : ''}`,
      zParams,
    );

    return { zeusAttention: zeus.rows[0].n, athenaAttention: athena, athenaWarnings, hermesAttention: hermes.rows[0].n, openAlerts, recentAlerts, unreadMessages: unread.rows[0].n, pendingToday: tasks.rows[0].n };
  });
}
