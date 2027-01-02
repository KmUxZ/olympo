// Athena · modo sombra. Lee las conversaciones reales de una página de Pancake y, por cada mensaje del cliente,
// prepara la respuesta que Athena habría dado. NO envía nada: ni al cliente, ni a Pancake, ni al formulario.
// Sirve para comparar lo que diría Athena con lo que respondió la persona del equipo antes de soltarla.
import { createHash } from 'node:crypto';
import { db } from '../db/db.ts';
import { decryptSecret } from '../core/secrets.ts';
import * as pancake from '../hermes/pancake.ts';
import { aiReady } from './brain.ts';
import * as engine from './engine.ts';
import * as metaAds from './meta-ads.ts';
import { localParts, localToUtc, startOfLocalDay } from '../core/time.ts';
import { alertConfig } from './alerts.ts';
import { spendOf } from './health.ts';

const MAX_CONVERSATIONS_PER_RUN = 120;
/** Al encender Athena en vivo también toma los chats de este rato hacia atrás que nadie del equipo ha respondido. */
export const LIVE_BACKLOG_MS = 2 * 60 * 60_000;
/** Si el cliente vuelve a escribir después de este silencio, es una conversación nueva: lo de antes no cuenta. */
export const NEW_SESSION_MS = 24 * 60 * 60_000;
/** En una sola pasada se preparan como mucho estas respuestas por conversación (la primera lectura puede traer varios turnos). */
const MAX_TURNS_PER_RUN = 3;
/**
 * Hasta dónde mira atrás el barrido por turnos y un chat que se le pasa a Athena a mano. Menos de 24 horas: pasado ese tiempo
 * desde el último mensaje del cliente, WhatsApp ya no deja escribirle libremente.
 */
export const SWEEP_LOOKBACK_MS = 23 * 60 * 60_000;
/** Días en que un chat donde un vendedor cerró la venta no entra al barrido. */
const SELLER_CLOSED_DAYS = 3;
/** El barrido solo toma chats en los que el cliente lleva al menos este rato esperando: si escribió hace nada, la vendedora aún puede responder. */
const sweepMinWaitMs = () => Math.max(0, Number(process.env.ATHENA_SWEEP_MIN_WAIT_MS ?? 30 * 60_000) || 0);

interface ShadowRow { /** Horas locales (HH:MM) en que Athena barre los chats sin responder. */ sweep_times?: string[]; /** Último barrido hecho. */ sweep_done_at?: Date | null; /** Productos que Athena atiende en esta línea; vacío = todos. */ only_products?: string[]; /** Identificador de la línea. */ id: string; name: string; company_id: string; pancake_page_id: string; pancake_token: string; shadow_since: Date; shadow_cursor: Date | null; shadow_daily_limit: number; live_enabled: boolean; live_since: Date | null; live_from: string; live_to: string; timezone: string; /** Atiende también los chats que ya respondió alguien del equipo desde Pancake. */ live_over_staff: boolean; /** Línea de despachos: no se atiende a quien tiene un pedido en curso en Hermes. */ skip_hermes: boolean; /** Cuándo llegó el último aviso de Pancake para esta línea. */ webhook_at: Date | null; /** La línea solo se lee para anotar anuncios: sin IA y sin guardar conversaciones. */ collect_only: boolean; /** Etiqueta de Pancake con la que Athena no responde («venta»). Vacío = apagado. */ quiet_tag: string; /** Chats en paralelo que fijó la plataforma para la empresa. Vacío = el valor por defecto. */ chats?: string | null }

/** ¿Está la hora local dentro del horario en que Athena toma conversaciones nuevas? Vacío = todo el día; «22:00 a 06:00» cruza la medianoche. */
export function inLiveWindow(from: string, to: string, timezone: string, at = new Date()): boolean {
  const minutes = (hhmm: string) => { const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const a = minutes(from), b = minutes(to);
  if (a === null || b === null || a === b) return true;
  const p = localParts(timezone || 'America/Bogota', at);
  const now = p.hour * 60 + p.minute;
  return a < b ? now >= a && now < b : now >= a || now < b;
}

const LINE_SELECT = `SELECT l.id, l.name, l.company_id, l.pancake_page_id, l.pancake_token, l.shadow_since, l.shadow_cursor, l.shadow_daily_limit, l.live_enabled, l.live_since, l.live_from, l.live_to, l.live_over_staff, l.skip_hermes, l.webhook_at, l.quiet_tag, l.sweep_times, l.sweep_done_at, c.plan_limits->>'athenaChats' AS chats, l.live_products AS only_products, (l.ads_only AND NOT l.shadow_enabled) AS collect_only, c.timezone
       FROM athena_lines l JOIN core_companies c ON c.id = l.company_id
      WHERE (l.shadow_enabled OR l.ads_only) AND l.shadow_since IS NOT NULL AND l.pancake_token IS NOT NULL AND l.pancake_page_id <> '' AND c.status = 'active' AND c.products ? 'athena'`;

/**
 * SQL del inicio de «hoy» en la hora de la empresa (medianoche de Colombia), no en la del servidor.
 * `company` es la expresión con el identificador de la empresa (un parámetro o una columna).
 */
export const todayStartSql = (company: string) =>
  `(SELECT date_trunc('day', now() AT TIME ZONE z.tz) AT TIME ZONE z.tz FROM (SELECT coalesce(nullif(co.timezone, ''), 'America/Bogota') AS tz FROM core_companies co WHERE co.id = ${company}) z)`;

/** Cuántos chats nuevos tomó hoy una línea (en vivo o en sombra): es lo que se compara con su tope diario. Hoy = día local de la empresa. */
export async function countToday(s: { company_id: string; id: string; timezone: string }, live: boolean): Promise<number> {
  return (await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM athena_conversations WHERE company_id = $1 AND line_id = $2 AND ${live ? 'is_live' : 'is_shadow'} AND created_at >= $3`,
    [s.company_id, s.id, startOfLocalDay(s.timezone || 'America/Bogota')],
  )).rows[0].n;
}

/** Las líneas de una empresa que Athena está leyendo (conectadas y encendidas). */
async function linesOf(companyId: string): Promise<ShadowRow[]> {
  return (await db.query<ShadowRow>(`${LINE_SELECT} AND l.company_id = $1 ORDER BY l.created_at`, [companyId])).rows;
}
/** La línea a la que pertenece una conversación de Pancake: su identificador empieza por el de la página. */
async function lineFor(companyId: string, externalId: string): Promise<ShadowRow | undefined> {
  return (await linesOf(companyId)).find((l) => externalId.startsWith(`${l.pancake_page_id}_`));
}

/**
 * ¿Ese número es de un cliente al que Hermes le está llevando un pedido? Aplica en las líneas de despachos: la página por la que
 * escribe Hermes y las que se marquen así. Quien escribe por su guía no es un cliente nuevo de ventas, y Athena no debe saludarlo.
 */
async function hermesOwns(s: ShadowRow, externalId: string): Promise<boolean> {
  const digits = pancake.phoneOf(externalId);
  if (!digits) return false;
  try {
    const { rows } = await db.query(
      `SELECT 1 FROM (SELECT 1) one
        WHERE ($4::boolean OR EXISTS (SELECT 1 FROM hermes_settings hs WHERE hs.company_id = $1 AND hs.pancake_page_id = $2))
          AND (EXISTS (SELECT 1 FROM hermes_messages m WHERE m.company_id = $1 AND m.direction = 'out' AND regexp_replace(m.phone, '\\D', '', 'g') = $3 AND m.created_at > now() - interval '7 days')
            OR EXISTS (SELECT 1 FROM hermes_orders o WHERE o.company_id = $1 AND regexp_replace(o.phone, '\\D', '', 'g') = $3 AND o.status NOT IN ('entregado', 'devuelto', 'cancelado')))
        LIMIT 1`,
      [s.company_id, s.pancake_page_id, digits, s.skip_hermes],
    );
    return rows.length > 0;
  } catch {
    return false; // la empresa no usa Hermes
  }
}

/**
 * Vuelve a mirar una conversación ya, sin esperar a que tenga novedad en Pancake. Se usa cuando alguien le devuelve
 * el chat a Athena: si el cliente quedó esperando, le responde de una vez.
 */
export async function recheck(companyId: string, externalId: string): Promise<void> {
  const s = await lineFor(companyId, externalId);
  if (!s || !aiReady()) return;
  await ingest(s, { pageId: s.pancake_page_id, token: decryptSecret(s.pancake_token) }, externalId);
}

/** Si a una línea le llegó un aviso de Pancake hace menos de esto, se da por hecho que Pancake le está avisando. */
const PUSH_FRESH_MS = 10 * 60_000;
/** Tras un aviso se espera un momento antes de leer: quien escribe suele mandar dos o tres mensajes seguidos. */
const pushWaitMs = () => Math.max(0, Number(process.env.ATHENA_WEBHOOK_WAIT_MS ?? 2500) || 0);
/** La espera que eligió cada empresa en sus ajustes, por línea. Se recuerda unos segundos para no consultarla en cada aviso. */
const lineWaits = new Map<string, { ms: number; at: number }>();
export function forgetReplyWait(): void { lineWaits.clear(); }
async function waitFor(lineId: string): Promise<number> {
  const known = lineWaits.get(lineId);
  if (known && Date.now() - known.at < 30_000) return known.ms;
  let ms = pushWaitMs();
  try {
    const r = (await db.query<{ secs: string | null }>(`SELECT s.reply_wait_seconds AS secs FROM athena_lines l LEFT JOIN athena_settings s ON s.company_id = l.company_id WHERE l.id = $1`, [lineId])).rows[0];
    if (r?.secs != null) ms = Math.max(0, Math.min(10_000, Math.round(Number(r.secs) * 1000)));
  } catch {
    // sin el dato se usa la espera por defecto
  }
  lineWaits.set(lineId, { ms, at: Date.now() });
  return ms;
}
/** Conversaciones con un aviso pendiente de atender, y si llegó otro mientras se atendía. */
const pushed = new Map<string, { timer: ReturnType<typeof setTimeout> | null; busy: boolean; again: boolean }>();

/**
 * Pancake avisó que hubo un mensaje en una conversación de esta línea: se lee ya, sin esperar a la consulta periódica.
 * Del aviso solo se usa de qué conversación es; los mensajes se leen de la API de Pancake, que es la fuente de confianza.
 */
export async function onPush(lineId: string, externalId: string): Promise<void> {
  await db.query(`UPDATE athena_lines SET webhook_at = now() WHERE id = $1`, [lineId]);
  const key = `${lineId}|${externalId}`;
  const state = pushed.get(key) ?? { timer: null, busy: false, again: false };
  pushed.set(key, state);
  if (state.busy) { state.again = true; return; }
  const wait = await waitFor(lineId);
  if (state.busy) { state.again = true; return; }
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(() => { void runPush(lineId, externalId, key); }, wait);
}
async function runPush(lineId: string, externalId: string, key: string): Promise<void> {
  const state = pushed.get(key);
  if (!state) return;
  state.timer = null;
  state.busy = true;
  try {
    const s = (await db.query<ShadowRow>(`${LINE_SELECT} AND l.id = $1`, [lineId])).rows[0];
    if (s && (s.collect_only || aiReady()) && externalId.startsWith(`${s.pancake_page_id}_`) && !skipped.has(`${s.company_id}|${externalId}`)) {
      await ingest(s, { pageId: s.pancake_page_id, token: decryptSecret(s.pancake_token) }, externalId);
    }
  } catch {
    // si falla, la consulta periódica la recoge
  } finally {
    state.busy = false;
    if (state.again) { state.again = false; const wait = await waitFor(lineId); state.timer = setTimeout(() => { void runPush(lineId, externalId, key); }, wait); }
    else pushed.delete(key);
  }
}
/**
 * Cuando el cliente está escogiendo (ya se le mostraron fotos y él manda fotos de lo que quiere, una tras otra),
 * Athena no responde a cada mensaje: espera este tiempo desde el último y responde una sola vez con todo. 0 = sin espera.
 */
const choosingWaitMs = () => Math.max(0, Number(process.env.ATHENA_CHOOSING_WAIT_MS ?? 300_000) || 0);
/**
 * Si después de las fotos el cliente escribe algo («así», «esos», «listo»), ya terminó de escoger: se responde casi de una.
 * Esta pausa corta solo deja llegar una foto que venga pegada al texto.
 */
const choosingTextWaitMs = () => Math.max(0, Number(process.env.ATHENA_CHOOSING_TEXT_WAIT_MS ?? 20_000) || 0);

/** Decide si este turno del cliente se deja en espera. Si no, quita la espera que hubiera. */
async function holdFor(conversationId: string, at: Date): Promise<boolean> {
  const wait = choosingWaitMs();
  let until = 0;
  if (wait && at.getTime() + wait > Date.now()) {
    const r = (await db.query<{ photo: boolean; shown: boolean; last_photo: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'cliente' AND meta ? 'photos'
                        AND created_at <= $2::timestamptz AND created_at > $2::timestamptz - ($3::int * interval '1 millisecond')) AS photo,
              EXISTS (SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND created_at < $2::timestamptz
                        AND ((role = 'athena' AND meta ? 'images') OR (role = 'persona' AND body = '[Foto o archivo]'))) AS shown,
              EXISTS (SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'cliente' AND meta ? 'photos'
                        AND created_at >= $2::timestamptz) AS last_photo`,
      [conversationId, at, wait],
    )).rows[0];
    // Lo último que mandó fue una foto: sigue escogiendo y se espera completo. Si lo último fue texto, apenas un momento.
    if (r?.photo && r.shown) until = at.getTime() + (r.last_photo ? wait : Math.min(wait, choosingTextWaitMs()));
  }
  const choosing = until > Date.now();
  if (!choosing) {
    await db.query(`UPDATE athena_conversations SET hold_until = NULL WHERE id = $1 AND hold_until IS NOT NULL`, [conversationId]);
    return false;
  }
  await db.query(`UPDATE athena_conversations SET hold_until = $2, hold_at = $3 WHERE id = $1`, [conversationId, new Date(until), at]);
  // Se revisa justo al cumplirse; si el servidor se reinicia antes, lo recoge la tarea periódica.
  setTimeout(() => { void releaseHolds().catch(() => undefined); }, until - Date.now() + 200).unref?.();
  return true;
}

