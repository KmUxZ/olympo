// Athena · salud: cuánto ha gastado hoy la IA frente al límite, y qué líneas dejaron de leerse.
import { db } from '../db/db.ts';
import { localParts, startOfLocalDay } from '../core/time.ts';
import { balanceAlert, balanceOf } from '../core/ai-balance.ts';
import type { AiBalance } from '../core/ai-balance.ts';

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
  usage ? { usage, cost: costUsd(model, usage), model } : {};

/**
 * Anota una consulta a la IA que no queda en un mensaje del chat (el producto de un anuncio, una respuesta que falló,
 * un turno sin respuesta), para que cuente en el gasto del día. Nunca lanza: anotar el gasto no puede tumbar una respuesta.
 */
export async function recordSpend(companyId: string, kind: 'anuncio' | 'fallida' | 'sin_respuesta' | 'nota', model: string, usage: { input: number; output: number; cached: number; write?: number } | undefined): Promise<void> {
  if (!usage || !(usage.input || usage.output || usage.cached || usage.write)) return;
  try {
    await db.query(`INSERT INTO athena_ai_spend (company_id, kind, model, cost, usage) VALUES ($1, $2, $3, $4, $5::jsonb)`, [companyId, kind, model, costUsd(model, usage), JSON.stringify(usage)]);
  } catch {
    // el gasto de esta consulta queda sin anotar
  }
}

// ── La IA: respuestas seguidas que fallan ──
// Se lleva en memoria (un solo servidor): cuántas consultas seguidas han fallado y desde cuándo. Una que sale bien lo borra.
const ai = { failures: 0, since: 0, status: 0 };
/** Fallas seguidas a partir de las cuales se avisa que la IA está caída. */
const AI_FAILURES = () => Math.max(1, Number(process.env.ATHENA_AI_ALERT_FAILURES) || 3);
/** Lo llama cada consulta a la IA al terminar: `ok` si respondió, o el error si falló. */
export function noteAI(ok: boolean, err?: unknown): void {
  if (ok) { ai.failures = 0; ai.since = 0; ai.status = 0; return; }
  if (!ai.failures) ai.since = Date.now();
  ai.failures++;
  ai.status = Number((err as { status?: unknown } | null)?.status) || 0;
}
/** El aviso de la IA caída, o nulo si está respondiendo. */
export function aiAlert(now = Date.now()): { key: string; text: string } | null {
  if (ai.failures < AI_FAILURES()) return null;
  const min = Math.max(1, Math.round((now - ai.since) / 60_000));
  const why = ai.status === 429 ? ' (la IA dice que se pasó el límite de consultas)' : ai.status === 401 || ai.status === 403 ? ' (la IA rechazó la llave)' : ai.status >= 500 ? ' (el servicio de la IA está fallando)' : '';
  return { key: 'ia:caida', text: `La IA lleva ${ai.failures} respuestas seguidas fallando desde hace ${min} min${why}: Athena no está respondiendo a los clientes.` };
}

/** Segundos sin leer una línea (o fallando) a partir de los cuales se avisa. */
export const staleSeconds = () => Math.max(1, Number(process.env.ATHENA_STALE_SECONDS) || 300);

export interface Health {
  /** Gasto estimado de hoy (hora local de la empresa) y el límite. `budgetUsd` 0 = sin límite. */
  spendTodayUsd: number;
  budgetUsd: number;
  overBudget: boolean;
  /** Saldo de IA de la empresa (lo recargado menos lo gastado); nulo si no se le han anotado recargas. */
  balance: AiBalance | null;
  lines: { id: string; name: string; problem: string }[];
  warnings: string[];
  /** Los mismos avisos con una clave fija cada uno, para saber cuáles ya se enviaron. */
  alerts: { key: string; text: string }[];
  /** Avisos de silencio que ahora no se pueden comprobar (es de noche o casi nadie escribe): si ya se avisaron, no se dan por resueltos. */
  unsure: string[];
}

export async function spendOf(companyId: string): Promise<{ spendTodayUsd: number; budgetUsd: number; overBudget: boolean }> {
  const company = (await db.query<{ timezone: string }>(`SELECT timezone FROM core_companies WHERE id = $1`, [companyId])).rows[0];
  const since = startOfLocalDay(company?.timezone || 'America/Bogota');
  const [spent, settings] = await Promise.all([
    db.query<{ usd: string | null }>(`SELECT coalesce((SELECT sum((meta->>'cost')::numeric) FROM athena_messages WHERE company_id = $1 AND created_at >= $2 AND meta ? 'cost'), 0)
            + coalesce((SELECT sum(cost) FROM athena_lesson_runs WHERE company_id = $1 AND created_at >= $2), 0)
            + coalesce((SELECT sum(cost) FROM athena_ai_spend WHERE company_id = $1 AND created_at >= $2), 0) AS usd`, [companyId, since]),
    db.query<{ daily_budget_usd: string }>(`SELECT daily_budget_usd FROM athena_settings WHERE company_id = $1`, [companyId]),
  ]);
  const spendTodayUsd = Math.round(Number(spent.rows[0]?.usd ?? 0) * 1e4) / 1e4;
  const budgetUsd = Number(settings.rows[0]?.daily_budget_usd ?? 0);
  return { spendTodayUsd, budgetUsd, overBudget: budgetUsd > 0 && Number(spent.rows[0]?.usd ?? 0) >= budgetUsd };
}

