// Hermes · avisos desde el Excel de LogiGho: a los clientes cuyo pedido no está en Hermes (se creó directo en LogiGho)
// se les manda el aviso de oficina, novedad o reparto con las plantillas de la línea de Hermes.
// Los datos llegan en la llamada y van directo a la cola: nunca se guardan en el código.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { auditBy, badRequest, guard, parse } from '../core/http.ts';
import type { Ctx } from '../core/http.ts';
import * as bot from './bot.ts';

export type NoticeGroup = 'oficina' | 'novedad' | 'reparto';
const TEMPLATE: Record<NoticeGroup, string> = { oficina: 'hermes_oficina', novedad: 'hermes_novedad', reparto: 'hermes_en_reparto' };
/** Si el cliente ya recibió cualquier mensaje de Hermes en estos días, no se le vuelve a escribir. */
const RECENT_DAYS = 7;

/** Qué aviso le toca según el estado de LogiGho. null = el pedido ya terminó o va en camino: no se avisa. */
export function noticeGroup(state: string): NoticeGroup | null {
  const s = state.toLowerCase();
  if (s.includes('reclame')) return 'oficina';
  if (s.includes('novedad') || s.includes('intento') || s.includes('telemercadeo')) return 'novedad';
  if (s.includes('reparto')) return 'reparto';
  return null;
}

const row = z.object({
  phone: z.string().max(40).default(''),
  name: z.string().max(200).default(''),
  city: z.string().max(200).default(''),
  guide: z.string().max(60).default(''),
  state: z.string().max(200).default(''),
  carrier: z.string().max(60).default(''),
  total: z.string().max(40).default(''),
});
const body = z.object({ rows: z.array(row).max(10000) });
type Row = z.infer<typeof row>;

interface Plan {
  phone: string;
  group: NoticeGroup;
  template: string;
  params: Record<string, string>;
}

const firstName = (s: string) => (s.trim().split(/\s+/)[0] ?? '').toLowerCase().replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase()).slice(0, 60) || 'cliente';
const cityOf = (s: string) => (s.split('/')[0] ?? '').trim().toLowerCase().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase()).slice(0, 80);
const carrierOf = (s: string) => (/inter/i.test(s) ? 'Interrapidísimo' : /env/i.test(s) ? 'Envía' : s.trim() || 'la transportadora');
function paymentOf(total: string): string {
  const n = Math.round(Number(total.replace(/[^\d.]/g, '')));
  return n > 0 ? `Ten listos $${n.toLocaleString('es-CO')} para recibirlo` : 'Ten listo el pago para recibirlo';
}
function reasonOf(state: string): string {
  const s = state.toLowerCase();
  if (s.includes('telemercadeo')) return 'la transportadora no logró comunicarse contigo';
  if (s.includes('intento')) return 'la transportadora pasó a entregarlo y no encontró a nadie';
  return 'la transportadora reportó un inconveniente';
}

/** Arma un aviso por teléfono (si sale en varios grupos, gana oficina, luego novedad, luego reparto). */
export function planNotices(rows: Row[]): { plans: Plan[]; finished: number; noPhone: number } {
  const order: NoticeGroup[] = ['oficina', 'novedad', 'reparto'];
  const best = new Map<string, { group: NoticeGroup; r: Row }>();
  let finished = 0, noPhone = 0;
  for (const r of rows) {
    const group = noticeGroup(r.state);
    if (!group) { finished++; continue; }
    const digits = r.phone.replace(/\D/g, '').slice(-10);
    if (digits.length !== 10 || !digits.startsWith('3')) { noPhone++; continue; }
    const prev = best.get(digits);
    if (prev && order.indexOf(prev.group) <= order.indexOf(group)) continue;
    best.set(digits, { group, r });
  }
  const plans = [...best].map(([digits, { group, r }]) => {
    const code = `guía ${r.guide}`.trim();
    const name = firstName(r.name);
    const params: Record<string, string> =
      group === 'oficina'
        ? { customer_name: name, order_code: code, carrier: carrierOf(r.carrier), city: cityOf(r.city), tracking_number: r.guide, payment: paymentOf(r.total) }
        : group === 'novedad'
          ? { customer_name: name, order_code: code, reason: reasonOf(r.state) }
          : { customer_name: name, order_code: code, payment: paymentOf(r.total) };
    return { phone: `57${digits}`, group, template: TEMPLATE[group], params };
  });
  return { plans, finished, noPhone };
}

