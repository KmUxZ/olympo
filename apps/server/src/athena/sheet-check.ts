// Athena · antes de registrar una venta, mirar en las hojas de respuestas si ese celular ya tiene un pedido reciente.
// Las hojas se leen como las ve cualquiera con el enlace (solo lectura), pidiendo únicamente las filas de los últimos días.
// Si la hoja no se puede leer, no se frena la venta: la consulta es una protección extra, no un requisito.
import { docsBase, plainText } from './gforms.ts';

const TIMEOUT = 8_000;
const TTL = 60_000;

export interface SheetRef { id: string; gid: string }
export interface SheetSale { when: string; seller: string; value: string; phones: string[]; /** Datos para mostrar la venta: pueden faltar si la hoja no trae esa columna. */ name: string; page: string; city: string; order: string }
export interface PriorSale { when: string; seller: string; value: string; sheet: 'domicilio' | 'oficina' }

/** Identificador de la hoja y de la pestaña a partir del enlace que se copia del navegador. */
export function sheetRefOf(url: string): SheetRef | null {
  try {
    const u = new URL(url);
    const id = /^\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})(\/|$)/.exec(u.pathname)?.[1];
    if (u.protocol !== 'https:' || u.hostname !== 'docs.google.com' || !id) return null;
    const gid = /[#&?]gid=(\d+)/.exec(u.hash)?.[1] ?? u.searchParams.get('gid') ?? '';
    return { id, gid: /^\d+$/.test(gid) ? gid : '' };
  } catch {
    return null;
  }
}

/** Los últimos 10 dígitos: así coincide el número con o sin el 57 y como lo haya escrito el vendedor. */
export const phoneKey = (s: string): string => {
  const d = s.replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
};

/** Lector de CSV con comillas y saltos de línea dentro de las celdas. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Fecha y hora de Colombia de hace `days` días, como la espera la consulta de la hoja. */
function sinceText(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000 - 5 * 3_600_000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

const cache = new Map<string, { at: number; sales: SheetSale[] }>();

/** Las ventas de los últimos días que hay en la pestaña. Lanza si la hoja no se puede leer. */
export async function recentSales(ref: SheetRef, days: number, fresh = false): Promise<SheetSale[]> {
  const key = `${ref.id}:${ref.gid}:${days}`;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.sales;
  const q = new URLSearchParams({ tqx: 'out:csv', headers: '1', tq: `select * where A >= datetime '${sinceText(days)}'` });
  if (ref.gid) q.set('gid', ref.gid);
  const res = await fetch(`${docsBase()}/spreadsheets/d/${ref.id}/gviz/tq?${q}`, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT), headers: { 'user-agent': 'Mozilla/5.0', 'accept-language': 'es' } });
  if (res.status !== 200 || !(res.headers.get('content-type') ?? '').includes('csv')) throw new Error('hoja_no_legible');
  const rows = parseCsv(await res.text());
  const head = (rows[0] ?? []).map(plainText);
  const col = (prefix: string) => head.findIndex((h) => h.startsWith(prefix));
  const seller = col('vendedor'), phone1 = col('celular 1'), phone2 = col('celular 2'), value = col('valor');
  const name = col('nombre'), page = col('pagina'), city = col('ciudad'), order = col('pedido');
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
  if (seller < 0 || phone1 < 0) throw new Error('hoja_sin_columnas');
  const sales = rows.slice(1).map((r) => ({
    when: (r[0] ?? '').trim(), seller: (r[seller] ?? '').trim(), value: value >= 0 ? (r[value] ?? '').replace(/\D/g, '') : '',
    phones: [r[phone1] ?? '', phone2 >= 0 ? (r[phone2] ?? '') : ''].map(phoneKey).filter(Boolean),
    name: cell(r, name), page: cell(r, page), city: cell(r, city), order: cell(r, order),
  })).filter((s) => s.when && s.phones.length);
  cache.set(key, { at: Date.now(), sales });
  return sales;
}

/**
 * El pedido más reciente que ya tiene alguno de esos celulares en las hojas, o null si no hay (o si no se pudieron leer).
 * Mira las dos hojas: quien compró con un vendedor a domicilio puede estar cerrando ahora para oficina.
 */
export async function priorSale(sheets: { home: string; office: string }, phones: string[], days = 7, fresh = false): Promise<PriorSale | null> {
  const keys = new Set(phones.map(phoneKey).filter(Boolean));
  if (!keys.size) return null;
  let found: PriorSale | null = null;
  for (const [sheet, url] of [['domicilio', sheets.home], ['oficina', sheets.office]] as const) {
    const ref = url ? sheetRefOf(url) : null;
    if (!ref) continue;
    try {
      const hit = (await recentSales(ref, days, fresh)).filter((s) => s.phones.some((p) => keys.has(p))).at(-1);
      if (hit) found = { when: hit.when, seller: hit.seller, value: hit.value, sheet };
    } catch {
      // Sin lectura no hay comprobación: la venta sigue su camino.
    }
  }
  return found;
}