export interface Speed { name: string; lineId: string | null; today: SpeedSlice; hour: SpeedSlice }
/** `total` es desde el último mensaje del cliente hasta que le llegó la respuesta. Todo en segundos; la mitad de las respuestas tarda eso o menos. */
export interface SpeedSlice { replies: number; total: number; wait: number; ai: number; send: number; late: number }
/** Una respuesta que tarda más que esto se cuenta como demorada. */
const LATE_MS = 180_000;

/** Cuánto está tardando Athena en responder en vivo: hoy y en la última hora, en total y por línea. */
export async function speedOf(companyId: string): Promise<{ all: Speed; lines: Speed[]; replyWaitDefault: number }> {
  const company = (await db.query<{ timezone: string }>(`SELECT timezone FROM core_companies WHERE id = $1`, [companyId])).rows[0];
  const since = startOfLocalDay(company?.timezone || 'America/Bogota');
  const { rows } = await db.query<{ line_id: string | null; name: string | null; at: Date; timing: { wait?: number; ai?: number; send?: number; total?: number } }>(
    `SELECT c.line_id, l.name, m.created_at AS at, m.meta->'timing' AS timing
       FROM athena_messages m JOIN athena_conversations c ON c.id = m.conversation_id LEFT JOIN athena_lines l ON l.id = c.line_id
      WHERE m.company_id = $1 AND m.created_at >= $2 AND m.role = 'athena' AND m.meta ? 'timing' AND NOT c.is_test
      ORDER BY m.created_at DESC LIMIT 5000`,
    [companyId, since],
  );
  const median = (list: number[]) => { if (!list.length) return 0; const s = [...list].sort((a, b) => a - b); return Math.round(s[Math.floor((s.length - 1) / 2)] / 100) / 10; };
  const slice = (list: typeof rows): SpeedSlice => ({
    replies: list.length,
    total: median(list.map((r) => Number(r.timing.total) || 0)),
    wait: median(list.map((r) => Number(r.timing.wait) || 0)),
    ai: median(list.map((r) => Number(r.timing.ai) || 0)),
    send: median(list.map((r) => Number(r.timing.send) || 0)),
    late: list.filter((r) => (Number(r.timing.total) || 0) > LATE_MS).length,
  });
  const hourAgo = Date.now() - 3_600_000;
  const of = (name: string, lineId: string | null, list: typeof rows): Speed => ({ name, lineId, today: slice(list), hour: slice(list.filter((r) => new Date(r.at).getTime() >= hourAgo)) });
  const ids = [...new Set(rows.map((r) => r.line_id))];
  return {
    all: of('Todas las líneas', null, rows),
    lines: ids.map((id) => of(rows.find((r) => r.line_id === id)?.name || 'Sin línea', id, rows.filter((r) => r.line_id === id))),
    replyWaitDefault: Math.max(0, Number(process.env.ATHENA_WEBHOOK_WAIT_MS ?? 2500) || 0) / 1000,
  };
}

// ── Silencio: la lectura no da error, pero los clientes dejaron de aparecer ──
/** Cuánto silencio hace falta para avisar. */
const SILENCE_MIN = 20;
/** Horas del día (de la empresa) en que se avisa: de madrugada es normal que casi nadie escriba. */
const silenceHours = (): [number, number] => {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(process.env.ATHENA_SILENCE_HOURS ?? '');
  return m ? [Number(m[1]), Number(m[2])] : [7, 22];
};
/** ¿Casi no entró nada frente a lo esperado? Con pocos mensajes esperados se exige que no haya entrado prácticamente ninguno. */
const almostNone = (seen: number, expected: number) => seen <= expected * (expected >= 40 ? 0.1 : 0.05);

/** `callado`: hay que avisar. `bien`: están entrando mensajes. `sin_dato`: a esta hora, o con tan pocos mensajes, no se puede saber. */
export interface Silence { key: string; state: 'callado' | 'bien' | 'sin_dato'; text: string }

