/**
 * Athena · bandeja «Mis chats» del vendedor.
 *
 * El vendedor ve solo los chats que Athena pasó a una persona (los que esperan a alguien del equipo) y los que él tomó.
 * Puede tomarlos, contestar por WhatsApp, devolvérselos a Athena o darlos por terminados. Puede seguir contestando en
 * Pancake al mismo tiempo: lo que escribe allá entra a la conversación y lo que escribe aquí sale por Pancake.
 * No ve el catálogo, los ajustes ni los chats que Athena atiende sola.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { HttpError, badRequest, guard, notFound, parse } from '../core/http.ts';
import type { Ctx } from '../core/http.ts';
import * as engine from './engine.ts';
import * as shadow from './shadow.ts';

const idParam = z.object({ id: z.uuid() });

/** Solo chats reales en vivo: ni pruebas ni sombra. */
const REAL = `NOT c.is_test AND NOT c.is_shadow AND c.is_live`;
/** Lo que ve cada quien: los que esperan a una persona y no los tomó otro, más los que tomó él. */
const VISIBLE = `(c.status <> 'cerrada' AND ((c.attention AND (c.status <> 'humano' OR c.taken_by_user IS NULL OR c.taken_by_user = $2)) OR (c.status = 'humano' AND c.taken_by_user = $2)))`;

