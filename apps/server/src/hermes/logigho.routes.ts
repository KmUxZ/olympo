// Hermes · LogiGho: conectar la cuenta en un operador y generar o anular la guía de un pedido.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { auditBy, badRequest, guard, notFound, parse } from '../core/http.ts';
import { decryptSecret, encryptSecret } from '../core/secrets.ts';
import * as api from './logigho-api.ts';
import { cancelGuide, createGuide, GuideError, validDocument, type LogighoConfig } from './logigho.ts';
import { guidePdfUrl, labelImage, labelPdf, pdfjsFile } from './guide-image.ts';
import { CARRIER_SQL } from './routes.ts';

/** Cuántas etiquetas caben en una hoja de impresión. */
const LABELS_PER_SHEET = 300;

// Lo que corre en la hoja de etiquetas. Va en su propio archivo porque la página no admite scripts escritos dentro.
// Mientras falte alguna imagen, la hoja no deja imprimir: una etiqueta a medio bajar sale con la mitad en gris.
const LABELS_SCRIPT = `(() => {
  const imgs = [...document.querySelectorAll('.label img')];
  const state = document.getElementById('estado');
  const button = document.getElementById('imprimir');
  const tries = new Map();
  let ready = 0;
  const failed = [];
  const finish = () => {
    if (ready + failed.length < imgs.length) { state.textContent = 'Cargando etiquetas: ' + ready + ' de ' + imgs.length + '. Espera a que terminen antes de imprimir.'; return; }
    document.body.classList.remove('cargando');
    button.disabled = false;
    state.textContent = failed.length
      ? 'Listas ' + ready + ' de ' + imgs.length + '. No cargaron: ' + failed.join(', ') + '. Esas no salen en la impresión: recarga la página para intentarlas de nuevo.'
      : 'Listas las ' + imgs.length + ' etiquetas. Ya puedes imprimir.';
  };
  const good = (img) => { img.dataset.ok = '1'; ready++; finish(); };
  // Plan B: la imagen ya hecha por el servidor. Es más lenta, pero no depende del navegador.
  const viaServer = (img) => { img.dataset.via = 'servidor'; img.src = img.dataset.src; };
  const bad = (img) => {
    if (img.dataset.via !== 'servidor') { viaServer(img); return; }
    const n = (tries.get(img) || 0) + 1;
    tries.set(img, n);
    if (n > 5) { img.closest('.label').classList.add('fallo'); failed.push(img.dataset.code); finish(); return; }
    setTimeout(() => { img.src = img.dataset.src + '?intento=' + n; }, 2500 * n);
  };
  const check = (img) => {
    if (img.dataset.ok) return;
    if (!img.naturalWidth) { bad(img); return; }
    // decode() confirma que la imagen se puede pintar completa, no solo que llegó su comienzo.
    (img.decode ? img.decode() : Promise.resolve()).then(() => good(img), () => bad(img));
  };
  for (const img of imgs) {
    img.addEventListener('load', () => check(img));
    img.addEventListener('error', () => bad(img));
  }
  // Cada etiqueta se convierte de PDF a imagen aquí, en el computador de quien imprime: varias a la vez y sin esperar al servidor.
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const pdfBytes = async (url) => {
    for (let n = 0; ; n++) {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
      if (res.status !== 503 || n >= 3) throw new Error('pdf ' + res.status);
      await wait(2500 * (n + 1));
    }
  };
  const draw = async (lib, img) => {
    const task = lib.getDocument({ data: await pdfBytes(img.dataset.pdf), standardFontDataUrl: '/api/hermes/pdfjs/standard_fonts/', verbosity: 0 });
    try {
      const doc = await task.promise;
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 2400 / Math.max(base.width, base.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.92));
      canvas.width = canvas.height = 0;
      if (!blob) throw new Error('sin imagen');
      img.dataset.via = 'navegador';
      img.src = URL.createObjectURL(blob);
    } finally {
      task.destroy().catch(() => undefined);
    }
  };
  const start = async () => {
    let lib;
    try {
      lib = await import('/api/hermes/pdfjs/pdf.mjs');
      lib.GlobalWorkerOptions.workerSrc = '/api/hermes/pdfjs/pdf.worker.mjs';
    } catch (err) {
      imgs.forEach(viaServer);
      return;
    }
    let next = 0;
    const worker = async () => {
      while (next < imgs.length) {
        const img = imgs[next++];
        try { await draw(lib, img); } catch (err) { viaServer(img); }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
  };
  button.addEventListener('click', () => window.print());
  finish();
  start();
})();`;

