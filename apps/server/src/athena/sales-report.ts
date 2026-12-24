// Reporte de ventas del día por página (Athena, vendedores y total), como imagen en un grupo de Telegram.
// - Sale solo cada hora, de 6 a. m. a 10 p. m. (hora de Colombia), y cuando alguien escribe /reporte en el grupo.
// - Athena y vendedores se cuentan por lo que está en las hojas. El grupo ya no recibe /ventas: el bot no lo atiende.
// Las hojas se leen como las ve cualquiera con el enlace. Nada privado va en el código: el token del bot, el grupo y las
// hojas llegan por variables del servidor (TELEGRAM_TOKEN, TELEGRAM_CHAT, HOJAS_VENTAS). Si falta alguna, esto queda apagado.
// Una segunda empresa puede tener su propio reporte, con el mismo bot, en otro grupo y con otras hojas: TELEGRAM_CHAT_2,
// HOJAS_VENTAS_2, REPORTE_NOMBRE_2 (su nombre en la imagen) y, si se quiere el costo por venta, REPORTE_EMPRESA_2.
// El reporte solo lleva cantidades: ni nombres, ni celulares, ni direcciones de clientes.
// Si la empresa tiene Meta conectado (solo lectura), suma lo gastado hoy en anuncios por página y saca el costo por venta.
// La empresa es la de REPORTE_EMPRESA o, si no se dice, la única que tenga Meta conectado. Sin Meta, el reporte sale igual.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { db } from '../db/db.ts';
import { localParts, startOfLocalDay } from '../core/time.ts';
import { docsBase } from './gforms.ts';
import { parseCsv, phoneKey } from './sheet-check.ts';
import { spendByPage, type PageSpend } from './meta-ads.ts';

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
  /** Nombre de la empresa en el título. Vacío en el reporte principal. */
  title?: string;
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
  /** Gasto de hoy en Meta por página del reporte. Nulo si no hay Meta conectado; con `error` si Meta no respondió. */
  spend: { byPage: Tally; total: number; currency: string; error: string; note?: string } | null;
}

const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Pasa el gasto de cada página de Facebook a la página del reporte con el mismo nombre (sin importar tildes, mayúsculas
 * ni espacios; también si un nombre contiene al otro). Una página sin parecido queda con su propio nombre, para que se vea.
 */
export function spendOnPages(spend: PageSpend[], known: string[]): Tally {
  const out: Tally = new Map();
  for (const p of spend) {
    const fb = fold(pageName(p.name));
    const same = known.find((k) => fold(k) === fb)
      ?? known.find((k) => fold(k).length >= 5 && fb.length >= 5 && (fb.includes(fold(k)) || fold(k).includes(fb)));
    add(out, same ?? (p.name ? pageName(p.name) : 'Página sin nombre'), p.spend);
  }
  return out;
}

/** «$1.234.567» (pesos, sin decimales). */
export function money(n: number, currency = 'COP'): string {
  const v = String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return currency && currency !== 'COP' ? `${v} ${currency}` : `$${v}`;
}

/**
 * La empresa cuyo Meta se lee: REPORTE_EMPRESA, o la única con Meta funcionando. Si no hay ninguna utilizable pero sí
 * Meta conectado, devuelve el motivo para avisarlo en el reporte en vez de quitar el costo sin decir nada.
 */
export async function spendCompany(): Promise<{ company: string | null; error: string }> {
  const set = (process.env.REPORTE_EMPRESA ?? '').trim();
  if (set) return { company: set, error: '' };
  const r = await db.query<{ company_id: string; failing: boolean; status: string; name: string }>(
    `SELECT m.company_id, m.failing_since IS NOT NULL AS failing, coalesce(m.status, '') AS status, coalesce(c.name, '') AS name
       FROM athena_meta m LEFT JOIN core_companies c ON c.id = m.company_id`,
  );
  const ok = r.rows.filter((x) => !x.failing);
  if (ok.length === 1) return { company: ok[0].company_id, error: '' };
  if (ok.length > 1) return { company: null, error: 'hay varias empresas con Meta conectado; falta elegir cuál va en el reporte (REPORTE_EMPRESA)' };
  if (!r.rows.length) return { company: null, error: '' };
  const why = r.rows.map((x) => `${x.name || 'empresa'}: ${x.status || 'sin conexión'}`).join(' · ');
  return { company: null, error: `Meta está desconectado (vuelve a conectarlo en Athena → Anuncios). ${why}`.slice(0, 300) };
}

