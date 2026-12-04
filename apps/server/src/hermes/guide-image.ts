// Hermes · foto de la guía. Convierte la primera página del PDF que entrega el operador en una imagen
// para mandarla por WhatsApp en vez del enlace. Si algo falla, quien llama manda el enlace como siempre.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { db } from '../db/db.ts';
import { guidePdf } from './hoko-api.ts';
import { isOperatorPdf } from './track.routes.ts';

/** `retry`: la guía aún no existe o el operador no respondió; vale la pena intentarlo más tarde. */
export type GuideImage = { ok: true; mime: 'image/jpeg'; data: string } | { ok: false; retry: boolean; error: string };

const PDF_MAX_AGE_MS = 5 * 86_400_000;
const PDF_MAX_BYTES = 15 * 1024 * 1024;
/** Pancake recibe imágenes de hasta 500 KB. */
const IMAGE_MAX_BYTES = 480 * 1024;
const LONG_SIDE = 1400;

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

/** Primera página del PDF como JPG de menos de 500 KB. */
export async function pdfToJpeg(pdf: Buffer): Promise<Buffer> {
  // Se carga solo cuando hace falta: si la librería no pudiera arrancar en el servidor, lo demás de Hermes sigue igual.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const dir = (name: string) => `${pathToFileURL(join(root, name)).href}/`;
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf), verbosity: 0, standardFontDataUrl: dir('standard_fonts'), cMapUrl: dir('cmaps'), cMapPacked: true });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    let side = LONG_SIDE;
    for (let attempt = 0; ; attempt++) {
      const viewport = page.getViewport({ scale: side / Math.max(base.width, base.height) });
      const factory = (doc as unknown as { canvasFactory: { create(w: number, h: number): { canvas: any; context: any }; destroy(c: unknown): void } }).canvasFactory;
      const made = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      made.context.fillStyle = '#ffffff';
      made.context.fillRect(0, 0, made.canvas.width, made.canvas.height);
      await page.render({ canvasContext: made.context, viewport, canvas: made.canvas } as never).promise;
      let out: Buffer | null = null;
      for (const quality of [85, 70, 55]) {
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
      url = await guidePdf(o.operator_id, o.operator_ref);
    } catch (err) {
      return { ok: false, retry: true, error: `no se pudo consultar la guía al operador (${(err as Error).message})` };
    }
    if (!url) return { ok: false, retry: true, error: 'la guía aún se está generando' };
    if (!isOperatorPdf(url)) return { ok: false, retry: false, error: 'el operador devolvió un enlace que no es de su sitio' };
    await db.query(`UPDATE hermes_orders SET guide_pdf_url = $2, guide_pdf_at = now() WHERE id = $1`, [o.id, url]);
  }
  let pdf: Buffer;
  try {
    pdf = await download(url);
  } catch (err) {
    return { ok: false, retry: !(err as { final?: boolean }).final, error: `no se pudo bajar el PDF de la guía (${(err as Error).message})` };
  }
  try {
    const jpg = await oneAtATime(() => pdfToJpeg(pdf));
    return { ok: true, mime: 'image/jpeg', data: jpg.toString('base64') };
  } catch (err) {
    return { ok: false, retry: false, error: `no se pudo convertir la guía en imagen (${(err as Error).message})` };
  }
}