/** Responde las conversaciones cuya espera ya se cumplió. Cada una se toma una sola vez, aunque haya varios servidores. */
export async function releaseHolds(companyId?: string): Promise<void> {
  const { rows } = await db.query<{ id: string; company_id: string; hold_at: Date | null; is_live: boolean }>(
    `UPDATE athena_conversations SET hold_until = NULL WHERE hold_until <= now() AND ($1::text IS NULL OR company_id::text = $1)
     RETURNING id, company_id, hold_at, is_live`,
    [companyId ?? null],
  );
  for (const r of rows) {
    if (!r.hold_at) continue;
    try {
      if (!r.is_live) { await engine.shadowReply(r.company_id, r.id, new Date(r.hold_at)); continue; }
      // En vivo solo se responde si sigue encendido y nadie más respondió mientras tanto.
      const ok = (await db.query<{ live: boolean }>(
        `SELECT coalesce(l.live_enabled, false) AS live FROM athena_conversations c LEFT JOIN athena_lines l ON l.id = c.line_id WHERE c.id = $1`,
        [r.id],
      )).rows[0];
      if (ok?.live && (await engine.unansweredAt(r.id))) await engine.liveReply(r.company_id, r.id, new Date(r.hold_at));
    } catch {
      // un chat que falla no frena a los demás
    }
  }
}

/** El mismo aviso, cuando llega por la dirección de Hermes: si esa página también es una línea de Athena, se le pasa. */
export async function onPushForPage(companyId: string, pageId: string, externalId: string): Promise<void> {
  const line = (await db.query<{ id: string }>(`SELECT id FROM athena_lines WHERE company_id = $1 AND pancake_page_id = $2 AND (shadow_enabled OR ads_only)`, [companyId, pageId])).rows[0];
  if (line) await onPush(line.id, externalId);
}

/** Cuántos chats de una misma línea atiende Athena al tiempo. */
const lineConcurrency = (s?: { chats?: string | null }) => Math.max(1, Math.min(20, Number(s?.chats) || Number(process.env.ATHENA_CONCURRENCY) || 10));
/** Chats que fallaron al leerse, y cuántas veces seguidas. */
const stumbles = new Map<string, number>();

/** Cuántas pasadas tiene en curso cada línea. */
const running = new Map<string, number>();
/** Cuántos chats de cada línea se están leyendo o respondiendo ahora mismo. */
const inFlight = new Map<string, number>();

/** Conversaciones que ya se revisaron y no entran en la sombra (venían de antes de activarla). Se olvida al reiniciar. */
const skipped = new Set<string>();
/** Al encender el modo en vivo se vuelven a mirar: algunas de las descartadas ahora sí entran. */
export function forgetSkipped(companyId: string): void {
  for (const key of skipped) if (key.startsWith(`${companyId}|`)) skipped.delete(key);
  forgetSeen(companyId);
}
/**
 * Hasta qué momento de cada chat ya se leyó (la fecha de su último cambio en Pancake). Un chat que no ha cambiado desde
 * entonces no se vuelve a abrir: así cada pasada solo lee lo que de verdad tiene algo nuevo. Se olvida al reiniciar.
 */