/** Lo que suele entrar en cada línea que se está leyendo: las seis horas anteriores a la ventana, y la misma hora de los otros días. */
interface Usual { at: number; timezone: string; lines: { id: string; name: string; before: number }[]; days: { id: string; day: number; n: number }[] }
const usualKnown = new Map<string, Usual>();
/** Cambia despacio y cuesta contarlo, así que se recuerda diez minutos. */
const USUAL_MS = 10 * 60_000;
export function forgetUsual(): void { usualKnown.clear(); }
async function usualOf(companyId: string, now: Date): Promise<Usual> {
  const known = usualKnown.get(companyId);
  if (known && Math.abs(now.getTime() - known.at) < USUAL_MS) return known;
  const from = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  const [lines, days, company] = await Promise.all([
    db.query<Usual['lines'][number]>(
      `SELECT l.id, coalesce(nullif(l.name, ''), l.pancake_page_id) AS name, coalesce(x.n, 0)::int AS before
         FROM athena_lines l LEFT JOIN (
           SELECT c.line_id, count(*) AS n FROM athena_messages m JOIN athena_conversations c ON c.id = m.conversation_id AND NOT c.is_test
            WHERE m.company_id = $1 AND m.role = 'cliente' AND m.created_at > $2 AND m.created_at <= $3 GROUP BY 1) x ON x.line_id = l.id
        WHERE l.company_id = $1 AND l.shadow_enabled AND l.pancake_token IS NOT NULL`,
      [companyId, from(SILENCE_MIN * 19), from(SILENCE_MIN)]),
    // Una hora alrededor de la ventana, para que no dependa de un minuto suelto.
    db.query<Usual['days'][number]>(
      `SELECT c.line_id AS id, d.day, count(*)::int AS n FROM generate_series(1, 7) AS d(day)
         JOIN athena_messages m ON m.company_id = $1 AND m.role = 'cliente' AND m.created_at > $2::timestamptz - d.day * interval '24 hours' - interval '40 minutes'
          AND m.created_at <= $2::timestamptz - d.day * interval '24 hours' + interval '20 minutes'
         JOIN athena_conversations c ON c.id = m.conversation_id AND NOT c.is_test
         JOIN athena_lines l ON l.id = c.line_id AND l.shadow_enabled AND l.pancake_token IS NOT NULL GROUP BY 1, 2`, [companyId, now]),
    db.query<{ timezone: string }>(`SELECT timezone FROM core_companies WHERE id = $1`, [companyId]),
  ]);
  const usual = { at: now.getTime(), timezone: company.rows[0]?.timezone || 'America/Bogota', lines: lines.rows, days: days.rows };
  usualKnown.set(companyId, usual);
  return usual;
}

/**
 * ¿Olympo dejó de ver mensajes de clientes? Compara los últimos 20 minutos con lo que suele entrar: lo menor entre el ritmo de
 * las seis horas anteriores y el de los otros días a esta misma hora. Así no avisa porque anocheció ni porque hoy hay menos pauta.
 * Se mira la empresa completa y, aparte, las líneas muy grandes: en una línea pequeña, veinte minutos sin mensajes es normal.
 */
