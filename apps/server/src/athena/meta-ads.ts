// Athena · anuncios desde Meta (solo lectura). Con el permiso de leer las cuentas publicitarias de la empresa, Athena sabe
// qué dice cada anuncio y desde qué página se publica, y con eso decide sola de qué producto es:
//   1. El enlace corto por el que escribe el cliente (fb.me/…) lleva a la publicación del anuncio en Facebook.
//   2. Esa publicación se busca entre los anuncios de las cuentas (texto y página).
//   3. La IA compara el texto y la página con el catálogo. Si está segura, lo asigna; si duda, lo deja sugerido;
//      si es algo que no está en el catálogo, crea un borrador apagado para que alguien lo revise.
// Con «asignar sin dudar» (por empresa), el precio decide entre los productos parecidos y el anuncio queda asignado; y si Meta
// no deja leerlo, la última opción es el mensaje con el que llega el cliente.
// Nunca se publica ni se cambia nada en Meta.
import { aiFor } from '../core/ai-keys.ts';
import { db } from '../db/db.ts';
import { audit } from '../core/http.ts';
import { decryptSecret, encryptSecret } from '../core/secrets.ts';
import { aiReady, matchAdToProduct } from './brain.ts';
import { costUsd, recordSpend, spendOf } from './health.ts';
import { BASE_MODEL } from './model-select.ts';
import { assignAd, isAssigned } from './ads.ts';
import { adMessage, namesProduct, pickProduct, priceWarning } from './ad-match.ts';

const graphUrl = () => (process.env.META_GRAPH_URL ?? 'https://graph.facebook.com/v24.0').replace(/\/+$/, '');
/** En las pruebas, los enlaces cortos se resuelven contra un servidor de mentira en vez de fb.me. */
const shortOrigin = () => (process.env.META_SHORTLINK_ORIGIN ?? '').replace(/\/+$/, '');
const TIMEOUT_MS = 30_000;

export class MetaError extends Error {
  readonly kind: 'permiso' | 'red' | 'meta';
  /** El permiso ya no sirve para nada (venció o lo quitaron), no solo para la cuenta que se preguntó. */
  readonly expired: boolean;
  constructor(message: string, kind: 'permiso' | 'red' | 'meta', expired = false) { super(message); this.kind = kind; this.expired = expired; }
}

interface Page<T> { data?: T[]; paging?: { cursors?: { after?: string }; next?: string }; error?: { message?: string; code?: number; type?: string } }

// ───────── Semáforo de Meta ─────────
// Meta limita las consultas por cuenta publicitaria y avisa en cada respuesta qué tan cerca está del tope y cuántos
// minutos hay que esperar. En vez de insistir hasta que bloquee, cada cuenta se frena sola el tiempo que Meta pide;
// las demás cuentas siguen leyéndose. «*» es el permiso entero (cuando Meta frena todo, o no dice qué cuenta).
const paused = new Map<string, number>();
/** Desde qué porcentaje de uso se frena una cuenta antes de que Meta la bloquee. */
const SLOW_AT = Number(process.env.META_SLOW_AT_PCT ?? 85);
const tokenKey = (token: string) => token.slice(-10);
const accountOf = (path: string) => /\/act_(\d+)/.exec(path)?.[1] ?? '';

/** Frena una cuenta (o el permiso entero) unos minutos. */
function pauseFor(token: string, account: string, minutes: number): void {
  const key = `${tokenKey(token)}|${account || '*'}`;
  const until = Date.now() + Math.max(1, Math.min(minutes, 24 * 60)) * 60_000;
  if ((paused.get(key) ?? 0) < until) paused.set(key, until);
}
/** Minutos que faltan para que Meta deje consultar esa cuenta otra vez (0 si ya se puede). */
export function pausedMinutes(token: string, account: string): number {
  const now = Date.now();
  const until = Math.max(paused.get(`${tokenKey(token)}|*`) ?? 0, account ? paused.get(`${tokenKey(token)}|${account}`) ?? 0 : 0);
  return until > now ? Math.ceil((until - now) / 60_000) : 0;
}
/** Para las pruebas: olvida todas las pausas. */
export function clearPauses(): void { paused.clear(); }

/** Lee el uso que Meta reporta en las cabeceras y frena las cuentas que van llegando al tope. */
export function readUsage(token: string, path: string, headers: Headers): void {
  const pct = (o: Record<string, unknown>) => Math.max(0, ...['call_count', 'total_cputime', 'total_time', 'acc_id_util_pct'].map((k) => Number(o[k]) || 0));
  try {
    const buc = headers.get('x-business-use-case-usage');
    if (buc) {
      for (const [acc, list] of Object.entries(JSON.parse(buc) as Record<string, Record<string, unknown>[]>)) {
        for (const u of list ?? []) {
          const wait = Number(u.estimated_time_to_regain_access) || 0;
          if (wait > 0) pauseFor(token, acc.replace(/^act_/, ''), wait);
          else if (pct(u) >= SLOW_AT) pauseFor(token, acc.replace(/^act_/, ''), 5);
        }
      }
    }
    const acc = headers.get('x-ad-account-usage');
    if (acc) {
      const u = JSON.parse(acc) as Record<string, unknown>;
      const account = accountOf(path);
      if (account && pct(u) >= SLOW_AT) pauseFor(token, account, Math.max(5, Math.ceil((Number(u.reset_time_duration) || 300) / 60)));
    }
    const app = headers.get('x-app-usage');
    if (app && pct(JSON.parse(app) as Record<string, unknown>) >= SLOW_AT) pauseFor(token, '', 10);
  } catch {
    // Una cabecera que no se entiende no detiene la consulta.
  }
}

