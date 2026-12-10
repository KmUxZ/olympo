// Athena · auditor de ventas: revisa con reglas fijas las ventas que Athena registró y señala las que hay que mirar.
// Rojo = casi seguro repetida (un vendedor ya la había cerrado o subido). Amarillo = rara, conviene abrir el chat.
// No usa la IA ni cambia nada: solo lee las conversaciones y las hojas de respuestas.
import { db } from '../db/db.ts';
import { SELLER_CLOSED } from './engine.ts';
import { phoneKey, recentSales, sheetRefOf } from './sheet-check.ts';
import { plainText } from './gforms.ts';

/** Días alrededor de la venta en que otro pedido del mismo celular cuenta como repetido. */
const NEAR_DAYS = 7;
/** Minutos entre el último mensaje del cliente y el registro a partir de los cuales la venta se marca como tardía. */
const LATE_MINUTES = 60;
/** Días después de la venta en que un «cancelen el pedido» del cliente cuenta contra ella. */
const CANCEL_DAYS = 3;
/** El cliente dice que ya no quiere el pedido. Sin límites de palabra ni tildes obligatorias: la misma expresión se usa en la base. */
const CANCEL = 'cancel|anul(a|e|o)|ya no (lo |la |los |las )?(quiero|necesito|voy a|estoy interesad)|no (me )?(lo |la |los |las )?(mand|env[ií]|despach)(e|en)([^a-zñ]|$)';
export const saysCancel = (text: string): boolean => new RegExp(CANCEL, 'i').test(text);
/** Margen para reconocer en la hoja la fila que dejó esta misma venta. */
const OWN_ROW_MS = 15 * 60_000;

export type AuditLevel = 'rojo' | 'amarillo' | 'ok';
export type SheetState = 'ok' | 'sin_conectar' | 'no_legible';
export interface AuditFlag { code: string; level: 'rojo' | 'amarillo'; text: string }
export interface AuditSale {
  id: string; customerName: string; phone: string; lineName: string | null; soldAt: string; total: number; products: string; city: string;
  level: AuditLevel; flags: AuditFlag[];
  /** Si la fila de esta venta sigue en la hoja. null = no se pudo comprobar. */
  inSheet: boolean | null;
  verdict: '' | 'ok' | 'repetida'; reviewedBy: string;
}
interface SheetRow { at: number; athena: boolean; seller: string; value: string; sheet: 'País y Bogotá' | 'oficina' }

/** «8/12/2026 21:36:29» (hora de Colombia) a milisegundos. NaN si no es una fecha. */
export function sheetTime(text: string): number {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(text.trim());
  if (!m) return NaN;
  return Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4] ?? 0) + 5, Number(m[5] ?? 0), Number(m[6] ?? 0));
}

