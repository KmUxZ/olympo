// Guías creadas por LogiGho. El servidor arranca apuntando a un LogiGho de mentira en 127.0.0.1:4193:
// nada de esta prueba sale hacia el LogiGho real.
import { inflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 700)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────── LogiGho de mentira ─────────
const KEYS = { clientId: 'cliente-de-prueba', clientSecret: 'secreto-de-prueba', apiKey: 'llave-de-prueba' };
const sent = [];              // lo que llegó a POST /v1/pedidos: { key, body }
const shipments = new Map();  // solicitudId → pedido
const byKey = new Map();
const platform = new Map();   // guía → fila de la lista
let next = 'creada';          // cómo responde la próxima creación
let seq = 0, calls = 0, pdfHits = 0;
const PDF = readFileSync(new URL('../fixtures/guia-prueba.pdf', import.meta.url));
const mock = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => {
    calls++;
    const url = new URL(req.url, 'http://x');
    const json = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
    if (url.pathname.endsWith('.pdf')) { pdfHits++; res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end(PDF); }
    if (url.pathname === '/oauth2/token') {
      const ok = req.headers.authorization === `Basic ${Buffer.from(`${KEYS.clientId}:${KEYS.clientSecret}`).toString('base64')}`;
      return ok ? json(200, { access_token: 'token-de-prueba', token_type: 'Bearer', expires_in: 3600 }) : json(400, { error: 'invalid_client' });
    }
    if (req.headers.authorization !== 'Bearer token-de-prueba' || req.headers['x-api-key'] !== KEYS.apiKey) return json(401, { codigo: 'NO_AUTENTICADO', traceId: 't-0' });
    if (url.pathname === '/v1/transportadoras') return json(200, { transportadoras: ['ENVIA', 'INTERRAPIDISIMO'] });
    if (url.pathname === '/v1/tiendas') return json(403, { message: 'Forbidden' });
    if (url.pathname === '/v1/pedidos' && req.method === 'GET') {
      const guide = url.searchParams.get('numeroGuia');
      const rows = guide ? (platform.has(guide) ? [platform.get(guide)] : []) : [{ Idtienda: 501, Tienda: 'TIENDA UNO' }, { Idtienda: 502, Tienda: 'TIENDA DOS' }, { Idtienda: 501, Tienda: 'TIENDA UNO' }];
      return json(200, { Error: false, Mensaje: null, NumeroPaginas: 1, TotalRegistros: rows.length, Resultado: rows });
    }
    if (url.pathname === '/v1/pedidos' && req.method === 'POST') {
      const key = String(req.headers['idempotency-key'] ?? '');
      const body = JSON.parse(raw);
      sent.push({ key, body });
      if (byKey.has(key)) return json(200, byKey.get(key));
      const how = next;
      next = 'creada';
      if (how === 'caida') return json(500, { codigo: 'ERROR_INTERNO', traceId: 't-500', detail: 'Algo falló' });
      const id = `sol-${++seq}`;
      if (how === 'rechazo') return json(422, { codigo: 'TRANSPORTADORA_RECHAZO', traceId: 't-422', detail: 'Dirección no válida para la transportadora', solicitudId: id });
      const guide = `2400000${String(seq).padStart(5, '0')}`;
      const s = { solicitudId: id, estado: how === 'creada' ? 'CREADA' : how === 'incierta' ? 'INCIERTA' : 'CREANDO', transportadora: body.transportadora, tiendaId: body.tiendaId, numeroGuia: how === 'creada' ? guide : null, totalRecaudo: body.totalRecaudo ?? 0, recibidaEn: new Date().toISOString(), urlGuia: how === 'creada' ? `https://etiquetas.logigho.test/${guide}.pdf` : null, etiquetaLista: how === 'creada', _guide: guide };
      shipments.set(id, s);
      byKey.set(key, s);
      return json(how === 'creada' ? 201 : 202, s);
    }
    let m = /^\/v1\/pedidos\/([^/]+)$/.exec(url.pathname);
    if (m && req.method === 'GET') return shipments.has(m[1]) ? json(200, shipments.get(m[1])) : json(404, { codigo: 'PEDIDO_NO_ENCONTRADO', traceId: 't-404' });
    m = /^\/v1\/pedidos\/([^/]+)\/anulacion$/.exec(url.pathname);
    if (m && req.method === 'POST') {
      const s = shipments.get(m[1]);
      if (!s) return json(404, { codigo: 'PEDIDO_NO_ENCONTRADO', traceId: 't-404' });
      if (s.bloqueada) return json(409, { codigo: 'PEDIDO_NO_ANULABLE', motivo: 'EstadoNoAnulable', traceId: 't-409' });
      s.estado = 'ANULADA';
      return json(200, { solicitudId: s.solicitudId, estado: 'ANULADA', anuladaEnTransportadora: true, mensaje: 'Anulada' });
    }
    m = /^\/v1\/guias\/([^/]+)\/etiqueta$/.exec(url.pathname);
    if (m) return json(200, { numeroGuia: m[1], formato: 'sticker', estado: 'LISTA', url: `https://etiquetas.logigho.test/${m[1]}.pdf` });
    return json(404, { codigo: 'NO_EXISTE', traceId: 't-x' });
  });
});
await new Promise((r) => mock.listen(4193, '127.0.0.1', r));

const adm = await login('admin'), sup = await login('supervisora');
const order = async (name, phone, extra = {}) => (await call('POST', '/api/hermes/orders', sup, { customerName: name, phone, address: 'Calle 10 # 5-20 apto 201', neighborhood: 'Centro', city: 'Cali', items: [{ name: 'Camiseta', qty: 2, price: 45000 }], ...extra })).json;
const confirm = (id) => call('POST', `/api/hermes/orders/${id}/action`, sup, { action: 'confirmar' });
const get = async (id) => (await call('GET', `/api/hermes/orders/${id}`, sup)).json;
const guide = (id, body = {}, who = sup) => call('POST', `/api/hermes/orders/${id}/guide`, who, body);
const until = async (fn, ms = 40000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(1000); } };