const seenUpdate = new Map<string, number>();
/** Cambia cada vez que se olvida lo leído de una empresa. */
const seenEpoch = new Map<string, number>();
/** Al cambiar la configuración de una línea se vuelve a leer todo: lo que antes no entraba ahora puede entrar. */
export function forgetSeen(companyId: string): void {
  // Una lectura que venía en curso con la configuración vieja no debe volver a marcar chats como leídos.
  seenEpoch.set(companyId, (seenEpoch.get(companyId) ?? 0) + 1);
  for (const key of seenUpdate.keys()) if (key.startsWith(`${companyId}|`)) seenUpdate.delete(key);
}
/** El cliente escribió hace poco en un chat que lleva Athena y todavía no tiene respuesta. */
async function leftWaiting(companyId: string, externalId: string): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT 1 FROM athena_conversations c
      WHERE c.company_id = $1 AND c.external_id = $2 AND c.is_live AND c.status = 'bot' AND c.hold_until IS NULL AND c.quiet_at IS NULL
        AND EXISTS (SELECT 1 FROM (SELECT m.created_at FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'cliente' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) w
                     WHERE w.created_at > now() - interval '10 minutes' AND ${engine.UNANSWERED('c.id', 'w.created_at')})`,
    [companyId, externalId],
  );
  return rows.length > 0;
}
/**
 * Pancake entrega su lista de chats con atraso: lo normal es medio minuto, pero el 1 de enero de 2027 pasó de una hora.
 * La lectura de cada pocos segundos solo repasa el último minuto, así que lo que llegaba más tarde se perdía sin ningún error.
 * Por eso, cada minuto, la línea además repasa todo lo que Athena todavía puede responder sola. Los chats ya leídos no se
 * vuelven a abrir (`seenUpdate`), así que lo único que cuesta es pedir la lista.
 */
const DEEP_LOOKBACK_MS = LIVE_BACKLOG_MS + 30 * 60_000;
const deepEveryMs = () => Math.max(0, Number(process.env.ATHENA_DEEP_POLL_MS ?? 60_000) || 0);
/** Cuándo fue el último repaso largo de cada línea. */
const deepAt = new Map<string, number>();

/** Pancake no entregó los mensajes de un chat. No es culpa del chat: se vuelve a intentar hasta que los entregue. */
class Unreadable extends Error {}

/** Un chat se da por leído solo si llevaba este tiempo quieto al listarlo: si cambió hace nada, pudo entrar otro mensaje en el mismo instante. */
const SETTLED_MS = 2000;

const setStatus = (lineId: string, status: string, cursor?: Date) =>
  // Con cursor = la lectura salió bien. Sin él, algo falló: se anota desde cuándo, para avisar si no se arregla sola.
  db.query(`UPDATE athena_lines SET shadow_status = $2, ${cursor ? 'shadow_checked_at = now(), shadow_cursor = $3, shadow_error_since = NULL' : 'shadow_error_since = coalesce(shadow_error_since, now())'} WHERE id = $1`, cursor ? [lineId, status.slice(0, 200), cursor] : [lineId, status.slice(0, 200)]);

/**
 * Una pasada larga (cientos de chats en un pico) puede tardar más de cinco minutos en terminar, y la lectura solo se
 * anotaba al final: el aviso decía «sin leerse» con Athena respondiendo. Cada chat que termina bien deja la marca de que
 * la línea sigue viva, como mucho una vez cada 30 segundos.
 */
const lastBeat = new Map<string, number>();
function beat(lineId: string): void {
  const now = Date.now();
  if (now - (lastBeat.get(lineId) ?? 0) < 30_000) return;
  lastBeat.set(lineId, now);
  void db.query(`UPDATE athena_lines SET shadow_checked_at = now() WHERE id = $1 AND shadow_error_since IS NULL`, [lineId]).catch(() => undefined);
}

type PollResult = { conversations: number; suggestions: number; status: string };

/** Una pasada por todas las líneas de una empresa. Cada línea se lee por su cuenta y a la vez: un pico en una no deja esperando a las demás. */
/**
 * `overlap`: la consulta frecuente no espera a que la pasada anterior termine de responder. Así un chat lento (muchas fotos,
 * una respuesta larga) no deja esperando a los clientes que escriben mientras tanto: la pasada nueva los atiende y salta los que siguen ocupados.
 */
export async function pollCompany(companyId: string, lineId?: string, onlyUnpushed = false, overlap = false): Promise<PollResult> {
  // Las líneas a las que Pancake ya les está avisando no necesitan la consulta rápida: basta la de cada minuto como respaldo.
  const lines = (await linesOf(companyId)).filter((l) => (!lineId || l.id === lineId) && !(onlyUnpushed && l.webhook_at && Date.now() - new Date(l.webhook_at).getTime() < PUSH_FRESH_MS));
  if (!lines.length) return { conversations: 0, suggestions: 0, status: 'apagado' };
  const results = await Promise.all(lines.map((l) => pollLine(l, overlap)));
  const status = results.every((r) => r.status === 'ocupado') ? 'ocupado' : (results.find((r) => r.status !== 'ok' && r.status !== 'ocupado')?.status ?? 'ok');
  return { conversations: results.reduce((n, r) => n + r.conversations, 0), suggestions: results.reduce((n, r) => n + r.suggestions, 0), status };
}

async function pollLine(s: ShadowRow, overlap = false): Promise<PollResult> {
  const busy = { conversations: 0, suggestions: 0, status: 'ocupado' };
  // Sin `overlap`, una línea a la vez. Con él, otra pasada entra mientras queden cupos de chats libres.
  if (running.get(s.id) && (!overlap || (inFlight.get(s.id) ?? 0) >= lineConcurrency(s))) return busy;
  running.set(s.id, (running.get(s.id) ?? 0) + 1);
  try {
    return await pollOnce(s);
  } catch (err) {
    await setStatus(s.id, `Error al leer la página: ${(err as Error).message.slice(0, 120)}`).catch(() => undefined);
    return { conversations: 0, suggestions: 0, status: 'error' };
  } finally {
    const left = (running.get(s.id) ?? 1) - 1;
    if (left > 0) running.set(s.id, left); else running.delete(s.id);
  }
}

async function pollOnce(s: ShadowRow): Promise<PollResult> {
  if (!s.collect_only && !aiReady()) {
    await setStatus(s.id, 'La IA no está conectada: sin ella no se pueden preparar respuestas.');
    return { conversations: 0, suggestions: 0, status: 'sin_ia' };
  }
  const ch: pancake.Channel = { pageId: s.pancake_page_id, token: decryptSecret(s.pancake_token) };
  const until = new Date();
  const epoch = seenEpoch.get(s.company_id) ?? 0;
  // Se retrocede un minuto: un mensaje pudo llegar justo cuando terminaba la consulta anterior.
  const recent = (s.shadow_cursor ?? s.shadow_since).getTime() - 60_000;
  // El repaso largo: lo que Pancake entregó tarde. Nunca antes de haber conectado la línea.
  const deep = until.getTime() - (deepAt.get(s.id) ?? 0) >= deepEveryMs();
  if (deep) deepAt.set(s.id, until.getTime());
  const back = Math.min(recent, Math.max(until.getTime() - DEEP_LOOKBACK_MS, s.shadow_since.getTime() - 60_000));
  // Si el repaso largo falla, la línea sigue con la lectura rápida de siempre y el repaso se intenta al minuto siguiente.
  const list = (deep ? await pancake.listUpdatedConversations(ch, new Date(back), until, 20) : null) ?? (await pancake.listUpdatedConversations(ch, new Date(recent), until));
  if (!list) {
    await setStatus(s.id, 'Pancake no entregó la lista de conversaciones. Se reintenta sola en un minuto.');
    return { conversations: 0, suggestions: 0, status: 'error' };
  }
  let conversations = 0, suggestions = 0, failed = 0, read = 0, unreadable = 0;
  const late: number[] = [];
  // Primero se quitan los ya leídos y después se aplica el tope: si no, en una línea con mucho movimiento los atrasados nunca entrarían.
  const listed = new Set<string>();
  const items = list.filter((item) => {
    const key = `${s.company_id}|${item.id}`;
    if (listed.has(key)) return false;
    listed.add(key);
    return !skipped.has(key) && !(item.updatedAt && (seenUpdate.get(key) ?? 0) >= item.updatedAt.getTime());
  }).slice(0, MAX_CONVERSATIONS_PER_RUN);
  // Varios chats a la vez: cada uno es independiente, así que el que tarda no deja esperando a los demás.
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      const key = `${s.company_id}|${item.id}`;
      // Si otra pasada (o un aviso) ya tiene este chat, no se toca: al terminar se vuelve a leer por si llegó algo más.
      const pkey = `${s.id}|${item.id}`;
      const state = pushed.get(pkey) ?? { timer: null, busy: false, again: false };
      if (state.busy) { state.again = true; continue; }
      pushed.set(pkey, state);
      state.busy = true;
      inFlight.set(s.id, (inFlight.get(s.id) ?? 0) + 1);
      try {
        const n = await ingest(s, ch, item.id, false, item.tags);
        read++;
        stumbles.delete(key);
        beat(s.id);
        // Si el cliente quedó sin respuesta (otra respuesta iba en curso, un fallo pasajero), no se da por leído: se vuelve a mirar.
        if (item.updatedAt && item.updatedAt.getTime() < until.getTime() - SETTLED_MS && epoch === (seenEpoch.get(s.company_id) ?? 0) && !(await leftWaiting(s.company_id, item.id))) {
          if (seenUpdate.size > 20_000) seenUpdate.clear();
          seenUpdate.set(key, item.updatedAt.getTime());
        }
        if (n === null) continue;
        conversations++;
        suggestions += n;
        if (n && item.updatedAt && item.updatedAt.getTime() < recent) late.push(until.getTime() - item.updatedAt.getTime());
      } catch (err) {
        // Si Pancake no entregó los mensajes, el chat no se da por leído ni se deja de lado: entra en la próxima lectura.
        if (err instanceof Unreadable) { unreadable++; continue; }
        // Un chat que falla no frena a los demás. Se reintenta en la siguiente lectura; si sigue fallando, se deja de lado.
        const times = (stumbles.get(key) ?? 0) + 1;
        if (times >= 3) { stumbles.delete(key); skipped.add(key); } else { stumbles.set(key, times); failed++; }
      } finally {
        state.busy = false;
        const left = (inFlight.get(s.id) ?? 1) - 1;
        if (left > 0) inFlight.set(s.id, left); else inFlight.delete(s.id);
        if (state.again) { state.again = false; if (!state.timer) state.timer = setTimeout(() => { void runPush(s.id, item.id, pkey); }, 0); }
        else if (!state.timer) pushed.delete(pkey);
      }
    }
  };
  // Los cupos son de la línea, no de la pasada: dos pasadas a la vez no atienden más chats de los permitidos.
  await Promise.all(Array.from({ length: Math.max(1, Math.min(lineConcurrency(s) - (inFlight.get(s.id) ?? 0), items.length)) }, worker));
  if (late.length) console.warn(`Athena · «${s.name || s.pancake_page_id}»: respondió ${late.length} chat(s) que Pancake entregó tarde (hasta ${Math.round(Math.max(...late) / 60_000)} min)`);
  // La lista llegó pero ningún chat se pudo abrir: la línea no se está leyendo, aunque no haya dado error.
  if (unreadable >= 3 && !read) {
    await setStatus(s.id, `Pancake entregó la lista de chats, pero no los mensajes (${unreadable} sin poder leerse). Se reintenta sola.`);
    return { conversations, suggestions, status: 'error' };
  }
  // Si algún chat falló, la próxima lectura vuelve a mirar desde el mismo punto (lo ya respondido no se repite).
  await setStatus(s.id, `Última lectura: ${conversations} conversación(es) con novedad, ${suggestions} respuesta(s) ${s.live_enabled ? 'enviada(s) o preparada(s)' : 'preparada(s)'}${failed + unreadable ? `, ${failed + unreadable} por reintentar` : ''}.`, failed ? (s.shadow_cursor ?? s.shadow_since) : until);
  return { conversations, suggestions, status: 'ok' };
}

/** Números a los que se les mandan los avisos: son del equipo, así que sus chats no se atienden como clientes. Se recuerda un minuto. */
const teamPhones = new Map<string, { at: number; phones: Set<string> }>();
/** Al cambiar los números de aviso se olvida lo recordado, para que apliquen de inmediato. */
export function forgetTeamPhones(companyId: string): void {
  teamPhones.delete(companyId);
}
async function isTeamPhone(companyId: string, externalId: string): Promise<boolean> {
  let known = teamPhones.get(companyId);
  if (!known || Date.now() - known.at > 60_000) {
    const cfg = await alertConfig(companyId).catch(() => ({ phones: [] as string[] }));
    known = { at: Date.now(), phones: new Set(cfg.phones.map((p) => { const d = p.replace(/\D/g, ''); return d.length === 10 ? `57${d}` : d; })) };
    teamPhones.set(companyId, known);
  }
  return known.phones.has(pancake.phoneOf(externalId));
}

/** Huella de un chat: sirve para contar cada cliente una vez por anuncio sin guardar su número. */
const chatKey = (externalId: string) => createHash('md5').update(externalId).digest('hex');
const sawAd = (companyId: string, lineId: string | null, link: string, externalId: string, at: Date) =>
  db.query(`INSERT INTO athena_ad_sightings (company_id, line_id, link, chat_key, seen_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (company_id, chat_key, link) DO NOTHING`, [companyId, lineId, link, chatKey(externalId), at]);

/**
 * Modo «solo leer anuncios»: del chat solo se anota desde qué anuncio llegó el cliente. No se guarda la conversación
 * ni se le pide nada a la IA, así que no cuesta. Cuenta también a los clientes antiguos que vuelven por un anuncio.
 */
async function collectAds(s: ShadowRow, ch: pancake.Channel, externalId: string): Promise<null> {
  const messages = await pancake.listMessages(ch, externalId);
  if (!messages) throw new Unreadable();
  for (const m of messages) {
    if (m.sender !== 'cliente' || !m.adLink || !m.at || m.at.getTime() < s.shadow_since.getTime()) continue;
    await sawAd(s.company_id, s.id, m.adLink, externalId, m.at);
    // Con Meta conectado, el anuncio se revisa sin esperar: aquí no se le responde a nadie.
    void metaAds.ensureAd(s.company_id, m.adLink, 0, { text: m.text, lineId: s.id });
  }
  return null;
}

/** Hasta dónde mira atrás la lectura de anuncios de una línea recién conectada. */
const ADS_BACKFILL_MS = 7 * 24 * 60 * 60_000;
const backfilling = new Set<string>();

/**
 * Lee los anuncios de los chats de los últimos 7 días de una línea: así, al conectarla, sus anuncios aparecen de una
 * en el catálogo sin esperar clientes nuevos. Solo anota de qué anuncio llegó cada chat: no guarda conversaciones ni usa IA.
 * Corre aparte; lo que encontró queda en la línea. Devuelve false si esa línea ya se está leyendo o no existe.
 */
export async function backfillAds(companyId: string, lineId: string): Promise<boolean> {
  const s = (await db.query<ShadowRow>(`${LINE_SELECT} AND l.id = $1 AND l.company_id = $2`, [lineId, companyId])).rows[0];
  if (!s || backfilling.has(lineId)) return false;
  backfilling.add(lineId);
  const note = (text: string) => db.query(`UPDATE athena_lines SET ads_backfill_status = $2 WHERE id = $1`, [lineId, text.slice(0, 300)]).catch(() => undefined);
  await note('Leyendo los anuncios de los chats de los últimos 7 días…');
  void (async () => {
    try {
      const ch: pancake.Channel = { pageId: s.pancake_page_id, token: decryptSecret(s.pancake_token) };
      const since = new Date(Date.now() - ADS_BACKFILL_MS);
      const list = await pancake.listUpdatedConversations(ch, since, new Date(), 40);
      if (!list) return void (await note('No se pudieron leer los anuncios anteriores: Pancake no entregó la lista de chats.'));
      let chats = 0, fromAds = 0, next = 0;
      const links = new Set<string>();
      const worker = async () => {
        while (next < list.length) {
          const item = list[next++];
          try {
            if (await isTeamPhone(s.company_id, item.id)) continue;
            let came = false;
            for (const m of (await pancake.listMessages(ch, item.id)) ?? []) {
              if (m.sender !== 'cliente' || !m.adLink || !m.at || m.at.getTime() < since.getTime()) continue;
              await sawAd(s.company_id, s.id, m.adLink, item.id, m.at);
              links.add(m.adLink);
              came = true;
            }
            chats++;
            if (came) fromAds++;
          } catch {
            // un chat que falla no frena la lectura
          }
        }
      };
      // Pocos a la vez: no le quita ritmo a la lectura de los chats que están llegando.
      await Promise.all(Array.from({ length: Math.min(3, Math.max(1, list.length)) }, worker));
      await note(`Anuncios de los últimos 7 días: se revisaron ${chats} chat${chats === 1 ? '' : 's'}; ${fromAds} llegaron por ${links.size} anuncio${links.size === 1 ? '' : 's'}.`);
    } catch (err) {
      await note(`No se pudieron leer los anuncios anteriores (${(err as Error).message.slice(0, 120)}).`);
    } finally {
      backfilling.delete(lineId);
    }
  })();
  return true;
}

/**
 * El anuncio desde el que escribió el cliente: con él Athena sabe por qué producto pregunta aunque solo diga «hola».
 * Vale el más reciente: si vuelve a entrar por otro anuncio, se pasa a ese.
 */
async function noteAd(s: ShadowRow, conv: engine.Conversation, dated: pancake.RemoteMessage[]): Promise<void> {
  const from = [...dated].reverse().find((m) => m.sender === 'cliente' && m.adLink);
  const adLink = from?.adLink;
  if (adLink && conv.external_id) await sawAd(s.company_id, s.id, adLink, conv.external_id, from!.at ?? new Date());
  if (!adLink || adLink === conv.ad_link) return;
  const again = Boolean(conv.ad_link);
  const set = await db.query(`UPDATE athena_conversations SET ad_link = $2 WHERE id = $1 AND ad_link IS DISTINCT FROM $2 RETURNING id`, [conv.id, adLink]);
  conv.ad_link = adLink;
  if (!set.rows.length) return;
  const { name: product, suggested } = await engine.adProductInfo(s.company_id, adLink, conv.line_id);
  await db.query(`INSERT INTO athena_messages (company_id, conversation_id, role, body, sender, meta, created_at) VALUES ($1, $2, 'sistema', $3, '', $4::jsonb, $5)`, [
    s.company_id, conv.id,
    `${again ? 'Volvió a escribir desde otro anuncio' : 'Llegó desde el anuncio'} ${adLink}, ${product ? (suggested ? `que según el texto del anuncio es de «${product}» (sugerido, aún sin asignar: confírmalo en Catálogo y respuestas → Anuncios).` : `que es de «${product}».`) : 'que no está asignado a ningún producto de los que ofrece esta línea. Para que Athena sepa cuál es, asígnalo en Catálogo y respuestas → Anuncios.'}`,
    JSON.stringify({ adLink }), new Date((from!.at ?? new Date()).getTime() - 1),
  ]);
}

/** Trae los mensajes nuevos de una conversación y prepara las respuestas. `null` = la conversación no entra en la sombra. */
const plainTag = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** El último mensaje del cliente que ya se revisó en cada chat con la etiqueta, para no leerlo dos veces. */
const quietSeen = new Map<string, string>();
interface Quiet { /** Hay un mensaje nuevo del cliente que se acaba de revisar. */ fresh: boolean; complaint: boolean; reason: string; meta: Record<string, unknown> }

/**
 * Líneas con la opción «no responder a los chats con la etiqueta…»: si este chat la tiene puesta en Pancake, Athena no responde.
 * Lee lo que escribió el cliente y dice si es un reclamo. Devuelve null si la opción está apagada o el chat no tiene la etiqueta.
 */
async function quietVerdict(s: ShadowRow, ch: pancake.Channel, externalId: string, conv: engine.Conversation | undefined, dated: pancake.RemoteMessage[], knownTags?: string[]): Promise<Quiet | null> {
  const want = plainTag(s.quiet_tag ?? '');
  const last = dated.at(-1);
  if (!want || !last) return null;
  // La lectura periódica ya trae las etiquetas de cada chat; solo se consultan aparte cuando el aviso llegó por otro lado.
  const tags = knownTags ?? (await pancake.conversationTags(ch, externalId, last.at!));
  // Si Pancake no dijo las etiquetas esta vez, vale lo que se vio antes en este chat.
  const tagged = tags ? tags.some((t) => ` ${plainTag(t)} `.includes(` ${want} `)) : Boolean(conv?.quiet_at);
  if (!tagged) {
    if (conv?.quiet_at) await db.query(`UPDATE athena_conversations SET quiet_at = NULL WHERE id = $1`, [conv.id]);
    return null;
  }
  // Tampoco responde una espera que hubiera quedado pendiente.
  if (conv) await db.query(`UPDATE athena_conversations SET quiet_at = coalesce(quiet_at, now()), hold_until = NULL WHERE id = $1`, [conv.id]);
  const idle: Quiet = { fresh: false, complaint: false, reason: '', meta: {} };
  if (last.sender !== 'cliente' || Date.now() - last.at!.getTime() > LIVE_BACKLOG_MS + 30 * 60_000) return idle;
  const key = `${s.company_id}|${externalId}`;
  if (quietSeen.get(key) === last.id) return idle;
  if (conv && (await db.query(`SELECT 1 FROM athena_messages WHERE company_id = $1 AND external_id = $2`, [s.company_id, last.id])).rows.length) return idle;
  if (quietSeen.size > 5000) quietSeen.clear();
  quietSeen.set(key, last.id);
  const turns = dated.slice(-30).map((m) => ({ who: m.sender === 'cliente' ? 'cliente' as const : 'equipo' as const, text: m.text || (m.audio ? '[Audio]' : m.hasAttachment ? '[Foto o archivo]' : '') })).filter((t) => t.text);
  const v = await engine.complaintCheck(s.company_id, turns);
  return { fresh: true, complaint: v.complaint, reason: v.reason, meta: v.meta };
}

/** Lo que queda anotado en un chat con la etiqueta: el reclamo pasa a una persona; lo demás lo ve el equipo en Pancake. */
async function applyQuiet(s: ShadowRow, conv: engine.Conversation, q: Quiet): Promise<void> {
  if (!q.fresh) return;
  if (q.complaint) return engine.quietHandoff(conv, `Reclamo de un cliente que ya compró: ${q.reason}`, q.meta);
  const note = `Este chat tiene la etiqueta «${s.quiet_tag}» en Pancake: Athena no responde. Si el cliente escribe un reclamo, lo deja para una persona.`;
  const had = (await db.query(`SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'sistema' AND body = $2 LIMIT 1`, [conv.id, note])).rows.length;
  if (!had) await engine.addMessage(conv, 'sistema', note, '', q.meta);
}

/** ¿Ese anuncio es de uno de los productos que Athena atiende en esta línea? Sin anuncio no se sabe el producto: no. */
async function pickedAd(s: ShadowRow, adLink: string): Promise<boolean> {
  if (!adLink) return false;
  return (await db.query(`SELECT 1 FROM athena_products p WHERE p.company_id = $1 AND p.active AND p.ad_links ? $2 AND p.id::text = ANY($3::text[]) LIMIT 1`, [s.company_id, adLink, s.only_products])).rows.length > 0;
}

/**
 * Los mensajes con hora, del más viejo al más nuevo. Pancake entrega primero lo más reciente; al ordenar por hora, los mensajes
 * del mismo instante (una ráfaga de fotos) quedarían al revés: se devuelven a su orden.
 */
function inOrder(messages: pancake.RemoteMessage[]): pancake.RemoteMessage[] {
  const dated = messages.filter((m) => m.at);
  for (let i = 0; i < dated.length; ) {
    let j = i + 1;
    while (j < dated.length && dated[j].at!.getTime() === dated[i].at!.getTime()) j++;
    if (j - i > 1) dated.splice(i, j - i, ...dated.slice(i, j).reverse());
    i = j;
  }
  return dated;
}

/** El motivo con el que Athena pasó este chat a una persona en los últimos días, si fue un reclamo o una novedad de un pedido. */
async function recentCase(conversationId: string, days: number): Promise<string> {
  const passed = (await db.query<{ body: string }>(
    `SELECT body FROM athena_messages WHERE conversation_id = $1 AND role = 'sistema' AND body LIKE 'Athena pasó la conversación a una persona:%' AND created_at > now() - make_interval(days => $2) ORDER BY created_at DESC, id DESC LIMIT 1`,
    [conversationId, days],
  )).rows[0];
  const reason = passed?.body.slice(passed.body.indexOf(':') + 1).trim() ?? '';
  return reason && engine.isCaseReason(reason) ? reason : '';
}

/** La conversación de ahora: si hubo un silencio de más de un día, empieza después de él. */
function currentSession(dated: pancake.RemoteMessage[]): pancake.RemoteMessage[] {
  for (let i = dated.length - 1; i > 0; i--) {
    if (dated[i].at!.getTime() - dated[i - 1].at!.getTime() > NEW_SESSION_MS) return dated.slice(i);
  }
  return dated;
}

/** Días hacia atrás en que una venta confirmada cuenta para saber que el cliente ya compró. */
const PRIOR_SALE_DAYS = 60;

/**
 * Anota en la conversación cuándo se le confirmó a este cliente su último pedido: un vendedor se lo cerró en el chat
 * («Confirmación de tu pedido»…) o Athena se lo registró en una conversación anterior. Así Athena no lo trata como cliente nuevo.
 */
async function notePriorSale(conv: engine.Conversation, dated: pancake.RemoteMessage[], from: number): Promise<void> {
  const since = Date.now() - PRIOR_SALE_DAYS * 86_400_000;
  // Del equipo: lo que escribió una persona, o lo que salió antes de la conversación de ahora (la confirmación de Athena de otro día).
  const bySeller = [...dated].reverse().find((m) => m.sender === 'equipo' && m.at && m.at.getTime() >= since && (m.human || m.at.getTime() < from) && engine.SELLER_CLOSED.test(m.text ?? ''))?.at ?? null;
  const own = from
    ? (await db.query<{ at: Date | null }>(`SELECT max(created_at) AS at FROM athena_messages WHERE conversation_id = $1 AND role = 'sistema' AND (body LIKE 'Athena registró la venta%' OR body LIKE 'Athena creó el pedido%') AND created_at < $2 AND created_at >= $3`, [conv.id, new Date(from), new Date(since)])).rows[0]?.at ?? null
    : null;
  const at = [bySeller, own ? new Date(own) : null].filter((d): d is Date => Boolean(d)).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  const had = conv.prior_sale_at ? new Date(conv.prior_sale_at).getTime() : 0;
  if ((at?.getTime() ?? 0) === had) return;
  await db.query(`UPDATE athena_conversations SET prior_sale_at = $2 WHERE id = $1`, [conv.id, at]);
  conv.prior_sale_at = at;
}

async function ingest(s: ShadowRow, ch: pancake.Channel, externalId: string, adopting = false, knownTags?: string[]): Promise<number | null> {
  if (s.collect_only && !adopting) return collectAds(s, ch, externalId);
  if (!adopting && (await isTeamPhone(s.company_id, externalId))) return null;
  const messages = await pancake.listMessages(ch, externalId);
  // Al pasarle un chat a mano o en un barrido se sigue como siempre; en la lectura periódica, se vuelve a intentar.
  if (!messages && !adopting) throw new Unreadable();
  if (!messages?.length) return null;
  const dated = inOrder(messages);
  // Llegó por un anuncio que aún no tiene producto: con Meta conectado, se averigua cuál es antes de decidir y responder.
  const fromAd = [...dated].reverse().find((m) => m.sender === 'cliente' && m.adLink);
  if (fromAd?.adLink) await metaAds.ensureAd(s.company_id, fromAd.adLink, undefined, { text: fromAd.text, lineId: s.id });
  let conv = (await db.query<engine.Conversation>(`SELECT * FROM athena_conversations WHERE company_id = $1 AND external_id = $2`, [s.company_id, externalId])).rows[0];
  const oldest = dated[0]?.at;
  // Lo que cuenta es la conversación de ahora: si hubo un silencio de más de un día, empieza de nuevo después de él.
  const session = currentSession(dated);
  const returning = session.length < dated.length;
  const first = session[0]?.at;
  // Línea que solo atiende ciertos productos: Athena toma el chat si llegó por el anuncio de uno de ellos. Los demás son del vendedor.
  const restricted = !adopting && Boolean(s.only_products?.length);
  const sessionAd = restricted ? ([...session].reverse().find((m) => m.sender === 'cliente' && m.adLink)?.adLink ?? '') : '';
  const picked = !restricted || (await pickedAd(s, sessionAd || (returning ? '' : conv?.ad_link ?? '')));
  // ¿La atiende Athena en vivo? Las que empezaron con el modo en vivo encendido y dentro del horario; y las que estaban
  // esperando desde hace poco sin que nadie del equipo hubiera respondido.
  // Con la opción encendida, que alguien del equipo ya haya respondido no impide que Athena la atienda.
  const untouched = s.live_over_staff || !session.some((m) => m.sender === 'equipo' && m.human);
  // En una línea de despachos, a quien Hermes le está llevando un pedido no lo toma Athena.
  const ofHermes = !conv?.is_live && s.live_enabled ? await hermesOwns(s, externalId) : false;
  const live = !ofHermes && Boolean(first) && s.live_enabled && Boolean(s.live_since) && (first!.getTime() >= s.live_since!.getTime()
    ? inLiveWindow(s.live_from, s.live_to, s.timezone, first!)
    : untouched && first!.getTime() >= s.live_since!.getTime() - LIVE_BACKLOG_MS);
  // Opción «atender todos los chats de la línea»: si el cliente fue el último en escribir, hace poco, Athena toma el chat
  // aunque hubiera empezado antes de encenderla o lo llevara una vendedora. Lee lo hablado en los últimos dos días.
  const lastMessage = dated.at(-1);
  const waiting = Boolean(lastMessage) && lastMessage!.sender === 'cliente' && Date.now() - lastMessage!.at!.getTime() <= LIVE_BACKLOG_MS + 30 * 60_000;
  // Chat con la etiqueta de venta en Pancake: Athena no responde; solo revisa si es un reclamo.
  const quiet = adopting ? null : await quietVerdict(s, ch, externalId, conv, dated, knownTags);
  if (!quiet && picked && !adopting && !ofHermes && s.live_enabled && s.live_over_staff && waiting && (!conv || conv.is_shadow) && inLiveWindow(s.live_from, s.live_to, s.timezone, lastMessage!.at!)) {
    conv = await makeLive(s.company_id, externalId, conv, s.id);
    await noteAd(s, conv, dated);
    await engine.addMessage(conv, 'sistema', 'El cliente estaba esperando respuesta: Athena toma este chat (está encendido que atienda todos los chats de la línea).');
    skipped.delete(`${s.company_id}|${externalId}`);
    const from = new Date(conv.live_from!).getTime();
    return ingestLive(s, conv, dated.filter((m) => m.at!.getTime() >= from), true);
  }
  if (!quiet && picked && conv?.is_shadow && live && untouched) {
    // Estaba en sombra esperando respuesta: pasa a en vivo. Lo que Athena «habría dicho» nunca se envió, así que se quita.
    const today = await countToday(s, true);
    if (today < s.shadow_daily_limit) {
      await db.query(`DELETE FROM athena_messages WHERE conversation_id = $1 AND ((role = 'athena' AND meta->>'shadow' = 'true') OR (role = 'sistema' AND body LIKE 'En sombra%'))`, [conv.id]);
      conv = (await db.query<engine.Conversation>(`UPDATE athena_conversations SET is_shadow = false, is_live = true, status = 'bot', draft = '{}'::jsonb, order_code = '', live_from = $2 WHERE id = $1 RETURNING *`, [conv.id, new Date(first!.getTime() - 1000)])).rows[0];
      await engine.addMessage(conv, 'sistema', 'Estaba esperando respuesta: Athena la toma en vivo.');
    }
  }
  if (!conv && quiet) {
    // No se guarda nada de un chat con la etiqueta, salvo que traiga un reclamo: entonces queda para una persona.
    if (!quiet.complaint) return null;
    conv = await makeLive(s.company_id, externalId, undefined, s.id);
    await db.query(`UPDATE athena_conversations SET quiet_at = now() WHERE id = $1`, [conv.id]);
  }
  // Un chat de otro producto (o sin anuncio) no se guarda ni gasta IA: lo atiende el vendedor en Pancake.
  if (!conv && !picked) return null;
  if (!conv) {
    // En sombra, solo conversaciones que empezaron con la sombra ya activa: en una a medias, Athena no tendría el contexto.
    if (!first || !oldest || (!live && oldest.getTime() < s.shadow_since.getTime())) {
      skipped.add(`${s.company_id}|${externalId}`);
      return null;
    }
    const today = await countToday(s, live);
    if (today >= s.shadow_daily_limit) return null; // se reintenta mañana si sigue con actividad
    conv = (await db.query<engine.Conversation>(
      `INSERT INTO athena_conversations (company_id, phone, customer_name, is_shadow, is_live, external_id, status, live_from, line_id) VALUES ($1, $2, '', $4, $5, $3, 'bot', $6, $7)
       ON CONFLICT (company_id, external_id) WHERE external_id IS NOT NULL DO UPDATE SET external_id = EXCLUDED.external_id RETURNING *`,
      [s.company_id, pancake.phoneOf(externalId), externalId, !live, live, live ? new Date(first.getTime() - 1000) : null, s.id],
    )).rows[0];
  }

  await noteAd(s, conv, dated);

  if (conv.is_live) {
    // Un cliente que Athena ya había atendido vuelve después de más de un día: se le atiende como conversación nueva,
    // aunque la anterior hubiera quedado con una persona. Si trae un reclamo, Athena lo vuelve a pasar.
    // Solo si Athena no ha atendido todavía esta conversación de ahora: si ya le respondió (por ejemplo, la retomó porque
    // estaba esperando y le registró la venta), no es un regreso y no se borra lo hecho. Así no se registra la venta dos veces.
    const attended = first ? (await db.query(`SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'athena' AND created_at >= $2 LIMIT 1`, [conv.id, first])).rows.length > 0 : false;
    // Si Athena pasó este chat por un reclamo o una novedad de un pedido en esta semana, lo que el cliente escriba ahora es de
    // ese mismo caso, aunque el equipo lo haya cerrado en Pancake: no lo atiende como cliente nuevo. Lo saluda una sola vez,
    // le dice que ya lo pasó a una persona y el chat queda con el equipo; si sigue escribiendo, no le repite nada.
    const openCase = returning && live && first && !quiet ? await recentCase(conv.id, 7) : '';
    let greetCase = false;
    if (openCase) {
      const moved = await db.query(`UPDATE athena_conversations SET status = 'humano', attention = true, handoff_reason = $2 WHERE id = $1 AND status <> 'humano'
        AND (status <> 'cerrada' OR closed_at IS NULL OR closed_at < $3) RETURNING id`, [conv.id, openCase.slice(0, 300), first]);
      // El saludo sale una sola vez por caso: si ya se lo dijo después de pasarlo (aunque el chat haya vuelto a Athena
      // o lo hayan cerrado y reabierto), no se repite.
      const greeted = (await db.query(`SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'athena' AND meta ? 'caseGreeting' AND created_at > now() - interval '7 days' LIMIT 1`, [conv.id])).rows.length > 0;
      if (moved.rows.length) { conv.status = 'humano'; greetCase = !greeted; }
    }
    if (!openCase && !quiet && picked && !adopting && returning && live && untouched && first && !attended && (!conv.live_from || first.getTime() - 1000 > new Date(conv.live_from).getTime())) {
      conv = (await db.query<engine.Conversation>(
        `UPDATE athena_conversations SET status = 'bot', attention = false, handoff_reason = '', taken_by = '', draft = '{}'::jsonb, order_code = '', order_id = NULL, live_from = $2 WHERE id = $1 RETURNING *`,
        [conv.id, new Date(first.getTime() - 1000)],
      )).rows[0];
      await engine.addMessage(conv, 'sistema', 'El cliente volvió a escribir después de más de un día: Athena lo atiende como conversación nueva.');
    }
    // Un chat que Athena ya llevaba y ahora llega por otro producto (o vuelve otro día sin anuncio): se lo deja al equipo.
    const dropped = !picked && (Boolean(sessionAd) || (returning && Boolean(first) && (!conv.live_from || first!.getTime() - 1000 > new Date(conv.live_from).getTime())));
    if (dropped && waiting && conv.status === 'bot') {
      await db.query(`UPDATE athena_conversations SET status = 'humano', attention = true, handoff_reason = $2, hold_until = NULL WHERE id = $1 AND status = 'bot'`, [conv.id, 'Llegó por un producto que Athena no atiende en esta línea']);
      conv.status = 'humano';
      await engine.addMessage(conv, 'sistema', 'El cliente llegó por un producto que Athena no atiende en esta línea: Athena no responde y el chat queda para el equipo.');
    }
    const from = conv.live_from ? new Date(conv.live_from).getTime() : 0;
    await notePriorSale(conv, dated, from);
    const made = await ingestLive(s, conv, dated.filter((m) => m.at!.getTime() >= from), adopting, Boolean(quiet) || dropped);
    if (quiet) await applyQuiet(s, conv, quiet);
    if (greetCase) {
      await engine.addMessage(conv, 'sistema', `El cliente volvió a escribir sobre el mismo caso (${openCase.slice(0, 160)}): Athena lo saluda, le dice que ya lo pasó a una persona y no le responde más.`);
      await engine.caseGreeting(conv);
    }
    return made;
  }

  // Lo nuevo se guarda con su hora real, para que la conversación se lea en el orden en que pasó.
  const turns: Date[] = [];
  let lastWasCustomer = false;
  let clock = 0;
  for (const m of dated) {
    if (m.at!.getTime() < s.shadow_since.getTime()) continue;
    // Hora siempre creciente dentro de la conversación: dos mensajes no pueden quedar empatados.
    const at = new Date(Math.max(m.at!.getTime(), clock + 2));
    clock = at.getTime();
    const body = m.text || (m.sender === 'cliente' && m.photos?.length ? '[Foto]' : m.audio ? '[Audio]' : m.hasAttachment ? '[Foto o archivo]' : '');
    if (!body) continue;
    const role = m.sender === 'cliente' ? 'cliente' : 'persona';
    const fresh = await db.query(
      `INSERT INTO athena_messages (company_id, conversation_id, role, body, sender, meta, external_id, created_at) VALUES ($1, $2, $3, $4, $5, $8::jsonb, $6, $7)
       ON CONFLICT (company_id, external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id`,
      [s.company_id, conv.id, role, body.slice(0, 4000), role === 'persona' ? (m.staffName ?? 'Equipo') : '', m.id, at, JSON.stringify(role === 'cliente' && m.photos?.length ? { photos: m.photos } : {})],
    );
    // Un turno del cliente termina en su último mensaje seguido: ahí es donde Athena respondería.
    if (role === 'cliente' && fresh.rows.length) {
      if (lastWasCustomer && turns.length) turns[turns.length - 1] = at;
      else turns.push(at);
    }
    lastWasCustomer = role === 'cliente';
  }
  if (quiet) {
    // En sombra tampoco se prepara respuesta: queda la nota y, si es un reclamo, el aviso para una persona.
    if (turns.length) await db.query(`UPDATE athena_conversations SET last_message_at = now() WHERE id = $1`, [conv.id]);
    if (quiet.fresh && quiet.complaint) await db.query(`UPDATE athena_conversations SET attention = true, handoff_reason = $2 WHERE id = $1`, [conv.id, `Reclamo de un cliente que ya compró: ${quiet.reason}`]);
    if (quiet.fresh && quiet.complaint) await engine.addMessage(conv, 'sistema', `En sombra: Athena no habría respondido (el chat tiene la etiqueta «${s.quiet_tag}») y lo habría dejado para una persona. Motivo: ${quiet.reason}`, '', quiet.meta);
    else await applyQuiet(s, conv, quiet);
    return 0;
  }
  if (!turns.length) return 0;
  await db.query(`UPDATE athena_conversations SET last_message_at = now() WHERE id = $1`, [conv.id]);
  let made = 0;
  const todo = turns.slice(-MAX_TURNS_PER_RUN);
  // Si el cliente está escogiendo, su último turno se deja en espera: se responde una vez, cuando termine de mandar.
  if (await holdFor(conv.id, todo[todo.length - 1])) todo.pop();
  for (const at of todo) {
    if (await engine.shadowReply(s.company_id, conv.id, at)) made++;
  }
  return made;
}

/**
 * Conversación en vivo: guarda lo nuevo, se aparta si una persona del equipo respondió desde Pancake y, si el cliente
 * fue el último en escribir, responde y envía.
 */
async function ingestLive(s: ShadowRow, conv: engine.Conversation, dated: pancake.RemoteMessage[], adopting = false, quiet = false): Promise<number> {
  // Lo que Athena ya envió vuelve en la lectura como mensaje de la página: no es una persona ni un mensaje nuevo.
  const own = new Set((await db.query<{ body: string }>(`SELECT body FROM athena_messages WHERE conversation_id = $1 AND (role = 'athena' OR (role = 'persona' AND external_id IS NULL))`, [conv.id])).rows.map((r) => r.body.trim()));
  // Pancake devuelve los textos en un solo renglón: así también se reconoce una respuesta de varios párrafos.
  const ownFlat = new Set([...own].map((t) => pancake.flatText(t)));
  // Si antes se apartó porque alguien respondió desde Pancake y ahora la opción está encendida, la retoma.
  if (s.live_enabled && s.live_over_staff && conv.status === 'humano') {
    const last = (await db.query<{ body: string }>(`SELECT body FROM athena_messages WHERE conversation_id = $1 AND role = 'sistema' ORDER BY created_at DESC, id DESC LIMIT 1`, [conv.id])).rows[0];
    if (last?.body.includes('respondió desde Pancake')) {
      await db.query(`UPDATE athena_conversations SET status = 'bot', attention = false, taken_by = '', taken_by_user = NULL WHERE id = $1 AND status = 'humano'`, [conv.id]);
      conv.status = 'bot';
      await engine.addMessage(conv, 'sistema', 'Athena retoma esta conversación: está encendido que atienda también los chats que ya respondió el equipo.');
    }
  }
  // Respuestas que quedaron como no enviadas y de las que no salió después una igual: si Pancake las muestra en el chat, sí llegaron.
  const unsent = (await db.query<{ id: string; body: string; at: Date }>(
    `SELECT m.id, m.body, m.created_at AS at FROM athena_messages m WHERE m.conversation_id = $1 AND m.role = 'athena' AND m.meta->>'sent' = 'false' AND m.created_at > now() - interval '2 days'
        AND NOT EXISTS (SELECT 1 FROM athena_messages y WHERE y.conversation_id = $1 AND y.role = 'athena' AND y.body = m.body AND y.created_at > m.created_at)`,
    [conv.id],
  )).rows;
  let clock = 0;
  let lastRole = '';
  let lastCustomerAt: Date | null = null;
  let freshCustomer = false;
  /** Después de lo último que escribió el cliente llegó un texto de Athena (no solo fotos u otra automatización). */
  let athenaAfter = false;
  for (const m of dated) {
    const at = new Date(Math.max(m.at!.getTime(), clock + 2));
    clock = at.getTime();
    if (m.sender === 'equipo' && !m.human) {
      // Envío por la API o automatización: si es lo que escribió Athena (texto o fotos), ya está guardado.
      const mine = Boolean(m.text) && ownFlat.has(pancake.flatText(m.text));
      const arrived = mine ? unsent.find((u) => pancake.flatText(u.body) === pancake.flatText(m.text) && m.at!.getTime() > new Date(u.at).getTime() - 120_000) : undefined;
      if (arrived) await db.query(`UPDATE athena_messages SET meta = (meta - 'sendError' - 'retake') || '{"sent":true}'::jsonb WHERE id = $1`, [arrived.id]);
      if (!m.text || mine) { lastRole = 'athena'; athenaAfter ||= mine && lastCustomerAt !== null; continue; }
    }
    const body = m.text || (m.sender === 'cliente' && m.photos?.length ? '[Foto]' : m.audio ? '[Audio]' : m.hasAttachment ? '[Foto o archivo]' : '');
    if (!body) continue;
    const role = m.sender === 'cliente' ? 'cliente' : 'persona';
    if (role === 'persona' && own.has(body.trim())) { lastRole = 'athena'; continue; } // lo escribió alguien desde OLYMPO: ya está guardado
    const fresh = await db.query(
      `INSERT INTO athena_messages (company_id, conversation_id, role, body, sender, meta, external_id, created_at) VALUES ($1, $2, $3, $4, $5, $8::jsonb, $6, $7)
       ON CONFLICT (company_id, external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id`,
      [s.company_id, conv.id, role, body.slice(0, 4000), role === 'persona' ? (m.staffName ?? 'Equipo') : '', m.id, at, JSON.stringify(role === 'cliente' && m.photos?.length ? { photos: m.photos } : {})],
    );
    lastRole = role;
    if (role === 'cliente') {
      lastCustomerAt = at;
      athenaAfter = false;
      if (fresh.rows.length) freshCustomer = true;
    } else if (fresh.rows.length && m.human && conv.status === 'bot' && !s.live_over_staff && !adopting) {
      // Una persona respondió desde Pancake: Athena se aparta en esta conversación.
      await db.query(`UPDATE athena_conversations SET status = 'humano', taken_by = $2 WHERE id = $1 AND status = 'bot'`, [conv.id, m.staffName ?? 'Equipo']);
      conv.status = 'humano';
      await engine.addMessage(conv, 'sistema', `${m.staffName ?? 'Alguien del equipo'} respondió desde Pancake: Athena deja de responder en esta conversación.`);
    }
  }
  if (freshCustomer) {
    // El cliente volvió a escribir: las retomas empiezan de cero.
    await db.query(`UPDATE athena_conversations SET last_message_at = now(), followups_sent = 0, followup_at = NULL WHERE id = $1`, [conv.id]);
    // Si la lleva una persona, solo se avisa que el cliente escribió.
    if (conv.status !== 'bot') await db.query(`UPDATE athena_conversations SET attention = true WHERE id = $1 AND status = 'humano'`, [conv.id]);
  }
  // Athena fue la última en escribir, pero respondía a un mensaje anterior: el cliente escribió mientras ella preparaba o enviaba
  // esa respuesta. Ese mensaje tiene su propio turno; si no, la pregunta queda perdida.
  if (lastRole === 'athena' && athenaAfter && conv.status === 'bot') {
    const missed = await engine.unansweredAt(conv.id);
    if (missed) { lastRole = 'cliente'; lastCustomerAt = missed; }
  }
  // Solo se responde si el cliente fue el último en escribir, hace poco, y el modo en vivo sigue encendido.
  if (quiet || !s.live_enabled || conv.status !== 'bot' || lastRole !== 'cliente' || !lastCustomerAt) return 0;
  // Un chat que se le pasó a Athena (a mano o en el barrido por turnos) se responde aunque el cliente lleve horas esperando.
  // Igual si Athena ya le había respondido y WhatsApp no dejó salir el mensaje: al devolverle el chat, se le contesta.
  const waited = Date.now() - lastCustomerAt.getTime();
  if (waited > SWEEP_LOOKBACK_MS || (waited > LIVE_BACKLOG_MS + 30 * 60_000 && !adopting && !(await engine.unsentReply(conv.id)))) return 0;
  // Si el cliente está escogiendo, se espera a que termine de mandar antes de responder.
  if (!adopting && (await holdFor(conv.id, lastCustomerAt))) return 0;
  // Hermes le está llevando un pedido a este cliente por esta línea (le escribió en estos días o tiene un pedido en curso):
  // lo que el cliente responda ahora es para Hermes, aunque Athena ya lo viniera atendiendo. Athena no contesta.
  if (conv.external_id && (await hermesOwns(s, conv.external_id))) {
    const HERMES_NOTE = 'Hermes le está llevando un pedido a este cliente por esta línea: Athena no le responde.';
    const noted = (await db.query(`SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'sistema' AND body = $2 AND created_at > now() - interval '1 day' LIMIT 1`, [conv.id, HERMES_NOTE])).rows.length > 0;
    if (!noted) await engine.addMessage(conv, 'sistema', HERMES_NOTE);
    return 0;
  }
  return (await engine.liveReply(s.company_id, conv.id, lastCustomerAt)) ? 1 : 0;
}

/** Cuánto de lo ya hablado lee Athena cuando recibe un chat que venía de antes. */
const TAKEN_CONTEXT_MS = 48 * 60 * 60_000;

/** Deja una conversación en manos de Athena en vivo: si estaba en sombra o no existía, pasa a en vivo con lo hablado en los últimos dos días. */
async function makeLive(companyId: string, externalId: string, conv: engine.Conversation | undefined, lineId: string): Promise<engine.Conversation> {
  const since = new Date(Date.now() - TAKEN_CONTEXT_MS);
  if (conv) {
    await db.query(`DELETE FROM athena_messages WHERE conversation_id = $1 AND ((role = 'athena' AND meta->>'shadow' = 'true') OR (role = 'sistema' AND body LIKE 'En sombra%'))`, [conv.id]);
    return (await db.query<engine.Conversation>(
      `UPDATE athena_conversations SET is_live = true, status = 'bot', attention = false, handoff_reason = '', taken_by = '', taken_by_user = NULL, live_from = $2, line_id = coalesce(line_id, $3),
              draft = CASE WHEN is_shadow THEN '{}'::jsonb ELSE draft END, order_code = CASE WHEN is_shadow THEN '' ELSE order_code END, is_shadow = false WHERE id = $1 RETURNING *`,
      [conv.id, since, lineId],
    )).rows[0];
  }
  return (await db.query<engine.Conversation>(
    `INSERT INTO athena_conversations (company_id, phone, customer_name, is_shadow, is_live, external_id, status, live_from, line_id) VALUES ($1, $2, '', false, true, $3, 'bot', $4, $5)
     ON CONFLICT (company_id, external_id) WHERE external_id IS NOT NULL DO UPDATE SET is_live = true, is_shadow = false, status = 'bot', live_from = EXCLUDED.live_from RETURNING *`,
    [companyId, pancake.phoneOf(externalId), externalId, since, lineId],
  )).rows[0];
}

/**
 * Pasarle a Athena un chat a mano, por el número del cliente (o el identificador de la conversación en Pancake):
 * lo toma en vivo aunque lo viniera atendiendo una vendedora, lee lo hablado en los dos últimos días para seguir el hilo
 * y, si el cliente quedó esperando, le responde.
 */
export async function adopt(companyId: string, chat: string, by: string, lineId?: string): Promise<{ ok: boolean; error?: string; conversationId?: string; replied?: boolean }> {
  const all = await linesOf(companyId);
  if (!all.length) return { ok: false, error: 'No hay ninguna línea de Pancake conectada.' };
  const lines = all.filter((l) => l.live_enabled && !l.collect_only && (!lineId || l.id === lineId));
  if (!lines.length) return { ok: false, error: 'Athena en vivo está apagada en esa línea. Enciéndela en Ajustes de Athena.' };
  if (!aiReady()) return { ok: false, error: 'La IA no está conectada.' };
  const raw = chat.trim();
  const digits = raw.replace(/\D/g, '');
  // Con el identificador de Pancake se sabe la línea; con el celular se busca el chat en cada línea en vivo.
  const byId = lines.find((l) => raw.startsWith(`${l.pancake_page_id}_`));
  if (!byId && digits.length < 10) return { ok: false, error: 'Escribe el celular del cliente (10 dígitos).' };
  let s: ShadowRow | undefined;
  let externalId = '';
  let ch: pancake.Channel | undefined;
  for (const l of byId ? [byId] : lines) {
    const id = byId ? raw : `${l.pancake_page_id}_${digits.length === 10 ? `57${digits}` : digits}`;
    const channel: pancake.Channel = { pageId: l.pancake_page_id, token: decryptSecret(l.pancake_token) };
    if ((await pancake.listMessages(channel, id))?.length) { s = l; externalId = id; ch = channel; break; }
  }
  if (!s || !ch) return { ok: false, error: 'No encontré un chat con ese número en las líneas conectadas. Revisa el número.' };
  const found = (await db.query<engine.Conversation>(`SELECT * FROM athena_conversations WHERE company_id = $1 AND external_id = $2`, [companyId, externalId])).rows[0];
  const conv = await makeLive(companyId, externalId, found, s.id);
  await engine.addMessage(conv, 'sistema', `${by} le pasó este chat a Athena.`);
  skipped.delete(`${companyId}|${externalId}`);
  const replied = (await ingest(s, ch, externalId, true)) ?? 0;
  return { ok: true, conversationId: conv.id, replied: replied > 0 };
}

// ───────── Barrido por turnos ─────────
// A las horas que se pongan en la línea (inicio, mitad y cierre de cada turno), Athena revisa los chats de las últimas horas
// en los que el cliente fue el último en escribir y nadie le contestó, y los retoma. Respeta lo mismo que el resto:
// la etiqueta de venta, los clientes de Hermes, los productos de la línea, los chats que Athena dejó para una persona y el tope del día.

/** La hora de barrido más reciente que ya pasó (de hoy o de ayer, en la hora local de la empresa). null = la línea no tiene barridos. */
export function lastSweepSlot(times: string[], timezone: string, now = new Date()): Date | null {
  const tz = timezone || 'America/Bogota';
  const days = [localParts(tz, now), localParts(tz, new Date(now.getTime() - 24 * 60 * 60_000))];
  let best: Date | null = null;
  for (const t of times) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
    if (!m) continue;
    for (const d of days) {
      const at = localToUtc(tz, d.year, d.month, d.day, Number(m[1]), Number(m[2]));
      if (at.getTime() <= now.getTime() && (!best || at.getTime() > best.getTime())) best = at;
    }
  }
  return best;
}

type SweepOutcome = 'tomado' | 'persona' | 'limite' | 'nada';
/** ¿El mensaje es solo un «ok», «gracias», «listo» o un emoji de visto bueno? */
const ACK_WORDS = new Set(['a', 'ah', 'ahh', 'ok', 'okey', 'okay', 'oki', 'okis', 'vale', 'listo', 'bueno', 'dale', 'perfecto', 'gracias', 'muchas', 'mil', 'bien', 'de', 'acuerdo', 'entendido', 'si', 'super', 'genial', 'igualmente', 'bendiciones', 'amen', 'con', 'gusto']);
export function onlyAck(text: string): boolean {
  if (engine.asks(text)) return false;
  const words = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zñ\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return /\p{Extended_Pictographic}/u.test(text);
  return words.length <= 6 && words.every((w) => ACK_WORDS.has(w));
}
const hhmmOf = (tz: string, at: Date) => { const p = localParts(tz || 'America/Bogota', at); return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`; };
const waitedText = (ms: number) => (ms >= 90 * 60_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.max(1, Math.round(ms / 60_000))} min`);

/** Un chat del barrido: si el cliente quedó esperando y Athena puede atenderlo, lo toma y le responde. */
async function sweepChat(s: ShadowRow, ch: pancake.Channel, externalId: string, label: string, tags: string[] | undefined): Promise<SweepOutcome> {
  if (await isTeamPhone(s.company_id, externalId)) return 'nada';
  const dated = inOrder((await pancake.listMessages(ch, externalId)) ?? []);
  const last = dated.at(-1);
  if (!last || last.sender !== 'cliente') return 'nada';
  const waited = Date.now() - last.at!.getTime();
  if (waited < sweepMinWaitMs() || waited > SWEEP_LOOKBACK_MS) return 'nada';
  // Chat con la etiqueta de venta: ese cliente ya compró y lo atiende el equipo.
  const want = plainTag(s.quiet_tag ?? '');
  if (want) {
    const known = tags ?? (await pancake.conversationTags(ch, externalId, last.at!)) ?? [];
    if (known.some((t) => ` ${plainTag(t)} `.includes(` ${want} `))) return 'nada';
  }
  // Un vendedor ya le cerró la venta en estos días («Confirmación de tu pedido»…): el «ok, gracias» del cliente no es un chat sin atender.
  if (dated.some((m) => m.sender === 'equipo' && m.human && m.at && Date.now() - m.at.getTime() < SELLER_CLOSED_DAYS * 86_400_000 && engine.SELLER_CLOSED.test(m.text ?? ''))) return 'nada';
  // Una persona del equipo le escribió y el cliente solo respondió «ok, gracias»: no está esperando nada. El barrido no se mete.
  const lastTeam = [...dated].reverse().find((m) => m.sender === 'equipo');
  if (lastTeam?.human && onlyAck(last.text ?? '')) return 'nada';
  const conv = (await db.query<engine.Conversation & { reply_lock: Date | null; handoff_reason: string; taken_by: string }>(`SELECT * FROM athena_conversations WHERE company_id = $1 AND external_id = $2`, [s.company_id, externalId])).rows[0];
  if (conv?.quiet_at) return 'nada';
  // Una persona lo cerró después del último mensaje del cliente: ya quedó atendido, el barrido no lo retoma ni lo reabre.
  if (conv?.status === 'cerrada' && (!conv.closed_at || new Date(conv.closed_at).getTime() >= last.at!.getTime())) return 'nada';
  // Athena ya lo está respondiendo ahora mismo.
  if (conv?.reply_lock && new Date(conv.reply_lock).getTime() > Date.now()) return 'nada';
  // Athena lo dejó para una persona por un motivo (pidió un asesor, un reclamo, un fallo): no lo retoma sola.
  // Salvo que lo único que pasó es que WhatsApp no dejó salir su respuesta (la suscripción de Pancake vencida, una caída): el cliente
  // sigue esperando y nadie lo tomó, así que se le vuelve a responder. Hasta tres intentos por mensaje.
  if (conv?.status === 'humano' && conv.handoff_reason) {
    const unsent = conv.handoff_reason.startsWith(engine.SEND_FAILED) && !conv.taken_by ? await engine.unsentReply(conv.id) : null;
    if (!unsent?.retake || unsent.tries >= 3) return 'persona';
  }
  // Athena ya pasó este chat por una queja o una novedad de un pedido en estos días: aunque después lo hayan cerrado o
  // devuelto, lo que el cliente escriba ahora es de ese mismo caso. No lo retoma ni le repite que ya le confirman.
  if (conv && !conv.is_shadow && conv.status !== 'bot') {
    const reason = await recentCase(conv.id, 3);
    if (reason) {
      await db.query(`UPDATE athena_conversations SET status = 'humano', attention = true, handoff_reason = $2 WHERE id = $1 AND status <> 'humano'`, [conv.id, reason.slice(0, 300)]);
      return 'persona';
    }
  }
  if (await hermesOwns(s, externalId)) return 'nada';
  if (s.only_products?.length) {
    // Línea que solo atiende ciertos productos: el chat tiene que haber llegado por el anuncio de uno de ellos.
    const session = currentSession(dated);
    const ad = [...session].reverse().find((m) => m.sender === 'cliente' && m.adLink)?.adLink ?? (session.length === dated.length ? (conv?.ad_link ?? '') : '');
    if (ad) await metaAds.ensureAd(s.company_id, ad);
    if (!(await pickedAd(s, ad))) return 'nada';
  }
  if (!conv?.is_live) {
    const today = await countToday(s, true);
    if (today >= s.shadow_daily_limit) return 'limite';
  }
  const taken = conv?.is_live && conv.status === 'bot' ? conv : await makeLive(s.company_id, externalId, conv, s.id);
  await engine.addMessage(taken, 'sistema', `${label}: el cliente llevaba ${waitedText(waited)} esperando respuesta. Athena retoma el chat.`);
  skipped.delete(`${s.company_id}|${externalId}`);
  await ingest(s, ch, externalId, true);
  return 'tomado';
}

/** Barre una línea: revisa los chats con actividad en las últimas horas y retoma los que quedaron esperando. */
async function sweepLine(s: ShadowRow, label: string): Promise<{ taken: number; forPerson: number; limit: boolean; status: string }> {
  const done = (status: string, taken = 0, forPerson = 0, limit = false) => ({ taken, forPerson, limit, status });
  if (!aiReady()) return done(`${label}: la IA no está conectada.`);
  if ((await spendOf(s.company_id)).overBudget) return done(`${label}: no se hizo, ya se alcanzó el límite de gasto de la IA de hoy.`);
  const ch: pancake.Channel = { pageId: s.pancake_page_id, token: decryptSecret(s.pancake_token) };
  const found = await pancake.listUpdatedConversations(ch, new Date(Date.now() - SWEEP_LOOKBACK_MS), new Date(), 20);
  if (!found) return done(`${label}: Pancake no entregó la lista de chats.`);
  // Primero el que lleva más tiempo esperando: así, si se llega al tope del día, no se queda por fuera el más viejo.
  const list = [...found].sort((a, b) => (a.updatedAt?.getTime() ?? 0) - (b.updatedAt?.getTime() ?? 0));
  let taken = 0, forPerson = 0, limit = false, next = 0;
  const worker = async () => {
    while (next < list.length && !limit) {
      const item = list[next++];
      const key = `${s.id}|${item.id}`;
      // Si justo lo está leyendo otra pasada o un aviso, espera a que termine: si no, ese chat quedaría para el próximo barrido.
      for (let i = 0; i < 60 && pushed.has(key); i++) await new Promise((r) => setTimeout(r, 250));
      if (pushed.has(key)) continue;
      pushed.set(key, { timer: null, busy: true, again: false });
      try {
        const r = await sweepChat(s, ch, item.id, label, item.tags);
        if (r === 'tomado') taken++;
        else if (r === 'persona') forPerson++;
        else if (r === 'limite') limit = true;
      } catch {
        // un chat que falla no frena el barrido
      } finally {
        const state = pushed.get(key);
        if (state?.again) { state.again = false; state.busy = false; void runPush(s.id, item.id, key); }
        else pushed.delete(key);
      }
    }
  };
  // Pocos a la vez: el barrido no debe quitarles cupo a los clientes que están escribiendo en este momento.
  await Promise.all(Array.from({ length: Math.min(3, Math.max(1, list.length)) }, worker));
  const parts = [taken ? `retomó ${taken} chat${taken === 1 ? '' : 's'} que esperaban respuesta` : 'no había chats esperando respuesta'];
  if (forPerson) parts.push(`${forPerson} esperan a una persona (Athena los había pasado al equipo)`);
  if (limit) parts.push('se alcanzó el tope de chats nuevos del día');
  return done(`${label}: ${parts.join('; ')}.`, taken, forPerson, limit);
}

async function runSweep(s: ShadowRow, label: string) {
  const r = await sweepLine(s, label).catch((err: Error) => ({ taken: 0, forPerson: 0, limit: false, status: `${label}: falló (${err.message.slice(0, 120)}).` }));
  await db.query(`UPDATE athena_lines SET sweep_status = $2 WHERE id = $1`, [s.id, r.status.slice(0, 300)]).catch(() => undefined);
  return r;
}

/** Barre ya una línea, sin esperar a la hora: el botón «Barrer ahora». */
export async function sweepNow(companyId: string, lineId: string): Promise<{ ok: boolean; error?: string; taken?: number; status?: string }> {
  const s = (await linesOf(companyId)).find((l) => l.id === lineId);
  if (!s) return { ok: false, error: 'Línea no encontrada.' };
  if (!s.live_enabled || s.collect_only) return { ok: false, error: 'Athena en vivo está apagada en esa línea: enciéndela para que pueda retomar chats.' };
  const r = await runSweep(s, `Barrido manual de las ${hhmmOf(s.timezone, new Date())}`);
  return { ok: true, taken: r.taken, status: r.status };
}

/**
 * ¿Le toca un barrido a la línea? A las horas de barrido, al empezar su horario y cuando se prende Athena en ella
 * (lo que haya pasado más recién y todavía no se haya barrido). Fuera del horario en que Athena toma chats, no.
 */
export function sweepDue(
  s: { sweep_times?: string[]; live_from?: string | null; live_to?: string | null; live_since?: Date | null; sweep_done_at?: Date | null; timezone: string },
  now = new Date(),
): { at: Date; label: string } | null {
  const from = s.live_from ?? '', to = s.live_to ?? '';
  const opens = from && to && from !== to ? [from] : [];
  const scheduled = lastSweepSlot([...(s.sweep_times ?? []), ...opens], s.timezone, now);
  const done = s.sweep_done_at ? new Date(s.sweep_done_at).getTime() : 0;
  const turnedOn = s.live_since && new Date(s.live_since).getTime() > done && new Date(s.live_since).getTime() <= now.getTime() ? new Date(s.live_since) : null;
  const at = [scheduled, turnedOn].filter((d): d is Date => Boolean(d)).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  if (!at || done >= at.getTime()) return null;
  if (!inLiveWindow(from, to, s.timezone, now)) return null;
  const hhmm = hhmmOf(s.timezone, at);
  const label = at === turnedOn ? 'Barrido al prender Athena' : opens.some((o) => o.padStart(5, '0') === hhmm) && !(s.sweep_times ?? []).some((t) => t.padStart(5, '0') === hhmm) ? `Barrido al empezar el horario (${hhmm})` : `Barrido de las ${hhmm}`;
  return { at, label };
}

/** Tarea de cada minuto: las líneas a las que les llegó la hora de un barrido lo hacen, una sola vez aunque haya varios servidores. */
export async function shiftSweep(): Promise<void> {
  if (!aiReady()) return;
  // Además de las horas de barrido, cada línea barre al empezar su horario y cuando se prende Athena en ella:
  // primero los clientes que quedaron esperando, después lo nuevo.
  const { rows } = await db.query<ShadowRow>(
    `${LINE_SELECT} AND l.live_enabled AND l.shadow_enabled AND (cardinality(l.sweep_times) > 0 OR (l.live_from <> '' AND l.live_from <> l.live_to) OR l.live_since > coalesce(l.sweep_done_at, 'epoch'))`,
  );
  for (const s of rows) {
    const due = sweepDue(s);
    if (!due) continue;
    const slot = due.at;
    const claim = await db.query(`UPDATE athena_lines SET sweep_done_at = now() WHERE id = $1 AND (sweep_done_at IS NULL OR sweep_done_at < $2) RETURNING id`, [s.id, slot]);
    // Si el servidor estuvo apagado a esa hora, ese barrido se da por perdido: el siguiente lo cubre.
    if (!claim.rows.length || Date.now() - slot.getTime() > 60 * 60_000) continue;
    void runSweep(s, due.label);
  }
}

/** Tarea frecuente: las empresas con Athena en vivo se leen más seguido, para que el cliente no espere. */
/** Cuántas veces se ha reintentado cada mensaje que quedó sin respuesta, y cuándo fue la última revisión. */
const retried = new Map<string, number>();
let sweptAt = 0;
let sweeping = false;
const WAITING_SWEEP_MS = Math.max(0, Number(process.env.ATHENA_WAITING_SWEEP_MS ?? 60_000) || 0);

/**
 * Red de seguridad: chats que lleva Athena donde el cliente escribió y nadie le respondió (un reinicio a mitad de la respuesta,
 * un fallo pasajero de Pancake o de la IA). Cada uno se vuelve a leer de Pancake y pasa por las mismas reglas de siempre,
 * así que no responde lo que no debe (etiqueta, horario, chats que ya lleva una persona). Hasta tres intentos por mensaje.
 */
export async function sweepWaiting(): Promise<number> {
  if (sweeping || !aiReady()) return 0;
  sweeping = true;
  try {
    const { rows } = await db.query<{ line_id: string; external_id: string; msg: string }>(
      `SELECT c.line_id, c.external_id, w.id::text AS msg
         FROM athena_conversations c
         JOIN athena_lines l ON l.id = c.line_id AND l.live_enabled AND l.shadow_enabled AND l.pancake_token IS NOT NULL
         CROSS JOIN LATERAL (SELECT m.id, m.created_at FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'cliente' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) w
        WHERE c.is_live AND c.status = 'bot' AND c.external_id IS NOT NULL AND c.hold_until IS NULL AND c.quiet_at IS NULL
          AND (c.reply_lock IS NULL OR c.reply_lock < now()) AND c.last_message_at > now() - interval '3 hours'
          AND w.created_at < now() - interval '45 seconds' AND w.created_at > now() - ($1::bigint * interval '1 millisecond')
          AND ${engine.UNANSWERED('c.id', 'w.created_at')}
        ORDER BY w.created_at LIMIT 40`,
      [LIVE_BACKLOG_MS],
    );
    let done = 0;
    for (const r of rows) {
      const tries = retried.get(r.msg) ?? 0;
      if (tries >= 3) continue;
      const key = `${r.line_id}|${r.external_id}`;
      if (pushed.has(key)) continue; // ya lo tiene una pasada o un aviso
      if (retried.size > 5000) retried.clear();
      retried.set(r.msg, tries + 1);
      pushed.set(key, { timer: null, busy: false, again: false });
      await runPush(r.line_id, r.external_id, key);
      done++;
    }
    return done;
  } finally {
    sweeping = false;
  }
}

export async function pollLive(): Promise<void> {
  await releaseHolds().catch(() => undefined);
  if (WAITING_SWEEP_MS && Date.now() - sweptAt >= WAITING_SWEEP_MS) {
    sweptAt = Date.now();
    void sweepWaiting().catch(() => undefined);
  }
  const { rows } = await db.query<{ company_id: string }>(`SELECT DISTINCT company_id FROM athena_lines WHERE shadow_enabled AND live_enabled AND pancake_token IS NOT NULL`);
  for (const r of rows) await pollCompany(r.company_id, undefined, true, true).catch(() => undefined);
}

/** Tarea periódica: una pasada por cada empresa con la sombra encendida. */
export async function pollShadow(): Promise<void> {
  await releaseHolds().catch(() => undefined);
  const { rows } = await db.query<{ company_id: string }>(`SELECT DISTINCT company_id FROM athena_lines WHERE (shadow_enabled OR ads_only) AND pancake_token IS NOT NULL`);
  for (const r of rows) await pollCompany(r.company_id).catch(() => undefined);
}