const idParam = z.object({ id: z.uuid() });
const keys = z.object({ clientId: z.string().trim().min(5).max(200), clientSecret: z.string().trim().min(5).max(400), apiKey: z.string().trim().min(5).max(400) });
const config = z.object({
  storeId: z.number().int().min(1).max(2_147_483_647),
  storeName: z.string().trim().max(80).default(''),
  stores: z.array(z.object({ id: z.number().int().min(1).max(2_147_483_647), name: z.string().trim().max(80).default('') })).max(50).default([]),
  carrier: z.enum(api.CARRIERS),
  productId: z.number().int().min(1).max(2_147_483_647).nullable().default(null),
  weight: z.number().min(0.1).max(100).default(1),
  length: z.number().min(1).max(300).default(10),
  width: z.number().min(1).max(300).default(10),
  height: z.number().min(1).max(300).default(10),
  document: z.string().trim().max(15).default(''),
});

interface Row { id: string; name: string; driver: string; api_email: string | null; api_password: string | null; api_key: string | null }

async function operatorOf(companyId: string, id: string): Promise<Row> {
  const { rows } = await db.query<Row>(`SELECT id, name, driver, api_email, api_password, api_key FROM hermes_operators WHERE id = $1 AND company_id = $2`, [id, companyId]);
  if (!rows[0]) throw notFound('Operador no encontrado.');
  return rows[0];
}

/** Un fallo de LogiGho o de los datos del pedido se le muestra tal cual a quien lo pidió. */
function explain(err: unknown): never {
  if (err instanceof GuideError) throw badRequest(err.message, `guia_${err.code}`);
  if (err instanceof api.LogighoError) throw badRequest(err.message, err.code === 'credenciales' ? 'credenciales_no_validas' : 'operador_no_responde');
  throw err;
}