/** Teléfonos (últimos 10 dígitos) que ya recibieron o tienen en cola un mensaje de Hermes en los últimos días. */
async function recentlyMessaged(companyId: string): Promise<Set<string>> {
  const { rows } = await db.query<{ tel: string }>(
    `SELECT DISTINCT right(regexp_replace(phone, '\\D', '', 'g'), 10) AS tel FROM hermes_messages
      WHERE company_id = $1 AND direction = 'out' AND status IN ('enviado', 'recibido', 'en_cola') AND created_at > now() - ($2 || ' days')::interval`,
    [companyId, String(RECENT_DAYS)],
  );
  return new Set(rows.map((r) => r.tel));
}

async function review(ctx: Ctx, rows: Row[]) {
  const { plans, finished, noPhone } = planNotices(rows);
  const recent = await recentlyMessaged(ctx.companyId);
  const ch = await bot.channelOf(ctx.companyId);
  const fresh = plans.filter((p) => !recent.has(p.phone.slice(-10)));
  const groups = (['oficina', 'novedad', 'reparto'] as NoticeGroup[]).map((g) => ({
    group: g,
    found: plans.filter((p) => p.group === g).length,
    toSend: fresh.filter((p) => p.group === g).length,
    template: Boolean(ch.templates[TEMPLATE[g]]),
  }));
  return { plans: fresh, ch, summary: { rows: rows.length, finished, noPhone, alreadyMessaged: plans.length - fresh.length, groups, channel: ch.driver === 'pancake' && Boolean(ch.channel) } };
}

export function noticeRoutes(app: FastifyInstance): void {
  /** Cuenta a quiénes les llegaría cada aviso, sin enviar nada. */
  app.post('/api/hermes/notices/preview', guard('admin', 'supervisor'), async (req) => {
    const b = parse(body, req.body);
    return (await review(req.ctx, b.rows)).summary;
  });

  /** Pone los avisos en la cola de Hermes, que los manda de a poco. */
  app.post('/api/hermes/notices/send', guard('admin', 'supervisor'), async (req) => {
    const b = parse(body, req.body);
    const { plans, ch, summary } = await review(req.ctx, b.rows);
    if (!summary.channel) throw badRequest('La línea de WhatsApp de Hermes no está conectada.');
    let queued = 0, noTemplate = 0;
    for (const p of plans) {
      const templateId = ch.templates[p.template];
      if (!templateId) { noTemplate++; continue; }
      await db.query(
        `INSERT INTO hermes_messages (company_id, order_id, phone, direction, kind, template, body, buttons, status, sender, error, delivery)
         VALUES ($1, NULL, $2, 'out', 'plantilla', $3, $4, '[]'::jsonb, 'en_cola', $5, '', $6::jsonb)`,
        [req.ctx.companyId, p.phone, p.template, bot.renderTemplate(p.template, p.params), `${req.ctx.name} (avisos desde Excel)`, JSON.stringify({ mode: 'plantilla', templateId, params: p.params })],
      );
      queued++;
    }
    await auditBy(req.ctx, { action: 'hermes.avisos_excel', entityType: 'mensaje', summary: `Puso en cola ${queued} aviso(s) desde un Excel de LogiGho`, metadata: { queued, noTemplate, groups: summary.groups } });
    return { queued, noTemplate, summary };
  });
}
