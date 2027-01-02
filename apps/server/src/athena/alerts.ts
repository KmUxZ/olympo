// Athena · avisos al equipo, por WhatsApp y por Telegram: cuando una línea deja de leerse, la IA deja de responder
// o se alcanza el límite de gasto. Telegram no depende de Pancake, así que llega aunque lo caído sea la línea.
// WhatsApp solo deja mandar texto libre a quien le escribió a la línea en las últimas 24 horas; fuera de eso hace falta
// una plantilla aprobada. Por eso se intenta el texto y, si no sale, la plantilla.
import { db } from '../db/db.ts';
import { decryptSecret } from '../core/secrets.ts';
import * as pancake from '../hermes/pancake.ts';
import { healthOf } from './health.ts';

/** Avisos que son una caída (una línea que no se lee, la IA que no responde): de esos se avisa también cuando se resuelven. */
const isOutage = (key: string) => key.startsWith('linea:') || key.startsWith('silencio') || key === 'ia:caida';

/** Mientras un aviso siga vigente, se repite como mucho cada tanto. */
const REPEAT_MS = 3 * 60 * 60_000;
/** El saldo que se acaba se avisa con días de anticipación: basta con recordarlo una vez al día. */
const repeatOf = (key: string) => (key === 'saldo:bajo' || key === 'saldo:agotado' ? 24 * 60 * 60_000 : REPEAT_MS);

interface AlertConfig { phones: string[]; lineId: string | null; templateId: string; state: Record<string, string> }

const digitsOf = (raw: string) => { const d = raw.replace(/\D/g, ''); return d.length === 10 ? `57${d}` : d; };

export async function alertConfig(companyId: string): Promise<AlertConfig & { status: string }> {
  const r = (await db.query<{ alert_phones: string[]; alert_line_id: string | null; alert_template_id: string; alert_state: Record<string, string>; alert_status: string }>(
    `SELECT alert_phones, alert_line_id, alert_template_id, alert_state, alert_status FROM athena_settings WHERE company_id = $1`, [companyId])).rows[0];
  return { phones: r?.alert_phones ?? [], lineId: r?.alert_line_id ?? null, templateId: r?.alert_template_id ?? '', state: r?.alert_state ?? {}, status: r?.alert_status ?? '' };
}

/** Las líneas por las que se puede enviar, con la elegida primero: si esa es la que está caída, se intenta por otra. */
async function channels(companyId: string, preferred: string | null): Promise<pancake.Channel[]> {
  const { rows } = await db.query<{ id: string; pancake_page_id: string; pancake_token: string }>(
    `SELECT id, pancake_page_id, pancake_token FROM athena_lines WHERE company_id = $1 AND pancake_token IS NOT NULL AND pancake_page_id <> '' ORDER BY (id = $2::uuid) DESC NULLS LAST, created_at`,
    [companyId, preferred],
  );
  const out: pancake.Channel[] = [];
  for (const r of rows) {
    try {
      out.push({ pageId: r.pancake_page_id, token: decryptSecret(r.pancake_token) });
    } catch {
      // token ilegible: esa línea no sirve para enviar
    }
  }
  return out;
}

/** Envía un texto a todos los números de aviso. Devuelve a cuántos llegó y, si a alguno no, por qué. */
export async function notify(companyId: string, text: string, cfg?: AlertConfig): Promise<{ sent: number; failed: number; error: string }> {
  const c = cfg ?? (await alertConfig(companyId));
  const lines = await channels(companyId, c.lineId);
  if (!lines.length) return { sent: 0, failed: c.phones.length, error: 'No hay ninguna línea de Pancake conectada para enviar el aviso.' };
  const message = `OLYMPO · Athena\n${text}`.slice(0, 900);
  let sent = 0, failed = 0, error = '';
  for (const raw of c.phones) {
    const phone = digitsOf(raw);
    let ok = false;
    for (const ch of lines) {
      let res = await pancake.sendText(ch, phone, message);
      // Fuera de las 24 horas WhatsApp rechaza el texto libre: se usa la plantilla aprobada, con el aviso en su variable.
      if (!res.ok && c.templateId) res = await pancake.sendTemplate(ch, phone, c.templateId, { mensaje: text.replace(/\s+/g, ' ').slice(0, 600) });
      if (res.ok) { ok = true; break; }
      error = res.error ?? 'Pancake no envió el mensaje';
    }
    if (ok) sent++; else failed++;
  }
  return { sent, failed, error: failed ? error : '' };
}

/**
 * El chat de Telegram de los avisos: el mismo bot del reporte de ventas. Van a TELEGRAM_ALERT_CHAT si está puesto
 * (un grupo o chat solo para avisos) y, si no, al grupo del reporte. Nulo = Telegram apagado.
 */
