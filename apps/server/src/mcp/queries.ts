// Conexión con Claude y Codex · consultas de Hermes y Athena. Todas son de solo lectura y de una sola empresa.
// Solo salen cantidades, códigos de pedido y motivos por categoría (ver privacy.ts).
import { z } from 'zod';
import { db } from '../db/db.ts';
import type { Queryable } from '../db/db.ts';
import { localParts, localToUtc } from '../core/time.ts';
import { INCIDENT_LABEL } from '../hermes/bot.ts';
import { CARRIER_SQL } from '../hermes/routes.ts';
import { speedOf, spendOf, staleSeconds } from '../athena/health.ts';
import { chatReason, cityName, guideReason, orderReason } from './privacy.ts';
import type { McpAccess } from './keys.ts';

/** Códigos que se muestran por motivo. El total siempre va completo. */
const MAX_CODES = 40;

export interface McpTool {
  name: string;
  product: 'hermes' | 'athena';
  title: string;
  description: string;
  input: z.ZodObject;
  /** Anota algo en Hermes: el asistente le pide permiso a la persona antes de usarla. */
  writes?: true;
  run: (a: McpAccess, args: any) => Promise<Record<string, unknown>>;
}

/** Las consultas corren en una transacción de solo lectura: la propia base rechaza cualquier cambio. */
export const readOnly = <T>(fn: (q: Queryable) => Promise<T>): Promise<T> => db.tx(async (q) => {
  await q.query('SET TRANSACTION READ ONLY');
  await q.query(`SET LOCAL statement_timeout = '10s'`);
  return fn(q);
});

const none = z.object({});
const days = z.object({ dias: z.number().int().min(1).max(90).default(7).describe('Días que se cuentan, incluido hoy. 1 = solo hoy.') });

/** Desde la medianoche local de hace `n - 1` días hasta ahora. */
function period(a: McpAccess, n: number) {
  const p = localParts(a.timezone, new Date());
  const from = new Date(Date.UTC(p.year, p.month - 1, p.day - (n - 1)));
  const since = localToUtc(a.timezone, from.getUTCFullYear(), from.getUTCMonth() + 1, from.getUTCDate());
  const two = (v: number) => String(v).padStart(2, '0');
  return { since, label: { desde: from.toISOString().slice(0, 10), hasta: `${p.year}-${two(p.month)}-${two(p.day)}`, dias: n } };
}

const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null);
const hours = (from: Date | string) => Math.max(0, Math.round((Date.now() - new Date(from).getTime()) / 360_000) / 10);

/** Junta pedidos por motivo: cuántos hay, sus códigos (los más viejos primero) y cuánto lleva el más viejo. */
function byReason(rows: { code: string; reason: string; since: Date }[]) {
  const groups = new Map<string, typeof rows>();
  for (const r of rows) groups.set(r.reason, [...(groups.get(r.reason) ?? []), r]);
  return [...groups].sort((x, y) => y[1].length - x[1].length).map(([motivo, list]) => {
    const old = [...list].sort((x, y) => new Date(x.since).getTime() - new Date(y.since).getTime());
    return { motivo, pedidos: list.length, horas_del_mas_viejo: hours(old[0].since), codigos: old.slice(0, MAX_CODES).map((r) => r.code), ...(list.length > MAX_CODES ? { codigos_sin_mostrar: list.length - MAX_CODES } : {}) };
  });
}

const COUNTS = `count(*)::int AS pedidos,
  (count(*) FILTER (WHERE o.tracking_number <> ''))::int AS con_guia,
  (count(*) FILTER (WHERE o.dispatched_at IS NOT NULL))::int AS despachados,
  (count(*) FILTER (WHERE o.status = 'entregado'))::int AS entregados,
  (count(*) FILTER (WHERE o.status = 'devuelto'))::int AS devueltos,
  (count(*) FILTER (WHERE o.status = 'cancelado'))::int AS cancelados`;
/** Entregados sobre los que ya terminaron (entregados + devueltos). */
const delivery = (r: { entregados: number; devueltos: number }) => percent(r.entregados, r.entregados + r.devueltos);

