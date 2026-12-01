// Athena · salud: cuánto ha gastado hoy la IA frente al límite, y qué líneas dejaron de leerse.
import { db } from '../db/db.ts';
import { startOfLocalDay } from '../core/time.ts';

/** Precio por millón de tokens (USD): entrada, salida y lectura de caché. Escribir la caché cuesta 1,25 veces la entrada. */
const PRICES: Record<string, { input: number; output: number; cache: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cache: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cache: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cache: 0.01 },
};

/** Costo estimado de una respuesta, en dólares. Un modelo que no esté en la tabla se cuenta al precio del más caro. */
export function costUsd(model: string, u: { input: number; output: number; cached: number; write?: number }): number {
  const p = PRICES[model] ?? PRICES['claude-opus-5-5'];
  return Math.round(((u.input * p.input + (u.write ?? 0) * p.input * 1.25 + u.cached * p.cache + u.output * p.output) / 1_000_000) * 1e6) / 1e6;
}

/** Lo que se guarda con cada respuesta de la IA: los tokens y su costo estimado. */
export const usageMeta = (usage: { input: number; output: number; cached: number; write?: number } | undefined, model: string): Record<string, unknown> =>
  usage ? { usage, cost: costUsd(model, usage) } : {};

/** Segundos sin leer una línea (o fallando) a partir de los cuales se avisa. */
const staleSeconds = () => Math.max(1, Number(process.env.ATHENA_STALE_SECONDS) || 300);

export interface Health {
  /** Gasto estimado de hoy (hora local de la empresa) y el límite. `budgetUsd` 0 = sin límite. */
  spendTodayUsd: number;
  budgetUsd: number;
  overBudget: boolean;
  lines: { id: string; name: string; problem: string }[];
  warnings: string[];
  /** Los mismos avisos con una clave fija cada uno, para saber cuáles ya se enviaron. */
  alerts: { key: string; text: string }[];
}

export async function spendOf(companyId: string): Promise<{ spendTodayUsd: number; budgetUsd: number; overBudget: boolean }> {
  const company = (await db.query<{ timezone: string }>(`SELECT timezone FROM core_companies WHERE id = $1`, [companyId])).rows[0];
  const since = startOfLocalDay(company?.timezone || 'America/Bogota');
  const [spent, settings] = await Promise.all([
    db.query<{ usd: string | null }>(`SELECT sum((meta->>'cost')::numeric) AS usd FROM athena_messages WHERE company_id = $1 AND created_at >= $2 AND meta ? 'cost'`, [companyId, since]),
    db.query<{ daily_budget_usd: string }>(`SELECT daily_budget_usd FROM athena_settings WHERE company_id = $1`, [companyId]),
  ]);
  const spendTodayUsd = Math.round(Number(spent.rows[0]?.usd ?? 0) * 1e4) / 1e4;
  const budgetUsd = Number(settings.rows[0]?.daily_budget_usd ?? 0);
  return { spendTodayUsd, budgetUsd, overBudget: budgetUsd > 0 && Number(spent.rows[0]?.usd ?? 0) >= budgetUsd };
}

export async function healthOf(companyId: string): Promise<Health> {
  const spend = await spendOf(companyId);
  const { rows } = await db.query<{ id: string; name: string; page: string; error_for: number | null; unread_for: number | null; status: string; live: boolean }>(
    `SELECT l.id, l.name, l.pancake_page_id AS page, l.shadow_status AS status, l.live_enabled AS live,
            extract(epoch FROM now() - l.shadow_error_since)::float AS error_for,
            extract(epoch FROM now() - coalesce(l.shadow_checked_at, l.shadow_since))::float AS unread_for
       FROM athena_lines l WHERE l.company_id = $1 AND (l.shadow_enabled OR l.ads_only) AND l.pancake_token IS NOT NULL ORDER BY l.created_at`,
    [companyId],
  );
  const limit = staleSeconds();
  const mins = (s: number) => `${Math.max(1, Math.round(s / 60))} min`;
  const lines: Health['lines'] = [];
  for (const l of rows) {
    const label = l.name || l.page;
    if (l.error_for !== null && l.error_for >= limit) lines.push({ id: l.id, name: label, problem: `La línea «${label}» lleva ${mins(l.error_for)} fallando al leerse${l.live ? ': Athena no está respondiendo ahí' : ''}. ${l.status}` });
    else if (l.unread_for !== null && l.unread_for >= limit) lines.push({ id: l.id, name: label, problem: `La línea «${label}» lleva ${mins(l.unread_for)} sin leerse${l.live ? ': Athena no está respondiendo ahí' : ''}.` });
  }
  const warnings = lines.map((l) => l.problem);
  const alerts = lines.map((l) => ({ key: `linea:${l.id}`, text: l.problem }));
  const money = (n: number) => `US$${n.toFixed(2)}`;
  const before = warnings.length;
  if (spend.overBudget) warnings.unshift(`Se alcanzó el límite de gasto de la IA de hoy (${money(spend.spendTodayUsd)} de ${money(spend.budgetUsd)}): Athena dejó de responder y pasa los chats a una persona hasta mañana. Puedes subir el límite en Ajustes de Athena → Ventas y pedidos.`);
  else if (spend.budgetUsd > 0 && spend.spendTodayUsd >= spend.budgetUsd * 0.8) warnings.unshift(`La IA va en ${money(spend.spendTodayUsd)} de los ${money(spend.budgetUsd)} del límite de hoy. Al llegar al límite Athena deja de responder.`);
  if (warnings.length > before) alerts.unshift({ key: spend.overBudget ? 'gasto:limite' : 'gasto:80', text: warnings[0] });
  return { ...spend, lines, warnings, alerts };
}
