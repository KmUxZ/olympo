// Athena · avisos por WhatsApp al equipo: cuando una línea deja de leerse o se alcanza el límite de gasto de la IA.
// WhatsApp solo deja mandar texto libre a quien le escribió a la línea en las últimas 24 horas; fuera de eso hace falta
// una plantilla aprobada. Por eso se intenta el texto y, si no sale, la plantilla.
import { db } from '../db/db.ts';
import { decryptSecret } from '../core/secrets.ts';
import * as pancake from '../hermes/pancake.ts';
import { healthOf } from './health.ts';

/** Mientras un aviso siga vigente, se repite como mucho cada tanto. */
const REPEAT_MS = 3 * 60 * 60_000;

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

/** Revisa la salud de una empresa y envía los avisos nuevos. Devuelve cuántos avisos distintos mandó. */
export async function checkCompany(companyId: string): Promise<number> {
  const cfg = await alertConfig(companyId);
  if (!cfg.phones.length) return 0;
  const { alerts } = await healthOf(companyId);
  const now = Date.now();
  const state: Record<string, string> = {};
  let sent = 0;
  let status = cfg.status;
  for (const a of alerts) {
    const last = cfg.state[a.key] ? new Date(cfg.state[a.key]).getTime() : 0;
    if (last && now - last < REPEAT_MS) { state[a.key] = cfg.state[a.key]; continue; }
    const res = await notify(companyId, a.text, cfg);
    // Si no salió a nadie, no se da por enviado: se vuelve a intentar en la siguiente revisión.
    if (res.sent) { state[a.key] = new Date(now).toISOString(); sent++; }
    status = res.failed ? `Último aviso: no llegó a ${res.failed} número(s). ${res.error}` : `Último aviso enviado a ${res.sent} número(s).`;
  }
  // Los avisos que ya se resolvieron se olvidan: si vuelven a pasar, se avisa otra vez.
  if (JSON.stringify(state) !== JSON.stringify(cfg.state) || status !== cfg.status) {
    await db.query(`UPDATE athena_settings SET alert_state = $2::jsonb, alert_status = $3 WHERE company_id = $1`, [companyId, JSON.stringify(state), status.slice(0, 300)]);
  }
  return sent;
}

/** Tarea periódica: todas las empresas que tienen números de aviso. */
export async function sendAlerts(): Promise<void> {
  const { rows } = await db.query<{ company_id: string }>(`SELECT company_id FROM athena_settings WHERE alert_phones <> '[]'::jsonb`);
  for (const r of rows) await checkCompany(r.company_id).catch(() => undefined);
}