async function spendToday(s: Settings, day: string, known: string[]): Promise<SalesReport['spend']> {
  // El segundo reporte solo lleva costo si se dice de qué empresa es: nunca toma por su cuenta el Meta de otra.
  const pick = s.second ? { company: s.company || null, error: '' } : await spendCompany().catch(() => ({ company: null, error: '' }));
  const failed = (error: string): SalesReport['spend'] => ({ byPage: new Map(), total: 0, currency: '', error });
  if (!pick.company) return pick.error ? failed(pick.error) : null;
  try {
    const got = await spendByPage(pick.company, day);
    if (!got) return failed('Meta no está conectado en la empresa del reporte');
    const byPage = spendOnPages(got.pages, known);
    // Cuentas que pidieron esperar: van con lo último leído hoy (o sin leer, si aún no se había podido).
    const note = [
      got.behind.accounts ? `${got.behind.accounts} cuenta(s) con el gasto de las ${clock(got.behind.since!)}` : '',
      got.missing ? `${got.missing} cuenta(s) sin leer` : '',
    ].filter(Boolean).join(' y ');
    return { byPage, total: sum(byPage), currency: got.currency, error: '', note: note ? `${note}: Meta pidió esperar` : '' };
  } catch (err) {
    // Meta caído o el permiso vencido no frena el reporte: sale sin el costo y con el aviso.
    return failed((err as Error).message.slice(0, 120));
  }
}

interface Settings {
  token: string; chat: string;
  /** `tz`: zona horaria en que la hoja guarda la marca temporal, si no es la de Colombia. */
  sheets: { name: string; id: string; gid: string; tz?: string }[];
  /** Solo en el reporte de la segunda empresa. */
  second?: boolean; title?: string; company?: string;
}

const validZone = (tz: string): boolean => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };

/** Lo que hace falta para que el reporte funcione, o nulo si no está configurado (así queda apagado sin romper nada). */
export function settings(suffix: '' | '_2' = ''): Settings | null {
  const token = (process.env.TELEGRAM_TOKEN ?? '').trim();
  const chat = (process.env[`TELEGRAM_CHAT${suffix}`] ?? '').trim();
  // HOJAS_VENTAS trae las dos hojas separadas por coma, País y Bogotá primero: «id:pestaña,id».
  // Si una hoja guarda la hora de otro país, se le agrega su zona: «id:pestaña@America/Los_Angeles».
  const parts = (process.env[`HOJAS_VENTAS${suffix}`] ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token) || !/^-?\d+$/.test(chat)) return null;
  if (parts.length !== 2 || !parts.every((p) => /^[A-Za-z0-9_-]{20,}(:\d+)?(@[A-Za-z_/+-]+)?$/.test(p) && (!p.includes('@') || validZone(p.split('@')[1])))) return null;
  const sheets = parts.map((p, i) => {
    const [ref, tz] = p.split('@');
    return { name: SHEET_NAMES[i], id: ref.split(':')[0], gid: ref.split(':')[1] ?? '', ...(tz ? { tz } : {}) };
  });
  if (!suffix) return { token, chat, sheets };
  return { token, chat, sheets, second: true, title: (process.env.REPORTE_NOMBRE_2 ?? '').trim().slice(0, 24), company: (process.env.REPORTE_EMPRESA_2 ?? '').trim() };
}

