// Hermes · devoluciones: una sola lista con lo que vuelve por LogiGho y por Hoko, y lo que ya se escaneó al llegar.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { guard, notFound, parse } from '../core/http.ts';
import { localParts, localToUtc } from '../core/time.ts';
import { buildXlsx } from '../core/xlsx.ts';
import type { Cell } from '../core/xlsx.ts';
import * as bot from './bot.ts';

/** En devolución: lo dice el pedido o lo dice la guía en Hoko. */
const RETURN = `(o.status = 'devuelto' OR (o.operator_ref <> '' AND o.operator_state IN ('11', '19', '20')))`;
const PLATFORM = `CASE WHEN op.driver IN ('logigho', 'hoko') THEN op.driver ELSE 'otra' END`;
const PLATFORM_LABEL: Record<string, string> = { logigho: 'LogiGho', hoko: 'Hoko', otra: 'Otra' };
const MAX_LIST = 300;

/** Anota un código escaneado que no es de ningún pedido. Las palabras sueltas del texto de un QR no se guardan. */
export async function rememberUnknown(companyId: string, code: string, by: string): Promise<void> {
  if ((code.match(/\d/g) ?? []).length < 5 || code.length > 200) return;
  await db.query(
    `INSERT INTO hermes_return_unknown (company_id, code, scanned_by) VALUES ($1, $2, $3) ON CONFLICT (company_id, code) DO NOTHING`,
    [companyId, code, by],
  );
}

/**
 * Guarda la guía de regreso de un pedido. Si ese paquete ya se había escaneado cuando todavía no se sabía de quién era,
 * queda recibido con la fecha y la persona de ese escaneo.
 */
export async function setReturnGuide(orderId: string, guide: string): Promise<void> {
  const { rows } = await db.query<{ id: string; company_id: string; return_received_at: Date | null }>(
    `UPDATE hermes_orders SET return_guide = $2 WHERE id = $1 RETURNING id, company_id, return_received_at`, [orderId, guide.slice(0, 60)]);
  const o = rows[0];
  if (!o) return;
  const seen = (await db.query<{ scanned_by: string; scanned_at: Date }>(
    `DELETE FROM hermes_return_unknown WHERE company_id = $1 AND (code = $2 OR (length($2) >= 8 AND position($2 IN code) > 0)) RETURNING scanned_by, scanned_at`, [o.company_id, guide])).rows[0];
  if (!seen || o.return_received_at) return;
  await db.query(`UPDATE hermes_orders SET return_received_at = $2, return_received_by = $3 WHERE id = $1`, [o.id, seen.scanned_at, seen.scanned_by]);
  await bot.logEvent(o, 'devolucion_recibida', 'Devolución rectificada: el paquete ya se había escaneado con su guía de regreso', seen.scanned_by);
}

interface ReturnRow {
  id: string; code: string; customerName: string; phone: string; city: string; carrier: string; trackingNumber: string; returnGuide: string; platform: string; operatorName: string | null;
  items: { name?: string; qty?: number }[]; total: number; returnedAt: Date | null; receivedAt: Date | null; receivedBy: string;
}

