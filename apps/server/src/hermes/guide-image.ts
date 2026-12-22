// Hermes · foto de la guía. Convierte la primera página del PDF que entrega el operador en una imagen
// para mandarla por WhatsApp en vez del enlace. Si algo falla, quien llama manda el enlace como siempre.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { db } from '../db/db.ts';
import { isOperatorPdf, operatorGuidePdf } from './track.routes.ts';
import { isLogighoOperator } from './logigho.ts';

/** `retry`: la guía aún no existe o el operador no respondió; vale la pena intentarlo más tarde. */
export type GuideImage = { ok: true; mime: 'image/jpeg'; data: string } | { ok: false; retry: boolean; error: string };

const PDF_MAX_AGE_MS = 5 * 86_400_000;
const PDF_MAX_BYTES = 15 * 1024 * 1024;
/** Pancake recibe imágenes de hasta 500 KB. */
const IMAGE_MAX_BYTES = 480 * 1024;
const LONG_SIDE = 1400;
/** Para imprimir: suficiente para que el código de barras salga nítido en una etiqueta. */
const PRINT_SIDE = 2400;

/** Solo en pruebas: baja el PDF de esta dirección en vez del sitio del operador (el enlace se valida igual). */
const testOrigin = () => (process.env.NODE_ENV === 'production' ? '' : (process.env.HOKO_PDF_TEST_ORIGIN ?? ''));

async function download(url: string): Promise<Buffer> {
  let target = url;
  for (let hop = 0; hop < 4; hop++) {
    const origin = testOrigin();
    const real = origin ? origin.replace(/\/+$/, '') + new URL(target).pathname + new URL(target).search : target;
    const res = await fetch(real, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    if (res.status >= 300 && res.status < 400) {
      // El operador puede llevar a otro sitio donde guarda el archivo: se sigue solo si es una dirección pública por https.
      const next = new URL(res.headers.get('location') ?? '', target);
      if (next.protocol !== 'https:' || /^(localhost|[\d.]+|\[.*\])$/i.test(next.hostname) || next.username) throw Object.assign(new Error('el operador llevó a una dirección que no se abre'), { final: true });
      target = next.toString();
      continue;
    }
    // Un fallo pasajero del operador se reintenta; lo demás no va a cambiar por esperar.
    if (res.status !== 200) throw Object.assign(new Error(`el operador respondió ${res.status}`), { final: res.status < 500 && res.status !== 429 });
    if (Number(res.headers.get('content-length') ?? 0) > PDF_MAX_BYTES) throw Object.assign(new Error('el PDF es demasiado grande'), { final: true });
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > PDF_MAX_BYTES) throw Object.assign(new Error('el PDF es demasiado grande'), { final: true });
    if (bytes.subarray(0, 1024).indexOf('%PDF') < 0) throw Object.assign(new Error('lo que entregó el operador no es un PDF'), { final: true });
    return bytes;
  }
  throw Object.assign(new Error('demasiadas redirecciones'), { final: true });
}

/** Primera página del PDF como JPG de menos de 500 KB. Con `print`, en grande y sin ese tope: es la etiqueta para imprimir. */
export async function pdfToJpeg(pdf: Buffer, print = false): Promise<Buffer> {
  // Se carga solo cuando hace falta: si la librería no pudiera arrancar en el servidor, lo demás de Hermes sigue igual.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const dir = (name: string) => `${pathToFileURL(join(root, name)).href}/`;
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf), verbosity: 0, standardFontDataUrl: dir('standard_fonts'), cMapUrl: dir('cmaps'), cMapPacked: true });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    let side = print ? PRINT_SIDE : LONG_SIDE;
    for (let attempt = 0; ; attempt++) {
      const viewport = page.getViewport({ scale: side / Math.max(base.width, base.height) });
      const factory = (doc as unknown as { canvasFactory: { create(w: number, h: number): { canvas: any; context: any }; destroy(c: unknown): void } }).canvasFactory;
      const made = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      made.context.fillStyle = '#ffffff';
      made.context.fillRect(0, 0, made.canvas.width, made.canvas.height);
      await page.render({ canvasContext: made.context, viewport, canvas: made.canvas } as never).promise;
      let out: Buffer | null = print ? (made.canvas.toBuffer('image/jpeg', 92) as Buffer) : null;
      for (const quality of print ? [] : [85, 70, 55]) {
        const jpg: Buffer = made.canvas.toBuffer('image/jpeg', quality);
        if (jpg.length <= IMAGE_MAX_BYTES) { out = jpg; break; }
      }
      factory.destroy(made);
      if (out) return out;
      if (attempt >= 2) throw new Error('la imagen de la guía quedó demasiado pesada');
      side = Math.round(side * 0.7);
    }
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