export function logighoRoutes(app: FastifyInstance): void {
  /** Comprueba las llaves sin guardarlas: devuelve las transportadoras y las tiendas de la cuenta para elegir. */
  app.post('/api/hermes/operators/:id/logigho/check', guard('admin'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(keys.partial(), req.body ?? {});
    const op = await operatorOf(req.ctx.companyId, id);
    let creds: api.Credentials;
    if (b.clientId && b.clientSecret && b.apiKey) creds = { clientId: b.clientId, clientSecret: b.clientSecret, apiKey: b.apiKey };
    else if (op.driver === 'logigho' && op.api_email && op.api_password && op.api_key) creds = { clientId: op.api_email, clientSecret: decryptSecret(op.api_password), apiKey: decryptSecret(op.api_key) };
    else throw badRequest('Escribe las tres llaves de la aplicación de LogiGho.', 'faltan_llaves');
    try {
      const carriers = await api.carriers(creds);
      const stores = await api.stores(creds).catch(() => []);
      return { carriers, stores };
    } catch (err) {
      explain(err);
    }
  });

  /** Guarda la cuenta y con qué sale cada guía. Sin llaves nuevas se conservan las guardadas (solo cambia la configuración). */
  app.put('/api/hermes/operators/:id/logigho', guard('admin'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ ...keys.partial().shape, ...config.shape }), req.body);
    const op = await operatorOf(req.ctx.companyId, id);
    const fresh = Boolean(b.clientId && b.clientSecret && b.apiKey);
    const saved = op.driver === 'logigho' && op.api_email && op.api_password && op.api_key;
    if (!fresh && !saved) throw badRequest('Escribe las tres llaves de la aplicación de LogiGho.', 'faltan_llaves');
    if (b.document && !validDocument(b.document)) throw badRequest('El documento por defecto no es válido: solo números, entre 5 y 15 dígitos.', 'documento_no_valido');
    const creds: api.Credentials = fresh ? { clientId: b.clientId!, clientSecret: b.clientSecret!, apiKey: b.apiKey! } : { clientId: op.api_email!, clientSecret: decryptSecret(op.api_password!), apiKey: decryptSecret(op.api_key!) };
    let carriers: string[];
    try {
      carriers = await api.carriers(creds);
    } catch (err) {
      explain(err);
    }
    if (!carriers.includes(b.carrier)) throw badRequest(`La cuenta de LogiGho no tiene habilitada esa transportadora. Tiene: ${carriers.join(', ') || 'ninguna'}.`, 'transportadora_no_permitida');
    const cfg: LogighoConfig = { storeId: b.storeId, storeName: b.storeName, stores: b.stores, carrier: b.carrier, productId: b.productId, weight: b.weight, length: b.length, width: b.width, height: b.height, document: b.document };
    await db.query(
      `UPDATE hermes_operators SET driver = 'logigho', webhook_key = NULL, api_email = $2, api_password = $3, api_key = $4, api_token = NULL, api_config = $5::jsonb,
              api_store = $6, api_error = NULL, api_error_at = NULL WHERE id = $1`,
      [id, creds.clientId, fresh ? encryptSecret(creds.clientSecret) : op.api_password, fresh ? encryptSecret(creds.apiKey) : op.api_key, JSON.stringify(cfg), [cfg.storeName, `(n.º ${cfg.storeId})`].filter(Boolean).join(' ')],
    );
    await auditBy(req.ctx, { action: 'hermes.operador_cuenta', entityType: 'operador', entityId: id, summary: fresh ? `Conectó la cuenta de LogiGho en ${op.name}` : `Cambió la configuración de LogiGho en ${op.name}` });
    return { ok: true };
  });

  app.delete('/api/hermes/operators/:id/logigho', guard('admin'), async (req) => {
    const { id } = parse(idParam, req.params);
    const op = await operatorOf(req.ctx.companyId, id);
    if (op.driver !== 'logigho') return { ok: true };
    await db.query(`UPDATE hermes_operators SET driver = 'manual', api_email = NULL, api_password = NULL, api_key = NULL, api_token = NULL, api_config = NULL, api_store = NULL, api_error = NULL, api_error_at = NULL WHERE id = $1`, [id]);
    await auditBy(req.ctx, { action: 'hermes.operador_cuenta', entityType: 'operador', entityId: id, summary: `Quitó la cuenta de LogiGho de ${op.name}` });
    return { ok: true };
  });

  /** Genera en LogiGho la guía de un pedido confirmado. Es un envío real: cada llamada que sale bien cuesta. */
  app.post('/api/hermes/orders/:id/guide', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ operatorId: z.uuid().optional(), document: z.string().trim().max(20).optional(), storeId: z.number().int().min(1).optional(), carrier: z.enum(['INTERRAPIDISIMO', 'ENVIA', 'TCC', 'SERVIENTREGA']).optional() }), req.body ?? {});
    try {
      const res = await createGuide(req.ctx.companyId, id, req.ctx.name, b);
      await auditBy(req.ctx, { action: 'hermes.guia_generada', entityType: 'pedido', entityId: id, summary: res.guide ? `Generó la guía ${res.guide} en LogiGho` : 'Pidió una guía a LogiGho' });
      return res;
    } catch (err) {
      // Lo que impide pedir la guía (tienda, transportadora, operador, datos, cuenta) queda anotado en el pedido: así sale en el Excel de guías con error.
      if (err instanceof GuideError && ['sin_operador', 'datos', 'sin_cuenta', 'operador_no_responde'].includes(err.code)) {
        await db.query(`UPDATE hermes_orders SET guide_error = $3 WHERE id = $1 AND company_id = $2 AND tracking_number = '' AND coalesce(guide_state, '') NOT IN ('creando', 'incierta', 'creada')`, [id, req.ctx.companyId, err.message.slice(0, 400)]);
      }
      explain(err);
    }
  });

  // ───────── PDF y etiquetas para el equipo ─────────
  const esc = (t: string) => t.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const note = (title: string, text: string) => `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font-family:system-ui,sans-serif;margin:0;padding:48px 24px;text-align:center;color:#1c2430}h1{font-size:20px}p{color:#5b6675}</style></head><body><h1>${esc(title)}</h1><p>${esc(text)}</p></body></html>`;
  const ownOrders = async (companyId: string, ids: string[]) =>
    (await db.query<{ id: string; code: string; tracking_number: string; customer_name: string; city: string }>(`SELECT id, code, tracking_number, customer_name, city FROM hermes_orders WHERE company_id = $1 AND id = ANY($2::uuid[])`, [companyId, ids])).rows;

  /** Abre el PDF de la guía de un pedido: lleva al archivo que entrega el operador. Se abre en una pestaña aparte. */
  app.get('/api/hermes/orders/:id/guide-pdf', guard('admin', 'supervisor'), async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const html = (status: number, title: string, text: string) => reply.status(status).header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').send(note(title, text));
    if (!(await ownOrders(req.ctx.companyId, [id])).length) return html(404, 'Pedido no encontrado', 'Revisa que el pedido exista.');
    const pdf = await guidePdfUrl(id);
    if (!pdf.ok) return html(pdf.retry ? 503 : 404, 'No se pudo abrir el PDF de la guía', pdf.error);
    return reply.header('cache-control', 'no-store').redirect(pdf.url, 302);
  });

  /** La etiqueta de la guía como imagen grande: es lo que muestra la hoja de impresión. */
  app.get('/api/hermes/orders/:id/label.jpg', guard('admin', 'supervisor'), async (req, reply) => {
    const { id } = parse(idParam, req.params);
    if (!(await ownOrders(req.ctx.companyId, [id])).length) return reply.status(404).send('');
    const img = await labelImage(id);
    if (!img.ok) return reply.status(img.retry ? 503 : 404).header('cache-control', 'no-store').send('');
    return reply.header('content-type', 'image/jpeg').header('cache-control', 'private, max-age=600').send(img.data);
  });

  /** El PDF de la etiqueta, sin convertir: la hoja de impresión lo vuelve imagen en el navegador, que es mucho más rápido que hacerlo aquí. */
  app.get('/api/hermes/orders/:id/label.pdf', guard('admin', 'supervisor'), async (req, reply) => {
    const { id } = parse(idParam, req.params);
    if (!(await ownOrders(req.ctx.companyId, [id])).length) return reply.status(404).send('');
    const pdf = await labelPdf(id);
    if (!pdf.ok) return reply.status(pdf.retry ? 503 : 404).header('cache-control', 'no-store').send('');
    return reply.header('content-type', 'application/pdf').header('cache-control', 'private, max-age=600').send(pdf.data);
  });

  /** La librería que lee PDF en el navegador (la misma que usa el servidor), solo para la hoja de impresión. */
  app.get('/api/hermes/pdfjs/*', guard('admin', 'supervisor'), async (req, reply) => {
    const name = String((req.params as Record<string, string>)['*'] ?? '');
    const data = await pdfjsFile(name);
    if (!data) return reply.status(404).send('');
    return reply.header('content-type', name.endsWith('.mjs') ? 'text/javascript; charset=utf-8' : 'application/octet-stream').header('cache-control', 'private, max-age=86400').send(data);
  });

  app.get('/api/hermes/labels.js', guard('admin', 'supervisor'), async (_req, reply) => reply.header('content-type', 'text/javascript; charset=utf-8').header('cache-control', 'private, max-age=300').send(LABELS_SCRIPT));

  /** Hoja para imprimir las etiquetas de varios pedidos de una vez: una por página. Se imprime con Ctrl+P. */
  /** «2026-12-11» → «hoy», «ayer» o «mié 9 dic», en hora de Colombia. */
  const dayLabel = (d: string) => {
    const fmt = (t: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(t);
    if (d === fmt(new Date())) return 'hoy';
    if (d === fmt(new Date(Date.now() - 86_400_000))) return 'ayer';
    return new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${d}T12:00:00Z`));
  };
  app.get('/api/hermes/labels', guard('admin', 'supervisor'), async (req, reply) => {
    const q = parse(
      z.object({
        ids: z.string().max(LABELS_PER_SHEET * 37 + 100).optional(), status: z.string().trim().max(30).optional(), attention: z.enum(['1']).optional(), operator: z.uuid().or(z.literal('ninguno')).optional(),
        store: z.string().trim().max(80).optional(), carrier: z.string().trim().max(40).optional(), q: z.string().trim().max(80).optional(), today: z.enum(['1']).optional(), day: z.string().regex(/^(\d{4}-\d{2}-\d{2}|todos)$/).optional(), page: z.coerce.number().int().min(1).max(500).default(1), after: z.uuid().optional(),
      }),
      req.query,
    );
    let withGuide: { id: string; code: string; tracking_number: string; customer_name: string; city: string }[] = [];
    let without: typeof withGuide = [];
    let total = 0;
    // Las etiquetas van por día de despacho (hora de Colombia): sin `day`, sale el día más reciente que tenga etiquetas.
    let day = '';
    let days: { d: string; n: number }[] = [];
    if (q.ids !== undefined) {
      // Pedidos escogidos uno por uno (el lote recién importado).
      const ids = [...new Set(q.ids.split(',').map((x) => x.trim()).filter((x) => /^[0-9a-f-]{36}$/i.test(x)))].slice(0, LABELS_PER_SHEET);
      const found = ids.length ? await ownOrders(req.ctx.companyId, ids) : [];
      const rows = ids.map((id) => found.find((o) => o.id === id)).filter((o): o is NonNullable<typeof o> => Boolean(o));
      withGuide = rows.filter((o) => o.tracking_number);
      without = rows.filter((o) => !o.tracking_number);
      total = withGuide.length;
    } else {
      // Los mismos filtros de la lista de pedidos: salen todos los que cumplen, de a 300 por hoja.
      // Van de la más antigua a la más nueva, y cada hoja empieza justo después de la última etiqueta de la anterior
      // (`after`): así, si se despachan guías mientras se imprime, quedan al final y ninguna se repite ni se salta.
      const params: unknown[] = [req.ctx.companyId];
      let where = `o.company_id = $1 AND o.tracking_number <> '' AND o.operator_id IS NOT NULL`;
      const add = (sql: string, value: unknown) => { params.push(value); where += ` AND ${sql.replace('?', `$${params.length}`)}`; };
      if (q.status) add('o.status = ?', q.status);
      else if (!q.attention) where += ` AND o.status NOT IN ('cancelado', 'devuelto', 'entregado')`;
      if (q.attention) where += ' AND o.attention';
      if (q.operator && q.operator !== 'ninguno') add('o.operator_id = ?', q.operator);
      if (q.store) add('o.store_name = ?', q.store);
      if (q.carrier) add(`${CARRIER_SQL} = ?`, q.carrier);
      if (q.q) { params.push(`%${q.q.toLowerCase()}%`); where += ` AND (lower(o.customer_name) LIKE $${params.length} OR o.phone LIKE $${params.length} OR lower(o.code) LIKE $${params.length} OR o.tracking_number LIKE $${params.length})`; }
      const DAY = `to_char(coalesce(o.dispatched_at, o.created_at) AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD')`;
      days = (await db.query<{ d: string; n: number }>(`SELECT ${DAY} AS d, count(*)::int AS n FROM hermes_orders o WHERE ${where} GROUP BY 1 ORDER BY 1 DESC LIMIT 14`, params)).rows;
      const todayIs = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
      day = q.today ? todayIs : q.day ?? days[0]?.d ?? todayIs;
      if (day !== 'todos') add(`${DAY} = ?`, day);
      total = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM hermes_orders o WHERE ${where}`, params)).rows[0].n;
      const ORDER_KEY = (t: string) => `coalesce(${t}.dispatched_at, 'infinity'::timestamptz), ${t}.created_at, ${t}.id`;
      let from = `OFFSET ${(q.page - 1) * LABELS_PER_SHEET}`;
      let pageWhere = where;
      if (q.after) {
        params.push(q.after);
        pageWhere += ` AND (${ORDER_KEY('o')}) > (SELECT ${ORDER_KEY('a')} FROM hermes_orders a WHERE a.id = $${params.length} AND a.company_id = $1)`;
        from = '';
      }
      withGuide = (await db.query<{ id: string; code: string; tracking_number: string; customer_name: string; city: string }>(
        `SELECT o.id, o.code, o.tracking_number, o.customer_name, o.city FROM hermes_orders o WHERE ${pageWhere} ORDER BY coalesce(o.dispatched_at, 'infinity'::timestamptz), o.created_at, o.id LIMIT ${LABELS_PER_SHEET} ${from}`,
        params,
      )).rows;
    }
    const send = (status: number, body: string) => reply.status(status).header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').send(body);
    if (!withGuide.length) return send(404, note('No hay etiquetas para imprimir', day && day !== 'todos' ? `El día ${dayLabel(day)} no se despachó ningún pedido con esos filtros.` : 'Ninguno de esos pedidos tiene guía todavía.'));
    const pages = Math.max(1, Math.ceil(total / LABELS_PER_SHEET));
    const first = (q.page - 1) * LABELS_PER_SHEET + 1;
    // La misma hoja con otro número de página u otro filtro: se conservan los demás.
    const link = (change: Record<string, string>) => {
      const u = new URLSearchParams();
      for (const [k, v] of Object.entries({ ...(req.query as Record<string, string>), ...change })) if (typeof v === 'string' && v) u.set(k, v);
      return `/api/hermes/labels?${u}`;
    };
    const style = `body{font-family:system-ui,sans-serif;margin:0;color:#1c2430;background:#eef1f5}.bar{padding:16px 24px;background:#fff;border-bottom:1px solid #d9dee6}.bar h1{font-size:18px;margin:0 0 4px}.bar p{margin:2px 0;color:#5b6675;font-size:14px}.label{background:#fff;margin:16px auto;padding:8px;max-width:820px;text-align:center}.label img{max-width:100%;max-height:96vh}.label span{display:block;font-size:12px;color:#5b6675;padding:4px}.label span b{font-weight:normal}.bar button{margin:8px 0 4px;padding:8px 18px;font-size:15px;border:0;border-radius:8px;background:#1f6feb;color:#fff;cursor:pointer}.bar button:disabled{background:#b6c0cd;cursor:default}.espera{display:none}@page{margin:0}@media print{body{background:#fff;margin:0}.bar{display:none}body.cargando .label,.label.fallo{display:none}body.cargando .espera{display:block;padding:40px;font-size:22px}.label{margin:0;padding:6mm;box-sizing:border-box;height:100vh;max-width:none;page-break-after:always;break-after:page}.label:last-child{page-break-after:auto;break-after:auto}.label{position:relative}.label img{max-height:calc(100vh - 12mm);width:auto;max-width:100%}.label span{position:absolute;left:0;top:0;padding:0;font-size:8pt;color:rgba(0,0,0,.01)}}`;
    const labels = withGuide.map((o) => `<div class="label"><img data-pdf="/api/hermes/orders/${o.id}/label.pdf" data-src="/api/hermes/orders/${o.id}/label.jpg" data-code="${esc(o.code)}" alt="Etiqueta del pedido ${esc(o.code)}: si no aparece, su PDF aún no está listo; recarga la página"><span>${esc(o.code)} · guía ${esc(o.tracking_number)}<b> · ${esc(o.customer_name)} · ${esc(o.city)}</b></span></div>`).join('');
    return send(200, `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Etiquetas (${withGuide.length})</title><style>${style}</style></head><body class="cargando"><div class="bar"><h1>${pages > 1 ? `Etiquetas ${first} a ${first + withGuide.length - 1} de ${total} · hoja ${q.page} de ${pages}` : `${withGuide.length} etiqueta(s) para imprimir`}</h1><p id="estado">Cargando etiquetas. Espera a que terminen antes de imprimir.</p><button id="imprimir" type="button" disabled>Imprimir</button><p>Sale una etiqueta por página. También sirve <strong>Ctrl+P</strong> cuando diga que están listas.</p>${pages > 1 ? `<p>Van de a ${LABELS_PER_SHEET} por hoja: imprime esta y pasa a la siguiente. ${q.page < pages ? `<a href="${esc(link({ page: String(q.page + 1), after: withGuide[withGuide.length - 1].id }))}"><strong>Hoja siguiente →</strong></a>` : 'Esta es la última.'}${q.page > 1 ? ' Para volver a la anterior usa la flecha atrás del navegador.' : ''}</p>` : ''}${q.ids === undefined ? `<p>Despachadas el día: ${[...days.map((x) => x.d === day ? `<strong>${dayLabel(x.d)} (${x.n})</strong>` : `<a href="${esc(link({ day: x.d, today: '', page: '1', after: '' }))}">${dayLabel(x.d)} (${x.n})</a>`), day === 'todos' ? '<strong>todos los días</strong>' : `<a href="${esc(link({ day: 'todos', today: '', page: '1', after: '' }))}">todos los días</a>`].join(' · ')}</p>` : ''}${without.length ? `<p>Sin guía todavía, no salen aquí: ${esc(without.map((o) => o.code).join(', '))}.</p>` : ''}</div><p class="espera">Las etiquetas todavía están cargando. Cierra esta ventana de impresión, espera a que la página diga que están listas y vuelve a imprimir.</p>${labels}<script src="/api/hermes/labels.js"></script></body></html>`);
  });

  app.post('/api/hermes/orders/:id/guide/cancel', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ comment: z.string().trim().max(250).default('') }), req.body ?? {});
    try {
      const res = await cancelGuide(req.ctx.companyId, id, req.ctx.name, b.comment);
      await auditBy(req.ctx, { action: 'hermes.guia_anulada', entityType: 'pedido', entityId: id, summary: 'Anuló la guía del pedido en LogiGho' });
      return res;
    } catch (err) {
      explain(err);
    }
  });
}
