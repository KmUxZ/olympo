// Reporte de ventas del día por página (Athena, vendedores y total), como imagen en un grupo de Telegram.
// - Sale solo cada hora, de 6 a. m. a 10 p. m. (hora de Colombia), y cuando alguien escribe /reporte en el grupo.
// - Lo que reportan los vendedores se pega en el grupo empezando por /ventas («VENTAS THE BASIC: 5») y sale en la
//   columna «Reportado», al lado de lo que ya hay en las hojas.
// Las hojas se leen como las ve cualquiera con el enlace. Nada privado va en el código: el token del bot, el grupo y las
// hojas llegan por variables del servidor (TELEGRAM_TOKEN, TELEGRAM_CHAT, HOJAS_VENTAS). Si falta alguna, esto queda apagado.
// El reporte solo lleva cantidades: ni nombres, ni celulares, ni direcciones de clientes.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { db } from '../db/db.ts';
import { localParts, startOfLocalDay } from '../core/time.ts';
import { docsBase } from './gforms.ts';
import { parseCsv, phoneKey } from './sheet-check.ts';

const TZ = 'America/Bogota';
/** Horas (locales) en que sale solo, y el minuto desde el que sale: a las y cinco ya entraron las ventas de la hora. */
const FIRST_HOUR = 6, LAST_HOUR = 22, AT_MINUTE = 5;
/** Los reportes pegados en el grupo con menos de estos minutos entre uno y otro cuentan como una sola tanda. */
const BATCH_MS = 15 * 60_000;
/** Un comando que llegó hace más de esto no se contesta: es uno viejo que Telegram volvió a entregar tras un reinicio. */
const FRESH_MS = 3 * 60_000;
const SHEET_NAMES = ['País y Bogotá', 'Oficina'];
/** Páginas que los vendedores escriben de varias formas. */
const ALIAS: Record<string, string> = {
  'Basico Club': 'Basicos Club', 'Basicas Club': 'Basicos Club', 'Basico Store': 'Basicas Store', 'Oulet Colombia': 'Outlet Colombia',
  'Estampadas': 'Estampados', 'Hoodies': 'Hoodies Store', 'Ahorro Express Nike': 'Ahorro Express', 'Femme': 'Femme Collection',
};

type Tally = Map<string, number>;
const add = (t: Tally, k: string, n = 1) => t.set(k, (t.get(k) ?? 0) + n);
const sum = (t: Tally) => [...t.values()].reduce((a, b) => a + b, 0);

export interface SalesReport {
  day: { year: number; month: number; day: number };
  /** «5:41 p. m.» */
  cut: string;
  athena: Tally;
  sellers: Tally;
  bySheet: { name: string; athena: number; sellers: number }[];
  /** Celulares que aparecen en más de una venta del día. */
  repeated: number;
  /** Hora de la última fila («17:38»). */
  lastRow: string;
  /** Lo que reportaron los vendedores en el grupo. Vacío si hoy no han pegado nada. */
  reported: Tally;
  reportedAt: string;
}

interface Settings { token: string; chat: string; sheets: { name: string; id: string; gid: string }[] }

/** Lo que hace falta para que el reporte funcione, o nulo si no está configurado (así queda apagado sin romper nada). */
export function settings(): Settings | null {
  const token = (process.env.TELEGRAM_TOKEN ?? '').trim();
  const chat = (process.env.TELEGRAM_CHAT ?? '').trim();
  // HOJAS_VENTAS trae las dos hojas separadas por coma, País y Bogotá primero: «id:pestaña,id».
  const parts = (process.env.HOJAS_VENTAS ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token) || !/^-?\d+$/.test(chat)) return null;
  if (parts.length !== 2 || !parts.every((p) => /^[A-Za-z0-9_-]{20,}(:\d+)?$/.test(p))) return null;
  return { token, chat, sheets: parts.map((p, i) => ({ name: SHEET_NAMES[i], id: p.split(':')[0], gid: p.split(':')[1] ?? '' })) };
}

/** «THE BASIC» → «The Basic», con el nombre único de la página si se escribe de varias formas. */
export function pageName(raw: string): string {
  const clean = raw.split(/\s+/).filter(Boolean).join(' ').toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
  return ALIAS[clean] ?? clean;
}