export async function silenceOf(companyId: string, now = new Date()): Promise<Silence[]> {
  const usual = await usualOf(companyId, now);
  const { rows: lately } = await db.query<{ id: string; seen: number }>(
    `SELECT c.line_id AS id, count(*)::int AS seen FROM athena_messages m JOIN athena_conversations c ON c.id = m.conversation_id AND NOT c.is_test AND c.line_id IS NOT NULL
      WHERE m.company_id = $1 AND m.role = 'cliente' AND m.created_at > $2 AND m.created_at <= $3 GROUP BY 1`,
    [companyId, new Date(now.getTime() - SILENCE_MIN * 60_000), now]);
  const seenIn = new Map(lately.map((r) => [r.id, r.seen]));
  const hour = localParts(usual.timezone, now).hour;
  const [open, close] = silenceHours();
  const judge = (key: string, where: string, ids: Set<string> | null, min: number): Silence => {
    const mine = usual.lines.filter((r) => !ids || ids.has(r.id));
    const seen = mine.reduce((n, r) => n + (seenIn.get(r.id) ?? 0), 0);
    const days = new Map<number, number>();
    for (const r of usual.days) if (!ids || ids.has(r.id)) days.set(r.day, (days.get(r.day) ?? 0) + r.n);
    const sameHour = days.size >= 2 ? [...days.values()].reduce((a, b) => a + b, 0) / days.size / 3 : 0;
    const expected = Math.min(mine.reduce((n, r) => n + r.before, 0) / 18, sameHour);
    const low = almostNone(seen, expected);
    if (expected < min || hour < open || hour >= close) return { key, state: seen >= 3 && !low ? 'bien' : 'sin_dato', text: '' };
    if (!low) return { key, state: 'bien', text: '' };
    return { key, state: 'callado', text: `Olympo casi no está viendo mensajes de clientes${where}: en los últimos ${SILENCE_MIN} minutos ${seen === 1 ? 'entró 1' : `entraron ${seen}`} y a esta hora suelen entrar unos ${Math.round(expected)}. Revisa en Pancake si hay chats sin responder. Si los hay, Pancake los está entregando tarde: Athena los responde apenas lleguen.` };
  };
  const all = judge('silencio', '', null, 15);
  const lines = usual.lines.map((r) => judge(`silencio:${r.id}`, ` en la línea «${r.name}»`, new Set([r.id]), 50));
  // Si está callada la empresa completa, un solo aviso: no uno por cada línea.
  return [all, ...(all.state === 'callado' ? lines.map((l) => ({ ...l, state: 'sin_dato' as const, text: '' })) : lines)];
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
  // La lectura no falla, pero los clientes dejaron de aparecer.
  const silence = await silenceOf(companyId);
  for (const s of silence) if (s.state === 'callado') { warnings.push(s.text); alerts.push({ key: s.key, text: s.text }); }
  // La IA caída solo importa donde Athena responde en vivo.
  const down = rows.some((l) => l.live) ? aiAlert() : null;
  if (down) { warnings.unshift(down.text); alerts.unshift(down); }
  // El permiso de Meta para leer los anuncios: si Meta lo rechaza o está por vencer, los anuncios nuevos dejan de asignarse solos.
  const meta = (await db.query<{ failing: boolean; days: number | null; lost: { id: string; chats: number }[] }>(`SELECT failing_since IS NOT NULL AS failing, lost_accounts AS lost, extract(epoch FROM expires_at - now())::float / 86400 AS days FROM athena_meta WHERE company_id = $1`, [companyId])).rows[0];
  if (meta?.failing) {
    const text = 'Meta dejó de aceptar el permiso para leer los anuncios: los anuncios nuevos ya no se asignan solos. Vuelve a conectarlo en Catálogo y respuestas → Anuncios.';
    warnings.push(text);
    alerts.push({ key: 'meta:permiso', text });
  } else if (meta?.days != null && meta.days <= 7) {
    const text = `El permiso de Meta para leer los anuncios vence ${meta.days <= 1 ? 'en menos de un día' : `en ${Math.floor(meta.days)} días`}. Renuévalo en Catálogo y respuestas → Anuncios para que los anuncios nuevos se sigan asignando solos.`;
    warnings.push(text);
    alerts.push({ key: 'meta:vence', text });
  }
  if (meta && !meta.failing && meta.lost.length) {
    const text = `El permiso de Meta ya no incluye ${meta.lost.length === 1 ? 'la cuenta publicitaria' : 'las cuentas publicitarias'} ${meta.lost.map((x) => x.id).join(', ')}: sus anuncios no se asignan solos. Cámbialo en Catálogo y respuestas → Anuncios, marcando todas las cuentas.`;
    warnings.push(text);
    alerts.push({ key: 'meta:cuentas', text });
  }
  const balance = await balanceOf(companyId);
  const low = balanceAlert(balance);
  if (low) { warnings.unshift(low.text); alerts.unshift(low); }
  // La llave propia que Anthropic rechaza por falta de créditos: el chatbot de esta empresa ya no responde.
  const key = (await db.query<{ status: string }>(`SELECT status FROM core_ai_keys WHERE company_id = $1 AND api_key <> '' AND status LIKE '%sin créditos%'`, [companyId])).rows[0];
  if (key) {
    const text = `${key.status} Athena no está respondiendo y pasa los chats a una persona: hay que recargar esa cuenta.`;
    warnings.unshift(text);
    alerts.unshift({ key: 'saldo:llave', text });
  }
  const money = (n: number) => `US$${n.toFixed(2)}`;
  const before = warnings.length;
  if (spend.overBudget) warnings.unshift(`Se alcanzó el límite de gasto de la IA de hoy (${money(spend.spendTodayUsd)} de ${money(spend.budgetUsd)}): Athena dejó de responder y pasa los chats a una persona hasta mañana. Puedes subir el límite en Ajustes de Athena → Ventas y pedidos.`);
  else if (spend.budgetUsd > 0 && spend.spendTodayUsd >= spend.budgetUsd * 0.8) warnings.unshift(`La IA va en ${money(spend.spendTodayUsd)} de los ${money(spend.budgetUsd)} del límite de hoy. Al llegar al límite Athena deja de responder.`);
  if (warnings.length > before) alerts.unshift({ key: spend.overBudget ? 'gasto:limite' : 'gasto:80', text: warnings[0] });
  return { ...spend, balance, lines, warnings, alerts, unsure: silence.filter((s) => s.state === 'sin_dato').map((s) => s.key) };
}
