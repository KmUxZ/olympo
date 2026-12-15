// La guía le llega al cliente como foto en el chat cuando escribió hace poco; si no se puede, le llega el enlace.
// Corre con un Hoko de mentira (4191, que también entrega el PDF) y un Pancake de mentira (4199).
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
const PDF = readFileSync(new URL('../fixtures/guia-prueba.pdf', import.meta.url));
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 600)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await sleep(150); } return false; };

// ── Hoko de mentira: la orden y su PDF ──
const guides = { 9201: 'https://hoko.test/print-guide/9201/0/aaa', 9202: 'https://sitio-malo.example/guia.pdf', 9203: 'https://hoko.test/print-guide/9203/0/ccc', 9204: 'https://hoko.test/print-guide/9204/0/ddd', 9205: 'https://sitio-malo.example/otra.pdf' };
let pdfOpened = 0;
const hoko = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (s, j) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.method === 'GET' && req.url.startsWith('/print-guide/')) { pdfOpened++; res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end(PDF); }
    if (req.method === 'POST' && req.url === '/api/login') return send(200, { token: 'tok-1' });
    if (req.method === 'GET' && req.url === '/api/member/store') return send(200, { id: 321, name: 'Mi Tienda' });
    const m = /^\/api\/member\/order\/(\d+)$/.exec(req.url ?? '');
    if (req.method === 'GET' && m && guides[m[1]]) return send(200, { id: Number(m[1]), payment: '0', products: [{ stock_id: 1, price_unity: 90000, amount: 1 }], guide: { number: '2400' + m[1], state: 2 }, guide_pdf: guides[m[1]] });
    send(404, { message: 'no' });
  });
});
await new Promise((r) => hoko.listen(4191, '127.0.0.1', r));

// ── Pancake de mentira ──
const PAGE = 'waba_1', TOKEN = 'tok-bueno-1234567890';
const stamp = (d = new Date()) => d.toISOString().replace('Z', '000');
const sent = []; const uploads = []; const convs = {}; const updated = {}; let seq = 0;
const pancake = createServer((req, res) => {
  const url = new URL(req.url, 'http://x'); const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', () => {
    const reply = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    if (url.searchParams.get('page_access_token') !== TOKEN) return reply(401, { success: false });
    const m = /^\/(v1|v2)\/pages\/([^/]+)\/(users|upload_contents|conversations|conversations\/([^/]+)\/(?:messages|unread))$/.exec(url.pathname);
    if (!m || m[2] !== PAGE) return reply(404, { success: false });
    if (m[3] === 'users') return reply(200, { success: true, users: [] });
    if (m[3] === 'upload_contents') { uploads.push(Buffer.concat(chunks)); return reply(200, { success: true, id: `content_${uploads.length}`, attachment_type: 'PHOTO' }); }
    if (url.pathname.endsWith('/unread')) return reply(200, { success: true });
    if (m[3] === 'conversations') {
      const since = Number(url.searchParams.get('since')) * 1000;
      return reply(200, { success: true, conversations: Object.entries(updated).filter(([, at]) => at.getTime() >= since).map(([id, at]) => ({ id, type: 'INBOX', updated_at: stamp(at) })) });
    }
    const conv = decodeURIComponent(m[4]);
    if (req.method === 'GET') return reply(200, { success: true, conversation_id: conv, messages: convs[conv] ?? [] });
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const id = `out_${++seq}`;
    sent.push({ conv, id, ...body });
    (convs[conv] ??= []).unshift({ id, message: body.message ?? '(adjunto o plantilla)', inserted_at: stamp(), from: { id: PAGE, is_automated: true } });
    updated[conv] = new Date();
    reply(200, { success: true, id });
  });
});
await new Promise((r) => pancake.listen(4199, '127.0.0.1', r));

const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const adm = await login('admin'), sup = await login('supervisora');

// Operador con su cuenta de Hoko
const H = (await call('POST', '/api/hermes/operators', adm, { name: 'Hoko', carrier: 'Interrapidísimo' })).json.id;
await call('POST', `/api/hermes/operators/${H}/connect`, adm, { driver: 'hoko' });
await call('PUT', `/api/hermes/operators/${H}/account`, adm, { email: 'tienda@ejemplo.co', password: 'clave-buena' });
const hokoHook = new URL((await call('GET', '/api/hermes/operators', adm)).json.operators[0].webhookUrl).pathname;
const guideReady = async (ref, phone) => { await fetch(BASE + hokoHook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order_id: ref, number: '2400' + ref, last_state: 2, phone }) }); await sleep(400); };

// Canal de WhatsApp por Pancake, encendido
let r = await call('PUT', '/api/hermes/channel', adm, { pageId: PAGE, token: TOKEN, templates: { hermes_confirmacion: 'tpl_conf', hermes_recordatorio: 'tpl_rec', hermes_guia: 'tpl_guia', hermes_guia_pdf: 'tpl_guia_pdf', hermes_novedad: 'tpl_nov' } });
const waHook = new URL(r.json.webhookUrl).pathname;
r = await call('POST', '/api/hermes/channel/activate', adm, { active: true });
check('canal de Pancake encendido', r.status === 200 && r.json.driver === 'pancake', r);