/** Una consulta a la API de Meta. El permiso va en la cabecera, nunca en la dirección. */
async function graph<T>(token: string, path: string, params: Record<string, string> = {}): Promise<T> {
  // Si Meta pidió esperar con esta cuenta, ni se le pregunta: se reintenta cuando pase la pausa.
  const account = accountOf(path);
  const wait = pausedMinutes(token, account);
  if (wait) throw new MetaError(`Meta pidió esperar un poco por exceso de consultas; se reintenta solo en unos ${wait} min.`, 'red');
  const url = new URL(graphUrl() + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let res: Response | undefined;
  // Un corte o una respuesta lenta de Meta no tumba toda la lectura: se intenta hasta tres veces.
  for (let attempt = 0; !res; attempt++) {
    try {
      res = await fetch(url, { headers: { authorization: `Bearer ${token}`, 'user-agent': 'OLYMPO/1.0' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      if (attempt >= 2) throw new MetaError('No se pudo conectar con Meta. Se reintenta solo.', 'red');
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  readUsage(token, path, res.headers);
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number; type?: string; error_subcode?: number } };
  if (json.error || !res.ok) {
    const e = json.error ?? {};
    // 190: el permiso venció o lo quitaron. 102/10/200: no tiene permiso.
    const said = e.message ? ` (Meta dice: ${e.message.slice(0, 160)})` : '';
    // 10/200/294: el permiso sirve, pero le falta ads_read o el acceso a las cuentas.
    // Límite de consultas (4, 17, 32, 613, 80000-80014): el permiso está bien, Meta solo pide esperar. Viene marcado
    // como OAuthException, pero no es un permiso vencido: no se desconecta, se reintenta en la próxima vuelta.
    if (isRateLimit(e)) {
      // Si Meta no dijo cuánto esperar en la cabecera, se frena 15 minutos esa cuenta (o el permiso, si no se sabe cuál).
      const pause = Number(process.env.META_RATE_PAUSE_MINUTES ?? 15);
      if (pause > 0 && !pausedMinutes(token, account)) pauseFor(token, account, pause);
      throw new MetaError(`Meta pidió esperar un poco por exceso de consultas; se reintenta solo${said}.`, 'red');
    }
    if (e.code === 10 || e.code === 200 || e.code === 294) throw new MetaError(`Al permiso le falta «ads_read» o el acceso a tus cuentas publicitarias: vuelve a generarlo marcando ads_read y todas las cuentas${said}.`, 'permiso');
    // Meta marca como «OAuthException» casi cualquier error: solo estos códigos dicen que el permiso ya no sirve.
    if (e.code === 190 || e.code === 102 || e.code === 2500 || (e.type === 'OAuthException' && !e.code) || res.status === 401) throw new MetaError(`Meta no aceptó el permiso: puede que haya vencido o que lo quitaran. Vuelve a conectarlo${said}.`, 'permiso', true);
    throw new MetaError(`Meta respondió con un error${e.message ? `: ${e.message.slice(0, 160)}` : ''}.`, 'meta');
  }
  return json;
}

/** ¿Es el límite de consultas de Meta (pasajero) y no un problema del permiso? */
export function isRateLimit(e: { code?: number; error_subcode?: number; message?: string }): boolean {
  const c = Number(e.code);
  return c === 4 || c === 17 || c === 32 || c === 613 || (c >= 80000 && c <= 80014) || e.error_subcode === 2446079
    || /too many calls|request limit|rate limit/i.test(e.message ?? '');
}

/** Todas las páginas de una lista de Meta, hasta `max` páginas. `stop` corta antes si ya no hace falta seguir. */
async function every<T>(token: string, path: string, params: Record<string, string>, max: number, stop?: (batch: T[]) => boolean): Promise<T[]> {
  const out: T[] = [];
  let after = '';
  let limit = params.limit;
  for (let i = 0; i < max; i++) {
    let page: Page<T>;
    try {
      page = await graph<Page<T>>(token, path, { ...params, ...(limit ? { limit } : {}), ...(after ? { after } : {}) });
    } catch (err) {
      // Meta rechaza una página que pesa demasiado («reduce the amount of data»): se pide la misma con menos elementos.
      const n = Number(limit);
      if (!(err instanceof MetaError) || err.kind !== 'meta' || !/reduce the amount of data/i.test(err.message) || !(n > 5)) throw err;
      // Con páginas más chicas se leen más páginas, para cubrir los mismos anuncios.
      limit = String(Math.max(5, Math.floor(n / 2)));
      max = Math.ceil(max * n / Number(limit));
      i--;
      continue;
    }
    const batch = page.data ?? [];
    out.push(...batch);
    after = page.paging?.cursors?.after ?? '';
    if (!page.paging?.next || !after || !batch.length || stop?.(batch)) break;
  }
  return out;
}

// ───────── Conexión ─────────

export interface MetaStatus { connected: boolean; userName: string; accounts: number; expiresAt: Date | null; autoAssign: boolean; /** Asignar sin dudar: cada anuncio queda con el producto más parecido. */ sure: boolean; status: string; failing: boolean; syncedAt: Date | null; connectedAt: Date | null; ads: number; reviewing: boolean; /** Cuentas que antes se leían y el permiso ya no alcanza, con los clientes que siguen llegando por anuncios que por eso no se reconocen. */ lostAccounts: LostAccount[] }
export interface LostAccount { id: string; chats: number }

export async function statusOf(companyId: string): Promise<MetaStatus> {
  const r = (await db.query(`SELECT user_name, accounts, expires_at, auto_assign, status, failing_since, synced_at, connected_at, lost_accounts, (SELECT count(*)::int FROM athena_meta_creatives c WHERE c.company_id = m.company_id) AS ads FROM athena_meta m WHERE company_id = $1`, [companyId])).rows[0];
  const sure = await isSure(companyId);
  if (!r) return { connected: false, userName: '', accounts: 0, expiresAt: null, autoAssign: true, sure, status: '', failing: false, syncedAt: null, connectedAt: null, ads: 0, reviewing: reviewing.has(companyId), lostAccounts: [] };
  return { connected: true, userName: r.user_name, accounts: r.accounts, expiresAt: r.expires_at, autoAssign: r.auto_assign, sure, status: r.status, failing: Boolean(r.failing_since), syncedAt: r.synced_at, connectedAt: r.connected_at, ads: r.ads, reviewing: reviewing.has(companyId), lostAccounts: r.lost_accounts ?? [] };
}

/** Revisa un permiso de Meta: a nombre de quién está, cuántas cuentas publicitarias alcanza y cuándo vence. */
export async function checkToken(token: string): Promise<{ userName: string; accounts: { id: string; name: string }[]; expiresAt: Date | null }> {
  const me = await graph<{ id?: string; name?: string }>(token, '/me', { fields: 'id,name' });
  const accounts = await every<{ account_id?: string; id?: string; name?: string }>(token, '/me/adaccounts', { fields: 'account_id,name', limit: '200' }, 5);
  let expiresAt: Date | null = null;
  try {
    const d = await graph<{ data?: { expires_at?: number; data_access_expires_at?: number } }>(token, '/debug_token', { input_token: token });
    const at = Number(d.data?.expires_at) || 0;
    if (at > 0) expiresAt = new Date(at * 1000);
  } catch {
    // Saber cuándo vence es un extra: si Meta no lo dice, se avisa cuando deje de funcionar.
  }
  return { userName: me.name ?? '', accounts: accounts.map((a) => ({ id: String(a.account_id ?? a.id ?? '').replace(/^act_/, ''), name: a.name ?? '' })).filter((a) => a.id), expiresAt };
}

export async function connect(companyId: string, token: string, actor: { id: string | null; name: string; ip?: string }): Promise<MetaStatus> {
  const info = await checkToken(token);
  if (!info.accounts.length) throw new MetaError('Ese permiso no alcanza ninguna cuenta publicitaria. Al crearlo, marca «ads_read» y elige tus cuentas.', 'meta');
  await db.query(
    `INSERT INTO athena_meta (company_id, token, user_name, accounts, expires_at, status, failing_since, connected_at) VALUES ($1, $2, $3, $4, $5, 'Conectado. Leyendo los anuncios…', NULL, now())
     ON CONFLICT (company_id) DO UPDATE SET token = $2, user_name = $3, accounts = $4, expires_at = $5, status = 'Conectado. Leyendo los anuncios…', failing_since = NULL, connected_at = now()`,
    [companyId, encryptSecret(token), info.userName.slice(0, 120), info.accounts.length, info.expiresAt],
  );
  connectedCache.delete(companyId);
  await audit(db, { companyId, actorId: actor.id, actorName: actor.name, ip: actor.ip, action: 'athena.meta_conectado', entityType: 'meta', entityId: companyId, summary: `Conectó Meta para leer ${info.accounts.length} cuenta(s) publicitaria(s)` });
  // Primera lectura completa y, con ella, los anuncios que estaban sin asignar.
  void reviewAll(companyId).catch(() => undefined);
  return statusOf(companyId);
}

export async function disconnect(companyId: string, actor: { id: string | null; name: string; ip?: string }): Promise<void> {
  await db.query(`DELETE FROM athena_meta WHERE company_id = $1`, [companyId]);
  connectedCache.delete(companyId);
  await audit(db, { companyId, actorId: actor.id, actorName: actor.name, ip: actor.ip, action: 'athena.meta_desconectado', entityType: 'meta', entityId: companyId, summary: 'Desconectó Meta' });
}

export async function setAutoAssign(companyId: string, on: boolean): Promise<void> {
  await db.query(`UPDATE athena_meta SET auto_assign = $2 WHERE company_id = $1`, [companyId, on]);
}

/** ¿Esta empresa tiene encendido «asignar sin dudar»? No depende de Meta: sirve también a la que no lo ha conectado. */
async function isSure(companyId: string): Promise<boolean> {
  return (await db.query<{ ads_sure: boolean }>(`SELECT ads_sure FROM athena_settings WHERE company_id = $1`, [companyId])).rows[0]?.ads_sure === true;
}
/** Enciende o apaga «asignar sin dudar». Al encenderlo se resuelven de una vez los anuncios recientes que seguían sin producto. */
export async function setSure(companyId: string, on: boolean): Promise<void> {
  await db.query(`INSERT INTO athena_settings (company_id, ads_sure) VALUES ($1, $2) ON CONFLICT (company_id) DO UPDATE SET ads_sure = $2`, [companyId, on]);
  if (on) void reviewAll(companyId).catch(() => undefined);
}

async function tokenOf(companyId: string): Promise<string | null> {
  const r = (await db.query<{ token: string }>(`SELECT token FROM athena_meta WHERE company_id = $1`, [companyId])).rows[0];
  if (!r) return null;
  try { return decryptSecret(r.token); } catch { return null; }
}

/** Anota cómo salió la última consulta a Meta. Si Meta rechazó el permiso, queda marcado para avisar. */
async function noteResult(companyId: string, err: unknown, ok?: string): Promise<void> {
  if (!err) { await db.query(`UPDATE athena_meta SET status = $2, failing_since = NULL WHERE company_id = $1`, [companyId, ok ?? '']); return; }
  const e = err instanceof MetaError ? err : new MetaError((err as Error).message, 'meta');
  await db.query(`UPDATE athena_meta SET status = $2, failing_since = CASE WHEN $3 THEN coalesce(failing_since, now()) ELSE failing_since END WHERE company_id = $1`, [companyId, e.message, e.kind === 'permiso']);
}

const connectedCache = new Map<string, { on: boolean; at: number }>();
async function isConnected(companyId: string): Promise<boolean> {
  const known = connectedCache.get(companyId);
  if (known && Date.now() - known.at < 60_000) return known.on;
  const on = (await db.query(`SELECT 1 FROM athena_meta WHERE company_id = $1 AND failing_since IS NULL`, [companyId])).rows.length > 0;
  connectedCache.set(companyId, { on, at: Date.now() });
  return on;
}

// ───────── Lectura de los anuncios ─────────

interface Creative {
  id: string; body?: string; title?: string; video_id?: string; effective_object_story_id?: string; object_story_id?: string; instagram_permalink_url?: string;
  object_story_spec?: { page_id?: string; link_data?: { message?: string; name?: string }; video_data?: { message?: string; title?: string; video_id?: string }; photo_data?: { caption?: string } };
  /** Anuncios con varios textos o videos, que Meta va rotando. */
  asset_feed_spec?: { bodies?: { text?: string }[]; titles?: { text?: string }[]; videos?: { video_id?: string }[] };
}

/** El texto de un anuncio: el principal y, si no tiene, el de la publicación o el primero de los que Meta rota. */
const textOf = (c: Creative) => (c.body || c.object_story_spec?.link_data?.message || c.object_story_spec?.video_data?.message || c.object_story_spec?.photo_data?.caption || c.asset_feed_spec?.bodies?.find((b) => b.text?.trim())?.text || '').trim();
const titleOf = (c: Creative) => (c.title || c.object_story_spec?.link_data?.name || c.object_story_spec?.video_data?.title || c.asset_feed_spec?.titles?.find((t) => t.text?.trim())?.text || '').trim();
/** Los videos del anuncio: el enlace corto de un anuncio de video suele llevar el número del video. */
const videosOf = (c: Creative) => [...new Set([c.video_id, c.object_story_spec?.video_data?.video_id, ...(c.asset_feed_spec?.videos ?? []).map((v) => v.video_id)].filter((v): v is string => Boolean(v && /^\d+$/.test(v))))].slice(0, 50);

/** El código de una publicación de Instagram: «instagram.com/p/CÓDIGO», también con la cuenta delante o como reel. */
export function igCodeOf(raw: string): string {
  return /instagram\.com\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([\w-]+)/i.exec(raw ?? '')?.[1] ?? '';
}

const CREATIVE_FIELDS = 'id,body,title,video_id,effective_object_story_id,object_story_id,object_story_spec,asset_feed_spec';

/** Nombra las páginas de los anuncios que aún no tienen nombre, preguntándole a Meta una por una. Devuelve lo que quedó pendiente. */
async function namePages(companyId: string, token: string): Promise<{ left: number; why: string }> {
  const missing = (await db.query<{ page_id: string }>(
    `SELECT DISTINCT c.page_id FROM athena_meta_creatives c
      WHERE c.company_id = $1 AND c.page_id ~ '^[0-9]+$'
        AND NOT EXISTS (SELECT 1 FROM athena_meta_pages p WHERE p.company_id = c.company_id AND p.page_id = c.page_id AND p.name <> '') LIMIT 80`,
    [companyId],
  )).rows.map((r) => r.page_id);
  let left = missing.length, fails = 0, why = '';
  for (const id of missing) {
    // Si Meta no deja leer el nombre de las páginas, no se insiste con las demás.
    if (fails >= 4) break;
    try {
      const page = await graph<{ name?: string }>(token, `/${id}`, { fields: 'name' });
      if (!page.name) { fails++; continue; }
      await db.query(`INSERT INTO athena_meta_pages (company_id, page_id, name) VALUES ($1, $2, $3) ON CONFLICT (company_id, page_id) DO UPDATE SET name = $3`, [companyId, id, page.name.slice(0, 120)]);
      left--; fails = 0;
    } catch (err) {
      fails++; why = (err as Error).message.slice(0, 140);
    }
  }
  return { left, why };
}

const syncing = new Map<string, Promise<number>>();
/** Cuándo se leyó completa cada cuenta de cada empresa. */
const fullReadAt = new Map<string, number>();
/** Cuándo se leyeron por última vez los nombres de las páginas de cada empresa. */
const pagesReadAt = new Map<string, number>();
/** Cuándo fue la última lectura rápida de cada empresa: no se repite más de una vez cada pocos minutos. */
const quickAt = new Map<string, number>();
const QUICK_EVERY_MS = Number(process.env.META_QUICK_EVERY_SECONDS ?? 600) * 1000;
/**
 * Trae los anuncios de todas las cuentas. `quick`: solo los más recientes de cada cuenta (para un anuncio que acaba de salir).
 * `resume`: sigue una lectura que quedó a medias, sin repetir las cuentas que ya se leyeron completas hace poco.
 * Devuelve cuántos anuncios nuevos se guardaron.
 */
export function syncCreatives(companyId: string, quick = false, resume = false): Promise<number> {
  const key = `${companyId}|${quick}`;
  const running = syncing.get(key);
  if (running) return running;
  const job = (async () => {
    const token = await tokenOf(companyId);
    if (!token) return 0;
    let added = 0;
    try {
      const accounts = await every<{ account_id?: string; id?: string }>(token, '/me/adaccounts', { fields: 'account_id', limit: '200' }, 5);
      const ids = accounts.map((a) => String(a.account_id ?? a.id ?? '').replace(/^act_/, '')).filter(Boolean);
      const known = new Set((await db.query<{ creative_id: string }>(`SELECT creative_id FROM athena_meta_creatives WHERE company_id = $1`, [companyId])).rows.map((r) => r.creative_id));
      // Mientras no haya una lectura completa terminada, se lee todo: una lectura que se cortó a medias no cuenta.
      const first = known.size === 0 || (!quick && !(await db.query<{ synced_at: Date | null }>(`SELECT synced_at FROM athena_meta WHERE company_id = $1`, [companyId])).rows[0]?.synced_at);
      /** Cuentas que Meta no dejó leer esta vez, aunque el permiso sirve para las demás. */
      const denied = new Set<string>();
      let deniedErr: unknown = null;
      // El enlace de Instagram de cada anuncio es un dato aparte: si Meta no lo entrega con este permiso, se lee lo demás.
      let fields = `${CREATIVE_FIELDS},instagram_permalink_url`;
      if (ids.length) {
        try { await graph(token, `/act_${ids[0]}/adcreatives`, { fields: 'id,instagram_permalink_url', limit: '1' }); } catch { fields = CREATIVE_FIELDS; }
      }
      let pagesWhy = '';
      let held = 0;
      // Los nombres de las páginas de cada cuenta casi no cambian: se leen en la primera lectura y luego una vez al día.
      const wantPages = !quick && (first || Date.now() - (pagesReadAt.get(companyId) ?? 0) > 24 * 3600_000);
      const queue = [...ids];
      const worker = async () => {
        for (let id = queue.shift(); id; id = queue.shift()) {
          if (resume && Date.now() - (fullReadAt.get(`${companyId}|${id}`) ?? 0) < 5 * 3600_000) continue;
          // Una cuenta que Meta frenó se salta: las demás se leen igual y esa se lee en la próxima vuelta.
          if (pausedMinutes(token, id)) { held++; continue; }
          // Meta no entrega los anuncios en orden de fecha: parar en la primera página ya conocida dejaba cuentas leídas a
          // medias para siempre. La lectura completa las recorre enteras; la rápida solo mira la primera página.
          let list: Creative[];
          try {
            list = await every<Creative>(token, `/act_${id}/adcreatives`, { fields, limit: '100' }, quick ? 1 : 40);
          } catch (err) {
            if (err instanceof MetaError && err.kind === 'red') { held++; continue; }
            // Una cuenta bloqueada no tumba la lectura de las demás.
            if (err instanceof MetaError && err.kind === 'permiso' && !err.expired) { denied.add(id); deniedErr = err; continue; }
            throw err;
          }
          for (const c of list) {
            const story = c.effective_object_story_id || c.object_story_id || '';
            const [pageId, storyId] = story.includes('_') ? [story.slice(0, story.indexOf('_')), story.slice(story.indexOf('_') + 1)] : [c.object_story_spec?.page_id ?? '', story];
            const videos = videosOf(c);
            const ig = igCodeOf(c.instagram_permalink_url ?? '');
            if (!storyId && !videos.length && !ig) continue;
            if (!known.has(c.id)) added++;
            known.add(c.id);
            await db.query(
              `INSERT INTO athena_meta_creatives (company_id, creative_id, account_id, page_id, story_id, body, title, video_ids, ig_code) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
               ON CONFLICT (company_id, creative_id) DO UPDATE SET page_id = $4, story_id = $5, body = $6, title = $7, video_ids = $8, ig_code = $9, seen_at = now()`,
              [companyId, c.id, id, pageId || (c.object_story_spec?.page_id ?? ''), storyId, textOf(c).slice(0, 4000), titleOf(c).slice(0, 300), videos, ig],
            );
          }
          if (!quick) fullReadAt.set(`${companyId}|${id}`, Date.now());
          if (!wantPages) continue;
          // El nombre de cada página que publica en esa cuenta.
          const pages = await every<{ id?: string; name?: string }>(token, `/act_${id}/promote_pages`, { fields: 'id,name', limit: '100' }, 3).catch((err) => { pagesWhy = (err as Error).message.slice(0, 140); return []; });
          for (const p of pages) if (p.id) await db.query(`INSERT INTO athena_meta_pages (company_id, page_id, name) VALUES ($1, $2, $3) ON CONFLICT (company_id, page_id) DO UPDATE SET name = $3`, [companyId, p.id, (p.name ?? '').slice(0, 120)]);
        }
      };
      // Una cuenta a la vez: varias consultas seguidas en paralelo son justo lo que hace que Meta frene.
      await worker();
      // Si Meta no dejó leer ninguna, el problema sí es del permiso.
      if (deniedErr && denied.size === ids.length) throw deniedErr;
      if (wantPages && !held) pagesReadAt.set(companyId, Date.now());
      // Las páginas que la lista de cada cuenta no trajo se le preguntan a Meta por su número.
      const unnamed = quick ? { left: 0, why: '' } : await namePages(companyId, token);
      // Si alguna cuenta quedó frenada, la lectura no cuenta como completa: la próxima vuelta la vuelve a intentar.
      await db.query(`UPDATE athena_meta SET accounts = $2${quick || held ? '' : ', synced_at = now()'} WHERE company_id = $1`, [companyId, ids.length]);
      if (!quick) await noteLost(companyId, ids.filter((id) => !denied.has(id)));
      const extra = [
        fields === CREATIVE_FIELDS ? 'Meta no entregó el enlace de Instagram de los anuncios.' : '',
        denied.size ? `Meta no dejó leer ${denied.size} cuenta(s): ${[...denied].join(', ')}.` : '',
        held ? `${held} cuenta(s) en pausa porque Meta pidió esperar; se leen solas en la próxima vuelta.` : '',
        unnamed.left ? `${unnamed.left} página(s) sin nombre${unnamed.why || pagesWhy ? ` (${unnamed.why || pagesWhy})` : ''}.` : '',
      ].filter(Boolean).join(' ');
      await noteResult(companyId, null, quick ? undefined : `Anuncios leídos: ${known.size.toLocaleString('es-CO')} en ${ids.length} cuenta(s).${extra ? ` ${extra}` : ''}`);
    } catch (err) {
      await noteResult(companyId, err);
      if (err instanceof MetaError && err.kind === 'permiso') connectedCache.delete(companyId);
      throw err;
    }
    return added;
  })().finally(() => syncing.delete(key));
  syncing.set(key, job);
  return job;
}

/**
 * Anota las cuentas que antes se leían y ahora no, si por sus páginas siguen llegando clientes con anuncios que no se
 * encuentran. Pasa al cambiar el permiso por uno que no incluye todas las cuentas: sin este aviso, nadie se entera.
 */
async function noteLost(companyId: string, reached: string[]): Promise<void> {
  const { rows } = await db.query<{ id: string; chats: number }>(
    `SELECT x.account_id AS id, count(DISTINCT s.id)::int AS chats
       FROM (SELECT DISTINCT account_id, page_id FROM athena_meta_creatives WHERE company_id = $1 AND account_id <> '' AND page_id <> '' AND NOT (account_id = ANY($2::text[]))) x
       LEFT JOIN athena_meta_pages p ON p.company_id = $1 AND p.page_id = x.page_id
       JOIN athena_ad_links k ON k.company_id = $1 AND (k.page_id = x.page_id OR (p.alias_id <> '' AND k.page_id = p.alias_id))
       JOIN athena_ad_info i ON i.company_id = $1 AND i.link = k.link AND i.status IN ('no_encontrado', 'sin_texto', 'chat')
       JOIN athena_ad_sightings s ON s.company_id = $1 AND s.link = k.link AND s.seen_at >= now() - interval '14 days'
      GROUP BY 1 ORDER BY 2 DESC LIMIT 20`,
    [companyId, reached],
  );
  await db.query(`UPDATE athena_meta SET lost_accounts = $2::jsonb WHERE company_id = $1`, [companyId, JSON.stringify(rows)]);
}

/** De la dirección a la que lleva un enlace corto: la página y la publicación del anuncio. */
export function storyFromUrl(raw: string): { pageId: string; storyId: string } | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const q = u.searchParams;
  const post = q.get('post_id') ?? '';
  const story = q.get('story_fbid') ?? (post.includes('_') ? post.slice(post.indexOf('_') + 1) : '');
  const id = q.get('id') ?? (post.includes('_') ? post.slice(0, post.indexOf('_')) : '');
  if (story && id) return { pageId: id, storyId: story };
  const m = /^\/([^/]+)\/(?:posts|videos|photos)\/(?:[^/]+\/)?([^/?#]+)/.exec(u.pathname);
  if (m) return { pageId: m[1], storyId: m[2] };
  // Reels y videos sueltos: solo traen el número del video, sin la página.
  const reel = /^\/(?:reel|reels|videos)\/(\d+)/.exec(u.pathname) ?? (/^\/watch\/?$/.test(u.pathname) && /^\d+$/.test(q.get('v') ?? '') ? [, q.get('v')!] : null);
  if (reel) return { pageId: '', storyId: reel[1]! };
  return null;
}

/** A dónde lleva un enlace corto de anuncio (fb.me/…). Solo se lee la redirección: no se abre la página de Facebook. */
export async function resolveShortLink(link: string): Promise<{ pageId: string; storyId: string } | null> {
  if (!/^fb\.me\/[\w-]+$/i.test(link)) return null;
  return resolveFacebookUrl(`https://${link}`);
}

/**
 * La publicación a la que lleva un enlace de Facebook: el de un video o publicación (directo), uno corto (fb.me, fb.watch)
 * o el de compartir (facebook.com/share/…). Solo se leen las redirecciones, como un enlace normal: no se abre la página.
 */
export async function resolveFacebookUrl(raw: string): Promise<{ pageId: string; storyId: string } | null> {
  // Si se pegó dos veces seguidas («https://…https://…»), vale la primera.
  const first = raw.trim().split(/(?=https?:\/\/)/i).find(Boolean) ?? '';
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(first) ? first : `https://${first}`); } catch { return null; }
  if (!/(^|\.)(facebook\.com|fb\.me|fb\.watch)$/i.test(u.hostname)) return null;
  const direct = storyFromUrl(u.toString());
  if (direct) return direct;
  let url = shortOrigin() ? `${shortOrigin()}${u.pathname}${u.search}` : u.toString();
  for (let hop = 0; hop < 3; hop++) {
    const res = await fetch(url, { redirect: 'manual', headers: { 'user-agent': 'OLYMPO/1.0' }, signal: AbortSignal.timeout(8000) });
    const location = res.headers.get('location');
    void res.body?.cancel().catch(() => undefined);
    if (!location) return null;
    const next = new URL(location, url).toString();
    const story = storyFromUrl(next);
    if (story) return story;
    // Solo se siguen redirecciones dentro de Facebook.
    if (!/^https:\/\/([a-z0-9-]+\.)?(facebook\.com|fb\.me)\//i.test(next) && !shortOrigin()) return null;
    url = next;
  }
  return null;
}

/**
 * El anuncio de Meta que corresponde a una publicación. El número del enlace y el del anuncio pueden no ser idénticos:
 * Meta crea la publicación del anuncio un instante después, con un número muy cercano y la misma terminación.
 */
export function closestStory<T extends { story_id: string }>(storyId: string, list: T[]): T | null {
  const exact = list.find((c) => c.story_id === storyId);
  if (exact || !/^\d{8,}$/.test(storyId)) return exact ?? null;
  const want = BigInt(storyId);
  let best: T | null = null, gap = 100_000_000n;
  for (const c of list) {
    if (!/^\d{8,}$/.test(c.story_id) || c.story_id.slice(-6) !== storyId.slice(-6)) continue;
    const d = BigInt(c.story_id) > want ? BigInt(c.story_id) - want : want - BigInt(c.story_id);
    if (d <= gap) { gap = d; best = c; }
  }
  return best;
}

interface Found { /** «chat»: no se pudo leer en Meta y se usó el mensaje con el que llega el cliente. */ status: 'leido' | 'sin_texto' | 'no_encontrado' | 'chat'; pageName: string; body: string; /** Lo que respondió Meta al preguntarle por un enlace que no se pudo cruzar. */ note?: string }

async function lookup(companyId: string, story: { pageId: string; storyId: string }): Promise<{ page_id: string; story_id: string; video_ids: string[]; body: string; title: string } | null> {
  const rows = (await db.query<{ page_id: string; story_id: string; video_ids: string[]; body: string; title: string; video: boolean }>(
    `SELECT page_id, story_id, video_ids, body, title, $2 = ANY(video_ids) AS video FROM athena_meta_creatives
      WHERE company_id = $1 AND (story_id = $2 OR right(story_id, 6) = right($2, 6) OR video_ids @> ARRAY[$2]::text[])
      ORDER BY seen_at DESC`,
    [companyId, story.storyId],
  )).rows;
  // El número exacto de la publicación primero; luego el del video (anuncios de video y reels); luego el más cercano.
  return rows.find((r) => r.story_id === story.storyId) ?? rows.find((r) => r.video) ?? closestStory(story.storyId, rows);
}

type AdRow = { page_id: string; story_id: string; video_ids: string[]; body: string; title: string };
/** El anuncio de una publicación de Instagram, por su código. */
async function lookupIg(companyId: string, code: string): Promise<AdRow | null> {
  return (await db.query<AdRow>(`SELECT page_id, story_id, video_ids, body, title FROM athena_meta_creatives WHERE company_id = $1 AND ig_code = $2 ORDER BY seen_at DESC LIMIT 1`, [companyId, code])).rows[0] ?? null;
}

/**
 * Un enlace que no se pudo cruzar con los números de los anuncios: el que lleva a un código de publicación (pfbid…) o a un
 * reel cuyo video no está entre los del anuncio. Se le pregunta a Meta a qué publicación corresponde, una sola vez por
 * enlace; si lo dice, se recuerda. Lo que Meta responda queda anotado para saber por qué no se encontró.
 */
async function askMeta(companyId: string, link: string, story: { pageId: string; storyId: string }): Promise<{ pageId: string; storyId: string } | null> {
  const row = (await db.query<{ meta_note: string }>(`SELECT meta_note FROM athena_ad_links WHERE company_id = $1 AND link = $2`, [companyId, link])).rows[0];
  if (!row || row.meta_note) return null;
  const token = await tokenOf(companyId);
  if (!token) return null;
  const coded = /^pfbid/i.test(story.storyId);
  // La publicación de un código; o la publicación a la que pertenece un video.
  const tries: [string, string][] = coded
    ? [...(story.pageId ? [[`/${story.pageId}_${story.storyId}`, 'id'] as [string, string]] : []), [`/${story.storyId}`, 'id']]
    : [[`/${story.storyId}`, 'post_id']];
  let note = '';
  for (const [path, fields] of tries) {
    try {
      const r = await graph<{ id?: string; post_id?: string }>(token, path, { fields });
      const id = String((coded ? r.id : r.post_id) ?? '');
      const post = id.includes('_') ? id.slice(id.indexOf('_') + 1) : id;
      if (/^\d{8,}$/.test(post) && post !== story.storyId) {
        const next = { pageId: id.includes('_') ? id.slice(0, id.indexOf('_')) : story.pageId, storyId: post };
        await db.query(`UPDATE athena_ad_links SET story_id = $3, meta_note = 'resuelto' WHERE company_id = $1 AND link = $2`, [companyId, link, next.storyId]);
        return next;
      }
      note = 'Meta no dijo a qué publicación corresponde.';
    } catch (err) {
      note = (err as Error).message.slice(0, 200);
    }
  }
  await db.query(`UPDATE athena_ad_links SET meta_note = $3 WHERE company_id = $1 AND link = $2`, [companyId, link, note || 'sin respuesta']);
  return null;
}

/** Qué dice un anuncio y desde qué página se publica. */
async function readAd(companyId: string, link: string): Promise<Found> {
  // Los anuncios de Instagram no pasan por un enlace corto: se cruzan por el código de la publicación.
  const ig = /^instagram\.com\//i.test(link) ? igCodeOf(link) : '';
  let story = ig ? { pageId: '', storyId: '' } : await linkStory(companyId, link);
  if (!story) return { status: 'no_encontrado', pageName: '', body: '' };
  const find = (s: { pageId: string; storyId: string }) => (ig ? lookupIg(companyId, ig) : lookup(companyId, s));
  let found = await find(story);
  if (!found) {
    // Puede ser un anuncio que salió hace poco: se traen los más recientes y se busca otra vez. Como mucho una vez cada
    // pocos minutos por empresa: cada lectura rápida pregunta en todas las cuentas, y repetirla por cada chat es lo que
    // hace que Meta frene.
    if (Date.now() - (quickAt.get(companyId) ?? 0) >= QUICK_EVERY_MS) {
      quickAt.set(companyId, Date.now());
      await syncCreatives(companyId, true).catch(() => 0);
      found = await find(story);
    }
  }
  if (!found && !ig) {
    const asked = await askMeta(companyId, link, story).catch(() => null);
    if (asked) { story = asked; found = await lookup(companyId, story); }
  }
  const pageName = async (id: string) => (await db.query<{ name: string }>(`SELECT name FROM athena_meta_pages WHERE company_id = $1 AND (page_id = $2 OR alias_id = $2) AND name <> '' LIMIT 1`, [companyId, id])).rows[0]?.name ?? '';
  if (found) {
    // La página aparece con un número en el enlace y con otro en el anuncio: se recuerda que son la misma.
    if (found.page_id && story.pageId && found.page_id !== story.pageId) await db.query(`INSERT INTO athena_meta_pages (company_id, page_id, alias_id) VALUES ($1, $2, $3) ON CONFLICT (company_id, page_id) DO UPDATE SET alias_id = $3`, [companyId, found.page_id, story.pageId]);
    const body = [found.title && !/^chatea con nosotros$/i.test(found.title) ? found.title : '', found.body].filter(Boolean).join('\n');
    return { status: body ? 'leido' : 'sin_texto', pageName: await pageName(found.page_id), body };
  }
  const name = story.pageId ? await pageName(story.pageId) : '';
  const note = ig ? '' : (await db.query<{ meta_note: string }>(`SELECT meta_note FROM athena_ad_links WHERE company_id = $1 AND link = $2`, [companyId, link])).rows[0]?.meta_note ?? '';
  return { status: name ? 'sin_texto' : 'no_encontrado', pageName: name, body: '', note: note === 'resuelto' ? '' : note };
}

/** A qué publicación lleva un enlace de anuncio. Se recuerda: el enlace de un anuncio no cambia de publicación. */
async function linkStory(companyId: string, link: string): Promise<{ pageId: string; storyId: string } | null> {
  const known = (await db.query<{ page_id: string; story_id: string }>(`SELECT page_id, story_id FROM athena_ad_links WHERE company_id = $1 AND link = $2`, [companyId, link])).rows[0];
  if (known) return { pageId: known.page_id, storyId: known.story_id };
  const story = await resolveShortLink(link);
  if (story) await db.query(`INSERT INTO athena_ad_links (company_id, link, page_id, story_id) VALUES ($1, $2, $3, $4) ON CONFLICT (company_id, link) DO NOTHING`, [companyId, link, story.pageId, story.storyId]);
  return story;
}

/** Cuántos enlaces sin revisar se miran en una búsqueda, y cuántos a la vez. */
const FIND_UNKNOWN = 120;

/**
 * Encuentra en el catálogo el anuncio de un enlace de Facebook que no es el del clic: el de compartir un video
 * (facebook.com/share/v/…), el del video, el del reel o el de la publicación. Devuelve los enlaces de anuncio (fb.me/…)
 * que llevan a esa misma publicación o a otra del mismo anuncio en Meta.
 */
export async function findAdLinks(companyId: string, url: string): Promise<{ ok: boolean; reason: string; links: string[] }> {
  const story = await resolveFacebookUrl(url).catch(() => null);
  if (!story) return { ok: false, reason: 'Ese enlace no lleva a un video ni a una publicación de Facebook.', links: [] };
  // Los anuncios recientes cuyo destino aún no se conoce se revisan ahora (solo la redirección del enlace corto).
  const unknown = (await db.query<{ link: string }>(
    `SELECT a.link FROM athena_ad_sightings a LEFT JOIN athena_ad_links k ON k.company_id = a.company_id AND k.link = a.link
      WHERE a.company_id = $1 AND k.link IS NULL AND a.link LIKE 'fb.me/%' GROUP BY a.link ORDER BY max(a.seen_at) DESC LIMIT ${FIND_UNKNOWN}`,
    [companyId],
  )).rows.map((r) => r.link);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, unknown.length) }, async () => {
    while (next < unknown.length) await linkStory(companyId, unknown[next++]).catch(() => null);
  }));
  // El anuncio de Meta de esa publicación: con él se reconocen los enlaces que llevan a su video o a su publicación.
  const ad = await lookup(companyId, story);
  const ids = [...new Set([story.storyId, ...(ad ? [ad.story_id, ...ad.video_ids] : [])].filter(Boolean))];
  const rows = (await db.query<{ link: string; story_id: string }>(
    `SELECT link, story_id FROM athena_ad_links WHERE company_id = $1 AND (story_id = ANY($2::text[]) OR ($3 <> '' AND right(story_id, 6) = right($3, 6)))`,
    [companyId, ids, ad?.story_id ?? ''],
  )).rows;
  const links: string[] = [];
  for (const r of rows) {
    // Con la misma terminación hay publicaciones de otros anuncios: vale solo si ese enlace lleva a este mismo anuncio.
    if (ids.includes(r.story_id) || (ad && (await lookup(companyId, { pageId: '', storyId: r.story_id }))?.story_id === ad.story_id)) links.push(r.link);
  }
  if (!links.length) return { ok: true, reason: ad ? 'Es un anuncio de Meta, pero ningún cliente ha llegado por él todavía.' : 'Ningún anuncio del catálogo lleva a esa publicación.', links };
  return { ok: true, reason: '', links };
}