// Una conversión a la vez: es corta, y así no se junta la memoria de varias.
let line: Promise<unknown> = Promise.resolve();
const oneAtATime = <T>(task: () => Promise<T>): Promise<T> => {
  const run = line.then(task, task);
  line = run.catch(() => undefined);
  return run;
};

/** Texto de una página de error de servidor («Service Unavailable», «HTTP Error 503»…), no de una guía. */
const ERROR_PAGE = /service unavailable|http error \d{3}|bad gateway|gateway time-?out|internal server error|502 bad|503 service|504 gateway/i;

/**
 * ¿El PDF es una página de error y no una guía? Pasa cuando la transportadora estaba caída al generar la etiqueta:
 * guarda como PDF su página de «Service Unavailable». Una guía trae mucho más texto (dirección, código, números).
 */
export async function isErrorPagePdf(pdf: Buffer): Promise<boolean> {
  try {
    return await oneAtATime(async () => {
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const task = pdfjs.getDocument({ data: new Uint8Array(pdf), verbosity: 0 });
      const doc = await task.promise;
      try {
        const content = await (await doc.getPage(1)).getTextContent();
        const text = content.items.map((i) => ('str' in i ? i.str : '')).join(' ').replace(/\s+/g, ' ').trim();
        return text.length < 400 && ERROR_PAGE.test(text);
      } finally {
        await task.destroy().catch(() => undefined);
      }
    });
  } catch {
    return false;
  }
}

const NOT_READY = 'La transportadora todavía no tiene lista la etiqueta: entregó una página de error en vez de la guía. Intenta de nuevo más tarde.';

/**
 * Baja el PDF de la guía. Si lo que llega es una página de error, se olvida el enlace guardado y se le pide uno nuevo
 * a quien generó la guía; si ese también es una página de error, la etiqueta aún no está lista (vale la pena reintentar).
 */
async function guidePdfBytes(orderId: string, url: string, fresh: () => Promise<string | null>): Promise<{ ok: true; data: Buffer } | { ok: false; retry: boolean; error: string }> {
  let data: Buffer;
  try {
    data = await download(url);
  } catch (err) {
    return { ok: false, retry: !(err as { final?: boolean }).final, error: `No se pudo bajar el PDF de la guía (${(err as Error).message}).` };
  }
  if (!(await isErrorPagePdf(data))) return { ok: true, data };
  await db.query(`UPDATE hermes_orders SET guide_pdf_url = NULL, guide_pdf_at = NULL WHERE id = $1`, [orderId]);
  let next: string | null = null;
  try {
    next = await fresh();
  } catch {
    return { ok: false, retry: true, error: NOT_READY };
  }
  if (!next || !isOperatorPdf(next)) return { ok: false, retry: true, error: NOT_READY };
  try {
    data = await download(next);
  } catch {
    return { ok: false, retry: true, error: NOT_READY };
  }
  if (await isErrorPagePdf(data)) return { ok: false, retry: true, error: NOT_READY };
  await db.query(`UPDATE hermes_orders SET guide_pdf_url = $2, guide_pdf_at = now() WHERE id = $1`, [orderId, next]);
  return { ok: true, data };
}

// Las últimas imágenes se guardan un rato: la plantilla con foto se prepara primero y WhatsApp la pide enseguida por su dirección.
const recent = new Map<string, { at: number; data: string }>();
const RECENT_MS = 20 * 60_000;
const RECENT_MAX = 40;

