// Athena · retomas: mensajes fijos para el cliente que dejó de responder. Cada empresa escribe los suyos y pone los tiempos.
import { db } from '../db/db.ts';
import * as engine from './engine.ts';
import { inLiveWindow } from './shadow.ts';

export interface FollowStep { /** Minutos de silencio del cliente. */ minutes: number; text: string }
export interface FollowConfig { enabled: boolean; from: string; to: string; steps: FollowStep[]; /** Desde cuándo están encendidas: no se retoma a quien escribió antes. */ since: string | null }

/** WhatsApp solo deja escribir gratis dentro de las 24 horas desde el último mensaje del cliente. */
const WINDOW_MINUTES = 23 * 60;
/** Un «minuto» de las retomas, en milisegundos. Solo las pruebas lo acortan. */
const unitMs = () => Math.max(1, Number(process.env.ATHENA_FOLLOWUP_UNIT_MS) || 60_000);

export function configOf(raw: unknown): FollowConfig {
  const r = (raw ?? {}) as Partial<FollowConfig>;
  const steps = Array.isArray(r.steps) ? r.steps : [];
  const step = (i: number, minutes: number): FollowStep => ({ minutes: Number(steps[i]?.minutes) || minutes, text: String(steps[i]?.text ?? '') });
  return { enabled: Boolean(r.enabled), from: r.from ?? '08:00', to: r.to ?? '20:00', steps: [step(0, 60), step(1, 240)], since: r.since ?? null };
}

export async function configFor(companyId: string): Promise<FollowConfig> {
  return configOf((await db.query<{ followups: unknown }>(`SELECT followups FROM athena_settings WHERE company_id = $1`, [companyId])).rows[0]?.followups);
}

export async function saveConfig(companyId: string, next: Omit<FollowConfig, 'since'>): Promise<FollowConfig> {
  const prev = await configFor(companyId);
  const cfg: FollowConfig = { ...next, since: next.enabled ? (prev.enabled && prev.since ? prev.since : new Date().toISOString()) : null };
  await db.query(`INSERT INTO athena_settings (company_id, followups) VALUES ($1, $2::jsonb) ON CONFLICT (company_id) DO UPDATE SET followups = $2::jsonb`, [companyId, JSON.stringify(cfg)]);
  return cfg;
}

/** Cuántas retomas han salido hoy (últimas 24 horas) y cuántos de esos clientes volvieron a escribir. */
export async function statsFor(companyId: string): Promise<{ sent: number; answered: number }> {
  const { rows } = await db.query<{ sent: number; answered: number }>(
    `SELECT count(*)::int AS sent,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM athena_messages x WHERE x.conversation_id = m.conversation_id AND x.role = 'cliente' AND x.created_at > m.created_at))::int AS answered
       FROM athena_messages m WHERE m.company_id = $1 AND m.role = 'athena' AND m.meta ? 'followup' AND m.created_at > now() - interval '24 hours'`,
    [companyId],
  );
  return rows[0] ?? { sent: 0, answered: 0 };
}

interface Candidate { id: string; sent: number; customer_at: Date; reply_at: Date | null; followup_at: Date | null; phone: string | null; last_text: string | null }

/** El cliente ya dijo que no («no gracias», «entonces no», «no me interesa»): no se le insiste con retomas. */
export function declined(text: string | null | undefined): boolean {
  const t = ` ${(text ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ')} `;
  return / no (gracias|grs|grx|muchas gracias|mil gracias|thanks)\b/.test(t)
    || / no (me )?(interesa|intereza|sirve|conviene|llama la atencion)\b/.test(t)
    || / (ya no|entonces no|asi no|mejor no|por ahora no|no por ahora|no de momento|no por el momento|no quiero|no lo quiero|no la quiero|no los quiero|no estoy interesad[ao]s?|no necesito|dejemoslo asi|dejalo asi|olvidalo)\b/.test(t);
}

