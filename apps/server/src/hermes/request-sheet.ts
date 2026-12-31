// Hermes · hoja de novedades de LogiGho: llena la columna «SOLICITUD» de las filas nuevas según lo que respondió el cliente.
// Lo normal es que la persona lo pida desde su Claude, vea qué se pondría y lo apruebe (mcp/novelties.ts). También puede
// llenarse solo cada 10 minutos, si se enciende con HOJA_NOVEDADES_MODO.
// La hoja es de LogiGho: solo se escribe esa columna, solo donde está vacía y solo en la pestaña del mes. Nunca se borra ni
// se cambia lo que ya tiene. Las devoluciones no se escriben solas: LogiGho actúa con lo que lee ahí y una persona las confirma.
// Apagado si falta HOJA_NOVEDADES_ID, HOJA_NOVEDADES_EMPRESA o GOOGLE_CUENTA_SERVICIO (el JSON). HOJA_NOVEDADES_MODO es solo
// para el llenado solo: «prueba» anota en el registro lo que pondría; «activo» escribe; sin ella no corre.
import { createSign } from 'node:crypto';
import { db } from '../db/db.ts';
import { NOVELTY_JOINS, requestOf } from './novelty.ts';
import type { Request } from './novelty.ts';

const tokenUrl = () => process.env.GOOGLE_TOKEN_URL ?? 'https://oauth2.googleapis.com/token';
const sheetsUrl = () => (process.env.GOOGLE_SHEETS_URL ?? 'https://sheets.googleapis.com').replace(/\/+$/, '');
const HEADER_ROWS = 5;
/** Las opciones tal como están en la lista de la hoja. La primera lleva un espacio al final: sin él no toma su color. */
const OPTION: Record<Request, string> = { 'VOLVER A OFRECER': 'VOLVER A OFRECER ', 'DEVOLVER AL REMITENTE': 'DEVOLVER AL REMITENTE', 'CIERRE LOGÍSTICO': 'CIERRE LOGÍSTICO', PQR: 'PQR' };

interface Config { id: string; company: string; email: string; key: string; auto: '' | 'prueba' | 'activo' }
function config(): Config | null {
  const { HOJA_NOVEDADES_ID: id, HOJA_NOVEDADES_EMPRESA: company, HOJA_NOVEDADES_MODO: mode, GOOGLE_CUENTA_SERVICIO: raw } = process.env;
  if (!id || !company || !raw) return null;
  let account: { client_email?: string; private_key?: string };
  try { account = JSON.parse(raw); } catch { throw new Error('GOOGLE_CUENTA_SERVICIO no es un JSON válido.'); }
  if (!account.client_email || !account.private_key) throw new Error('GOOGLE_CUENTA_SERVICIO no trae el correo o la clave.');
  return { id, company, email: account.client_email, key: account.private_key, auto: mode === 'prueba' || mode === 'activo' ? mode : '' };
}