// ───────── Decisión ─────────

interface Candidate { category: string; id: string; name: string; price: number; offers: string; description: string; form_page: string; extra_pages: { page: string }[] | null; active: boolean; origin: string }
const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
const pagesOf = (p: Candidate) => [p.form_page, ...(p.extra_pages ?? []).map((x) => x.page)].filter(Boolean);

export interface Outcome { decision: 'auto' | 'sugerido' | 'nuevo' | 'nada'; productName: string }

interface Decision { decision: Outcome['decision']; productId: string | null; productName: string; page: string; confidence: string; reason: string; cost: number; /** No se pudo revisar por ahora: se intenta otra vez después. */ retry: boolean }
async function decide(companyId: string, link: string, ad: Found, autoAssign: boolean, sure = false, lineId = ''): Promise<Decision> {
  const none = (reason: string, retry = false): Decision => ({ decision: 'nada', productId: null, productName: '', page: '', confidence: '', reason, cost: 0, retry });
  if (ad.status === 'no_encontrado') return none(`No se encontró el anuncio en las cuentas de Meta conectadas.${ad.note ? ` Al preguntarle a Meta por el enlace: ${ad.note}` : ''}`);
  if (!aiReady()) return none('La IA no está conectada.', true);
  if ((await spendOf(companyId)).overBudget) return none('Se alcanzó el límite de gasto de la IA de hoy: se revisa mañana.', true);
  const products = (await db.query<Candidate>(
    `SELECT id, name, category, price, offers, description, form_page, extra_pages, active, origin FROM athena_products WHERE company_id = $1 AND (active OR origin = 'anuncio') ORDER BY active DESC, created_at`,
    [companyId],
  )).rows;
  const m = await matchAdToProduct(await aiFor(companyId), BASE_MODEL, { pageName: ad.pageName, text: ad.body }, products.map((p) => ({ name: p.name, price: p.price, offers: p.offers, description: p.description, pages: pagesOf(p), draft: !p.active })), sure);
  const cost = costUsd(BASE_MODEL, m.usage);
  await recordSpend(companyId, 'anuncio', BASE_MODEL, m.usage);
  const product = m.product ? products[m.product - 1] : undefined;
  if (product && sure && (ad.status === 'leido' || ad.status === 'chat')) {
    const offered = await offeredByLink(companyId, link, lineId);
    const options = products.map((p) => ({ ...p, inLine: !offered || pagesOf(p).some((x) => offered.has(x)) }));
    // El mensaje del cliente dice menos que el anuncio («pantalones cargo por $89.900» sirve para dos pantalones de ese precio):
    // compite todo lo encendido que nombre, aunque la IA no lo haya puesto entre los parecidos.
    const named = ad.status === 'chat' ? options.filter((x) => x.active && namesProduct(ad.body, [x])) : [];
    const pick = pickProduct(ad.body, options[m.product! - 1], [...new Set([...m.others.flatMap((n) => options[n - 1] ?? []), ...named])]);
    const p = pick.product;
    const page = pagesOf(p).find((x) => plain(x) === plain(m.page)) ?? '';
    const reason = pick.fit === 'distinto' ? `${priceWarning(ad.body, p)} ${m.reason}`.trim() : p.id === product.id ? m.reason : `El precio del anuncio es el de «${p.name}». ${m.reason}`.trim();
    // Lo único que no se asigna: algo apenas parecido y con otro precio, o un mensaje de cliente que sirve igual para dos productos.
    const doubtful = (m.confidence === 'baja' && pick.fit !== 'igual') || (ad.status === 'chat' && !pick.clear);
    const base = { productId: p.id, productName: p.name, page, confidence: m.confidence, reason, cost, retry: false };
    if (doubtful || !autoAssign) return { ...base, decision: 'sugerido' };
    await assignAd(companyId, link, p.id, page);
    return { ...base, decision: 'auto' };
  }
  if (product) {
    // La página tiene que ser una de las del producto; si no, queda la principal.
    const page = pagesOf(product).find((x) => plain(x) === plain(m.page)) ?? '';
    // Sin texto del anuncio (solo la página) nunca se asigna solo.
    if (m.confidence === 'alta' && ad.status === 'leido' && autoAssign) {
      await assignAd(companyId, link, product.id, page);
      return { decision: 'auto', productId: product.id, productName: product.name, page, confidence: m.confidence, reason: m.reason, cost, retry: false };
    }
    return { decision: 'sugerido', productId: product.id, productName: product.name, page, confidence: m.confidence, reason: m.reason, cost, retry: false };
  }
  if (m.fresh && ad.status === 'leido' && autoAssign) {
    const fresh = m.fresh;
    // Algo que no está en el catálogo: un borrador apagado, con el texto del anuncio, para que alguien lo revise y lo encienda.
    // De a uno por empresa: si llegan a la vez dos anuncios del mismo producto nuevo, el segundo usa el borrador del primero.
    return serial(companyId, async () => {
      const same = (await db.query<{ id: string; name: string; form_page: string }>(`SELECT id, name, form_page FROM athena_products WHERE company_id = $1 ORDER BY created_at`, [companyId])).rows.find((p) => plain(p.name) === plain(fresh.name));
      if (same) {
        await assignAd(companyId, link, same.id);
        return { decision: 'nuevo' as const, productId: same.id, productName: same.name, page: same.form_page, confidence: m.confidence, reason: m.reason || 'Es el mismo producto nuevo de otro anuncio.', cost, retry: false };
      }
      const formPage = products.flatMap(pagesOf).find((x) => ad.pageName && (plain(ad.pageName).includes(plain(x)) || plain(x).includes(plain(ad.pageName)))) ?? '';
      const created = (await db.query<{ id: string }>(
        `INSERT INTO athena_products (company_id, name, description, price, offers, active, category, ad_links, line_ids, form_page, welcome_message, extra_pages, origin)
         VALUES ($1, $2, $3, $4, $5, false, '', '[]'::jsonb, '[]'::jsonb, $6, '', '[]'::jsonb, 'anuncio') RETURNING id`,
        [companyId, fresh.name, ad.body.slice(0, 1000), fresh.price, fresh.offers, formPage],
      )).rows[0];
      await assignAd(companyId, link, created.id);
      await audit(db, { companyId, actorName: 'Athena', action: 'athena.producto_borrador', entityType: 'producto', entityId: created.id, summary: `Creó el borrador «${fresh.name}» a partir del anuncio ${link}` });
      return { decision: 'nuevo' as const, productId: created.id, productName: fresh.name, page: formPage, confidence: m.confidence, reason: m.reason || 'El anuncio vende algo que no está en el catálogo.', cost, retry: false };
    });
  }
  return none(m.reason || 'No se pudo decidir de qué producto es.');
}