const order = async (name, phone) => { const o = (await call('POST', '/api/hermes/orders', sup, { customerName: name, phone, address: 'Calle 10 # 5-20 apto 201', neighborhood: 'Centro', city: 'Cali', items: [{ name: 'Faja', qty: 1, price: 90000 }] })).json; await call('POST', `/api/hermes/orders/${o.id}/action`, sup, { action: 'confirmar' }); return o; };
const get = async (id) => (await call('GET', `/api/hermes/orders/${id}`, sup)).json;
/** El cliente escribe: se abre la ventana de 24 horas. */
const writes = async (phone, id, message) => {
  const conv = `${PAGE}_57${phone}`, from = { id: `cliente_${phone}`, name: 'Cliente' };
  (convs[conv] ??= []).unshift({ id, message, inserted_at: stamp(), from });
  updated[conv] = new Date();
  await call('POST', waHook, null, { page_id: PAGE, event_type: 'messaging', data: { conversation: { id: conv, type: 'INBOX' }, message: { id, conversation_id: conv, page_id: PAGE, message, type: 'INBOX', from } } });
  await sleep(600);
};
const to = (phone) => sent.filter((x) => x.conv === `${PAGE}_57${phone}`);

// ── El cliente escribió hace poco: la guía le llega como foto ──
const a = await order('Ana Foto', '3005550001');
await writes('3005550001', 'in_a1', 'Gracias, quedo pendiente');
await guideReady(9201, '3005550001');
check('la foto de la guía sale por Pancake', await until(() => to('3005550001').some((x) => Array.isArray(x.content_ids))), to('3005550001'));
const aSent = to('3005550001');
const aText = aSent.find((x) => (x.message ?? '').includes('ya va en camino'));
check('el mensaje de la guía va como texto y ya no lleva enlace', Boolean(aText) && aText.message.includes('24009201') && !aText.message.includes('/g/') && !aText.message.includes('Ábrela aquí'), aText);
check('primero el mensaje y después la foto', aSent.indexOf(aText) < aSent.findIndex((x) => Array.isArray(x.content_ids)), aSent.map((x) => x.message ?? x.content_ids));
check('la foto es una sola y va en su propio mensaje', aSent.filter((x) => Array.isArray(x.content_ids)).length === 1 && aSent.find((x) => Array.isArray(x.content_ids)).content_ids.length === 1, aSent);
const img = uploads[0] ?? Buffer.alloc(0);
check('lo que se sube es un JPG de menos de 500 KB', uploads.length === 1 && img.includes(Buffer.from([0xff, 0xd8, 0xff])) && img.includes('filename="foto.jpg"') && img.length < 500 * 1024, { n: uploads.length, size: img.length });
check('el PDF se bajó del operador una vez', pdfOpened === 1, pdfOpened);
let d = await get(a.id);
check('en el pedido queda la foto como enviada', d.messages.some((m) => m.kind === 'foto' && m.status === 'enviado' && m.body.includes('Foto de la guía')), d.messages.map((m) => [m.kind, m.status, m.body.slice(0, 40)]));
check('y no queda en «Te toca»', d.order.attention === false, d.order.attentionReason);

// ── No se puede sacar la foto: le llega el enlace, como antes ──
const b = await order('Beto Enlace', '3005550002');
await writes('3005550002', 'in_b1', 'Listo');
await guideReady(9202, '3005550002');
check('si la foto no se puede sacar, le llega el enlace de la guía', await until(() => to('3005550002').some((x) => /Abre tu guía aquí: http\S+\/g\/[A-Za-z0-9_-]{12,40}/.test(x.message ?? ''))), to('3005550002'));
check('sin subir ninguna foto', uploads.length === 1 && !to('3005550002').some((x) => Array.isArray(x.content_ids)), uploads.length);
d = await get(b.id);
check('queda guardado como texto enviado y sin pedir atención', d.messages.some((m) => m.kind === 'texto' && m.status === 'enviado' && m.body.includes('Abre tu guía aquí')) && !d.messages.some((m) => m.kind === 'foto') && d.order.attention === false, d.messages.map((m) => [m.kind, m.status, m.body.slice(0, 40)]));