let token = { value: '', until: 0, email: '' };
async function accessToken(c: Config): Promise<string> {
  if (token.email === c.email && token.until > Date.now()) return token.value;
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claim = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: c.email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const signature = createSign('RSA-SHA256').update(claim).sign(c.key, 'base64url');
  const res = await fetch(tokenUrl(), { method: 'POST', signal: AbortSignal.timeout(20_000), body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${signature}` }) });
  const body = await res.json().catch(() => ({})) as { access_token?: string };
  if (!res.ok || !body.access_token) throw new Error(`Google no aceptó la cuenta de servicio (HTTP ${res.status}).`);
  token = { value: body.access_token, until: Date.now() + 50 * 60_000, email: c.email };
  return token.value;
}

async function google<T>(c: Config, path: string, body?: object): Promise<T> {
  const res = await fetch(`${sheetsUrl()}/v4/spreadsheets/${encodeURIComponent(c.id)}${path}`, {
    method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(30_000), body: body && JSON.stringify(body),
    headers: { authorization: `Bearer ${await accessToken(c)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
  });
  if (!res.ok) throw new Error(`La hoja de novedades respondió HTTP ${res.status}.`);
  return await res.json() as T;
}

const quote = (title: string) => `'${title.replace(/'/g, "''")}'`;
const read = async (c: Config, range: string): Promise<string[][]> => (await google<{ values?: string[][] }>(c, `/values/${encodeURIComponent(range)}`)).values ?? [];
const clean = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
const letter = (i: number): string => (i < 26 ? '' : letter(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

/** La pestaña del mes: la primera visible que tenga las columnas «# GUIA» y «SOLICITUD». */
interface Tab { title: string; first: number; guide: number; request: number }
async function currentTab(c: Config): Promise<Tab> {
  const { sheets = [] } = await google<{ sheets?: { properties: { title: string; hidden?: boolean } }[] }>(c, '?fields=sheets.properties(title,hidden)');
  for (const { properties: { title, hidden } } of sheets) {
    if (hidden) continue;
    const top = await read(c, `${quote(title)}!A1:Z${HEADER_ROWS}`);
    const row = top.findIndex((r) => r.some((x) => clean(x) === '# GUIA') && r.some((x) => clean(x) === 'SOLICITUD'));
    if (row >= 0) return { title, first: row + 2, guide: top[row].findIndex((x) => clean(x) === '# GUIA'), request: top[row].findIndex((x) => clean(x) === 'SOLICITUD') };
  }
  throw new Error('La hoja de novedades ya no tiene las columnas «# GUIA» y «SOLICITUD».');
}

const guideOf = (s: unknown) => String(s ?? '').replace(/\D/g, '').replace(/^0+/, '');

export interface SheetRow { row: number; guide: string }
/** Las filas con guía y sin solicitud. */
async function emptyRows(c: Config, tab: Tab): Promise<SheetRow[]> {
  const rows = await read(c, `${quote(tab.title)}!A${tab.first}:${letter(Math.max(tab.guide, tab.request))}`);
  return rows.map((r, i) => ({ row: tab.first + i, guide: guideOf(r[tab.guide]), request: String(r[tab.request] ?? '').trim() }))
    .filter((r) => r.guide.length >= 7 && !r.request).map(({ row, guide }) => ({ row, guide }));
}

/** Escribe solo donde la fila sigue teniendo esa guía y sigue vacía: se vuelve a leer justo antes. Devuelve lo que sí se escribió. */
async function writeRows<T extends SheetRow & { request: Request }>(c: Config, tab: Tab, rows: T[]): Promise<T[]> {
  const still = new Set((await emptyRows(c, tab)).map((r) => `${r.row}|${r.guide}`));
  const fill = rows.filter((r) => still.has(`${r.row}|${r.guide}`));
  if (fill.length) await google(c, '/values:batchUpdate', { valueInputOption: 'RAW', data: fill.map((r) => ({ range: `${quote(tab.title)}!${letter(tab.request)}${r.row}`, values: [[OPTION[r.request]]] })) });
  return fill;
}

const noteOrder = (id: string, request: Request, actor: string) =>
  db.query(`INSERT INTO hermes_events (company_id, order_id, type, detail, actor) SELECT company_id, id, 'solicitud_hoja', $2, $3 FROM hermes_orders WHERE id = $1`, [id, `Se puso «${request}» en la hoja de novedades de LogiGho`, actor]);

/** La hoja conectada de una empresa, o null si no tiene. */
const sheetFor = (company: string): Config | null => { const c = config(); return c && c.company === company ? c : null; };
export const hasSheet = (company: string): boolean => sheetFor(company) !== null;

/** Las filas nuevas sin solicitud, para que la persona vea qué se pondría. */
export async function pendingRows(company: string): Promise<{ tab: string; rows: SheetRow[] }> {
  const c = sheetFor(company);
  if (!c) throw new Error('Esa empresa no tiene hoja de novedades conectada.');
  const tab = await currentTab(c);
  return { tab: tab.title, rows: await emptyRows(c, tab) };
}

/** Escribe las solicitudes que la persona aprobó. Devuelve las filas que sí se escribieron. */
export async function writeApproved(company: string, rows: { row: number; guide: string; request: Request; orderId: string | null }[], actor: string): Promise<number[]> {
  const c = sheetFor(company);
  if (!c) throw new Error('Esa empresa no tiene hoja de novedades conectada.');
  const done = await writeRows(c, await currentTab(c), rows);
  for (const r of done) if (r.orderId) await noteOrder(r.orderId, r.request, actor);
  return done.map((r) => r.row);
}

/** Las guías de la lista que hoy están en novedad y a las que hay que volver a ofrecer. */
async function toOffer(company: string, guides: string[]): Promise<Map<string, string>> {
  const { rows } = await db.query<{ id: string; guide: string; choice: string | null; incident: string | null; incident_at: Date | null; said_at: Date | null; guide_platform: string; operator_state: string }>(
    `SELECT o.id, ltrim(regexp_replace(o.tracking_number, '\\D', '', 'g'), '0') AS guide, n.choice, n.incident, n.incident_at, d.said_at, o.guide_platform, o.operator_state
       FROM hermes_orders o JOIN core_companies c ON c.id = o.company_id ${NOVELTY_JOINS}
      WHERE c.name = $1 AND o.status = 'novedad' AND ltrim(regexp_replace(o.tracking_number, '\\D', '', 'g'), '0') = ANY($2::text[])`, [company, guides]);
  return new Map(rows.filter((o) => requestOf(o).request === 'VOLVER A OFRECER').map((o) => [o.guide, o.id]));
}

/** Filas vacías vistas en la pasada anterior: a una recién agregada se le da una pasada, por si la persona la está llenando. */
let waiting = new Set<string>();
let running = false;

export async function fillRequests(log: (line: string) => void = console.log): Promise<{ written: string[]; proposed: string[] }> {
  const none = { written: [], proposed: [] };
  const c = config();
  if (!c?.auto || running) return none;
  running = true;
  try {
    const tab = await currentTab(c);
    const key = (r: SheetRow) => `${tab.title}|${r.row}|${r.guide}`;
    const seen = await emptyRows(c, tab);
    const ready = seen.filter((r) => waiting.has(key(r)));
    waiting = new Set(seen.map(key));
    if (!ready.length) return none;
    const offer = await toOffer(c.company, [...new Set(ready.map((r) => r.guide))]);
    const fill = ready.filter((r) => offer.has(r.guide));
    if (!fill.length) return none;
    if (c.auto === 'prueba') {
      log(`Hoja de novedades (prueba): pondría «VOLVER A OFRECER» en ${fill.map((r) => `fila ${r.row} (${r.guide})`).join(', ')}`);
      return { written: [], proposed: fill.map((r) => r.guide) };
    }
    const done = await writeRows(c, tab, fill.map((r) => ({ ...r, request: 'VOLVER A OFRECER' as const })));
    for (const r of done) { waiting.delete(key(r)); await noteOrder(offer.get(r.guide)!, r.request, 'Hermes'); }
    if (done.length) log(`Hoja de novedades: «VOLVER A OFRECER» en ${done.length} filas`);
    return { written: done.map((r) => r.guide), proposed: [] };
  } finally { running = false; }
}