/** La imagen de la guía de un pedido. No lanza: explica por qué no se pudo. */
export async function guideImage(orderId: string): Promise<GuideImage> {
  const kept = recent.get(orderId);
  if (kept && Date.now() - kept.at < RECENT_MS) return { ok: true, mime: 'image/jpeg', data: kept.data };
  const out = await freshImage(orderId);
  if (out.ok) {
    recent.delete(orderId);
    recent.set(orderId, { at: Date.now(), data: out.data });
    for (const key of recent.keys()) { if (recent.size <= RECENT_MAX) break; recent.delete(key); }
  }
  return out;
}

/** Imagen de ejemplo para probar la plantilla con foto: una hoja en blanco que dice que es una muestra. */
export async function sampleImage(): Promise<Buffer> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const canvas = createCanvas(800, 1000);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 800, 1000);
  ctx.strokeStyle = '#141a26';
  ctx.lineWidth = 6;
  ctx.strokeRect(30, 30, 740, 940);
  ctx.fillStyle = '#141a26';
  ctx.font = 'bold 54px sans-serif';
  ctx.fillText('Guía de ejemplo', 80, 160);
  ctx.font = '34px sans-serif';
  ctx.fillText('Aquí va la foto de la guía del pedido.', 80, 240);
  return canvas.toBuffer('image/jpeg', 80);
}

async function freshImage(orderId: string): Promise<GuideImage> {
  const o = (await db.query(
    `SELECT o.id, o.operator_id, o.operator_ref, o.guide_pdf_url, o.guide_pdf_at, (op.api_password IS NOT NULL) AS connected
       FROM hermes_orders o LEFT JOIN hermes_operators op ON op.id = o.operator_id WHERE o.id = $1`,
    [orderId],
  )).rows[0];
  if (!o) return { ok: false, retry: false, error: 'el pedido ya no existe' };
  let url: string | null = o.guide_pdf_url && o.guide_pdf_at && Date.now() - new Date(o.guide_pdf_at).getTime() < PDF_MAX_AGE_MS && isOperatorPdf(o.guide_pdf_url) ? o.guide_pdf_url : null;
  if (!url) {
    if (!o.connected || !o.operator_ref) return { ok: false, retry: false, error: 'el operador no tiene la cuenta conectada' };
    try {
      url = await operatorGuidePdf(o.operator_id, o.operator_ref, o.id);
    } catch (err) {
      return { ok: false, retry: true, error: `no se pudo consultar la guía al operador (${(err as Error).message})` };
    }
    if (!url) return { ok: false, retry: true, error: 'la guía aún se está generando' };
    if (!isOperatorPdf(url)) return { ok: false, retry: false, error: 'el operador devolvió un enlace que no es de su sitio' };
    await db.query(`UPDATE hermes_orders SET guide_pdf_url = $2, guide_pdf_at = now() WHERE id = $1`, [o.id, url]);
  }
  const got = await guidePdfBytes(o.id, url, () => operatorGuidePdf(o.operator_id, o.operator_ref, o.id));
  if (!got.ok) return got;
  const pdf = got.data;
  try {
    const jpg = await oneAtATime(() => pdfToJpeg(pdf));
    return { ok: true, mime: 'image/jpeg', data: jpg.toString('base64') };
  } catch (err) {
    return { ok: false, retry: false, error: `no se pudo convertir la guía en imagen (${(err as Error).message})` };
  }
}

export type GuidePdf = { ok: true; url: string } | { ok: false; retry: boolean; error: string };