export const TOOLS: McpTool[] = [
  {
    name: 'hermes_resumen', product: 'hermes', title: 'Resumen de pedidos',
    description: 'Resumen de los pedidos creados en un período: cuántos hay, en qué estado van, cuántos tienen guía, entregas, devoluciones, cancelados y el valor entregado en pesos.',
    input: days,
    run: async (a, { dias }) => {
      const { since, label } = period(a, dias);
      return readOnly(async (q) => {
        const t = (await q.query(`SELECT ${COUNTS}, coalesce(sum(o.total) FILTER (WHERE o.status = 'entregado'), 0)::text AS valor FROM hermes_orders o WHERE o.company_id = $1 AND o.created_at >= $2`, [a.companyId, since])).rows[0];
        const states = (await q.query<{ status: string; n: number }>(`SELECT status, count(*)::int AS n FROM hermes_orders WHERE company_id = $1 AND created_at >= $2 GROUP BY 1 ORDER BY 2 DESC`, [a.companyId, since])).rows;
        const { valor, ...counts } = t;
        return { periodo: label, ...counts, porcentaje_de_entrega: delivery(t), valor_entregado: Number(valor), por_estado: Object.fromEntries(states.map((s) => [s.status, s.n])) };
      });
    },
  },
  {
    name: 'hermes_sin_guia', product: 'hermes', title: 'Pedidos sin guía',
    description: 'Pedidos confirmados que ahora mismo no tienen guía, agrupados por el motivo, con sus códigos y las horas que lleva el más viejo. Sirve para saber qué falta por despachar.',
    input: none,
    run: (a) => readOnly(async (q) => {
      const { rows } = await q.query<{ code: string; state: string; error: string; since: Date }>(
        `SELECT code, coalesce(guide_state, '') AS state, coalesce(guide_error, '') AS error, coalesce(confirmed_at, created_at) AS since
           FROM hermes_orders WHERE company_id = $1 AND status = 'confirmado' AND tracking_number = ''`, [a.companyId]);
      const waiting = rows.filter((r) => r.state !== 'creando');
      return { sin_guia: waiting.length, creandose_ahora: rows.length - waiting.length, motivos: byReason(waiting.map((r) => ({ code: r.code, since: r.since, reason: guideReason(r.state, r.error) }))) };
    }),
  },
  {
    name: 'hermes_por_grupo', product: 'hermes', title: 'Entregas por ciudad, transportadora, tienda u operador',
    description: 'Compara pedidos, entregas y devoluciones por ciudad, transportadora, tienda u operador en un período. Sirve para ver dónde se devuelve más. Las ciudades con un solo pedido van juntas en «Otras».',
    input: days.extend({
      dias: z.number().int().min(1).max(90).default(30).describe('Días que se cuentan, incluido hoy.'),
      agrupar: z.enum(['ciudad', 'transportadora', 'tienda', 'operador']).describe('Por qué se agrupan los pedidos.'),
    }),
    run: async (a, { dias, agrupar }: { dias: number; agrupar: 'ciudad' | 'transportadora' | 'tienda' | 'operador' }) => {
      const { since, label } = period(a, dias);
      const field = { ciudad: 'o.city', transportadora: CARRIER_SQL, tienda: `coalesce(o.store_name, '')`, operador: `coalesce(op.name, '')` }[agrupar];
      const { rows } = await readOnly((q) => q.query(`SELECT ${field} AS name, ${COUNTS} FROM hermes_orders o LEFT JOIN hermes_operators op ON op.id = o.operator_id WHERE o.company_id = $1 AND o.created_at >= $2 GROUP BY 1`, [a.companyId, since]));
      const sums = ['pedidos', 'con_guia', 'despachados', 'entregados', 'devueltos', 'cancelados'] as const;
      const merge = (list: any[], nameOf: (r: any) => string) => {
        const out = new Map<string, any>();
        for (const r of list) {
          const name = nameOf(r);
          const o = out.get(name) ?? Object.fromEntries([['nombre', name], ...sums.map((k) => [k, 0])]);
          for (const k of sums) o[k] += r[k];
          out.set(name, o);
        }
        return [...out.values()];
      };
      let groups = merge(rows, (r) => (agrupar === 'ciudad' ? cityName(r.name ?? '') : r.name || 'Sin asignar'));
      // Una ciudad escrita una sola vez puede ser una dirección o un nombre puesto en la casilla equivocada.
      if (agrupar === 'ciudad') groups = merge(groups, (g) => (g.pedidos < 2 ? 'Otras' : g.nombre));
      groups.sort((x, y) => y.pedidos - x.pedidos);
      return { periodo: label, agrupado_por: agrupar, grupos: groups.slice(0, 30).map((g) => ({ ...g, porcentaje_de_entrega: delivery(g) })), ...(groups.length > 30 ? { grupos_sin_mostrar: groups.length - 30 } : {}) };
    },
  },
  {
    name: 'hermes_novedades', product: 'hermes', title: 'Novedades de entrega',
    description: 'Novedades que reportó la transportadora y siguen abiertas, por tipo y con los códigos de pedido, más cuántas se resolvieron o terminaron en devolución en el período.',
    input: days,
    run: async (a, { dias }) => {
      const { since, label } = period(a, dias);
      return readOnly(async (q) => {
        const open = (await q.query<{ code: string; type: string; status: string; since: Date }>(
          `SELECT o.code, i.type, i.status, i.created_at AS since FROM hermes_incidents i JOIN hermes_orders o ON o.id = i.order_id
            WHERE i.company_id = $1 AND i.status IN ('esperando_cliente', 'por_gestionar') AND o.status NOT IN ('entregado', 'devuelto', 'cancelado')`, [a.companyId])).rows;
        const done = (await q.query(
          `SELECT count(*)::int AS reportadas, (count(*) FILTER (WHERE status = 'resuelta'))::int AS resueltas, (count(*) FILTER (WHERE status = 'devolucion'))::int AS en_devolucion
             FROM hermes_incidents WHERE company_id = $1 AND created_at >= $2`, [a.companyId, since])).rows[0];
        const of = (status: string) => byReason(open.filter((r) => r.status === status).map((r) => ({ ...r, reason: INCIDENT_LABEL[r.type] ?? 'Otra novedad' })));
        return { abiertas_ahora: open.length, por_gestionar: of('por_gestionar'), esperando_al_cliente: of('esperando_cliente'), en_el_periodo: { ...label, ...done } };
      });
    },
  },
  {
    name: 'hermes_necesitan_persona', product: 'hermes', title: 'Pedidos que esperan a una persona',
    description: 'Pedidos que ahora mismo esperan que alguien del equipo los revise, agrupados por el motivo y con sus códigos.',
    input: none,
    run: (a) => readOnly(async (q) => {
      const { rows } = await q.query<{ code: string; reason: string; since: Date }>(`SELECT code, attention_reason AS reason, coalesce(attention_at, updated_at) AS since FROM hermes_orders WHERE company_id = $1 AND attention`, [a.companyId]);
      return { esperando: rows.length, motivos: byReason(rows.map((r) => ({ ...r, reason: orderReason(r.reason) }))) };
    }),
  },
  {
    name: 'athena_ventas', product: 'athena', title: 'Ventas de Athena por línea',
    description: 'Ventas que registró Athena en un período, en total y por línea de WhatsApp, con cuántos chats atendió en cada una. No incluye las ventas que hicieron los vendedores a mano.',
    input: days.extend({ dias: z.number().int().min(1).max(31).default(1).describe('Días que se cuentan, incluido hoy. 1 = solo hoy. Máximo 31.') }),
    run: async (a, { dias }) => {
      const { since, label } = period(a, dias);
      return readOnly(async (q) => {
        const { rows } = await q.query<{ linea: string; ventas: number; chats: number }>(
          // Primero se junta por chat: contar los mensajes sueltos de un mes es mucho más lento.
          `WITH x AS (SELECT m.conversation_id, bool_or(m.role = 'athena') AS chat,
                             bool_or(m.role = 'sistema' AND (m.body LIKE 'Athena registró la venta%' OR m.body LIKE 'Athena creó el pedido%')) AS venta
                        FROM athena_messages m WHERE m.company_id = $1 AND m.created_at >= $2 AND m.role IN ('athena', 'sistema') GROUP BY 1)
           SELECT coalesce(l.name, 'Sin línea') AS linea, (count(*) FILTER (WHERE x.venta AND c.order_code <> ''))::int AS ventas, (count(*) FILTER (WHERE x.chat))::int AS chats
             FROM x JOIN athena_conversations c ON c.id = x.conversation_id LEFT JOIN athena_lines l ON l.id = c.line_id
            WHERE NOT c.is_test AND NOT c.is_shadow
            GROUP BY l.id, l.name`, [a.companyId, since]);
        const list = rows.filter((r) => r.ventas || r.chats).sort((x, y) => y.ventas - x.ventas || y.chats - x.chats);
        const total = list.reduce((t, r) => ({ ventas: t.ventas + r.ventas, chats: t.chats + r.chats }), { ventas: 0, chats: 0 });
        return { periodo: label, ventas: total.ventas, chats_atendidos: total.chats, por_linea: list.map((r) => ({ linea: r.linea, ventas: r.ventas, chats_atendidos: r.chats })) };
      });
    },
  },
  {
    name: 'athena_chats_por_atender', product: 'athena', title: 'Chats que esperan a un asesor',
    description: 'Cuántos chats de Athena esperan ahora mismo a un asesor, por motivo y por línea, y cuántas horas lleva sin movimiento el más viejo. No muestra quién es el cliente ni qué escribió.',
    input: none,
    run: (a) => readOnly(async (q) => {
      const { rows } = await q.query<{ reason: string; linea: string; at: Date }>(
        `SELECT c.handoff_reason AS reason, coalesce(l.name, 'Sin línea') AS linea, c.last_message_at AS at
           FROM athena_conversations c LEFT JOIN athena_lines l ON l.id = c.line_id
          WHERE c.company_id = $1 AND c.attention AND c.status <> 'cerrada' AND NOT c.is_test AND NOT c.is_shadow AND c.is_live`, [a.companyId]);
      const group = (key: (r: (typeof rows)[number]) => string, name: string) => {
        const m = new Map<string, typeof rows>();
        for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
        return [...m].sort((x, y) => y[1].length - x[1].length).map(([k, list]) => ({ [name]: k, chats: list.length, horas_del_mas_viejo: hours(list.reduce((o, r) => (new Date(r.at) < new Date(o.at) ? r : o)).at) }));
      };
      return { esperando: rows.length, por_motivo: group((r) => chatReason(r.reason), 'motivo'), por_linea: group((r) => r.linea, 'linea') };
    }),
  },
  {
    name: 'athena_estado', product: 'athena', title: 'Estado de Athena',
    description: 'Cómo está Athena ahora: si cada línea responde o tiene fallas, cuánto tarda en contestar hoy y en la última hora, y cuánto ha gastado hoy en IA frente a su límite.',
    input: none,
    run: async (a) => {
      const [spend, speed, lines] = await Promise.all([
        spendOf(a.companyId), speedOf(a.companyId),
        readOnly((q) => q.query<{ id: string; name: string; live: boolean; reading: boolean; failing: number | null; unread: number | null }>(
          `SELECT id, coalesce(nullif(name, ''), 'Línea sin nombre') AS name, live_enabled AS live, (shadow_enabled OR ads_only) AND pancake_token IS NOT NULL AS reading,
                  extract(epoch FROM now() - shadow_error_since)::float AS failing, extract(epoch FROM now() - coalesce(shadow_checked_at, shadow_since))::float AS unread
             FROM athena_lines WHERE company_id = $1 ORDER BY created_at`, [a.companyId])),
      ]);
      const limit = staleSeconds();
      const slice = (s: { replies: number; total: number; late: number }) => ({ respuestas: s.replies, segundos_tipicos: s.total, demoradas_mas_de_3_min: s.late });
      return {
        lineas: lines.rows.map((l) => {
          const own = speed.lines.find((s) => s.lineId === l.id);
          return {
            linea: l.name, responde_en_vivo: l.live,
            estado: !l.reading ? 'Sin conectar' : (l.failing ?? 0) >= limit ? 'Fallando' : (l.unread ?? 0) >= limit ? 'Sin leerse' : 'Bien',
            ...(own ? { hoy: slice(own.today), ultima_hora: slice(own.hour) } : {}),
          };
        }),
        velocidad: { hoy: slice(speed.all.today), ultima_hora: slice(speed.all.hour) },
        gasto_ia_hoy_usd: Math.round(spend.spendTodayUsd * 100) / 100, limite_diario_usd: spend.budgetUsd || null, limite_alcanzado: spend.overBudget,
      };
    },
  },
];