/** «5:41 p. m.» */
export function clock(at: Date): string {
  const p = localParts(TZ, at);
  return `${p.hour % 12 || 12}:${String(p.minute).padStart(2, '0')} ${p.hour < 12 ? 'a. m.' : 'p. m.'}`;
}

/** Cuenta las filas de una hoja (la primera es la de títulos) por página, separando las de Athena de las de los vendedores. */
export function countRows(rows: string[][], into: { athena: Tally; sellers: Tally; phones: Tally }): { athena: number; sellers: number; lastRow: string } {
  const head = (rows[0] ?? []).map((c) => c.toUpperCase());
  const col = (...prefixes: string[]) => head.findIndex((c) => prefixes.some((p) => c.startsWith(p)));
  const seller = col('VENDEDOR'), page = col('PÁGINA', 'PAGINA'), p1 = col('CELULAR 1'), p2 = col('CELULAR 2');
  if (seller < 0 || page < 0) throw new Error('hoja_sin_columnas');
  let athena = 0, sellers = 0, lastRow = '';
  for (const row of rows.slice(1)) {
    if (!row.some((c) => c.trim())) continue;
    const name = pageName(row[page] ?? '') || 'Sin página';
    const isAthena = (row[seller] ?? '').trim().toLowerCase() === 'athena';
    add(isAthena ? into.athena : into.sellers, name);
    if (isAthena) athena++; else sellers++;
    for (const phone of new Set([p1 >= 0 ? phoneKey(row[p1] ?? '') : '', p2 >= 0 ? phoneKey(row[p2] ?? '') : ''])) if (phone) add(into.phones, phone);
    const time = /\s(\d{1,2}:\d{2})/.exec(row[0] ?? '')?.[1].padStart(5, '0') ?? '';
    if (time > lastRow) lastRow = time;
  }
  return { athena, sellers, lastRow };
}

/** Suma por página las líneas «VENTAS <página>: <número>»; puede venir más de una en la misma línea. */
export function readNotes(text: string): Tally {
  const out: Tally = new Map();
  // El comando no es parte del reporte: si quedara pegado al número de la línea anterior, esa línea se perdería.
  for (const piece of text.replace(/\/ventas(@\w+)?/gi, ' ').toUpperCase().split(/\s+/).join(' ').split(/\bVENTAS?\b/).slice(1)) {
    const m = /^\s*([^:\d]+?)\s*:?\s*(\d{1,4})?\s*$/.exec(piece);
    if (!m?.[2] || !m[1].trim()) continue; // sin número: esa página no lleva ventas
    add(out, pageName(m[1]), Number(m[2]));
  }
  return out;
}

/** De los mensajes /ventas del día, la última tanda: los que se pegaron seguidos. */
export function lastBatch(notes: { at: Date; body: string }[]): { reported: Tally; at: Date | null } {
  const sorted = [...notes].sort((a, b) => a.at.getTime() - b.at.getTime());
  const batch = sorted.slice(-1);
  for (const n of sorted.slice(0, -1).reverse()) {
    if (batch[0].at.getTime() - n.at.getTime() > BATCH_MS) break;
    batch.unshift(n);
  }
  return { reported: readNotes(batch.map((n) => n.body).join(' ')), at: batch.at(-1)?.at ?? null };
}