/** Todos los reportes configurados: el principal y el de la segunda empresa. Dos con el mismo grupo no se admiten. */
export function allSettings(): Settings[] {
  const first = settings(), second = settings('_2');
  return [first, second && second.chat !== first?.chat ? second : null].filter((x): x is Settings => !!x);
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
export function countRows(rows: string[][], into: { athena: Tally; sellers: Tally; phones: Tally }, hour = (t: string) => t): { athena: number; sellers: number; lastRow: string } {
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
    const time = hour(/\s(\d{1,2}:\d{2})/.exec(row[0] ?? '')?.[1].padStart(5, '0') ?? '');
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

async function sheetRows(id: string, gid: string, from: string, to: string): Promise<string[][]> {
  const q = new URLSearchParams({ tqx: 'out:csv', headers: '1', tq: `select * where A >= datetime '${from}' and A < datetime '${to}'` });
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

/** Ese instante como lo escribe una hoja que está en la zona `tz`: «2026-12-23 21:00:00». */
const sheetTime = (tz: string, at: Date): string => {
  const p = localParts(tz, at), two = (n: number) => String(n).padStart(2, '0');
  return `${iso(p.year, p.month, p.day)} ${two(p.hour)}:${two(p.minute)}:00`;
};

/** Pasa «10:26» de la zona de la hoja a la hora de Colombia («13:26»). */
function toColombia(time: string, tz: string, now: Date): string {
  if (!time || tz === TZ) return time;
  const minutes = (z: string) => { const p = localParts(z, now); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 60_000; };
  const [h, m] = time.split(':').map(Number);
  const t = (((h * 60 + m + minutes(TZ) - minutes(tz)) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/** Arma el reporte de hoy: lee las dos hojas y lo último que reportaron los vendedores en el grupo. */
export async function buildReport(s: Settings, now = new Date()): Promise<SalesReport> {
  const p = localParts(TZ, now);
  const tallies = { athena: new Map<string, number>(), sellers: new Map<string, number>(), phones: new Map<string, number>() };
  const bySheet: SalesReport['bySheet'] = [];
  let lastRow = '';
  // El día va de medianoche a medianoche en Colombia, aunque la hoja guarde la hora de otro país.
  const start = startOfLocalDay(TZ, now), end = new Date(start.getTime() + 86_400_000);
  for (const sheet of s.sheets) {
    const tz = sheet.tz ?? TZ;
    const rows = await sheetRows(sheet.id, sheet.gid, sheetTime(tz, start), sheetTime(tz, end));
    const n = countRows(rows, tallies, (t) => toColombia(t, tz, now));
    bySheet.push({ name: sheet.name, athena: n.athena, sellers: n.sellers });
    if (n.lastRow > lastRow) lastRow = n.lastRow;
  }
  const notes = (await db.query<{ sent_at: Date; body: string }>(
    `SELECT sent_at, body FROM athena_sales_report_notes WHERE chat_id = $1 AND sent_at >= $2 ORDER BY sent_at`, [s.chat, startOfLocalDay(TZ, now)],
  )).rows.map((r) => ({ at: new Date(r.sent_at), body: r.body }));
  const { reported, at } = lastBatch(notes);
  const spend = await spendToday(s, iso(p.year, p.month, p.day), [...new Set([...tallies.athena.keys(), ...tallies.sellers.keys()])]);
  return {
    ...(s.title ? { title: s.title } : {}),
    day: { year: p.year, month: p.month, day: p.day }, cut: clock(now), athena: tallies.athena, sellers: tallies.sellers, bySheet,
    repeated: [...tallies.phones.values()].filter((n) => n > 1).length, lastRow, reported, reportedAt: at ? clock(at) : '', spend,
  };
}

export function caption(r: SalesReport): string {
  // Todo sale del formulario: Athena y vendedores por lo que está en la hoja, para que cuadre con ella.
  const a = sum(r.athena), v = sum(r.sellers);
  const sp = r.spend && !r.spend.error ? `\nGasto Meta ${money(r.spend.total, r.spend.currency)} · Costo por venta ${a + v ? money(r.spend.total / (a + v), r.spend.currency) : '—'}` : r.spend?.error ? `\nSin costo por venta: ${r.spend.error}` : '';
  return `Ventas ${r.title ? `${r.title} ` : ''}${r.day.day}/${r.day.month} · corte ${r.cut}\nAthena ${a} · Vendedores ${v} · Total ${a + v}${sp}`;
}

/** Costo por venta de una página: «$12.345», «sin ventas» si gastó sin vender, o vacío si no gastó. */
export function costOf(r: SalesReport, k: string): string {
  const g = r.spend?.byPage.get(k) ?? 0, n = (r.athena.get(k) ?? 0) + (r.sellers.get(k) ?? 0);
  if (!r.spend || r.spend.error || !g) return '';
  return n ? money(g / n, r.spend.currency) : 'sin ventas';
}

/** El reporte en texto, por si la imagen no se puede dibujar. */
export function asText(r: SalesReport): string {
  const pages = pagesOf(r);
  const cost = r.spend && !r.spend.error;
  return `${caption(r)}\n\nPágina: Athena / Vendedores / Total${cost ? ' / Costo por venta' : ''}\n${pages.map((k) => `${k}: ${r.athena.get(k) ?? 0} / ${r.sellers.get(k) ?? 0} / ${(r.athena.get(k) ?? 0) + (r.sellers.get(k) ?? 0)}${cost ? ` / ${costOf(r, k) || '·'}` : ''}`).join('\n')}`;
}

/** Páginas del reporte, de la que más vende a la que menos. */
function pagesOf(r: SalesReport): string[] {
  const total = (k: string) => (r.athena.get(k) ?? 0) + (r.sellers.get(k) ?? 0);
  return [...new Set([...r.athena.keys(), ...r.sellers.keys(), ...(r.spend?.byPage.keys() ?? [])])].sort((a, b) => total(b) - total(a) || a.localeCompare(b));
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
const INK = '#ece7da', DIM = '#98a2b6', SOFT = '#c9cfdb', BOLT = '#6fd3ff';

/** Dibuja el reporte (tema Olimpo oscuro, acento celeste) y devuelve el PNG. */
export async function drawReport(r: SalesReport): Promise<Buffer> {
  const { createCanvas } = await canvasKit();
  const pages = pagesOf(r);
  // Vendedores = lo que subieron al formulario.
  const a = sum(r.athena), v = sum(r.sellers);
  const footer = [
    `Athena en la hoja — ${r.bySheet.map((s) => `${s.name}: ${s.athena}`).join('   ·   ')}`,
    `Vendedores en la hoja — ${r.bySheet.map((s) => `${s.name}: ${s.sellers}`).join('   ·   ')}`,
    `Celulares repetidos: ${r.repeated}${r.lastRow ? `   ·   Última fila: ${r.lastRow}` : ''}`,
  ];
  const cost = !!r.spend && !r.spend.error;
  if (cost) footer.unshift(`Gasto en Meta hoy: ${money(r.spend!.total, r.spend!.currency)}   ·   Costo por venta del día: ${a + v ? money(r.spend!.total / (a + v), r.spend!.currency) : '—'}`);
  else if (r.spend?.error) footer.unshift(`Sin costo por venta: ${r.spend.error}`);
  if (cost && r.spend!.note) footer.splice(1, 0, `Gasto parcial — ${r.spend!.note}`);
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
  font(30, true); text(`Ventas ${r.title ? `${r.title} ` : ''}del ${r.day.day}/${r.day.month}/${r.day.year}`, PAD, 84, INK);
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
  // Con Meta conectado se suma una columna: el costo por venta de la página (gasto de hoy ÷ ventas de hoy).
  const heads = cost ? ['ATHENA', 'VENDEDORES', 'TOTAL', 'COSTO/VENTA'] : ['ATHENA', 'VENDEDORES', 'TOTAL'];
  const widths = cost ? [80, 104, 70, 122] : [110, 110, 110];
  const right = (i: number) => W - PAD - widths.slice(i + 1).reduce((x, y) => x + y, 0);
  const numW = widths.reduce((x, y) => x + y, 0) / heads.length;
  const pageW = W - 2 * PAD - heads.length * numW - 10;
  font(12, true); text('PÁGINA', PAD, tableTop + 28, DIM);
  heads.forEach((h, i) => text(h, right(i), tableTop + 28, DIM, 'right'));
  line(tableTop + 43, 'rgba(111,211,255,0.30)');
  const top = Math.max(1, ...pages.map((k) => (r.athena.get(k) ?? 0) + (r.sellers.get(k) ?? 0)));
  const dot = (n: number) => (n ? String(n) : '·');
  pages.forEach((k, i) => {
    const y = tableTop + 44 + i * ROW, pa = r.athena.get(k) ?? 0, pv = r.sellers.get(k) ?? 0;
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
    if (cost) { const c = costOf(r, k); font(16, c !== 'sin ventas'); text(c || '·', right(3), y + 28, c === 'sin ventas' ? '#f5b94a' : c ? BOLT : SOFT, 'right'); }
    line(y + ROW - 1, 'rgba(255,255,255,0.07)');
  });
  const ty = tableTop + 44 + pages.length * ROW;
  line(ty, 'rgba(111,211,255,0.45)');
  font(19, true); text('Total', PAD, ty + 37, '#ffffff'); text(String(a), right(0), ty + 37, '#ffffff', 'right'); text(String(v), right(1), ty + 37, '#ffffff', 'right');
  text(String(a + v), right(2), ty + 37, BOLT, 'right');
  if (cost) text(a + v ? money(r.spend!.total / (a + v), r.spend!.currency) : '—', right(3), ty + 37, BOLT, 'right');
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

/** Reportes saliendo en este momento, por grupo. */
const sending = new Map<string, Promise<void>>();

/** Arma el reporte y lo manda al grupo. Si ya hay uno saliendo, no se arma otro: sirve ese. */
export function sendReport(s: Settings, now = new Date()): Promise<void> {
  const running = sending.get(s.chat);
  if (running) return running;
  const job = (async () => {
    const report = await buildReport(s, now);
    let image: Buffer | null = null;
    try { image = await drawReport(report); } catch { /* sin imagen se manda en texto */ }
    if (image) await telegram(s, 'sendPhoto', { chat_id: s.chat, caption: caption(report) }, image);
    else await telegram(s, 'sendMessage', { chat_id: s.chat, text: asText(report) });
  })().finally(() => { sending.delete(s.chat); });
  sending.set(s.chat, job);
  return job;
}

interface Update { update_id: number; message?: Message; edited_message?: Message }
interface Message { message_id: number; date: number; text?: string; chat?: { id: number } }

/** Atiende un mensaje del grupo: /reporte manda la imagen. /ventas ya no se usa y no se atiende. */
export async function handleUpdate(s: Settings, u: Update, now = new Date()): Promise<'ventas' | 'reporte' | 'nada'> {
  const m = u.message ?? u.edited_message;
  if (!m?.text || String(m.chat?.id) !== s.chat) return 'nada';
  const command = /^\/(reporte)(@\w+)?(?=\s|$)/i.exec(m.text)?.[1].toLowerCase();
  if (!command) return 'nada';
  const at = new Date(m.date * 1000);
  const fresh = now.getTime() - at.getTime() < FRESH_MS;
  if (fresh) await sendReport(s, now);
  return 'reporte';
}

/** ¿Toca mandar el reporte de esta hora? Devuelve la casilla («2026-12-09 17») o vacío. */
export function slotOf(now: Date): string {
  const p = localParts(TZ, now);
  if (p.hour < FIRST_HOUR || p.hour > LAST_HOUR || p.minute < AT_MINUTE) return '';
  return `${iso(p.year, p.month, p.day)} ${String(p.hour).padStart(2, '0')}`;
}

/** Manda el reporte de la hora de un grupo si todavía no salió. La casilla se guarda en la base: un reinicio no lo repite. */
async function hourlyFor(s: Settings, slot: string, now: Date): Promise<boolean> {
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

/** Manda los reportes de la hora. Cada empresa va por su lado: si uno falla, el otro sale igual. */
export async function hourlyTick(now = new Date()): Promise<boolean> {
  const slot = slotOf(now);
  if (!slot) return false;
  let sent = false, failure: unknown = null;
  for (const s of allSettings()) {
    try {
      if (await hourlyFor(s, s.second ? `${slot} #2` : slot, now)) sent = true;
    } catch (err) {
      failure ??= err;
    }
  }
  if (failure) throw failure;
  return sent;
}

/**
 * Escucha los grupos (es un solo bot, así que una sola lectura) mientras el servidor esté arriba. Telegram retiene los mensajes hasta que se le confirma que llegaron,
 * así que lo que se escriba durante un reinicio se atiende al volver. Devuelve cómo detenerlo.
 */
export function listen(log: { error: (o: unknown, msg?: string) => void }): () => void {
  const all = allSettings();
  if (!all.length) return () => {};
  let stopped = false, offset = 0;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  void (async () => {
    while (!stopped) {
      try {
        const updates = await telegram<Update[]>(all[0], 'getUpdates', { timeout: '25', offset: String(offset), allowed_updates: '["message","edited_message"]' }, undefined, 40_000);
        for (const u of updates) {
          offset = Math.max(offset, u.update_id + 1);
          // Cada reporte solo atiende su grupo.
          for (const s of all) await handleUpdate(s, u).catch((err) => log.error(err, 'reporte de ventas: no se pudo atender un mensaje del grupo'));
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