/** Las páginas que atienden las líneas por las que ha llegado este anuncio; nulo si alguna ofrece todo el catálogo o no se sabe. */
async function offeredByLink(companyId: string, link: string, lineId: string): Promise<Set<string> | null> {
  const { rows } = await db.query<{ form_pages: string[] }>(
    `SELECT l.form_pages FROM athena_lines l WHERE l.company_id = $1 AND (l.id::text = $3 OR EXISTS (SELECT 1 FROM athena_ad_sightings a WHERE a.company_id = $1 AND a.link = $2 AND a.line_id = l.id))`,
    [companyId, link, lineId],
  );
  if (!rows.length || rows.some((r) => !r.form_pages?.length)) return null;
  return new Set(rows.flatMap((r) => r.form_pages));
}

/** Mensajes que ya se le mostraron a la IA sin que decidiera: no se le vuelve a preguntar (ni a pagar) por lo mismo. */
const askedMessages = new Set<string>();
/**
 * La última opción: el mensaje que el anuncio le deja escrito al cliente. Se mira el del chat que acaba de llegar y los de
 * otros chats del mismo anuncio. Vacío si ninguno dice qué se vende.
 */
async function messageOf(companyId: string, link: string, current = ''): Promise<string> {
  const products = (await db.query<{ id: string; name: string; category: string; price: number; offers: string; active: boolean }>(`SELECT id, name, category, price, offers, active FROM athena_products WHERE company_id = $1 AND active`, [companyId])).rows;
  // El mensaje del cliente que venía con el anuncio es el que sigue a la nota «Llegó desde el anuncio…».
  const before = (await db.query<{ body: string }>(
    `SELECT m.body FROM (SELECT id FROM athena_conversations WHERE company_id = $1 AND ad_link = $2 AND NOT is_test ORDER BY created_at DESC LIMIT 40) c
       JOIN LATERAL (SELECT n.created_at FROM athena_messages n WHERE n.conversation_id = c.id AND n.role = 'sistema' AND n.meta->>'adLink' = $2 ORDER BY n.created_at DESC LIMIT 1) n ON true
       JOIN LATERAL (SELECT x.body FROM athena_messages x WHERE x.conversation_id = c.id AND x.role = 'cliente' AND x.created_at >= n.created_at ORDER BY x.created_at LIMIT 1) m ON true`,
    [companyId, link],
  )).rows.map((r) => r.body);
  return adMessage([...(current ? [current] : []), ...before], products);
}