// ───────── Conectar la cuenta ─────────
let r = await call('POST', '/api/hermes/operators', adm, { name: 'LogiGho', carrier: '' });
const L = r.json.id;
const CFG = { storeId: 501, storeName: 'TIENDA UNO', stores: [{ id: 501, name: 'TIENDA UNO' }, { id: 502, name: 'TIENDA DOS' }], carrier: 'INTERRAPIDISIMO', productId: 10097, weight: 1, length: 10, width: 10, height: 10, document: '' };
check('supervisora no conecta LogiGho', (await call('PUT', `/api/hermes/operators/${L}/logigho`, sup, { ...KEYS, ...CFG })).status === 403);
r = await call('POST', `/api/hermes/operators/${L}/logigho/check`, adm, { ...KEYS, clientSecret: 'otro-secreto' });
check('llaves malas: lo dice claro y no guarda nada', r.status === 400 && r.json.error?.code === 'credenciales_no_validas', r.json);
r = await call('POST', `/api/hermes/operators/${L}/logigho/check`, adm, KEYS);
check('llaves buenas: trae transportadoras y tiendas (de la lista de pedidos)', r.status === 200 && r.json.carriers.includes('INTERRAPIDISIMO') && r.json.stores.length === 2 && r.json.stores[0].id === 501, r.json);
r = await call('PUT', `/api/hermes/operators/${L}/logigho`, adm, { ...KEYS, ...CFG, carrier: 'TCC' });
check('transportadora que la cuenta no tiene: no se guarda', r.status === 400 && r.json.error?.code === 'transportadora_no_permitida', r.json);
r = await call('PUT', `/api/hermes/operators/${L}/logigho`, adm, { ...KEYS, ...CFG });
check('admin conecta LogiGho', r.status === 200, r.json);
r = await call('GET', '/api/hermes/operators', adm);
const shown = JSON.stringify(r.json);
check('queda como operador de LogiGho con su configuración', r.json.operators[0].driver === 'logigho' && r.json.operators[0].logigho?.storeId === 501 && r.json.operators[0].hasAccount === true, r.json.operators[0]);
check('las llaves no se devuelven', !shown.includes(KEYS.clientSecret) && !shown.includes(KEYS.apiKey), shown.slice(0, 300));

// ───────── Generar la guía ─────────
const o1 = await order('Ana María Uno Pérez', '3005552001');
r = await guide(o1.id, { document: '1020304050' });
check('sin confirmar no se genera', r.status === 400 && sent.length === 0, r.json);
await confirm(o1.id);
r = await guide(o1.id, { document: '12' });
check('cédula mal escrita: se rechaza', r.status === 400 && sent.length === 0, r.json);
r = await guide(o1.id, { document: '1.020.304.050' });
check('con cédula: guía creada', r.status === 200 && r.json.state === 'creada' && /^24/.test(r.json.guide), r.json);
let d = await get(o1.id);
check('el pedido queda despachado con la guía y la transportadora', d.order.status === 'despachado' && d.order.trackingNumber === r.json.guide && d.order.carrier === 'Interrapidísimo' && d.order.operatorName === 'LogiGho' && d.order.guideState === 'creada' && d.order.customerDocument === '1020304050', d.order);
check('el cliente recibe la guía una sola vez', d.messages.filter((m) => m.direction === 'out' && m.body.includes(d.order.trackingNumber)).length === 1, d.messages.map((m) => m.body));
const b1 = sent[0].body;
check('a LogiGho le llega el pedido bien armado', b1.tiendaId === 501 && b1.transportadora === 'INTERRAPIDISIMO' && b1.destinatario.nombres === 'Ana María' && b1.destinatario.apellidos === 'Uno Pérez' && b1.destinatario.numeroDocumento === '1020304050'
  && b1.destinatario.telefono === '3005552001' && b1.destinatario.ciudad === '76001000' && b1.aplicaRecaudo === true && b1.totalRecaudo === 90000 && b1.valorDeclarado === 90000 && b1.tipoEntrega === 1
  && b1.peso === 1 && b1.largo === 10 && b1.productos[0].idProducto === 10097 && b1.productos[0].precioUnitario === 90000 && /2 Camiseta/.test(b1.diceContener) && b1.referencia === d.order.code, b1);
check('cada intento lleva su clave', /^olympo-/.test(sent[0].key), sent[0].key);
r = await guide(o1.id);
check('pedir otra guía del mismo pedido: no', r.status === 400 && sent.length === 1, r.json);