/** Cuántos chats esperan al vendedor: los que nadie tomó y los suyos en que el cliente volvió a escribir. */
export async function waitingFor(ctx: Ctx): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM athena_conversations c
      WHERE c.company_id = $1 AND ${REAL} AND c.attention AND c.status <> 'cerrada' AND (c.status <> 'humano' OR c.taken_by_user IS NULL OR c.taken_by_user = $2)`,
    [ctx.companyId, ctx.userId],
  );
  return rows[0].n;
}

/** La conversación, si este usuario puede verla desde la bandeja. Quien supervisa ve todas. */
async function visibleConversation(ctx: Ctx, id: string): Promise<engine.Conversation & { taken_by_user: string | null; taken_by: string }> {
  const { rows } = await db.query(`SELECT c.* FROM athena_conversations c WHERE c.id = $1 AND c.company_id = $3 AND ${REAL} AND (${VISIBLE} OR $4)`, [
    id,
    ctx.userId,
    ctx.companyId,
    ctx.role !== 'seller',
  ]);
  if (!rows[0]) throw notFound('Este chat ya no está en tu bandeja.');
  return rows[0];
}

/** Toma el chat para este usuario si está libre (o ya es suyo). Si lo tiene otro, no se lo quita. */
async function take(ctx: Ctx, c: engine.Conversation & { taken_by_user: string | null; taken_by: string }): Promise<void> {
  if (c.status === 'humano' && c.taken_by_user === ctx.userId) {
    await db.query(`UPDATE athena_conversations SET attention = false WHERE id = $1`, [c.id]);
    return;
  }
  const { rows } = await db.query(
    `UPDATE athena_conversations SET status = 'humano', attention = false, taken_by = $3, taken_by_user = $2
      WHERE id = $1 AND status <> 'cerrada' AND (status <> 'humano' OR taken_by_user IS NULL OR taken_by_user = $2) RETURNING id`,
    [c.id, ctx.userId, ctx.name],
  );
  if (!rows.length) {
    const who = (await db.query<{ taken_by: string }>(`SELECT taken_by FROM athena_conversations WHERE id = $1`, [c.id])).rows[0]?.taken_by;
    throw new HttpError(409, 'ya_tomado', `Este chat ya lo tomó ${who || 'otra persona'}.`);
  }
  await engine.addMessage(c, 'sistema', `${ctx.name} tomó la conversación.`);
}

/** Solo quien lo tomó (o quien supervisa) puede soltarlo o cerrarlo. */
function assertMine(ctx: Ctx, c: { status: string; taken_by_user: string | null }): void {
  if (ctx.role !== 'seller') return;
  if (c.status !== 'humano' || c.taken_by_user !== ctx.userId) throw new HttpError(409, 'no_es_tuyo', 'Primero toma este chat.');
}

export function athenaInboxRoutes(app: FastifyInstance): void {

  app.get('/api/athena/inbox', guard('admin', 'supervisor', 'seller'), async (req) => {
    const ctx = req.ctx;
    const { rows } = await db.query(
      `SELECT c.id, c.phone, c.customer_name AS "customerName", (SELECT l.name FROM athena_lines l WHERE l.id = c.line_id) AS "lineName",
              c.status, c.attention, c.handoff_reason AS "handoffReason", c.taken_by AS "takenBy",
              (c.status = 'humano' AND c.taken_by_user = $2) AS mine, c.last_message_at AS "lastMessageAt",
              m.body AS "lastBody", m.role AS "lastRole"
         FROM athena_conversations c
         LEFT JOIN LATERAL (SELECT body, role FROM athena_messages x WHERE x.conversation_id = c.id AND x.role <> 'sistema' ORDER BY x.created_at DESC, x.id DESC LIMIT 1) m ON true
        WHERE c.company_id = $1 AND ${REAL} AND ${VISIBLE}
        ORDER BY (c.status = 'humano' AND c.taken_by_user = $2 AND c.attention) DESC, (c.status = 'humano' AND c.taken_by_user = $2) DESC, c.last_message_at DESC
        LIMIT 200`,
      [ctx.companyId, ctx.userId],
    );
    return { chats: rows, waiting: rows.filter((r) => r.attention).length };
  });

  app.get('/api/athena/inbox/:id', guard('admin', 'supervisor', 'seller'), async (req) => {
    const { id } = parse(idParam, req.params);
    const c = await visibleConversation(req.ctx, id);
    const messages = await db.query(`SELECT id, role, body, sender, created_at AS "createdAt" FROM athena_messages WHERE conversation_id = $1 ORDER BY created_at, id`, [id]);
    const line = c.line_id ? (await db.query<{ name: string }>(`SELECT name FROM athena_lines WHERE id = $1`, [c.line_id])).rows[0]?.name ?? '' : '';
    return {
      chat: {
        id: c.id, phone: c.phone, customerName: c.customer_name, lineName: line, status: c.status, attention: c.attention,
        handoffReason: (c as unknown as { handoff_reason: string }).handoff_reason, takenBy: c.taken_by, mine: c.status === 'humano' && c.taken_by_user === req.ctx.userId,
      },
      messages: messages.rows,
    };
  });

  app.post('/api/athena/inbox/:id/take', guard('admin', 'supervisor', 'seller'), async (req) => {
    const { id } = parse(idParam, req.params);
    await take(req.ctx, await visibleConversation(req.ctx, id));
    return { ok: true };
  });

  app.post('/api/athena/inbox/:id/message', guard('admin', 'supervisor', 'seller'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ body: z.string().trim().min(1).max(1500) }), req.body);
    const c = await visibleConversation(req.ctx, id);
    // Contestar es tomarlo: así Athena se calla y nadie más le escribe al mismo cliente.
    await take(req.ctx, c);
    const res = await engine.sendHuman(c, b.body);
    if (!res.ok) throw badRequest(`No se pudo enviar por WhatsApp: ${res.error ?? 'error'}. Respóndele desde Pancake.`, 'envio_fallido');
    await engine.addMessage(c, 'persona', b.body, req.ctx.name, { sent: true });
    return { ok: true };
  });

  /** Se lo devuelve a Athena: ella sigue atendiendo y, si el cliente quedó esperando, le responde ya. */
  app.post('/api/athena/inbox/:id/release', guard('admin', 'supervisor', 'seller'), async (req) => {
    const { id } = parse(idParam, req.params);
    const c = await visibleConversation(req.ctx, id);
    assertMine(req.ctx, c);
    await db.query(`UPDATE athena_conversations SET status = 'bot', attention = false, handoff_reason = '', taken_by = '', taken_by_user = NULL WHERE id = $1`, [id]);
    await engine.addMessage(c, 'sistema', `${req.ctx.name} le devolvió la conversación a Athena.`);
    if (c.external_id) void shadow.recheck(req.ctx.companyId, c.external_id).catch(() => undefined);
    return { ok: true };
  });

  /** Terminado: el chat se cierra y sale de la bandeja. Si el cliente vuelve a escribir, Athena decide de nuevo. */
  app.post('/api/athena/inbox/:id/done', guard('admin', 'supervisor', 'seller'), async (req) => {
    const { id } = parse(idParam, req.params);
    const c = await visibleConversation(req.ctx, id);
    assertMine(req.ctx, c);
    await db.query(`UPDATE athena_conversations SET status = 'cerrada', attention = false, closed_at = now() WHERE id = $1`, [id]);
    await engine.addMessage(c, 'sistema', `${req.ctx.name} cerró la conversación.`);
    return { ok: true };
  });
}