export function telegramTarget(): { token: string; chat: string } | null {
  const token = (process.env.TELEGRAM_TOKEN ?? '').trim();
  const chat = (process.env.TELEGRAM_ALERT_CHAT ?? '').trim() || (process.env.TELEGRAM_CHAT ?? '').trim();
  return /^\d+:[A-Za-z0-9_-]+$/.test(token) && /^-?\d+$/.test(chat) ? { token, chat } : null;
}

/** Manda un texto al chat de avisos de Telegram. Nunca lanza, y el error nunca lleva la dirección (lleva el token). */
export async function notifyTelegram(text: string): Promise<boolean> {
  const t = telegramTarget();
  if (!t) return false;
  const base = (process.env.TELEGRAM_API_URL ?? 'https://api.telegram.org').replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/bot${t.token}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ chat_id: t.chat, text: text.slice(0, 3500) }),
    });
    const data = await res.json().catch(() => null) as { ok?: boolean } | null;
    return res.ok && !!data?.ok;
  } catch {
    return false;
  }
}

/** Revisa la salud de una empresa y envía los avisos nuevos. Devuelve cuántos avisos distintos mandó. */
export async function checkCompany(companyId: string): Promise<number> {
  const cfg = await alertConfig(companyId);
  const telegram = !!telegramTarget();
  if (!cfg.phones.length && !telegram) return 0;
  const company = telegram ? (await db.query<{ name: string }>(`SELECT name FROM core_companies WHERE id = $1`, [companyId])).rows[0]?.name ?? '' : '';
  const { alerts, unsure } = await healthOf(companyId);
  const now = Date.now();
  const state: Record<string, string> = {};
  let sent = 0;
  let status = cfg.status;
  for (const a of alerts) {
    const last = cfg.state[a.key] ? new Date(cfg.state[a.key]).getTime() : 0;
    if (last && now - last < repeatOf(a.key)) { state[a.key] = cfg.state[a.key]; continue; }
    const res = cfg.phones.length ? await notify(companyId, a.text, cfg) : { sent: 0, failed: 0, error: '' };
    const byTelegram = telegram && (await notifyTelegram(`🚨 OLYMPO · Athena${company ? ` · ${company}` : ''}\n${a.text}`));
    // Si no salió a nadie, no se da por enviado: se vuelve a intentar en la siguiente revisión.
    if (res.sent || byTelegram) { state[a.key] = new Date(now).toISOString(); sent++; }
    if (cfg.phones.length) status = res.failed ? `Último aviso: no llegó a ${res.failed} número(s). ${res.error}` : `Último aviso enviado a ${res.sent} número(s).`;
  }
  // De noche no se sabe si los mensajes volvieron: el aviso sigue pendiente hasta que se vean entrar otra vez.
  const pending = unsure.filter((key) => cfg.state[key]);
  for (const key of pending) state[key] = cfg.state[key];
  // Cuando ya no queda ninguna caída (línea o IA) de las que se avisaron, se cuenta que volvió.
  const wasDown = Object.keys(cfg.state).some(isOutage);
  if (telegram && wasDown && !pending.length && !alerts.some((a) => isOutage(a.key))) await notifyTelegram(`✅ OLYMPO · Athena${company ? ` · ${company}` : ''}\nYa volvió a la normalidad: las líneas se están leyendo y la IA está respondiendo.`);
  // Los avisos que ya se resolvieron se olvidan: si vuelven a pasar, se avisa otra vez.
  if (JSON.stringify(state) !== JSON.stringify(cfg.state) || status !== cfg.status) {
    // Con solo Telegram la empresa puede no tener todavía su fila de ajustes: se crea, o el aviso se repetiría cada minuto.
    await db.query(
      `INSERT INTO athena_settings (company_id, alert_state, alert_status) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (company_id) DO UPDATE SET alert_state = $2::jsonb, alert_status = $3`,
      [companyId, JSON.stringify(state), status.slice(0, 300)],
    );
  }
  return sent;
}

/** Tarea periódica: las empresas que tienen números de aviso y, si Telegram está conectado, todas las que tienen líneas leyéndose. */
export async function sendAlerts(): Promise<void> {
  const { rows } = await db.query<{ company_id: string }>(
    `SELECT company_id FROM athena_settings WHERE alert_phones <> '[]'::jsonb
     UNION SELECT company_id FROM athena_lines WHERE $1::boolean AND (shadow_enabled OR ads_only) AND pancake_token IS NOT NULL`,
    [!!telegramTarget()],
  );
  for (const r of rows) await checkCompany(r.company_id).catch(() => undefined);
}