/** Envía las retomas que ya tocan en una empresa. Devuelve cuántas salieron. */
export async function sweepCompany(companyId: string, cfg: FollowConfig, timezone: string): Promise<number> {
  const steps = cfg.steps.filter((s) => s.text.trim());
  if (!cfg.enabled || !cfg.since || !steps.length || !inLiveWindow(cfg.from, cfg.to, timezone)) return 0;
  const unit = unitMs();
  // Chats en vivo que lleva Athena, sin pedido, donde ella fue la última en escribir y el cliente sigue dentro de las 24 horas.
  // Lo que WhatsApp no dejó salir no cuenta: el cliente aún espera su respuesta, no un recordatorio.
  const { rows } = await db.query<Candidate>(
    `SELECT c.id, c.followups_sent AS sent, lc.at AS customer_at, la.at AS reply_at, c.followup_at, c.phone,
            (SELECT m.body FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'cliente' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_text
       FROM athena_conversations c
       JOIN athena_lines l ON l.id = c.line_id AND l.live_enabled AND l.shadow_enabled
       CROSS JOIN LATERAL (SELECT max(m.created_at) AS at FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'cliente') lc
       CROSS JOIN LATERAL (SELECT max(m.created_at) AS at FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'athena' AND NOT (m.meta ? 'followup') AND m.meta->>'sent' IS DISTINCT FROM 'false') la
      WHERE c.company_id = $1 AND c.is_live AND NOT c.is_test AND c.status = 'bot' AND c.external_id IS NOT NULL
        AND c.order_id IS NULL AND coalesce(c.order_code, '') = '' AND c.quiet_at IS NULL AND c.hold_until IS NULL
        AND c.followups_sent < $2 AND lc.at > $3 AND lc.at > $4
        AND (SELECT m.role FROM athena_messages m WHERE m.conversation_id = c.id AND m.role <> 'sistema' AND m.meta->>'sent' IS DISTINCT FROM 'false' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) = 'athena'
      ORDER BY lc.at LIMIT 200`,
    [companyId, steps.length, new Date(cfg.since), new Date(Date.now() - WINDOW_MINUTES * unit)],
  );
  // Ya compró (tiene un pedido en Hermes en los últimos 30 días): no se le ofrece la promoción otra vez. Se mira aparte,
  // con una sola consulta de los teléfonos con pedido: dentro de la consulta de arriba se volvía lentísima y trababa la base.
  const tail = (p: string | null) => (p ?? '').replace(/\D/g, '').slice(-10);
  const bought = new Set<string>();
  if (rows.some((c) => tail(c.phone).length >= 7)) {
    const r = await db.query<{ phone: string }>(
      `SELECT phone FROM hermes_orders WHERE company_id = $1 AND status <> 'cancelado' AND created_at > now() - interval '30 days'`, [companyId],
    );
    for (const o of r.rows) bought.add(tail(o.phone));
  }
  let sent = 0;
  for (const c of rows) {
    if (tail(c.phone).length >= 7 && bought.has(tail(c.phone))) continue;
    if (declined(c.last_text)) continue; // ya dijo que no
    const step = steps[c.sent];
    // El tiempo cuenta desde la última respuesta de Athena: si ella contestó tarde (el barrido, un chat retomado),
    // la retoma no sale enseguida detrás de su respuesta.
    const base = Math.max(new Date(c.customer_at).getTime(), c.reply_at ? new Date(c.reply_at).getTime() : 0);
    let due = base + step.minutes * unit;
    // La segunda guarda su distancia con la primera, aunque las dos hubieran quedado esperando a que abriera el horario.
    if (c.sent > 0 && c.followup_at) due = Math.max(due, new Date(c.followup_at).getTime() + Math.max(1, step.minutes - steps[c.sent - 1].minutes) * unit);
    if (Date.now() < due) continue;
    if (await engine.followUp(companyId, c.id, c.sent, step.text.trim())) sent++;
  }
  return sent;
}

/** Tarea periódica: una pasada por cada empresa con las retomas encendidas. */
let sweeping = false;
export async function sweep(): Promise<void> {
  // Si la pasada anterior sigue corriendo, esta no arranca: amontonarlas llenaba las conexiones a la base y frenaba todo.
  if (sweeping) return;
  sweeping = true;
  try {
    await sweepAll();
  } finally {
    sweeping = false;
  }
}

async function sweepAll(): Promise<void> {
  const { rows } = await db.query<{ company_id: string; followups: unknown; timezone: string }>(
    `SELECT s.company_id, s.followups, c.timezone FROM athena_settings s JOIN core_companies c ON c.id = s.company_id
      WHERE s.followups->>'enabled' = 'true' AND c.status = 'active' AND c.products ? 'athena'`,
  );
  for (const r of rows) await sweepCompany(r.company_id, configOf(r.followups), r.timezone || 'America/Bogota').catch(() => undefined);
}