export function returnRoutes(app: FastifyInstance): void {
  app.get('/api/hermes/returns', guard('admin', 'supervisor'), async (req, reply) => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
    const q = parse(z.object({
      view: z.enum(['pendientes', 'llegaron', 'sin_pedido']).default('pendientes'),
      platform: z.enum(['logigho', 'hoko', 'otra']).optional(),
      from: day, to: day, q: z.string().trim().max(80).optional(), format: z.enum(['xlsx']).optional(),
    }), req.query);
    const tz = req.ctx.company.timezone;
    const dayStart = (d: string, plus = 0) => { const [y, m, dd] = d.split('-').map(Number); return localToUtc(tz, y, m, dd + plus).toISOString(); };

    // Fechas: en «ya llegaron» y «sin pedido», el día del escaneo; en «faltan por llegar», el día en que se supo de la devolución.
    const params: unknown[] = [req.ctx.companyId];
    const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
    const from = q.from ? add(dayStart(q.from)) : '', to = q.to ? add(dayStart(q.to, 1)) : '';
    const between = (col: string) => `${from ? ` AND ${col} >= ${from}::timestamptz` : ''}${to ? ` AND ${col} < ${to}::timestamptz` : ''}`;
    let match = '', matchCode = '';
    if (q.q) {
      const like = add(`%${q.q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`);
      match = ` AND (lower(o.customer_name) LIKE ${like} OR o.phone LIKE ${like} OR lower(o.code) LIKE ${like} OR lower(o.tracking_number) LIKE ${like} OR lower(o.return_guide) LIKE ${like})`;
      matchCode = ` AND lower(u.code) LIKE ${like}`;
    }
    const RETURNED = `coalesce(o.returned_at, o.updated_at)`;
    const PENDING = `(${RETURN} AND o.return_received_at IS NULL${between(RETURNED)})`;
    const ARRIVED = `(o.return_received_at IS NOT NULL${between('o.return_received_at')})`;
    const FROM = `FROM hermes_orders o LEFT JOIN hermes_operators op ON op.id = o.operator_id WHERE o.company_id = $1${match}`;
    const [byPlatform, unknownCount] = await Promise.all([
      db.query<{ platform: string; pending: number; arrived: number }>(
        `SELECT ${PLATFORM} AS platform, (count(*) FILTER (WHERE ${PENDING}))::int AS pending, (count(*) FILTER (WHERE ${ARRIVED}))::int AS arrived
           ${FROM} AND (${PENDING} OR ${ARRIVED}) GROUP BY 1`, params),
      db.query<{ n: number }>(`SELECT count(*)::int AS n FROM hermes_return_unknown u WHERE u.company_id = $1${between('u.scanned_at')}${matchCode}`, params),
    ]);
    const mine = byPlatform.rows.filter((r) => !q.platform || r.platform === q.platform);
    const counts = { pendientes: mine.reduce((n, r) => n + r.pending, 0), llegaron: mine.reduce((n, r) => n + r.arrived, 0), sin_pedido: unknownCount.rows[0].n };

    const limit = q.format ? 10_000 : MAX_LIST;
    let orders: ReturnRow[] = [];
    let unknown: { id: string; code: string; scannedAt: Date; scannedBy: string }[] = [];
    if (q.view === 'sin_pedido') {
      unknown = (await db.query<(typeof unknown)[number]>(
        `SELECT u.id, u.code, u.scanned_at AS "scannedAt", u.scanned_by AS "scannedBy" FROM hermes_return_unknown u
          WHERE u.company_id = $1${between('u.scanned_at')}${matchCode} ORDER BY u.scanned_at DESC LIMIT ${limit}`, params)).rows;
    } else {
      const only = q.platform ? ` AND ${PLATFORM} = ${add(q.platform)}` : '';
      orders = (await db.query<ReturnRow>(
        `SELECT o.id, o.code, o.customer_name AS "customerName", o.phone, o.city, o.carrier, o.tracking_number AS "trackingNumber", o.return_guide AS "returnGuide", ${PLATFORM} AS platform,
                op.name AS "operatorName", o.items, o.total, ${RETURNED} AS "returnedAt", o.return_received_at AS "receivedAt", o.return_received_by AS "receivedBy"
           ${FROM}${only} AND ${q.view === 'llegaron' ? ARRIVED : PENDING}
          ORDER BY ${q.view === 'llegaron' ? 'o.return_received_at' : RETURNED} DESC, o.id LIMIT ${limit}`, params)).rows;
    }

    if (q.format === 'xlsx') {
      // Fecha y hora local como las guarda Excel.
      const when = (d: Date | null): Cell => { if (!d) return null; const p = localParts(tz, new Date(d)); return { datetime: Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 86_400_000 + 25569) * 1e5) / 1e5 }; };
      const sheet: Cell[][] = q.view === 'sin_pedido'
        ? [['Código escaneado', 'Fecha de escaneo', 'Escaneó'], ...unknown.map((u): Cell[] => [u.code, when(u.scannedAt), u.scannedBy])]
        : [['Plataforma', 'Guía', 'Guía de regreso', 'Pedido', 'Cliente', 'Teléfono', 'Ciudad', 'Transportadora', 'Producto', 'Valor', 'Fecha de devolución', 'Fecha de escaneo', 'Escaneó'],
          ...orders.map((o): Cell[] => [PLATFORM_LABEL[o.platform], o.trackingNumber, o.returnGuide, o.code, o.customerName, o.phone, o.city, o.carrier,
            (Array.isArray(o.items) ? o.items : []).map((i) => `${i.qty ?? 1} ${i.name ?? ''}`.trim()).join(' + '), Number(o.total) || 0, when(o.returnedAt), when(o.receivedAt), o.receivedBy])];
      const t = localParts(tz, new Date());
      const stamp = `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
      return reply
        .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('content-disposition', `attachment; filename="devoluciones-${q.view.replace('_', '-')}-${stamp}.xlsx"`)
        .header('x-hermes-count', String(sheet.length - 1))
        .send(buildXlsx('Devoluciones', sheet));
    }
    return { counts, orders, unknown, limit: MAX_LIST };
  });

  /** Quitar de «sin pedido» un código que ya se revisó o que se escaneó por error. */
  app.post('/api/hermes/returns/unknown/:id/remove', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const r = await db.query(`DELETE FROM hermes_return_unknown WHERE id = $1 AND company_id = $2 RETURNING id`, [id, req.ctx.companyId]);
    if (!r.rows.length) throw notFound('Ese código ya no está en la lista.');
    return { ok: true };
  });
}