/** Dirección vigente del PDF de la guía de un pedido, pidiéndosela a quien la generó si hace falta. No lanza. */
export async function guidePdfUrl(orderId: string): Promise<GuidePdf> {
  const o = (await db.query(
    `SELECT o.id, o.operator_id, o.operator_ref, o.tracking_number, o.guide_pdf_url, o.guide_pdf_at, (op.api_password IS NOT NULL) AS connected
       FROM hermes_orders o LEFT JOIN hermes_operators op ON op.id = o.operator_id WHERE o.id = $1`,
    [orderId],
  )).rows[0];
  if (!o) return { ok: false, retry: false, error: 'El pedido ya no existe.' };
  if (!o.tracking_number) return { ok: false, retry: false, error: 'Este pedido todavía no tiene guía.' };
  if (o.guide_pdf_url && o.guide_pdf_at && Date.now() - new Date(o.guide_pdf_at).getTime() < PDF_MAX_AGE_MS && isOperatorPdf(o.guide_pdf_url)) return { ok: true, url: o.guide_pdf_url };
  if (!o.operator_id) return { ok: false, retry: false, error: 'La guía de este pedido se puso a mano: Hermes no tiene su PDF.' };
  const viaLogigho = await isLogighoOperator(o.operator_id).catch(() => false);
  if (!viaLogigho && (!o.connected || !o.operator_ref)) return { ok: false, retry: false, error: 'El operador de este pedido no tiene la cuenta conectada, así que Hermes no puede pedirle el PDF.' };
  let url: string | null;
  try {
    url = await operatorGuidePdf(o.operator_id, o.operator_ref, o.id);
  } catch {
    return isOperatorPdf(o.guide_pdf_url) ? { ok: true, url: o.guide_pdf_url } : { ok: false, retry: true, error: 'El operador no respondió al pedirle el PDF. Intenta de nuevo en unos minutos.' };
  }
  if (!url) return { ok: false, retry: true, error: 'La etiqueta todavía se está generando. Intenta de nuevo en un momento.' };
  if (!isOperatorPdf(url)) return { ok: false, retry: false, error: 'El operador devolvió un enlace que no es de su sitio; no se abrió.' };
  await db.query(`UPDATE hermes_orders SET guide_pdf_url = $2, guide_pdf_at = now() WHERE id = $1`, [o.id, url]);
  return { ok: true, url };
}

// Las etiquetas para imprimir se guardan un rato: la hoja de impresión las pide todas seguidas y volver a abrirla no las rehace.
const labels = new Map<string, { at: number; data: Buffer }>();
const LABELS_MAX = 120;

/** La etiqueta de la guía de un pedido como imagen grande, para imprimir. No lanza. */
export async function labelImage(orderId: string): Promise<{ ok: true; data: Buffer } | { ok: false; retry: boolean; error: string }> {
  const kept = labels.get(orderId);
  if (kept && Date.now() - kept.at < RECENT_MS) return { ok: true, data: kept.data };
  const pdf = await guidePdfUrl(orderId);
  if (!pdf.ok) return pdf;
  const got = await guidePdfBytes(orderId, pdf.url, async () => { const again = await guidePdfUrl(orderId); return again.ok ? again.url : null; });
  if (!got.ok) return got;
  try {
    const bytes = got.data;
    const data = await oneAtATime(() => pdfToJpeg(bytes, true));
    labels.set(orderId, { at: Date.now(), data });
    for (const key of labels.keys()) { if (labels.size <= LABELS_MAX) break; labels.delete(key); }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, retry: !(err as { final?: boolean }).final, error: 'No se pudo bajar o convertir el PDF de la guía.' };
  }
}

/** El PDF de la etiqueta tal cual lo entrega el operador: la hoja de impresión lo convierte en el navegador de quien imprime. No lanza. */
export async function labelPdf(orderId: string): Promise<{ ok: true; data: Buffer } | { ok: false; retry: boolean; error: string }> {
  const pdf = await guidePdfUrl(orderId);
  if (!pdf.ok) return pdf;
  return guidePdfBytes(orderId, pdf.url, async () => { const again = await guidePdfUrl(orderId); return again.ok ? again.url : null; });
}

const PDFJS_FILES: Record<string, string> = { 'pdf.mjs': 'build/pdf.min.mjs', 'pdf.worker.mjs': 'build/pdf.worker.min.mjs' };
const pdfjsKept = new Map<string, Buffer>();

/** Un archivo de la librería que lee PDF, para que la hoja de impresión la use en el navegador. `null` si no es uno de los permitidos. */
export async function pdfjsFile(name: string): Promise<Buffer | null> {
  const rel = PDFJS_FILES[name] ?? (/^standard_fonts\/[A-Za-z0-9_-]+\.(pfb|ttf)$/.test(name) ? name : null);
  if (!rel) return null;
  const kept = pdfjsKept.get(rel);
  if (kept) return kept;
  const { readFile } = await import('node:fs/promises');
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  try {
    const data = await readFile(join(root, rel));
    pdfjsKept.set(rel, data);
    return data;
  } catch {
    return null;
  }
}