async function sheetRows(id: string, gid: string, day: string, next: string): Promise<string[][]> {
  const q = new URLSearchParams({ tqx: 'out:csv', headers: '1', tq: `select * where A >= datetime '${day} 00:00:00' and A < datetime '${next} 00:00:00'` });
  if (gid) q.set('gid', gid);
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${docsBase()}/spreadsheets/d/${id}/gviz/tq?${q}`, { redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { 'user-agent': 'Mozilla/5.0', 'accept-language': 'es' } });
      if (res.status !== 200 || !(res.headers.get('content-type') ?? '').includes('csv')) throw new Error('hoja_no_legible');
      return parseCsv(await res.text());
    } catch (err) {
      // El error no lleva la dirección de la hoja: es privada.
      if (attempt >= 1) throw new Error((err as Error).message === 'hoja_no_legible' ? 'hoja_no_legible' : 'hoja_sin_conexion');
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/** Arma el reporte de hoy: lee las dos hojas y lo último que reportaron los vendedores en el grupo. */
export async function buildReport(s: Settings, now = new Date()): Promise<SalesReport> {
  const p = localParts(TZ, now);
  const tallies = { athena: new Map<string, number>(), sellers: new Map<string, number>(), phones: new Map<string, number>() };
  const bySheet: SalesReport['bySheet'] = [];
  let lastRow = '';
  for (const sheet of s.sheets) {
    const n = countRows(await sheetRows(sheet.id, sheet.gid, iso(p.year, p.month, p.day), iso(p.year, p.month, p.day + 1)), tallies);
    bySheet.push({ name: sheet.name, athena: n.athena, sellers: n.sellers });
    if (n.lastRow > lastRow) lastRow = n.lastRow;
  }
  const notes = (await db.query<{ sent_at: Date; body: string }>(
    `SELECT sent_at, body FROM athena_sales_report_notes WHERE chat_id = $1 AND sent_at >= $2 ORDER BY sent_at`, [s.chat, startOfLocalDay(TZ, now)],
  )).rows.map((r) => ({ at: new Date(r.sent_at), body: r.body }));
  const { reported, at } = lastBatch(notes);
  return {
    day: { year: p.year, month: p.month, day: p.day }, cut: clock(now), athena: tallies.athena, sellers: tallies.sellers, bySheet,
    repeated: [...tallies.phones.values()].filter((n) => n > 1).length, lastRow, reported, reportedAt: at ? clock(at) : '',
  };
}

export function caption(r: SalesReport): string {
  const a = sum(r.athena), v = sum(r.sellers);
  return `Ventas ${r.day.day}/${r.day.month} · corte ${r.cut}\nAthena ${a} · Vendedores ${v} · Total ${a + v}${r.reported.size ? `\nReportado por los vendedores: ${sum(r.reported)}` : ''}`;
}

/** El reporte en texto, por si la imagen no se puede dibujar. */
export function asText(r: SalesReport): string {
  const pages = pagesOf(r);
  return `${caption(r)}\n\nPágina: Athena / Vendedores / Total\n${pages.map((k) => `${k}: ${r.athena.get(k) ?? 0} / ${r.sellers.get(k) ?? 0} / ${(r.athena.get(k) ?? 0) + (r.sellers.get(k) ?? 0)}`).join('\n')}`;
}

/** Páginas del reporte, de la que más vende a la que menos. */
function pagesOf(r: SalesReport): string[] {
  const total = (k: string) => (r.athena.get(k) ?? 0) + (r.sellers.get(k) ?? 0);
  return [...new Set([...r.athena.keys(), ...r.sellers.keys(), ...r.reported.keys()])]
    .sort((a, b) => total(b) - total(a) || (r.reported.get(b) ?? 0) - (r.reported.get(a) ?? 0) || a.localeCompare(b));
}

// ── Imagen ────────────────────────────────────────────────────────────────────────────────────────
// Cada grosor va con su propio nombre: con el mismo nombre para los dos, el lienzo dibuja todo en negrita.
const FONT = 'Olympo Texto', FONT_BOLD = 'Olympo Negrita';
let fontsReady = false;

/** La letra viene con pdfjs (Liberation Sans): así el reporte se ve igual en cualquier servidor, tenga o no letras instaladas. */
async function canvasKit() {
  const kit = await import('@napi-rs/canvas');
  if (!fontsReady) {
    const dir = join(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'standard_fonts');
    kit.GlobalFonts.registerFromPath(join(dir, 'LiberationSans-Regular.ttf'), FONT);
    kit.GlobalFonts.registerFromPath(join(dir, 'LiberationSans-Bold.ttf'), FONT_BOLD);
    if (!kit.GlobalFonts.has(FONT) || !kit.GlobalFonts.has(FONT_BOLD)) throw new Error('sin_letra');
    fontsReady = true;
  }
  return kit;
}

const W = 720, PAD = 34, ROW = 46, SCALE = 2;
const INK = '#ece7da', DIM = '#98a2b6', SOFT = '#c9cfdb', BOLT = '#6fd3ff', AMBER = '#f0b35a';

/** Dibuja el reporte (tema Olimpo oscuro, acento celeste) y devuelve el PNG. */
export async function drawReport(r: SalesReport): Promise<Buffer> {
  const { createCanvas } = await canvasKit();
  const pages = pagesOf(r);
  const withNotes = r.reported.size > 0;
  const a = sum(r.athena), v = sum(r.sellers), rep = sum(r.reported);
  // Lo que los vendedores dijeron en el grupo y todavía no está en la hoja, página por página.
  const missing = (k: string) => Math.max(0, (r.reported.get(k) ?? 0) - (r.sellers.get(k) ?? 0));
  const miss = pages.reduce((n, k) => n + missing(k), 0);
  const footer = [
    r.bySheet.map((s) => `${s.name}: Athena ${s.athena}, vendedores ${s.sellers}`).join('   ·   '),
    `Celulares repetidos: ${r.repeated}${r.lastRow ? `   ·   Última fila: ${r.lastRow}` : ''}`,
    ...(withNotes ? [`Total = Athena + en hoja. Reportado (${r.reportedAt}) es lo que dijeron en el grupo y no se suma;`, 'Faltan = reportadas que aún no están en la hoja.'] : []),
  ];
  const tableTop = 236, H = tableTop + 44 + ROW * pages.length + 58 + 22 + 23 * footer.length + 26;
  const canvas = createCanvas(W * SCALE, H * SCALE);
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  const font = (size: number, bold = false) => { ctx.font = `${size}px "${bold ? FONT_BOLD : FONT}"`; };
  const text = (t: string, x: number, y: number, color: string, align: 'left' | 'right' = 'left') => { ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(t, x, y); };
  const line = (y: number, color: string) => { ctx.fillStyle = color; ctx.fillRect(PAD, y, W - 2 * PAD, 1); };

  ctx.fillStyle = '#080b14';
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.85, -40, 0, W * 0.85, -40, 620);
  glow.addColorStop(0, '#12233d');
  glow.addColorStop(1, 'rgba(8,11,20,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  font(13, true); text('O L Y M P O   ·   A T H E N A', PAD, 44, BOLT);
  font(30, true); text(`Ventas del ${r.day.day}/${r.day.month}/${r.day.year}`, PAD, 84, INK);
  font(15); text(`Corte: ${r.cut}`, PAD, 110, DIM);

  // Tres cifras grandes: Athena, vendedores y total.
  const gap = 12, kw = (W - 2 * PAD - 2 * gap) / 3;
  [['ATHENA', a], ['VENDEDORES', v], ['TOTAL', a + v]].forEach(([label, n], i) => {
    const x = PAD + i * (kw + gap), y = 128, last = i === 2;
    ctx.beginPath(); ctx.roundRect(x, y, kw, 86, 14);
    ctx.fillStyle = '#111828'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = last ? BOLT : 'rgba(111,211,255,0.18)'; ctx.stroke();
    font(12, true); text(String(label), x + 16, y + 26, DIM);
    font(34, true); text(String(n), x + 16, y + 68, last ? BOLT : INK);
  });

  // Tabla: la página a la izquierda y las cifras a la derecha.
  // El total va pegado a lo que suma (Athena y lo que hay en la hoja); lo reportado y lo que falta van aparte, a la derecha.
  const numW = withNotes ? 88 : 110;
  const heads = ['ATHENA', withNotes ? 'EN HOJA' : 'VENDEDORES', 'TOTAL', ...(withNotes ? ['REPORTADO', 'FALTAN'] : [])];
  const right = (i: number) => W - PAD - (heads.length - 1 - i) * numW;
  const pageW = W - 2 * PAD - heads.length * numW - 10;
  font(12, true); text('PÁGINA', PAD, tableTop + 28, DIM);
  heads.forEach((h, i) => text(h, right(i), tableTop + 28, i > 2 ? AMBER : DIM, 'right'));
  line(tableTop + 43, 'rgba(111,211,255,0.30)');
  const top = Math.max(1, ...pages.map((k) => (r.athena.get(k) ?? 0) + (r.sellers.get(k) ?? 0)));
  const dot = (n: number) => (n ? String(n) : '·');
  pages.forEach((k, i) => {
    const y = tableTop + 44 + i * ROW, pa = r.athena.get(k) ?? 0, pv = r.sellers.get(k) ?? 0, pr = r.reported.get(k) ?? 0;
    font(17, true);
    let name = k;
    while (name.length > 3 && ctx.measureText(name).width > pageW) name = `${name.slice(0, -2).trimEnd()}…`;
    text(name, PAD, y + 28, INK);
    // Una raya bajo el nombre, tan larga como pesa la página en el total.
    const bar = ctx.createLinearGradient(PAD, 0, PAD + pageW, 0);
    bar.addColorStop(0, BOLT); bar.addColorStop(1, 'rgba(111,211,255,0.15)');
    ctx.fillStyle = bar; ctx.fillRect(PAD, y + 37, Math.max(3, pageW * (pa + pv) / top), 3);
    font(17); text(dot(pa), right(0), y + 28, SOFT, 'right'); text(dot(pv), right(1), y + 28, SOFT, 'right');
    font(17, true); text(String(pa + pv), right(2), y + 28, '#ffffff', 'right');
    if (withNotes) {
      font(17); text(dot(pr), right(3), y + 28, DIM, 'right');
      // Lo que falta por subir va en ámbar.
      font(17, missing(k) > 0); text(dot(missing(k)), right(4), y + 28, missing(k) ? AMBER : DIM, 'right');
    }
    line(y + ROW - 1, 'rgba(255,255,255,0.07)');
  });
  const ty = tableTop + 44 + pages.length * ROW;
  line(ty, 'rgba(111,211,255,0.45)');
  font(19, true); text('Total', PAD, ty + 37, '#ffffff'); text(String(a), right(0), ty + 37, '#ffffff', 'right'); text(String(v), right(1), ty + 37, '#ffffff', 'right');
  text(String(a + v), right(2), ty + 37, BOLT, 'right');
  if (withNotes) {
    text(String(rep), right(3), ty + 37, DIM, 'right'); text(String(miss), right(4), ty + 37, miss ? AMBER : DIM, 'right');
    // Una raya separa lo que suma de lo que solo se compara.
    ctx.fillStyle = 'rgba(240,179,90,0.35)'; ctx.fillRect(right(2) + 6, tableTop + 12, 1, ty + 50 - tableTop - 12);
  }
  font(13.5); footer.forEach((f, i) => text(f, PAD, ty + 58 + 22 + 23 * i, DIM));
  return canvas.toBuffer('image/png');
}

// ── Telegram ──────────────────────────────────────────────────────────────────────────────────────
const telegramBase = () => (process.env.TELEGRAM_API_URL ?? 'https://api.telegram.org').replace(/\/+$/, '');

/** Llama al bot. Los errores nunca llevan la dirección, porque la dirección lleva el token. */
async function telegram<T = unknown>(s: Settings, method: string, fields: Record<string, string> = {}, photo?: Buffer, waitMs = 60_000): Promise<T> {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  if (photo) body.set('photo', new Blob([new Uint8Array(photo)], { type: 'image/png' }), 'reporte.png');
  let res: Response;
  try {
    res = await fetch(`${telegramBase()}/bot${s.token}/${method}`, { method: 'POST', body, signal: AbortSignal.timeout(waitMs) });
  } catch {
    throw new Error(`telegram_sin_conexion: ${method}`);
  }
  const data = await res.json().catch(() => null) as { ok?: boolean; result?: T; description?: string } | null;
  if (!res.ok || !data?.ok) throw Object.assign(new Error(`telegram_rechazo: ${method}: ${String(data?.description ?? res.status).slice(0, 200)}`), { status: res.status });
  return data.result as T;
}

let sending: Promise<void> | null = null;

/** Arma el reporte y lo manda al grupo. Si ya hay uno saliendo, no se arma otro: sirve ese. */
export function sendReport(s: Settings, now = new Date()): Promise<void> {
  sending ??= (async () => {
    const report = await buildReport(s, now);
    let image: Buffer | null = null;
    try { image = await drawReport(report); } catch { /* sin imagen se manda en texto */ }
    if (image) await telegram(s, 'sendPhoto', { chat_id: s.chat, caption: caption(report) }, image);
    else await telegram(s, 'sendMessage', { chat_id: s.chat, text: asText(report) });
  })().finally(() => { sending = null; });
  return sending;
}

interface Update { update_id: number; message?: Message; edited_message?: Message }
interface Message { message_id: number; date: number; text?: string; chat?: { id: number } }

/** Atiende un mensaje del grupo: /ventas guarda lo que reportan los vendedores y /reporte manda la imagen. */
export async function handleUpdate(s: Settings, u: Update, now = new Date()): Promise<'ventas' | 'reporte' | 'nada'> {
  const m = u.message ?? u.edited_message;
  if (!m?.text || String(m.chat?.id) !== s.chat) return 'nada';
  const command = /^\/(ventas|reporte)(@\w+)?(?=\s|$)/i.exec(m.text)?.[1].toLowerCase();
  if (!command) return 'nada';
  const at = new Date(m.date * 1000);
  const fresh = now.getTime() - at.getTime() < FRESH_MS;
  if (command === 'ventas') {
    // Si corrigen el mensaje en Telegram, se guarda la versión corregida.
    await db.query(
      `INSERT INTO athena_sales_report_notes (chat_id, message_id, sent_at, body) VALUES ($1, $2, $3, $4)
       ON CONFLICT (chat_id, message_id) DO UPDATE SET body = EXCLUDED.body`,
      [s.chat, m.message_id, at, m.text.slice(0, 4000)],
    );
    if (fresh) {
      const notes = readNotes(m.text);
      await telegram(s, 'sendMessage', {
        chat_id: s.chat, reply_to_message_id: String(m.message_id), allow_sending_without_reply: 'true',
        text: notes.size ? `Anotado: ${sum(notes)} ventas en ${notes.size} ${notes.size === 1 ? 'página' : 'páginas'}. Salen en el próximo reporte; para verlo ya, escribe /reporte.` : 'No encontré ventas en ese mensaje. Van así: «VENTAS THE BASIC: 5», una por página.',
      });
    }
    return 'ventas';
  }
  if (fresh) await sendReport(s, now);
  return 'reporte';
}

/** ¿Toca mandar el reporte de esta hora? Devuelve la casilla («2026-12-09 17») o vacío. */
export function slotOf(now: Date): string {
  const p = localParts(TZ, now);
  if (p.hour < FIRST_HOUR || p.hour > LAST_HOUR || p.minute < AT_MINUTE) return '';
  return `${iso(p.year, p.month, p.day)} ${String(p.hour).padStart(2, '0')}`;
}

/** Manda el reporte de la hora si todavía no salió. La casilla se guarda en la base: un reinicio no lo repite. */
export async function hourlyTick(now = new Date()): Promise<boolean> {
  const s = settings();
  const slot = slotOf(now);
  if (!s || !slot) return false;
  const taken = await db.query(`INSERT INTO athena_sales_report_sent (slot) VALUES ($1) ON CONFLICT DO NOTHING RETURNING slot`, [slot]);
  if (!taken.rows.length) return false;
  try {
    await sendReport(s, now);
  } catch (err) {
    // No salió: se suelta la casilla para intentarlo otra vez en el próximo minuto.
    await db.query(`DELETE FROM athena_sales_report_sent WHERE slot = $1`, [slot]);
    throw err;
  }
  await db.query(`DELETE FROM athena_sales_report_sent WHERE sent_at < now() - interval '7 days'`);
  await db.query(`DELETE FROM athena_sales_report_notes WHERE sent_at < now() - interval '7 days'`);
  return true;
}

/**
 * Escucha el grupo mientras el servidor esté arriba. Telegram retiene los mensajes hasta que se le confirma que llegaron,
 * así que lo que se escriba durante un reinicio se atiende al volver. Devuelve cómo detenerlo.
 */
export function listen(log: { error: (o: unknown, msg?: string) => void }): () => void {
  const s = settings();
  if (!s) return () => {};
  let stopped = false, offset = 0;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  void (async () => {
    while (!stopped) {
      try {
        const updates = await telegram<Update[]>(s, 'getUpdates', { timeout: '25', offset: String(offset), allowed_updates: '["message","edited_message"]' }, undefined, 40_000);
        for (const u of updates) {
          offset = Math.max(offset, u.update_id + 1);
          await handleUpdate(s, u).catch((err) => log.error(err, 'reporte de ventas: no se pudo atender un mensaje del grupo'));
        }
      } catch (err) {
        if (stopped) break;
        log.error(err, 'reporte de ventas: no se pudo leer el grupo de Telegram');
        // 409: otro programa está leyendo el mismo bot. Se espera más para no pelear con él.
        await wait((err as { status?: number }).status === 409 ? 60_000 : 10_000);
      }
    }
  })();
  return () => { stopped = true; };
}