const dayOf = (at: Date) => new Date(at.getTime() - 5 * 3_600_000).toISOString().slice(0, 10);
const hoursText = (ms: number) => (ms >= 36 * 3_600_000 ? `${Math.round(ms / 86_400_000)} días` : ms >= 90 * 60_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.max(1, Math.round(ms / 60_000))} min`);
const cop = (n: number) => `$${Math.round(n).toLocaleString('es-CO')}`;

async function sheetRows(companyId: string, days: number): Promise<{ byPhone: Map<string, SheetRow[]>; state: { home: SheetState; office: SheetState } }> {
  const s = (await db.query<{ form_home_sheet_url: string; form_office_sheet_url: string }>(`SELECT form_home_sheet_url, form_office_sheet_url FROM athena_settings WHERE company_id = $1`, [companyId])).rows[0];
  const byPhone = new Map<string, SheetRow[]>();
  const state = { home: 'sin_conectar' as SheetState, office: 'sin_conectar' as SheetState };
  for (const [key, sheet, url] of [['home', 'País y Bogotá', s?.form_home_sheet_url ?? ''], ['office', 'oficina', s?.form_office_sheet_url ?? '']] as const) {
    const ref = url ? sheetRefOf(url) : null;
    if (!ref) continue;
    try {
      for (const r of await recentSales(ref, days + NEAR_DAYS + 1)) {
        const at = sheetTime(r.when);
        if (Number.isNaN(at)) continue;
        const row: SheetRow = { at, athena: r.seller.trim().toLowerCase() === 'athena', seller: r.seller.trim(), value: r.value, sheet };
        for (const p of new Set(r.phones)) byPhone.set(p, [...(byPhone.get(p) ?? []), row]);
      }
      state[key] = 'ok';
    } catch {
      state[key] = 'no_legible';
    }
  }
  return { byPhone, state };
}

export async function auditSales(companyId: string, days: number) {
  const since = new Date(Date.now() - days * 86_400_000);
  const sales = (await db.query<{
    id: string; phone: string; customer_name: string; draft: Record<string, unknown>; line_name: string | null; sold_at: Date;
    last_client: Date | null; athena_msgs: number; seller_closed: Date | null; seller_name: string | null; verdict: string | null; reviewed_by: string | null; cancel_text: string | null;
  }>(
    `SELECT c.id, c.phone, c.customer_name, c.draft, (SELECT l.name FROM athena_lines l WHERE l.id = c.line_id) AS line_name, s.sold_at,
            (SELECT max(m.created_at) FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'cliente' AND m.created_at <= s.sold_at) AS last_client,
            (SELECT count(*)::int FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'athena' AND m.created_at <= s.sold_at) AS athena_msgs,
            p.created_at AS seller_closed, p.sender AS seller_name, r.verdict, r.by_name AS reviewed_by, k.body AS cancel_text
       FROM athena_conversations c
       JOIN LATERAL (SELECT max(x.created_at) AS sold_at FROM athena_messages x WHERE x.conversation_id = c.id AND x.role = 'sistema'
                       AND (x.body LIKE 'Athena registró la venta%' OR x.body LIKE 'Athena creó el pedido%')) s ON s.sold_at IS NOT NULL
       LEFT JOIN LATERAL (SELECT m.created_at, m.sender FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'persona' AND m.created_at <= s.sold_at
                            AND m.created_at > s.sold_at - interval '${NEAR_DAYS} days' AND m.body ~* $3 ORDER BY m.created_at DESC LIMIT 1) p ON true
       LEFT JOIN LATERAL (SELECT m.body FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'cliente' AND m.created_at > s.sold_at
                            AND m.created_at < s.sold_at + interval '${CANCEL_DAYS} days' AND m.body ~* $4 ORDER BY m.created_at LIMIT 1) k ON true
       LEFT JOIN athena_sale_reviews r ON r.conversation_id = c.id
      WHERE c.company_id = $1 AND NOT c.is_test AND NOT c.is_shadow AND c.order_code <> '' AND s.sold_at >= $2
      ORDER BY s.sold_at DESC LIMIT 3000`,
    [companyId, since, SELLER_CLOSED.source, CANCEL],
  )).rows;

  const { byPhone, state } = sales.length ? await sheetRows(companyId, days) : { byPhone: new Map<string, SheetRow[]>(), state: { home: 'sin_conectar' as SheetState, office: 'sin_conectar' as SheetState } };
  const sheetsRead = state.home === 'ok' || state.office === 'ok';
  const allRead = state.home !== 'no_legible' && state.office !== 'no_legible' && sheetsRead;

  const out: AuditSale[] = sales.map((s) => {
    const d = s.draft ?? {};
    const soldAt = new Date(s.sold_at).getTime();
    const given = String(d.celular ?? '').replace(/\D/g, '');
    const contact = given.length >= 10 && given.length <= 13 ? given : s.phone;
    const keys = [...new Set([contact, s.phone, String(d.celular2 ?? '')].map(phoneKey).filter(Boolean))];
    const flags: AuditFlag[] = [];

    if (s.cancel_text) flags.push({ code: 'cancelo', level: 'rojo', text: `Después de registrada, el cliente escribió: «${s.cancel_text.replace(/\s+/g, ' ').slice(0, 120)}». Si canceló, hay que quitar la fila de la hoja.` });
    if (s.seller_closed) {
      flags.push({ code: 'vendedor_confirmo', level: 'rojo', text: `${s.seller_name || 'Un vendedor'} ya le había confirmado el pedido al cliente en el chat ${hoursText(soldAt - new Date(s.seller_closed).getTime())} antes de que Athena lo registrara.` });
    }
    const rows = keys.flatMap((k) => byPhone.get(k) ?? []).filter((r, i, all) => all.indexOf(r) === i && Math.abs(r.at - soldAt) <= NEAR_DAYS * 86_400_000);
    const bySeller = rows.filter((r) => !r.athena).sort((a, b) => Math.abs(a.at - soldAt) - Math.abs(b.at - soldAt))[0];
    if (bySeller) {
      const gap = bySeller.at - soldAt;
      const value = Number(bySeller.value) > 0 ? `, por ${cop(Number(bySeller.value))}` : '';
      flags.push({ code: 'ya_en_hoja', level: 'rojo', text: `Este celular tiene otro pedido en la hoja de ${bySeller.sheet}, subido por ${bySeller.seller || 'un vendedor'} ${hoursText(Math.abs(gap))} ${gap < 0 ? 'antes' : 'después'}${value}.` });
    }
    const own = rows.filter((r) => r.athena);
    if (own.length > 1) flags.push({ code: 'athena_dos_veces', level: 'rojo', text: `Athena tiene ${own.length} pedidos de este celular en las hojas en ${NEAR_DAYS} días.` });

    if (s.last_client && soldAt - new Date(s.last_client).getTime() > LATE_MINUTES * 60_000) {
      flags.push({ code: 'tarde', level: 'amarillo', text: `Se registró ${hoursText(soldAt - new Date(s.last_client).getTime())} después del último mensaje del cliente.` });
    }
    if (s.athena_msgs < 2) flags.push({ code: 'sin_charla', level: 'amarillo', text: s.athena_msgs ? 'Athena solo le había escrito un mensaje al cliente antes de registrar la venta.' : 'Athena no le había escrito nada al cliente antes de registrar la venta.' });
    if (!keys.length) flags.push({ code: 'celular', level: 'amarillo', text: 'El celular del pedido no tiene 10 dígitos.' });

    return {
      id: s.id, customerName: s.customer_name, phone: s.phone, lineName: s.line_name, soldAt: new Date(s.sold_at).toISOString(),
      total: Number(d.total ?? 0) || 0, products: String(d.productos ?? ''), city: String(d.ciudad ?? ''),
      level: flags.some((f) => f.level === 'rojo') ? 'rojo' : flags.length ? 'amarillo' : 'ok', flags,
      // La fila propia solo se puede echar de menos si se leyeron todas las hojas conectadas y la venta ya tuvo tiempo de caer.
      inSheet: allRead && keys.length && Date.now() - soldAt > 2 * 60_000 ? own.some((r) => Math.abs(r.at - soldAt) <= OWN_ROW_MS) : null,
      verdict: s.verdict === 'ok' || s.verdict === 'repetida' ? s.verdict : '', reviewedBy: s.reviewed_by ?? '',
    };
  });

  const byDay = new Map<string, { day: string; total: number; rojo: number; amarillo: number; value: number }>();
  // Las marcadas como repetidas ya no cuentan como venta: salen de los totales y quedan solo en «Revisadas».
  const counted = out.filter((s) => s.verdict !== 'repetida');
  for (const s of counted) {
    const day = dayOf(new Date(s.soldAt));
    const b = byDay.get(day) ?? { day, total: 0, rojo: 0, amarillo: 0, value: 0 };
    b.total++; b.value += s.total;
    if (s.level !== 'ok') b[s.level]++;
    byDay.set(day, b);
  }
  const count = (l: AuditLevel) => counted.filter((s) => s.level === l).length;
  return {
    days, sheets: state,
    summary: { total: counted.length, rojo: count('rojo'), amarillo: count('amarillo'), ok: count('ok'), pending: counted.filter((s) => s.level !== 'ok' && !s.verdict).length, notInSheet: counted.filter((s) => s.inSheet === false).length, repeated: out.length - counted.length },
    byDay: [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day)),
    sales: out,
  };
}

/** Lo que decidió quien revisó la venta. Vacío = quitar la revisión. */
export async function reviewSale(companyId: string, conversationId: string, verdict: '' | 'ok' | 'repetida', by: string): Promise<boolean> {
  const found = (await db.query(`SELECT 1 FROM athena_conversations WHERE id = $1 AND company_id = $2 AND order_code <> ''`, [conversationId, companyId])).rows.length > 0;
  if (!found) return false;
  if (!verdict) await db.query(`DELETE FROM athena_sale_reviews WHERE conversation_id = $1`, [conversationId]);
  else {
    await db.query(
      `INSERT INTO athena_sale_reviews (conversation_id, company_id, verdict, by_name) VALUES ($1, $2, $3, $4)
       ON CONFLICT (conversation_id) DO UPDATE SET verdict = EXCLUDED.verdict, by_name = EXCLUDED.by_name, created_at = now()`,
      [conversationId, companyId, verdict, by],
    );
  }
  return true;
}

export interface FormSale { at: string; sheet: 'País y Bogotá' | 'oficina'; seller: string; athena: boolean; name: string; phone: string; phone2: string; value: number; page: string; city: string; order: string }

/**
 * Busca en las hojas de respuestas del formulario (País y Bogotá y oficina) las ventas de un cliente, de Athena y de los
 * vendedores. Con números busca por celular; con letras, por nombre. Solo lee.
 */
export async function searchFormSales(companyId: string, query: string, days: number): Promise<{ sheets: { home: SheetState; office: SheetState }; sales: FormSale[]; more: boolean }> {
  const s = (await db.query<{ form_home_sheet_url: string; form_office_sheet_url: string }>(`SELECT form_home_sheet_url, form_office_sheet_url FROM athena_settings WHERE company_id = $1`, [companyId])).rows[0];
  const digits = query.replace(/\D/g, '');
  const byPhone = digits.length >= 7 && !/[a-záéíóúñ]/i.test(query);
  const needle = byPhone ? digits.slice(-10) : plainText(query);
  const sheets = { home: 'sin_conectar' as SheetState, office: 'sin_conectar' as SheetState };
  const found: FormSale[] = [];
  for (const [key, sheet, url] of [['home', 'País y Bogotá', s?.form_home_sheet_url ?? ''], ['office', 'oficina', s?.form_office_sheet_url ?? '']] as const) {
    const ref = url ? sheetRefOf(url) : null;
    if (!ref) continue;
    try {
      for (const r of await recentSales(ref, days)) {
        if (!(byPhone ? r.phones.some((p) => p.includes(needle)) : plainText(r.name).includes(needle))) continue;
        const at = sheetTime(r.when);
        if (Number.isNaN(at)) continue;
        found.push({ at: new Date(at).toISOString(), sheet, seller: r.seller, athena: r.seller.trim().toLowerCase() === 'athena', name: r.name, phone: r.phones[0] ?? '', phone2: r.phones[1] ?? '', value: Number(r.value) || 0, page: r.page, city: r.city, order: r.order.slice(0, 300) });
      }
      sheets[key] = 'ok';
    } catch {
      sheets[key] = 'no_legible';
    }
  }
  found.sort((a, b) => b.at.localeCompare(a.at));
  return { sheets, sales: found.slice(0, 100), more: found.length > 100 };
}