const locks = new Map<string, Promise<unknown>>();
/** Corre de a uno por clave. */
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (locks.get(key) ?? Promise.resolve()).then(fn, fn);
  locks.set(key, next.catch(() => undefined));
  return next;
}

/** Cada cuánto se vuelve a buscar un anuncio que no se encontró en Meta (hasta 4 veces). */
const RETRY_SECONDS = Number(process.env.ATHENA_AD_RETRY_SECONDS) || 5 * 3600;

/** El chat que acaba de llegar por el anuncio: lo que escribió el cliente y por cuál línea. */
export interface FromChat { text?: string; lineId?: string }

const inFlight = new Map<string, Promise<Outcome | null>>();
/**
 * Averigua de qué producto es un anuncio y, según lo seguro que esté, lo asigna, lo sugiere o crea un borrador.
 * No hace nada si el anuncio ya tiene producto o ya se revisó (salvo `force`). Dos chats del mismo anuncio a la vez esperan la misma revisión.
 */
export function processAd(companyId: string, link: string, force = false, chat: FromChat = {}): Promise<Outcome | null> {
  const key = `${companyId}|${link}`;
  const running = inFlight.get(key);
  if (running) return running;
  const job = (async (): Promise<Outcome | null> => {
    const row = (await db.query<{ auto_assign: boolean; ok: boolean }>(`SELECT auto_assign, failing_since IS NULL AS ok FROM athena_meta WHERE company_id = $1`, [companyId])).rows[0];
    const sure = await isSure(companyId);
    // Sin Meta (o con Meta caído) solo se sigue si la empresa pidió asignar sin dudar: queda el mensaje del cliente.
    const meta = row?.ok ? row : null;
    if ((!meta && !sure) || (await isAssigned(companyId, link))) return null;
    const autoAssign = row?.auto_assign ?? true;
    const prev = (await db.query<{ status: string; tries: number; decision: string; old: boolean }>(`SELECT status, tries, decision, checked_at < now() - make_interval(secs => $3) AS old FROM athena_ad_info WHERE company_id = $1 AND link = $2`, [companyId, link, RETRY_SECONDS])).rows[0];
    // Lo que falló se reintenta; lo que no se encontró o solo se supo la página, también, pero dejando pasar unas horas (puede ser un anuncio recién creado).
    const again = prev && prev.tries < 4 && (prev.status === 'error' || (['no_encontrado', 'sin_texto', 'chat'].includes(prev.status) && ['nada', 'sugerido'].includes(prev.decision) && prev.old));
    // Un anuncio que no se pudo leer puede resolverse con el mensaje de un chat nuevo, sin esperar a volver a preguntarle a Meta.
    const wait = Boolean(prev) && !force && !(again && meta);
    if (wait && (!sure || !['no_encontrado', 'sin_texto', 'error', 'chat'].includes(prev!.status) || !['', 'nada', 'sugerido'].includes(prev!.decision))) return null;
    let asked = '';
    let ad: Found;
    try {
      let failed: unknown = null;
      const read = meta && !wait ? await readAd(companyId, link).catch((err) => { if (!sure) throw err; failed = err; return null; }) : null;
      const body = sure && read?.status !== 'leido' ? await messageOf(companyId, link, chat.text) : '';
      const key = `${companyId}|${link}|${body}`;
      if (body && (force || !askedMessages.has(key))) {
        askedMessages.add(key);
        asked = key;
        ad = { status: 'chat', pageName: '', body };
      } else if (read) ad = read;
      else if (failed) throw failed;
      else return null;
    } catch (err) {
      await db.query(
        `INSERT INTO athena_ad_info (company_id, link, status, reason, tries) VALUES ($1, $2, 'error', $3, 1)
         ON CONFLICT (company_id, link) DO UPDATE SET status = 'error', reason = $3, tries = athena_ad_info.tries + 1, checked_at = now()`,
        [companyId, link, (err as Error).message.slice(0, 200)],
      );
      return null;
    }
    let d: Decision;
    try {
      d = await decide(companyId, link, ad, autoAssign, sure, chat.lineId);
    } catch (err) {
      d = { decision: 'nada', productId: null, productName: '', page: '', confidence: '', reason: `La IA no pudo revisarlo (${(err as Error).message.slice(0, 100)}).`, cost: 0, retry: true };
    }
    // Sin IA, sin saldo o con la IA fallando, se reintenta después; lo demás queda decidido.
    const retry = d.retry;
    if (retry && asked) askedMessages.delete(asked);
    await db.query(
      `INSERT INTO athena_ad_info (company_id, link, page_name, body, status, decision, product_id, page, confidence, reason, tries) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1)
       ON CONFLICT (company_id, link) DO UPDATE SET page_name = $3, body = $4, status = $5, decision = $6, product_id = $7, page = $8, confidence = $9, reason = $10, tries = athena_ad_info.tries + 1, checked_at = now()`,
      [companyId, link, ad.pageName, ad.body.slice(0, 4000), retry ? 'error' : ad.status, d.decision, d.productId, d.page, d.confidence, d.reason],
    );
    if (d.decision === 'auto') await audit(db, { companyId, actorName: 'Athena', action: 'athena.anuncio_asignado', entityType: 'anuncio', summary: `Asignó el anuncio ${link} a «${d.productName}» por ${ad.status === 'chat' ? 'el mensaje con el que llega el cliente' : 'el texto del anuncio'}`, metadata: { link, cost: d.cost } });
    return { decision: d.decision, productName: d.productName };
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
}

/**
 * Para la lectura de un chat: si llegó por un anuncio sin producto, se intenta saber cuál es antes de responder.
 * `chat` es el que acaba de llegar por ese anuncio. Espera como mucho `ms`; si tarda más, la revisión sigue sola y sirve para los siguientes chats.
 */
export async function ensureAd(companyId: string, link: string, ms = 20_000, chat: FromChat = {}): Promise<void> {
  if (!link || !((await isConnected(companyId)) || (await isSure(companyId)))) return;
  const job = processAd(companyId, link, false, chat).catch(() => null);
  await Promise.race([job, new Promise((r) => setTimeout(r, ms))]);
}

// ───────── Revisión de los pendientes ─────────

const reviewing = new Set<string>();
/** Los anuncios por los que han llegado clientes en el último mes y siguen sin producto. */
async function pendingLinks(companyId: string, limit: number, retryOnly = false, sure = false): Promise<string[]> {
  return (await db.query<{ link: string }>(
    `SELECT a.link FROM athena_ad_sightings a
       LEFT JOIN athena_ad_info i ON i.company_id = a.company_id AND i.link = a.link
      WHERE a.company_id = $1 AND a.seen_at >= now() - interval '30 days'
        AND NOT EXISTS (SELECT 1 FROM athena_products p WHERE p.company_id = a.company_id AND p.ad_links ? a.link)
        AND (i.link IS NULL OR (i.status = 'error' AND i.tries < 4)
             OR (i.status IN ('no_encontrado', 'sin_texto', 'chat') AND i.decision IN ('nada', 'sugerido') AND i.tries < 4 AND i.checked_at < now() - make_interval(secs => ${RETRY_SECONDS})) ${retryOnly ? '' : `OR i.decision ${sure ? "IN ('nada', 'sugerido')" : "= 'nada'"}`})
      GROUP BY a.link ORDER BY max(a.seen_at) DESC LIMIT $2`,
    [companyId, limit],
  )).rows.map((r) => r.link);
}

/** Lee todos los anuncios de nuevo y revisa los que están sin producto. Corre en segundo plano; el avance queda en el estado. */
export async function reviewAll(companyId: string): Promise<{ assigned: number; suggested: number; drafts: number; left: number } | null> {
  if (reviewing.has(companyId)) return null;
  reviewing.add(companyId);
  const tally = { assigned: 0, suggested: 0, drafts: 0, left: 0 };
  try {
    const sure = await isSure(companyId);
    // Asignar sin dudar no depende de Meta: si la lectura falla, se sigue con lo que haya.
    let broken = false;
    await syncCreatives(companyId).catch((err) => { if (!sure) throw err; broken = true; });
    const links = await pendingLinks(companyId, 300, false, sure);
    let n = 0;
    const queue = [...links];
    const worker = async () => {
      for (let link = queue.shift(); link; link = queue.shift()) {
        const out = await processAd(companyId, link, true).catch(() => null);
        n++;
        if (out?.decision === 'auto') tally.assigned++;
        else if (out?.decision === 'sugerido') tally.suggested++;
        else if (out?.decision === 'nuevo') tally.drafts++;
        else tally.left++;
        if (n % 5 === 0 && !broken) await db.query(`UPDATE athena_meta SET status = $2 WHERE company_id = $1`, [companyId, `Revisando anuncios sin producto: ${n} de ${links.length}…`]);
      }
    };
    await Promise.all(Array.from({ length: 3 }, worker));
    // Si Meta falló, en el estado se queda el motivo: esto no lo da por arreglado.
    if (!broken) await noteResult(companyId, null, links.length
      ? `Revisados ${links.length} anuncio(s) sin producto: ${tally.assigned} asignado(s), ${tally.suggested} sugerido(s), ${tally.drafts} borrador(es) nuevo(s), ${tally.left} sin resolver.`
      : 'No había anuncios sin producto por revisar.');
    return tally;
  } catch (err) {
    if (!(err instanceof MetaError)) await noteResult(companyId, err);
    return null;
  } finally {
    reviewing.delete(companyId);
  }
}

/** Cada cuánto se prueba otra vez un permiso que Meta rechazó: a veces lo bloquea por un tiempo y vuelve a servir solo. */
const FAILING_RETRY_MS = (Number(process.env.META_FAILING_RETRY_SECONDS) || 6 * 3600) * 1000;
const failingTriedAt = new Map<string, number>();

/** Tarea periódica: anuncios que llegaron sin producto y no alcanzaron a revisarse, y una lectura completa cada seis horas. */
export async function tick(): Promise<void> {
  const down = (await db.query<{ company_id: string }>(`SELECT company_id FROM athena_meta WHERE failing_since IS NOT NULL`)).rows;
  for (const { company_id: id } of down) {
    if (reviewing.has(id) || Date.now() - (failingTriedAt.get(id) ?? 0) < FAILING_RETRY_MS) continue;
    failingTriedAt.set(id, Date.now());
    // Si vuelve a servir, la lectura le quita la marca y sigue como siempre; si no, queda anotado el motivo.
    await syncCreatives(id).then(() => { connectedCache.delete(id); }).catch(() => undefined);
  }
  const { rows } = await db.query<{ company_id: string; stale: boolean }>(`SELECT company_id, (synced_at IS NULL OR synced_at < now() - interval '6 hours') AS stale FROM athena_meta WHERE failing_since IS NULL`);
  for (const r of rows) {
    if (reviewing.has(r.company_id)) continue;
    try {
      if (r.stale) await syncCreatives(r.company_id, false, true);
      for (const link of await pendingLinks(r.company_id, 20, true)) await processAd(r.company_id, link).catch(() => null);
    } catch {
      // queda anotado en el estado de la conexión
    }
  }
}

// ───────── Gasto del día (para el costo por venta del reporte) ─────────

/** Página de Facebook de cada anuncio. No cambia, así que se guarda mientras el servidor esté arriba. */
const adPage = new Map<string, string>();

export interface PageSpend { pageId: string; name: string; spend: number }

/**
 * Último gasto leído de cada cuenta (por empresa y día). Si Meta pide esperar en una cuenta, se usa lo último que se leyó
 * de ella hoy en vez de quedarse sin costo: el número queda un poco atrás, pero el reporte sale completo.
 */
const lastSpend = new Map<string, { day: string; accounts: { id: string; currency?: string }[]; byAccount: Map<string, { ads: Map<string, number>; at: Date }> }>();

/**
 * Lo gastado en un día (fecha local «2026-12-13») en cada página de Facebook, sumando todas las cuentas publicitarias
 * que alcanza el permiso. Solo lee. Nulo si la empresa no tiene Meta conectado.
 */
export async function spendByPage(companyId: string, day: string): Promise<{ pages: PageSpend[]; currency: string; behind: { accounts: number; since: Date | null }; missing: number } | null> {
  const token = await tokenOf(companyId);
  if (!token) return null;
  let memo = lastSpend.get(companyId);
  if (memo && memo.day !== day) memo = undefined;
  // La lista de cuentas casi no cambia: si Meta pide esperar justo ahí, sirve la de la vuelta anterior.
  let accounts: { id: string; currency?: string }[];
  try {
    accounts = (await every<{ account_id?: string; id?: string; currency?: string }>(token, '/me/adaccounts', { fields: 'account_id,currency', limit: '200' }, 5))
      .map((a) => ({ id: String(a.account_id ?? a.id ?? '').replace(/^act_/, ''), currency: a.currency })).filter((a) => a.id);
  } catch (err) {
    if (!(err instanceof MetaError) || err.kind !== 'red' || !memo) throw err;
    accounts = memo.accounts;
  }
  if (!memo) memo = { day, accounts, byAccount: new Map() };
  memo.accounts = accounts;
  lastSpend.set(companyId, memo);
  const currencies = new Set(accounts.map((a) => a.currency ?? '').filter(Boolean));
  const byAd = new Map<string, number>();
  let behind = 0, since: Date | null = null, missing = 0, firstErr: unknown = null;
  for (const { id } of accounts) {
    let ads: Map<string, number>;
    try {
      const rows = await every<{ ad_id?: string; spend?: string }>(token, `/act_${id}/insights`, {
        level: 'ad', fields: 'ad_id,spend', time_range: JSON.stringify({ since: day, until: day }), limit: '500',
      }, 20);
      ads = new Map();
      for (const r of rows) {
        const n = Number(r.spend);
        if (r.ad_id && n > 0) ads.set(r.ad_id, (ads.get(r.ad_id) ?? 0) + n);
      }
      memo.byAccount.set(id, { ads, at: new Date() });
    } catch (err) {
      // Una cuenta que pide esperar no tumba el resto: se usa lo último que se leyó de ella hoy, si hay.
      if (!(err instanceof MetaError) || err.kind === 'permiso') throw err;
      firstErr ??= err;
      const old = memo.byAccount.get(id);
      if (!old) { missing++; continue; }
      ads = old.ads;
      behind++;
      if (!since || old.at < since) since = old.at;
    }
    for (const [ad, n] of ads) byAd.set(ad, (byAd.get(ad) ?? 0) + n);
  }
  // Si no se pudo leer ninguna cuenta, ni ahora ni antes, no hay costo que mostrar: se dice por qué.
  if (firstErr && missing === accounts.length) throw firstErr;
  // La página de los anuncios que todavía no se conocen, de a 50 por consulta.
  const unknown = [...byAd.keys()].filter((id) => !adPage.has(id));
  for (let i = 0; i < unknown.length; i += 50) {
    const ids = unknown.slice(i, i + 50);
    // Si Meta pide esperar aquí, esos anuncios quedan sin página por ahora y se preguntan en la próxima vuelta.
    const got = await graph<Record<string, { creative?: { effective_object_story_id?: string; object_story_id?: string; object_story_spec?: { page_id?: string } } }>>(
      token, '/', { ids: ids.join(','), fields: 'creative{effective_object_story_id,object_story_id,object_story_spec}' },
    ).catch((err) => { if (err instanceof MetaError && err.kind === 'red') return null; throw err; });
    if (!got) break;
    for (const id of ids) {
      const c = got[id]?.creative;
      const story = c?.effective_object_story_id || c?.object_story_id || '';
      adPage.set(id, (story.includes('_') ? story.slice(0, story.indexOf('_')) : '') || c?.object_story_spec?.page_id || '');
    }
  }
  const spend = new Map<string, number>();
  for (const [ad, n] of byAd) spend.set(adPage.get(ad) ?? '', (spend.get(adPage.get(ad) ?? '') ?? 0) + n);
  // El nombre de cada página: el guardado al leer los anuncios o, si no está, se le pregunta a Meta.
  const ids = [...spend.keys()].filter(Boolean);
  const names = new Map((await db.query<{ page_id: string; name: string }>(
    `SELECT page_id, name FROM athena_meta_pages WHERE company_id = $1 AND page_id = ANY($2) AND name <> ''`, [companyId, ids],
  )).rows.map((r) => [r.page_id, r.name]));
  for (const id of ids.filter((x) => !names.has(x))) {
    const p = await graph<{ name?: string }>(token, `/${id}`, { fields: 'name' }).catch(() => ({ name: '' }));
    if (!p.name) continue;
    names.set(id, p.name);
    await db.query(`INSERT INTO athena_meta_pages (company_id, page_id, name) VALUES ($1, $2, $3) ON CONFLICT (company_id, page_id) DO UPDATE SET name = $3`, [companyId, id, p.name.slice(0, 120)]);
  }
  return {
    pages: [...spend].map(([pageId, n]) => ({ pageId, name: names.get(pageId) ?? '', spend: Math.round(n * 100) / 100 })),
    currency: currencies.size === 1 ? [...currencies][0] : currencies.size ? 'varias' : '',
    behind: { accounts: behind, since }, missing,
  };
}
