// Saldo de IA de cada empresa: lo que recargó menos lo que gastó su chatbot desde el día de la primera recarga.
// Anthropic no deja consultar el saldo de una cuenta con la llave del bot, así que se calcula con el gasto que mide OLYMPO.
// Solo informa y avisa: nunca apaga el chatbot.
import { db } from '../db/db.ts';

export interface AiBalance {
  /** Total recargado, gastado desde la primera recarga y lo que queda (negativo = ya gastó de más). */
  loadedUsd: number; spentUsd: number; leftUsd: number;
  /** Promedio por día de la última semana y para cuántos días alcanza (nulo = todavía sin gasto para calcularlo). */
  perDayUsd: number; daysLeft: number | null;
  since: string;
}

/** Días de saldo a partir de los cuales se avisa. */
export const LOW_DAYS = 3;
/** Sumar el gasto recorre muchos mensajes: el resultado se reusa un rato. */
const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; value: AiBalance | null }>();
export const forgetBalance = (companyId: string) => { cache.delete(companyId); };

const cents = (n: number) => Math.round(n * 100) / 100;

/** El saldo de una empresa, o nulo si no se le ha anotado ninguna recarga. */
export async function balanceOf(companyId: string): Promise<AiBalance | null> {
  const hit = cache.get(companyId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const t = (await db.query<{ loaded: string | null; since: string | null; from_at: Date | null; days: number | null }>(
    `SELECT sum(t.amount_usd)::text AS loaded, to_char(min(t.paid_on), 'YYYY-MM-DD') AS since,
            min(t.paid_on)::timestamp AT TIME ZONE max(c.timezone) AS from_at,
            extract(epoch FROM now() - (min(t.paid_on)::timestamp AT TIME ZONE max(c.timezone)))::float / 86400 AS days
       FROM core_ai_topups t JOIN core_companies c ON c.id = t.company_id WHERE t.company_id = $1`, [companyId])).rows[0];
  let value: AiBalance | null = null;
  if (t?.since && t.from_at) {
    const s = (await db.query<{ spent: string; week: string }>(
      `SELECT coalesce(sum(usd), 0)::text AS spent, coalesce(sum(usd) FILTER (WHERE at >= now() - interval '7 days'), 0)::text AS week FROM (
         SELECT created_at AS at, (meta->>'cost')::numeric AS usd FROM athena_messages WHERE company_id = $1 AND created_at >= $2 AND meta ? 'cost'
         UNION ALL SELECT created_at, cost FROM athena_lesson_runs WHERE company_id = $1 AND created_at >= $2
         UNION ALL SELECT created_at, cost FROM athena_ai_spend WHERE company_id = $1 AND created_at >= $2) x`, [companyId, t.from_at])).rows[0];
    const loaded = Number(t.loaded), spent = Number(s.spent), left = loaded - spent;
    // Con menos de una semana de historia se promedia lo que haya, nunca menos de un día.
    const perDay = Number(s.week) / Math.min(7, Math.max(1, Number(t.days) || 1));
    value = {
      loadedUsd: cents(loaded), spentUsd: cents(spent), leftUsd: cents(left), perDayUsd: cents(perDay), since: t.since,
      daysLeft: left <= 0 ? 0 : perDay > 0 ? Math.floor(left / perDay) : null,
    };
  }
  cache.set(companyId, { at: Date.now(), value });
  return value;
}

const money = (n: number) => `US$${Math.abs(n).toFixed(2)}`;
/** El aviso del saldo, o nulo si alcanza para más de tres días. */
export function balanceAlert(b: AiBalance | null): { key: string; text: string } | null {
  if (!b) return null;
  if (b.leftUsd <= 0) return { key: 'saldo:agotado', text: `Se acabó el saldo de IA${b.leftUsd < 0 ? ` (va ${money(b.leftUsd)} por encima de lo recargado)` : ''}. Hay que recargar para que Athena no deje de responder.` };
  if (b.daysLeft !== null && b.daysLeft <= LOW_DAYS) return { key: 'saldo:bajo', text: `Quedan ${money(b.leftUsd)} de saldo de IA: alcanza para ${b.daysLeft < 1 ? 'menos de un día' : b.daysLeft === 1 ? '1 día más' : `unos ${b.daysLeft} días`} al ritmo actual. Conviene recargar ya.` };
  return null;
}