// Enlace del PDF: lleva a la etiqueta de LogiGho.
const link = /https?:\/\/\S+\/g\/[A-Za-z0-9_-]+/.exec(d.messages.map((m) => m.body).join(' '))?.[0];
if (link) {
  const res = await fetch(BASE + new URL(link).pathname, { redirect: 'manual' });
  check('el enlace del mensaje abre la etiqueta de LogiGho', res.status === 302 && /^https:\/\/etiquetas\.logigho\.test\//.test(res.headers.get('location') ?? ''), [res.status, res.headers.get('location')]);
} else check('el mensaje de la guía lleva el enlace al PDF', false, d.messages.map((m) => m.body));

// PDF y etiquetas para el equipo: el botón «Ver PDF» y la hoja para imprimir varias de una vez.
{
  const open = (path, cookie) => fetch(BASE + path, { redirect: 'manual', headers: cookie ? { cookie } : {} });
  let res = await open(`/api/hermes/orders/${o1.id}/guide-pdf`, adm);
  check('«Ver PDF» lleva a la etiqueta de LogiGho', res.status === 302 && /^https:\/\/etiquetas\.logigho\.test\//.test(res.headers.get('location') ?? ''), [res.status, res.headers.get('location')]);
  check('sin sesión no se abre el PDF ni la hoja de etiquetas', (await open(`/api/hermes/orders/${o1.id}/guide-pdf`)).status === 401 && (await open(`/api/hermes/labels?ids=${o1.id}`)).status === 401);
  const noGuide = (await call('POST', '/api/hermes/orders', adm, { customerName: 'Sin Guía Todavía', phone: '3009998877', address: 'Calle 45 # 12-30', neighborhood: 'Centro', city: 'Cali', items: [{ free: true, name: 'Prueba', qty: 1, price: 60000 }] })).json;
  res = await open(`/api/hermes/orders/${noGuide.id}/guide-pdf`, adm);
  check('un pedido sin guía dice que no tiene, no falla', res.status === 404 && /no tiene guía/.test(await res.text()), res.status);
  res = await open(`/api/hermes/labels?ids=${o1.id},${noGuide.id},no-es-un-id`, adm);
  const sheet = await res.text();
  check('la hoja de etiquetas trae la del pedido con guía y avisa del que no tiene', res.status === 200 && sheet.includes(`/api/hermes/orders/${o1.id}/label.jpg`) && !sheet.includes(`/api/hermes/orders/${noGuide.id}/label.jpg`) && sheet.includes(noGuide.code) && /Ctrl\+P/.test(sheet), sheet.slice(0, 600));
  res = await open('/api/hermes/labels.js', adm);
  const script = await res.text();
  check('al imprimir no sale el encabezado ni el pie del navegador (la dirección de la página)', sheet.includes('@page{margin:0}'));
  check('la hoja no deja imprimir hasta que carguen todas las etiquetas', /<body class="cargando">/.test(sheet) && sheet.includes('<script src="/api/hermes/labels.js"></script>') && /id="imprimir"[^>]*disabled/.test(sheet) && res.status === 200 && /javascript/.test(res.headers.get('content-type') ?? '') && script.includes("classList.remove('cargando')"), [res.status, sheet.slice(0, 300)]);
  // Con los filtros de la lista salen todas las que cumplen, no solo las que se ven en pantalla.
  const byFilter = await (await open('/api/hermes/labels?status=despachado', adm)).text();
  const today = await open('/api/hermes/labels?status=despachado&today=1', adm);
  const todayText = await today.text();
  check('la hoja por filtros trae las etiquetas de los despachados, y se puede dejar solo las de hoy', byFilter.includes(`/api/hermes/orders/${o1.id}/label.jpg`) && !byFilter.includes(noGuide.id) && today.status === 200 && todayText.includes(`/api/hermes/orders/${o1.id}/label.jpg`) && /todos los días/.test(todayText), [byFilter.slice(0, 300), today.status]);
  {
    // Por días: sin escoger, sale el día más reciente; un día sin despachos no trae las de otros días.
    const ayer = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date(Date.now() - 86_400_000));
    const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
    const otherDay = await open(`/api/hermes/labels?status=despachado&day=${ayer}`, adm);
    const sameDay = await (await open(`/api/hermes/labels?status=despachado&day=${hoy}`, adm)).text();
    const all = await (await open('/api/hermes/labels?status=despachado&day=todos', adm)).text();
    check('las etiquetas salen por día: el de hoy trae las de hoy, ayer no trae las de hoy, y se pueden ver todas', otherDay.status === 404 && sameDay.includes(`/api/hermes/orders/${o1.id}/label.jpg`) && all.includes(`/api/hermes/orders/${o1.id}/label.jpg`) && /Despachadas el día: <strong>hoy \(\d+\)<\/strong>/.test(byFilter), [otherDay.status]);
  }
  check('al imprimir o guardar en PDF, cada etiqueta lleva su código y su guía como texto que se puede buscar', /\.label span\{position:absolute[^}]*color:rgba\(0,0,0,\.01\)\}/.test(byFilter) && !/\.label span\{display:none\}/.test(byFilter) && sheet.includes(`${o1.code} · guía `) && /<b> · [^<]+ · [^<]+<\/b>/.test(sheet));
  // La hoja siguiente empieza justo después de la última etiqueta de la anterior: no repite ni se salta ninguna.
  const idsIn = (html) => [...html.matchAll(/orders\/([0-9a-f-]{36})\/label\.jpg" data-code/g)].map((m) => m[1]);
  const inOrder = idsIn(byFilter);
  const next = await open('/api/hermes/labels?status=despachado&page=2&after=' + inOrder[0], adm);
  const nextIds = next.status === 200 ? idsIn(await next.text()) : [];
  check('cada hoja sigue donde quedó la anterior', inOrder.length >= 1 && (inOrder.length === 1 ? next.status === 404 : next.status === 200) && nextIds.join() === inOrder.slice(1).join(), [next.status, inOrder.length, nextIds.length]);
  // Un lote de 300 etiquetas va en una sola dirección: el servidor tiene que aceptarla completa.
  const many = Array.from({ length: 300 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`).join(',');
  const big = await open(`/api/hermes/labels?ids=${o1.id},${many}`, adm);
  check('una hoja de 300 etiquetas por lote se abre (la dirección no es demasiado larga)', big.status === 200 && (await big.text()).includes(`/api/hermes/orders/${o1.id}/label.jpg`), big.status);
  check('una hoja que no existe o un filtro sin pedidos no falla', (await open('/api/hermes/labels?status=despachado&page=9', adm)).status === 404 && (await open('/api/hermes/labels?q=nadie-se-llama-asi', adm)).status === 404 && (await open('/api/hermes/labels?status=confirmado', adm)).status === 404);
  res = await open(`/api/hermes/orders/${o1.id}/label.jpg`, adm);
  const jpg = Buffer.from(await res.arrayBuffer());
  check('la etiqueta sale como imagen grande para imprimir', res.status === 200 && res.headers.get('content-type') === 'image/jpeg' && jpg[0] === 0xff && jpg[1] === 0xd8 && jpg.length > 20_000 && pdfHits > 0, [res.status, jpg.length, pdfHits]);
  // La hoja convierte cada etiqueta en el navegador: pide el PDF tal cual y la librería que lo lee.
  res = await open(`/api/hermes/orders/${o1.id}/label.pdf`, adm);
  const rawPdf = Buffer.from(await res.arrayBuffer());
  check('la etiqueta también sale como PDF sin convertir, para armarla en el navegador', res.status === 200 && res.headers.get('content-type') === 'application/pdf' && rawPdf.subarray(0, 1024).includes('%PDF') && sheet.includes(`data-pdf="/api/hermes/orders/${o1.id}/label.pdf"`), [res.status, rawPdf.length]);
  const lib = await open('/api/hermes/pdfjs/pdf.mjs', adm);
  const worker = await open('/api/hermes/pdfjs/pdf.worker.mjs', adm);
  check('la hoja recibe la librería de PDF, y solo esos archivos', lib.status === 200 && /javascript/.test(lib.headers.get('content-type') ?? '') && (await lib.text()).length > 100_000 && worker.status === 200 && (await open('/api/hermes/pdfjs/..%2Fpackage.json', adm)).status === 404 && (await open('/api/hermes/pdfjs/build/pdf.mjs', adm)).status === 404 && (await open('/api/hermes/pdfjs/pdf.mjs')).status === 401 && (await open(`/api/hermes/orders/${o1.id}/label.pdf`)).status === 401, [lib.status, worker.status]);
  await call('POST', `/api/hermes/orders/${noGuide.id}/action`, adm, { action: 'cancelar', reason: 'prueba' });
}

// Entrega en oficina y ciudad que no se reconoce.
const o2 = await order('Beto Dos', '3005552002', { address: 'Oficina Interrapidísimo, Calle 5 # 10-20', neighborhood: 'Centro', city: 'Medellín' });
check('pedido para oficina creado', Boolean(o2.id), o2);
await confirm(o2.id);
r = await guide(o2.id, { document: '71234567' });
check('recoge en oficina: sale como entrega en oficina', r.status === 200 && sent.at(-1).body.tipoEntrega === 2 && sent.at(-1).body.destinatario.ciudad === '05001000', sent.at(-1)?.body);
const o2b = await order('Bibi Dos', '3005552012');
await confirm(o2b.id);
let nSent = sent.length;
r = await guide(o2b.id, { document: '71234568', storeId: 999 });
check('una tienda que no es de la cuenta: no sale nada', r.status === 400 && sent.length === nSent, r.json);
r = await guide(o2b.id, { document: '71234568', storeId: 502 });
check('se puede elegir otra tienda de la cuenta para esa guía', r.status === 200 && sent.at(-1).body.tiendaId === 502, sent.at(-1)?.body);
const o3 = await order('Caro Tres', '3005552003', { city: 'Villa Inventada' });
await confirm(o3.id);
let before = sent.length;
r = await guide(o3.id, { document: '52345678' });
check('ciudad que no se reconoce: se explica y no sale nada', r.status === 400 && /ciudad/i.test(r.json.error?.message ?? '') && sent.length === before, r.json);

// Rechazo de la transportadora y nuevo intento.
const o4 = await order('Dani Cuatro', '3005552004');
await confirm(o4.id);
next = 'rechazo';
r = await guide(o4.id, { document: '80123456' });
d = await get(o4.id);
check('rechazo de la transportadora: se muestra el motivo y el pedido sigue confirmado', r.status === 400 && /no aceptó/.test(r.json.error?.message ?? '') && d.order.status === 'confirmado' && d.order.guideState === 'fallida' && d.order.trackingNumber === '', [r.json, d.order.guideState]);
const failedKey = sent.at(-1).key;
r = await guide(o4.id);
check('nuevo intento: va como pedido nuevo y sale bien (la cédula ya estaba guardada)', r.status === 200 && r.json.state === 'creada' && sent.at(-1).key !== failedKey && sent.at(-1).body.destinatario.numeroDocumento === '80123456', [r.json, sent.at(-1).key]);

// LogiGho caído: se puede repetir sin duplicar.
const o5 = await order('Eva Cinco', '3005552005');
await confirm(o5.id);
next = 'caida';
r = await guide(o5.id, { document: '39123456' });
check('LogiGho falla: se avisa y el pedido queda igual', r.status === 400 && r.json.error?.code === 'guia_operador_no_responde' && (await get(o5.id)).order.status === 'confirmado', r.json);
const downKey = sent.at(-1).key;
r = await guide(o5.id);
check('al repetir se usa la misma clave (no se duplica) y sale', r.status === 200 && sent.at(-1).key === downKey, [r.json, sent.at(-1).key, downKey]);

// La guía tarda: queda creando y la consulta automática la termina.
const o6 = await order('Fede Seis', '3005552006');
await confirm(o6.id);
next = 'creando';
r = await guide(o6.id, { document: '1098765432' });
check('guía en proceso: queda creando, sin despachar todavía', r.status === 200 && r.json.state === 'creando' && (await get(o6.id)).order.status === 'confirmado', r.json);
before = sent.length;
r = await guide(o6.id);
check('mientras se crea no se pide otra', r.status === 400 && sent.length === before, r.json);
const s6 = [...shipments.values()].at(-1);
s6.estado = 'CREADA'; s6.numeroGuia = s6._guide; s6.urlGuia = `https://etiquetas.logigho.test/${s6._guide}.pdf`; s6.etiquetaLista = true;
d = await until(async () => { const x = await get(o6.id); return x.order.status === 'despachado' ? x : null; });
check('cuando LogiGho la termina, el pedido se despacha solo y el cliente la recibe', Boolean(d) && d.order.trackingNumber === s6._guide && d.messages.filter((m) => m.direction === 'out' && m.body.includes(s6._guide)).length === 1, d?.order ?? (await get(o6.id)).order);

// Incierta: no se deja pedir otra y queda para revisar.
const o7 = await order('Gabi Siete', '3005552007');
await confirm(o7.id);
next = 'incierta';
r = await guide(o7.id, { document: '1122334455' });
d = await get(o7.id);
check('incierta: queda para que una persona lo vea', r.status === 200 && r.json.state === 'incierta' && d.order.attention === true && d.order.status === 'confirmado', [r.json, d.order.attentionReason]);
before = sent.length;
check('incierta: no deja pedir otra guía', (await guide(o7.id)).status === 400 && sent.length === before);

// ───────── Anular ─────────
d = await get(o2.id);
const g2 = d.order.trackingNumber;
r = await call('POST', `/api/hermes/orders/${o2.id}/guide/cancel`, sup, { comment: 'Cliente cambió la dirección' });
d = await get(o2.id);
check('anular: el pedido vuelve a confirmado, sin guía, y queda para avisarle al cliente', r.status === 200 && d.order.status === 'confirmado' && d.order.trackingNumber === '' && d.order.guideState === 'anulada' && d.order.attention === true, [r.json, d.order]);
r = await guide(o2.id);
check('después de anular se puede generar otra, distinta', r.status === 200 && r.json.state === 'creada' && r.json.guide !== g2, r.json);
const r2guide = r.json.guide;
[...shipments.values()].find((s) => s.numeroGuia === (r.json.guide)).bloqueada = true;
r = await call('POST', `/api/hermes/orders/${o2.id}/guide/cancel`, sup, {});
check('si la transportadora ya la movió, no se anula y se explica', r.status === 400 && /ya no se puede anular/.test(r.json.error?.message ?? '') && (await get(o2.id)).order.status === 'despachado', r.json);
// El soporte de LogiGho la anula por fuera: ahí sí se libera el pedido, sin volver a pedir la anulación.
{ const sh = [...shipments.values()].find((x) => x.numeroGuia === (r2guide)); sh.estado = 'ANULADA'; }
r = await call('POST', `/api/hermes/orders/${o2.id}/guide/cancel`, sup, {});
d = await get(o2.id);
check('si LogiGho ya la anuló por fuera, «Anular guía» libera el pedido y lo deja en confirmado', r.status === 200 && d.order.status === 'confirmado' && d.order.trackingNumber === '' && d.order.guideState === 'anulada', [r.json, d.order]);
r = await guide(o2.id);
check('y se le puede sacar la guía nueva', r.status === 200 && r.json.state === 'creada', r.json);

// ───────── Entrega y devolución, según la plataforma de LogiGho ─────────
const g1 = (await get(o1.id)).order.trackingNumber, g4 = (await get(o4.id)).order.trackingNumber;
platform.set(g1, { Numeropreenvio: g1, Estado: 'Pagada', 'Fecha Despacho': '2026-12-01', 'Fecha Entrega': '2026-12-03', 'Fecha Devolucion': '' });
platform.set(g4, { Numeropreenvio: g4, Estado: 'Devolucion Completada', 'Fecha Despacho': '2026-12-01', 'Fecha Entrega': '', 'Fecha Devolucion': '2026-12-04', GuiaDevolucion: '3000999000111' });
const scanRet = async (code) => (await call('POST', '/api/hermes/returns/scan', sup, { code })).json.results[0];
check('entregado en LogiGho → entregado en Hermes', await until(async () => (await get(o1.id)).order.status === 'entregado'), (await get(o1.id)).order.status);
check('devuelto en LogiGho → devuelto en Hermes', await until(async () => (await get(o4.id)).order.status === 'devuelto'), (await get(o4.id)).order.status);
const retRow = async () => { const j = (await call('GET', '/api/hermes/returns?platform=logigho&q=3000999000111', sup)).json; return j.orders?.find((x) => x.id === o4.id); };
check('la guía de regreso de LogiGho se guarda sola', await until(async () => Boolean(await retRow())), await retRow());
const back = await scanRet('3000999000111');
check('escanear la guía de regreso encuentra el pedido', back.result === 'ok' && back.order.id === o4.id, back);
check('un pedido sin novedades en LogiGho sigue despachado', (await get(o5.id)).order.status === 'despachado');
const g5 = (await get(o5.id)).order.trackingNumber;
platform.set(g5, { Numeropreenvio: g5, Estado: 'Reclame en oficina', 'Fecha Despacho': '2026-12-01', 'Fecha Entrega': '', 'Fecha Devolucion': '' });
check('«Reclame en oficina» en LogiGho → queda en oficina y se le avisa al cliente', await until(async () => (await get(o5.id)).events.some((e) => e.type === 'en_oficina')), (await get(o5.id)).events.map((e) => e.type));
await sleep(2500);
check('el aviso de oficina sale una sola vez aunque LogiGho lo siga diciendo', (await get(o5.id)).events.filter((e) => e.type === 'en_oficina').length === 1 && (await get(o5.id)).order.status === 'despachado');

// Reparto y novedad, y guías de Interrapidísimo subidas a mano: también se siguen por LogiGho.
const g6 = (await get(o6.id)).order.trackingNumber;
platform.set(g6, { Numeropreenvio: g6, Estado: 'Reparto', 'Fecha Despacho': '2026-12-01', 'Fecha Entrega': '', 'Fecha Devolucion': '' });
check('«Reparto» en LogiGho → en reparto y se le avisa una vez al cliente', await until(async () => (await get(o6.id)).order.status === 'en_reparto') && (await get(o6.id)).events.filter((e) => e.type === 'en_reparto').length === 1, (await get(o6.id)).order.status);
const g2b = (await get(o2.id)).order.trackingNumber;
platform.set(g2b, { Numeropreenvio: g2b, Estado: 'Intento de entrega', 'Fecha Despacho': '2026-12-01', 'Fecha Entrega': '', 'Fecha Devolucion': '' });
check('«Intento de entrega» en LogiGho → novedad para el equipo y aviso al cliente', await until(async () => (await get(o2.id)).order.status === 'novedad') && (await get(o2.id)).events.some((e) => e.type === 'novedad'), (await get(o2.id)).order.status);
const oMan = await order('Mara Mano', '3005552088');
await confirm(oMan.id);
await call('POST', `/api/hermes/orders/${oMan.id}/action`, sup, { action: 'despachar', carrier: 'Interrapidísimo', trackingNumber: '240099990008', trackingUrl: 'https://interrapidisimo.com/' });
platform.set('240099990008', { Numeropreenvio: '240099990008', Estado: 'Reclame en oficina', 'Fecha Despacho': '2026-12-01', 'Fecha Entrega': '', 'Fecha Devolucion': '' });
check('guía de Interrapidísimo subida a mano: también se sigue y avisa que llegó a oficina', await until(async () => (await get(oMan.id)).events.some((e) => e.type === 'en_oficina')), (await get(oMan.id)).events.map((e) => e.type));

// Guía quieta: si lleva días en el mismo estado (aquí, segundos), el pedido pasa a la bandeja una sola vez.
const oQuieta = await order('Quique Quieto', '3005552077');
await confirm(oQuieta.id);
await call('POST', `/api/hermes/orders/${oQuieta.id}/action`, sup, { action: 'despachar', carrier: 'Interrapidísimo', trackingNumber: '240099990077', trackingUrl: 'https://interrapidisimo.com/' });
platform.set('240099990077', { Numeropreenvio: '240099990077', Estado: 'Centro acopio', 'Fecha Despacho': '2026-12-01', 'Fecha Entrega': '', 'Fecha Devolucion': '' });
const quietas = async (extra = '') => (await call('GET', `/api/hermes/chats?ball=quieta${extra}`, sup)).json;
const enQuietas = async (extra) => (await quietas(extra)).chats.find((c) => c.id === oQuieta.id);
check('guía quieta en el mismo estado → entra a «Guías quietas», con su estado y desde cuándo', await until(async () => { const c = await enQuietas(); return c?.quietSince && c.guidePlatform === 'Centro acopio'; }, 30000), await quietas());
check('no se mezcla con «Te toca»', !(await get(oQuieta.id)).order.attention && !(await call('GET', '/api/hermes/chats?ball=persona', sup)).json.chats.some((c) => c.id === oQuieta.id));
let lista = await quietas();
check('el contador cuadra con la lista y van primero las más atrasadas', lista.counts.quieta === lista.chats.length && lista.chats.every((c, i, a) => !i || a[i - 1].quietSince <= c.quietSince), [lista.counts, lista.chats.map((c) => c.quietSince)]);
check('respeta el filtro de transportadora', Boolean(await enQuietas('&carrier=INTERRAPIDISIMO')) && !(await enQuietas('&carrier=ENVIA')), lista.carriers);
check('las que están en oficina no son guías quietas', !lista.chats.some((c) => c.id === oMan.id));
const antes = (await quietas('&carrier=INTERRAPIDISIMO')).chats.length; // otras se van quedando quietas mientras corre la prueba
const qx = await fetch(`${BASE}/api/hermes/chats?ball=quieta&carrier=INTERRAPIDISIMO&format=xlsx`, { headers: { cookie: sup } });
const qxZip = Buffer.from(await qx.arrayBuffer());
let qxText = '';
for (let p = 0; qxZip.readUInt32LE(p) === 0x04034b50;) { // cada archivo del .xlsx va comprimido
  const size = qxZip.readUInt32LE(p + 18), start = p + 30 + qxZip.readUInt16LE(p + 26) + qxZip.readUInt16LE(p + 28);
  qxText += inflateRawSync(qxZip.subarray(start, start + size)).toString('utf8');
  p = start + size;
}
check('su Excel dice el estado y los días sin moverse', qx.status === 200 && /pedidos-guias-quietas-interrapidisimo-/.test(qx.headers.get('content-disposition')) && Number(qx.headers.get('x-hermes-count')) >= antes && ['Días sin moverse', 'Centro acopio', '240099990077'].every((t) => qxText.includes(t)), [qx.status, qx.headers.get('content-disposition'), qx.headers.get('x-hermes-count'), antes]);
check('queda anotada en el historial del pedido', await until(async () => (await get(oQuieta.id)).events.some((e) => e.type === 'guia_quieta'), 30000));
check('el aviso de guía quieta queda una sola vez', (await get(oQuieta.id)).events.filter((e) => e.type === 'guia_quieta').length === 1);
platform.set('240099990077', { Numeropreenvio: '240099990077', Estado: 'Reclame en oficina', 'Fecha Despacho': '2026-12-01', 'Fecha Entrega': '', 'Fecha Devolucion': '' });
check('cuando la guía se mueve, sale sola de «Guías quietas»', await until(async () => !(await enQuietas()), 30000), await enQuietas());


// ───────── Importar con cédula y operador ─────────
const fila = (name, phone, extra) => ({ customerName: name, phone, address: 'Carrera 7 # 12-34', neighborhood: 'Centro', city: 'Pereira', products: '1 camiseta', total: 60000, ...extra });
r = await call('POST', '/api/hermes/import/preview', sup, { rows: [fila('Irma Nueve', '3005552009', { document: '1.088.123.456', operator: 'logigho' }), fila('Juan Diez', '3005552010', { document: '12', operator: 'No Existe' })] });
check('importar: la vista previa dice por cuál operador sale y avisa lo que no sirve', r.status === 200 && r.json.rows[0].operatorName === 'LogiGho' && r.json.rows[0].ok && r.json.rows[1].ok && r.json.rows[1].warnings.length >= 2 && !JSON.stringify(r.json).includes('1088123456'), r.json);
r = await call('POST', '/api/hermes/import', sup, { rows: [fila('Irma Nueve', '3005552009', { document: '1.088.123.456', operator: 'logigho' }), fila('Juan Diez', '3005552010', { document: '12', operator: 'No Existe' })] });
check('importar: crea los dos pedidos', r.status === 200 && r.json.created.length === 2, r.json);
const byCode = async (code) => (await call('GET', `/api/hermes/orders?q=${code}`, sup)).json.orders.find((x) => x.code === code);
const o9 = await byCode(r.json.created[0].code), o10 = await byCode(r.json.created[1].code);
check('importar: el pedido queda con su cédula y su operador', o9.customerDocument === '1088123456' && o9.operatorName === 'LogiGho' && o10.customerDocument === '' && !o10.operatorName, [o9, o10]);
await confirm(o9.id);
r = await guide(o9.id);
check('importado con cédula: la guía sale sin pedir nada más', r.status === 200 && r.json.state === 'creada' && sent.at(-1).body.destinatario.numeroDocumento === '1088123456' && sent.at(-1).body.destinatario.ciudad === '66001000', [r.json, sent.at(-1)?.body]);
const o11 = await order('Luis Once Mora', '3005552011');
await confirm(o11.id);
r = await guide(o11.id);
check('sin cédula: la guía sale con el celular del cliente como identificación', r.status === 200 && r.json.state === 'creada' && sent.at(-1).body.destinatario.numeroDocumento === '3005552011', [r.json, sent.at(-1)?.body?.destinatario]);

// ───────── Hoja de LogiGho con varias líneas: cada pedido sale por la tienda de su línea ─────────
// Lo que la web manda al leer esa hoja: platform 'logigho' (por sus columnas) y la línea de cada fila.
const linea = (name, phone, store) => fila(name, phone, { platform: 'logigho', store });
const rowsL = [linea('Rosa Doce', '3005552012', 'tienda dos'), linea('Pedro Trece', '3005552013', 'TIENDA UNO'), linea('Sara Catorce', '3005552014', 'Tienda Que No Existe')];
r = await call('POST', '/api/hermes/import/preview', sup, { rows: rowsL });
check('hoja de LogiGho: sale por el operador de LogiGho sin escribirlo y muestra la línea', r.status === 200 && r.json.rows.every((x) => x.ok && x.operatorName === 'LogiGho') && r.json.rows[0].storeName === 'tienda dos', r.json.rows);
check('una línea que no es tienda de LogiGho se avisa antes de importar', r.json.rows[2].warnings.some((w) => /no coincide con ninguna tienda/.test(w)) && !r.json.rows[0].warnings.some((w) => /tienda/.test(w)), r.json.rows.map((x) => x.warnings));
r = await call('POST', '/api/hermes/import', sup, { rows: rowsL });
const [o12, o13, o14] = await Promise.all(r.json.created.map((c) => byCode(c.code)));
check('importar: el pedido queda con su línea y su operador', o12.storeName === 'tienda dos' && o12.operatorName === 'LogiGho' && o13.storeName === 'TIENDA UNO', [o12, o13]);
for (const o of [o12, o13, o14]) await confirm(o.id);
r = await guide(o12.id);
check('la guía sale por la tienda de su línea, sin elegirla', r.status === 200 && sent.at(-1).body.tiendaId === 502, sent.at(-1)?.body?.tiendaId);
r = await guide(o13.id);
check('otra línea, otra tienda', r.status === 200 && sent.at(-1).body.tiendaId === 501, sent.at(-1)?.body?.tiendaId);
const sentBefore = sent.length;
r = await guide(o14.id);
check('si la línea no coincide con ninguna tienda, no se adivina: no sale nada y dice cuáles hay', r.status === 400 && /no coincide/.test(r.json.error?.message ?? '') && /TIENDA DOS/.test(r.json.error?.message ?? '') && sent.length === sentBefore, r.json);
r = await guide(o14.id, { storeId: 502 });
check('eligiendo la tienda a mano, la guía sale', r.status === 200 && sent.at(-1).body.tiendaId === 502, sent.at(-1)?.body?.tiendaId);

// ───────── Transportadora de la hoja: Inter y Envía en el mismo lote ─────────
const conT = (name, phone, carrier) => fila(name, phone, { platform: 'logigho', store: 'TIENDA UNO', carrier });
const rowsT = [conT('Elsa Quince', '3005552015', 'Envía'), conT('Raúl Dieciséis', '3005552016', 'Interrapidísimo'), conT('Mía Diecisiete', '3005552017', 'Pepito Express')];
r = await call('POST', '/api/hermes/import/preview', sup, { rows: rowsT });
check('la revisión muestra la transportadora de cada fila y avisa la que no es de LogiGho', r.json.rows[0].carrierName === 'Envía' && r.json.rows[1].carrierName === 'Interrapidísimo' && r.json.rows[2].warnings.some((w) => /transportadora/.test(w)) && !r.json.rows[0].warnings.some((w) => /transportadora/.test(w)), r.json.rows);
r = await call('POST', '/api/hermes/import', sup, { rows: rowsT });
const [o15, o16, o17] = await Promise.all(r.json.created.map((c) => byCode(c.code)));
check('importar: cada pedido queda con su transportadora', o15.wantedCarrier === 'ENVIA' && o16.wantedCarrier === 'INTERRAPIDISIMO' && o17.wantedCarrier === 'Pepito Express', [o15.wantedCarrier, o16.wantedCarrier, o17.wantedCarrier]);
r = await call('GET', '/api/hermes/orders?carrier=ENVIA', sup);
check('separar por transportadora: solo salen los de Envía, y los botones traen Inter y Envía', r.json.orders.length === 1 && r.json.orders[0].id === o15.id && ['ENVIA', 'INTERRAPIDISIMO'].every((c) => r.json.filters.carriers.some((x) => x.value === c)) && r.json.filters.carriers.find((x) => x.value === 'ENVIA').label === 'Envía', r.json.filters);
r = await call('GET', `/api/hermes/orders?store=${encodeURIComponent('TIENDA UNO')}`, sup);
check('separar por línea: solo salen los de esa línea', r.json.orders.length > 0 && r.json.orders.every((x) => x.storeName === 'TIENDA UNO') && r.json.filters.stores.includes('TIENDA UNO'), r.json.orders.map((x) => x.storeName));
for (const o of [o15, o16, o17]) await confirm(o.id);
r = await guide(o15.id);
check('la guía sale por la transportadora del pedido (Envía), no por la del operador', r.status === 200 && sent.at(-1).body.transportadora === 'ENVIA', sent.at(-1)?.body?.transportadora);
check('el pedido queda despachado con Envía', await until(async () => (await get(o15.id)).order.carrier === 'Envía'), (await get(o15.id)).order.carrier);
r = await guide(o16.id);
check('y la de Inter, por Inter', r.status === 200 && sent.at(-1).body.transportadora === 'INTERRAPIDISIMO', sent.at(-1)?.body?.transportadora);
const sentT = sent.length;
r = await guide(o17.id);
check('una transportadora que no es de LogiGho no se adivina: no sale nada y lo explica', r.status === 400 && /no es una de LogiGho/.test(r.json.error?.message ?? '') && sent.length === sentT, r.json);
r = await guide(o17.id, { carrier: 'ENVIA' });
check('eligiéndola a mano, la guía sale', r.status === 200 && sent.at(-1).body.transportadora === 'ENVIA', sent.at(-1)?.body?.transportadora);

// ───────── Al importar, la guía se puede pedir de una vez si el pedido nace confirmado ─────────
const rowsG = [linea('Nora Veinte', '3005552020', 'TIENDA UNO'), fila('Omar Veintiuno', '3005552021', {})];
r = await call('POST', '/api/hermes/import/preview', sup, { rows: rowsG });
check('si el cliente debe confirmar primero, ninguna fila ofrece la guía al importar', r.status === 200 && r.json.rows.every((x) => x.ok && x.guide === false), r.json.rows);
const hs = (await call('GET', '/api/hermes/settings', adm)).json.settings;
const hsBase = { reminderMinutes: hs.reminderMinutes, escalateMinutes: hs.escalateMinutes, botName: hs.botName, noReplyAction: hs.noReplyAction };
r = await call('PUT', '/api/hermes/settings', adm, { ...hsBase, confirmationMode: 'ninguna' });
check('se deja que los pedidos nazcan confirmados', r.status === 200, r.json);
r = await call('POST', '/api/hermes/import/preview', sup, { rows: rowsG });
check('la fila de LogiGho ofrece su guía y la que no tiene operador no', r.json.rows[0].guide === true && r.json.rows[1].guide === false, r.json.rows);
before = sent.length;
r = await call('POST', '/api/hermes/import', sup, { rows: [...rowsG, linea('Nora Veinte', '3005552020', 'TIENDA UNO')] });
check('importar no pide ninguna guía por su cuenta', r.status === 200 && r.json.created.length === 3 && sent.length === before, [r.json, sent.length - before]);
const [c20, c21, c20b] = r.json.created;
check('dice cuáles pedidos ya pueden pedir su guía', c20.guide === true && Boolean(c20.id) && c21.guide === false && !c21.guideNote, r.json.created);
check('un posible repetido no se manda a guía solo: se explica', c20b.guide === false && /repetido/.test(c20b.guideNote), c20b);
r = await guide(c20.id);
d = await get(c20.id);
check('la guía del recién importado sale de una, por la tienda de su línea', r.status === 200 && r.json.state === 'creada' && sent.at(-1).body.tiendaId === 501 && d.order.status === 'despachado' && d.order.trackingNumber === r.json.guide, [r.json, d.order.status]);
// Lo que hace la pantalla cuando se elige la transportadora para las filas que no traen la suya.
r = await guide(c21.id, { carrier: 'ENVIA' });
check('la transportadora elegida al importar manda en la fila que no trae la suya', r.status === 200 && sent.at(-1).body.transportadora === 'ENVIA', [r.json, sent.at(-1)?.body?.transportadora]);
{
  const byEnvia = (await call('GET', '/api/hermes/orders?carrier=ENVIA&limit=300', adm)).json;
  const byInter = (await call('GET', '/api/hermes/orders?carrier=INTERRAPIDISIMO&limit=300', adm)).json;
  check('el filtro de transportadora encuentra el pedido por la que se escogió al importar, aunque la hoja no la traía', byEnvia.orders.some((x) => x.id === c21.id) && !byInter.orders.some((x) => x.id === c21.id), [byEnvia.orders.map((x) => [x.code, x.carrier, x.wantedCarrier]), byEnvia.filters]);
  check('y encuentra los ya despachados por la transportadora de su guía', byInter.orders.length > 0 && byInter.orders.some((x) => x.trackingNumber) && byInter.orders.every((x) => /inter/i.test(`${x.carrier} ${x.wantedCarrier}`)) && byEnvia.orders.every((x) => /env/i.test(`${x.carrier} ${x.wantedCarrier}`)), byInter.orders.map((x) => [x.code, x.carrier, x.wantedCarrier, x.trackingNumber]));
  check('los botones del filtro traen las transportadoras de los pedidos despachados', ['ENVIA', 'INTERRAPIDISIMO'].every((c) => byEnvia.filters.carriers.some((x) => x.value === c)), byEnvia.filters.carriers);
}
// ───────── Guías que fallaron: descargar el Excel, corregir y volver a importar ─────────
{
  r = await call('POST', '/api/hermes/import', sup, { rows: [linea('Gil Treinta', '3005552030', 'TIENDA UNO'), linea('Ana Treintaiuno', '3005552031', 'Tienda Que No Existe')] });
  const [f30, f31] = r.json.created;
  next = 'rechazo';
  r = await guide(f30.id);
  const r31 = await guide(f31.id);
  check('dos guías que no salen: una la rechaza la transportadora y la otra no tiene tienda', r.status === 400 && r31.status === 400 && /no coincide/.test(r31.json.error?.message ?? ''), [r.json, r31.json]);
  const xl = (q, who = sup) => fetch(`${BASE}/api/hermes/guides/failed${q}`, { headers: { cookie: who } });
  let x = await xl(`?codes=${f30.code},${f31.code}`);
  const bytes = Buffer.from(await x.arrayBuffer());
  check('el Excel de guías con error trae esos dos pedidos', x.status === 200 && x.headers.get('x-hermes-count') === '2' && /spreadsheetml/.test(x.headers.get('content-type') ?? '') && bytes.subarray(0, 2).toString() === 'PK' && /guias-con-error/.test(x.headers.get('content-disposition') ?? ''), [x.status, x.headers.get('x-hermes-count')]);
  x = await xl('');
  check('sin códigos trae todos los que siguen sin guía por un error, también el que no tenía tienda', x.status === 200 && Number(x.headers.get('x-hermes-count')) >= 2, [x.status, x.headers.get('x-hermes-count')]);
  check('la vendedora no lo puede descargar', (await xl('', await login('vendedora1'))).status === 403);
  const fixed = [{ ...linea('Gil Treinta', '3005552030', 'TIENDA UNO'), address: 'Carrera 8 # 10-20', orderCode: f30.code }, { ...linea('Ana Treintaiuno', '3005552031', 'TIENDA DOS'), orderCode: f31.code.toLowerCase() }];
  r = await call('POST', '/api/hermes/import/preview', sup, { rows: fixed });
  check('al revisar el archivo corregido reconoce los pedidos que ya existen, sin tomarlos por repetidos', r.status === 200 && r.json.rows.every((x) => x.ok && x.guide === true && !x.warnings.some((w) => /duplicado/.test(w))) && r.json.rows[0].retryCode === f30.code && r.json.rows[1].retryCode === f31.code, r.json.rows);
  const countBefore = (await call('GET', '/api/hermes/orders?limit=300', adm)).json.orders.length;
  r = await call('POST', '/api/hermes/import', sup, { rows: fixed });
  const countAfter = (await call('GET', '/api/hermes/orders?limit=300', adm)).json.orders.length;
  check('al importarlo corrige esos mismos pedidos y no crea otros', r.status === 200 && r.json.created.length === 2 && r.json.created.every((c) => c.retried && c.guide) && r.json.created[0].id === f30.id && r.json.created[1].id === f31.id && countAfter === countBefore, [r.json, countBefore, countAfter]);
  d = await get(f30.id);
  check('el pedido queda con la dirección corregida y sin el error anterior', /Carrera 8 # 10-20/.test(d.order.address) && d.order.status === 'confirmado', d.order.address);
  check('y el otro con la línea corregida', (await byCode(f31.code)).storeName === 'TIENDA DOS', (await byCode(f31.code)).storeName);
  r = await guide(f30.id);
  check('reintentar la guía del corregido: ahora sale', r.status === 200 && r.json.state === 'creada', r.json);
  r = await guide(f31.id);
  check('y la del otro sale por la tienda corregida', r.status === 200 && sent.at(-1).body.tiendaId === 502, [r.json, sent.at(-1)?.body?.tiendaId]);
  r = await call('POST', '/api/hermes/import/preview', sup, { rows: [fixed[0]] });
  check('un pedido que ya tiene guía no se vuelve a tocar', !r.json.rows[0].ok && /ya tiene la guía/.test(r.json.rows[0].errors.join(' ')), r.json.rows[0]);
  r = await call('POST', '/api/hermes/import/preview', sup, { rows: [{ ...fixed[0], orderCode: 'H-999999' }] });
  check('un código que no existe no crea un pedido nuevo: se avisa', !r.json.rows[0].ok && /No existe el pedido H-999999/.test(r.json.rows[0].errors.join(' ')), r.json.rows[0]);
  x = await xl(`?codes=${f30.code}`);
  check('los que ya tienen guía no salen en el Excel', x.status === 404, x.status);
}
await call('PUT', '/api/hermes/settings', adm, { ...hsBase, confirmationMode: 'obligatoria' });

// ───────── Desconectar ─────────
r = await call('DELETE', `/api/hermes/operators/${L}/logigho`, adm);
r = await call('GET', '/api/hermes/operators', adm);
check('al quitar la cuenta vuelve a operador manual', r.json.operators[0].driver === 'manual' && r.json.operators[0].hasAccount === false && !r.json.operators[0].logigho, r.json.operators[0]);
const o8 = await order('Hugo Ocho', '3005552008');
await confirm(o8.id);
before = sent.length;
check('sin cuenta conectada no se generan guías', (await guide(o8.id, { document: '1020304050' })).status === 400 && sent.length === before);

mock.close();
console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