// ── El cliente no ha escrito en 24 horas: sale la plantilla con el enlace ──
await order('Caro Plantilla', '3005550003');
await guideReady(9203, '3005550003');
check('sin ventana abierta sale la plantilla con el enlace', await until(() => to('3005550003').some((x) => x.template_id === 'tpl_guia_pdf' && /\/g\//.test(x.template_params?.BODY_PARAMS?.guide_url ?? ''))), to('3005550003'));
await sleep(800);
check('y no se intenta mandar foto', uploads.length === 1 && !to('3005550003').some((x) => Array.isArray(x.content_ids)), uploads.length);

// ── Con la plantilla de la foto aprobada: quien no ha escrito recibe la foto arriba del mensaje ──
const TEMPLATES = { hermes_confirmacion: 'tpl_conf', hermes_recordatorio: 'tpl_rec', hermes_guia: 'tpl_guia', hermes_guia_pdf: 'tpl_guia_pdf', hermes_novedad: 'tpl_nov', hermes_guia_foto: 'tpl_guia_foto' };
r = await call('PUT', '/api/hermes/channel', adm, { pageId: PAGE, token: TOKEN, templates: TEMPLATES });
await call('POST', '/api/hermes/channel/activate', adm, { active: true });
check('la plantilla con foto aparece en la lista y se puede guardar', r.status === 200 && r.json.templates?.hermes_guia_foto === 'tpl_guia_foto' && r.json.catalog?.some((t) => t.key === 'hermes_guia_foto' && !t.required), r.json);
const e = await order('Dani Plantilla Foto', '3005550004');
const before = uploads.length;
await guideReady(9204, '3005550004');
check('sin ventana abierta sale la plantilla con la foto de la guía', await until(() => to('3005550004').some((x) => x.template_id === 'tpl_guia_foto')), to('3005550004'));
const eSent = to('3005550004').find((x) => x.template_id === 'tpl_guia_foto');
const imageUrl = eSent?.template_params?.HEADER_PARAMS?.IMAGE?.url ?? '';
check('la foto va en el encabezado como una dirección pública y la plantilla no lleva variables', /\/g\/[A-Za-z0-9_-]{12,40}\/foto\.jpg$/.test(imageUrl) && !('BODY_PARAMS' in eSent.template_params), eSent);
check('es un solo mensaje y no se sube nada aparte', to('3005550004').filter((x) => String(x.template_id ?? '').startsWith('tpl_guia') || Array.isArray(x.content_ids)).length === 1 && uploads.length === before, to('3005550004'));
const pic = await fetch(BASE + new URL(imageUrl || 'http://x/nada').pathname);
const picBytes = Buffer.from(await pic.arrayBuffer());
check('esa dirección entrega la foto de la guía en JPG de menos de 500 KB', pic.status === 200 && pic.headers.get('content-type') === 'image/jpeg' && picBytes[0] === 0xff && picBytes[1] === 0xd8 && picBytes.length > 5000 && picBytes.length < 500 * 1024, { status: pic.status, size: picBytes.length });
check('una dirección de foto que no existe no entrega nada', (await fetch(`${BASE}/g/AAAAAAAAAAAAAAAA/foto.jpg`)).status === 404);
const sample = await fetch(`${BASE}/g/muestra/foto.jpg`);
check('hay una foto de muestra para el envío de prueba', sample.status === 200 && sample.headers.get('content-type') === 'image/jpeg');
d = await get(e.id);
check('en el pedido queda como plantilla enviada con la foto', d.messages.some((m) => m.kind === 'plantilla' && m.template === 'hermes_guia_foto' && m.status === 'enviado' && m.body.includes('Foto de la guía') && m.body.includes('Te adjunto la foto de tu guía')), d.messages.map((m) => [m.kind, m.template, m.status, m.body.slice(0, 40)]));

// ── La foto no se puede sacar: sale la plantilla con el enlace, como antes ──
const g = await order('Eli Sin Foto', '3005550005');
await guideReady(9205, '3005550005');
check('si la foto no se puede sacar sale la plantilla con el enlace', await until(() => to('3005550005').some((x) => x.template_id === 'tpl_guia_pdf' && /\/g\//.test(x.template_params?.BODY_PARAMS?.guide_url ?? ''))), to('3005550005'));
d = await get(g.id);
check('queda anotada como la plantilla del enlace y sin pedir atención', !to('3005550005').some((x) => x.template_id === 'tpl_guia_foto') && d.messages.some((m) => m.template === 'hermes_guia_pdf' && m.status === 'enviado' && m.body.includes('Ábrela aquí')) && d.order.attention === false, d.messages.map((m) => [m.kind, m.template, m.status]));

// ── Reenviar la foto solo a los que no la recibieron ──
check('la vendedora no puede reenviar fotos', (await call('POST', '/api/hermes/guides/resend-photo', await login('vendedora1'))).status === 403);
const missing = (await call('GET', '/api/hermes/guides/missing-photo', sup)).json.orders;
check('cuenta los despachados sin foto (el que ya la tiene no)', missing >= 1, missing);
const fotosE = to('3005550004').filter((x) => x.template_id === 'tpl_guia_foto').length;
const resent = (await call('POST', '/api/hermes/guides/resend-photo', sup)).json;
check('reenvía la foto a los que faltan', resent.queued + resent.skipped === missing, resent);
await sleep(1500);
check('al que ya tenía la foto no se la repite', to('3005550004').filter((x) => x.template_id === 'tpl_guia_foto').length === fotosE);
check('el reenvío no repite el número de guía (sin plantilla de texto de respaldo)', !to('3005550005').some((x) => x.template_id === 'tpl_guia_pdf' && to('3005550005').filter((y) => y.template_id === 'tpl_guia_pdf').length > 1));

hoko.close(); pancake.close();
console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
