// Athena en modo sombra: lee las conversaciones reales de una página de Pancake y prepara la respuesta que daría,
// sin enviar nada. Usa un Pancake imitado (4199), una IA imitada (4200) y un Google imitado (4192).
// Uso: node athena-sombra.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 700)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Pancake imitado ──
const PAGE = 'waba_tienda', TOKEN = 'tok-sombra-1234567890';
const stamp = (d = new Date()) => d.toISOString().replace('Z', '000'); // como Pancake: UTC, sin zona
const convs = {}; const updated = {}; const tagsOf = {}; const writes = []; let seq = 0;
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const reply = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
  if (req.method !== 'GET') { writes.push(`${req.method} ${url.pathname}`); return reply(200, { success: true, id: 'x' }); }
  if (url.searchParams.get('page_access_token') !== TOKEN) return reply(401, { success: false });
  const m = /^\/(v1|v2)\/pages\/([^/]+)\/(users|conversations|conversations\/([^/]+)\/messages)$/.exec(url.pathname);
  if (!m || m[2] !== PAGE) return reply(404, { success: false });
  if (m[3] === 'users') return reply(200, { success: true, users: [] });
  if (m[3] === 'conversations') {
    const since = Number(url.searchParams.get('since')) * 1000;
    return reply(200, { success: true, conversations: Object.entries(updated).filter(([, at]) => at.getTime() >= since).map(([id, at]) => ({ id, type: 'INBOX', updated_at: stamp(at), tags: tagsOf[id] ?? [] })) });
  }
  reply(200, { success: true, messages: convs[decodeURIComponent(m[4])] ?? [] });
}).listen(4199, '127.0.0.1');
/** Alguien escribe en la conversación real. `staff` = nombre de la persona del equipo, o nada si es el cliente. */
const write = (conv, message, staff, at = new Date(), attachments) => {
  (convs[conv] ??= []).unshift({ id: `m_${++seq}`, message, attachments, inserted_at: stamp(at), from: staff ? { admin_id: 'a1', admin_name: staff } : { id: 'cliente', name: 'Cliente' } });
  updated[conv] = new Date();
};

// ── Google imitado ──
const HOME = 'FORMULARIO-PAIS-DE-PRUEBA-0001';
const posts = [];
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.method === 'GET' && req.url.startsWith(`/forms/d/e/${HOME}/viewform`)) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(readFileSync(fileURLToPath(new URL('../fixtures/form-pais.html', import.meta.url)), 'utf8')); }
    if (req.method === 'POST') { posts.push(req.url); res.writeHead(200); return res.end('ok'); }
    res.writeHead(404); res.end();
  });
}).listen(4192, '127.0.0.1');

// ── IA imitada ──
const seen = [];
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const b = JSON.parse(body || '{}');
    // El último turno del historial llega como un bloque marcado para la caché: aquí se lee como texto, igual que los demás.
    for (const m of b.messages ?? []) if (Array.isArray(m.content) && m.content.length === 1 && m.content[0].type === 'text') { m.cached = Boolean(m.content[0].cache_control); m.content = m.content[0].text; }
    seen.push(b);
    const msg = (content, stop) => ({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 20 } });
    const tool = (name, input) => msg([{ type: 'tool_use', id: `toolu_${seen.length}`, name, input }], 'tool_use');
    const last = b.messages.at(-1);
    res.setHeader('content-type', 'application/json');
    // El filtro de reclamos (chats con la etiqueta de venta): no es una respuesta al cliente.
    if (JSON.stringify(b.system ?? '').includes('filtro del equipo')) return res.end(JSON.stringify(msg([{ type: 'text', text: /dañad/i.test(last.content.split('</chat>')[0].split('\n').filter((l) => l.startsWith('Cliente:')).at(-1) ?? '') ? 'RECLAMO: el pedido llegó dañado' : 'NO' }], 'end_turn')));
    // Una foto que la IA no puede abrir: la API real responde 400.
    if (JSON.stringify(b.messages).includes('foto-rota')) { res.statusCode = 400; return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Unable to download the file.' } })); }
    if (Array.isArray(last.content) && last.content[0]?.type === 'tool_result') return res.end(JSON.stringify(msg([{ type: 'text', text: `RESULTADO: ${last.content[0].content}` }], 'end_turn')));
    const said = b.messages.filter((x) => x.role === 'user' && typeof x.content === 'string' && !x.content.startsWith('<estado>')).at(-1)?.content ?? '';
    const out = /^s[ií]$/i.test(said.trim()) ? tool('crear_pedido', {})
      : /asesor/i.test(said) ? tool('pasar_a_humano', { motivo: 'El cliente pide una persona' })
      : /cartagena/i.test(said) ? tool('guardar_datos', { nombre: 'Laura Gómez', productos: '5 camisetas', total: 99900, categoria: 'camisetas basicas', entrega: 'domicilio', ciudad: 'Cartagena', direccion: 'carrera 15 # 20-19', barrio: 'Remanso' })
      : msg([{ type: 'text', text: `SUGERENCIA para: ${said}` }], 'end_turn');
    res.end(JSON.stringify(out));
  });
}).listen(4200, '127.0.0.1');

const adm = await login('admin'), sup = await login('supervisora'), v1 = await login('vendedora1');
const conv = async (id) => (await call('GET', `/api/athena/conversations/${id}`, sup)).json;
const shadowList = async () => (await call('GET', '/api/athena/conversations?view=sombra', sup)).json;
const poll = async () => { for (;;) { const j = (await call('POST', '/api/athena/shadow/poll', sup, {})).json; if (j.status !== 'ocupado') return j; await new Promise((r) => setTimeout(r, 400)); } };
const settings = { enabled: false, assistantName: 'Camila', businessAbout: 'Ropa.', tone: '', shippingPolicy: 'Todo el país.', paymentPolicy: 'Contraentrega.', extraRules: '', model: 'claude-haiku-5-5', createOrders: true };
await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', formHomeUrl: `https://docs.google.com/forms/d/e/${HOME}/viewform`, formSeller: 'asesora numero 4', formPage: 'tienda 35' });
await call('POST', '/api/athena/products', sup, { name: 'Camisetas Básicas', price: 39900, offers: '5 x $99.900', category: 'Camisetas Basicas' });

// ── Conexión ──
let r = await call('GET', '/api/athena/shadow', sup);
check('al empezar la sombra está apagada y sin página', r.status === 200 && r.json.enabled === false && r.json.hasToken === false && r.json.total === 0, r.json);
check('la vendedora no ve ni cambia la sombra', (await call('GET', '/api/athena/shadow', v1)).status === 403 && (await call('PUT', '/api/athena/shadow', sup, { pageId: PAGE, token: TOKEN, enabled: true })).status === 403);
check('sin token no se conecta', (await call('PUT', '/api/athena/shadow', adm, { pageId: PAGE, enabled: true })).json.error?.code === 'falta_token');
check('un token que Pancake rechaza no se guarda', (await call('PUT', '/api/athena/shadow', adm, { pageId: PAGE, token: 'token-equivocado-123', enabled: true })).json.error?.code === 'pancake_rechazo' && (await call('GET', '/api/athena/shadow', adm)).json.hasToken === false);

// Una conversación que ya venía de antes de encender la sombra.
write(`${PAGE}_573001110000`, 'Hola, ya hice el pedido ayer', null, new Date(Date.now() - 3_600_000));
await wait(1100);
r = await call('PUT', '/api/athena/shadow', adm, { pageId: PAGE, token: TOKEN, enabled: true, dailyLimit: 2 });
check('conecta la página y enciende la sombra, sin devolver el token', r.status === 200 && r.json.enabled === true && r.json.hasToken === true && r.json.pageId === PAGE && !JSON.stringify(r.json).includes(TOKEN), r.json);
await wait(1100);
write(`${PAGE}_573001110000`, 'y cuándo llega?', null);
r = await poll();
check('una conversación que empezó antes de la sombra no entra', r.status === 'ok' && r.suggestions === 0 && (await shadowList()).conversations.length === 0, r);

// ── Conversación nueva ──
const C1 = `${PAGE}_573001112233`;
write(C1, '¡Hola! Quiero más información.', null);
r = await poll();
let list = (await shadowList()).conversations;
check('una conversación nueva entra y Athena prepara su respuesta', r.suggestions === 1 && list.length === 1 && list[0].isShadow === true, [r, list]);
let d = await conv(list[0].id);
check('quedan el mensaje real del cliente y la sugerencia, marcada como no enviada', d.messages.length === 2 && d.messages[0].role === 'cliente' && d.messages[1].role === 'athena' && d.messages[1].meta.shadow === true && d.messages[1].body.includes('SUGERENCIA para: ¡Hola!'), d.messages);
check('la sugerencia queda justo después del mensaje del cliente', new Date(d.messages[1].createdAt).getTime() - new Date(d.messages[0].createdAt).getTime() < 50, d.messages.map((m) => m.createdAt));
check('consultar otra vez no repite la sugerencia', (await poll()).suggestions === 0 && (await conv(list[0].id)).messages.length === 2);

// La vendedora responde con texto y fotos; el cliente sigue.
write(C1, '5 camisetas por $99.900', 'Carolina');
write(C1, null, 'Carolina', new Date(), [{ type: 'photo' }]);
write(C1, 'soy de cartagena, carrera 15 # 20-19 barrio Remanso', null);
r = await poll();
d = await conv(list[0].id);
const roles = d.messages.map((m) => m.role);
check('la respuesta real de la vendedora queda guardada, fotos incluidas', d.messages.some((m) => m.role === 'persona' && m.sender === 'Carolina' && m.body === '5 camisetas por $99.900') && d.messages.some((m) => m.role === 'persona' && m.body === '[Foto o archivo]'), d.messages);
check('Athena prepara una respuesta para el nuevo turno del cliente', r.suggestions === 1 && roles.join() === 'cliente,athena,persona,persona,cliente,athena' && /Los datos están completos/.test(d.messages.at(-1).body), roles);
const sent = seen.at(-2).messages.filter((m) => typeof m.content === 'string' && !m.content.startsWith('<estado>'));
check('Athena ve la conversación real, no sus propias sugerencias', sent.map((m) => m.role).join() === 'user,assistant,assistant,user' && sent[1].content === '5 camisetas por $99.900' && !sent.some((m) => m.content.includes('SUGERENCIA')), sent);
const stateOf = (req) => req.messages.find((m) => typeof m.content === 'string' && m.content.startsWith('<estado>'))?.content ?? '';
check('si el equipo ya respondió, Athena sabe que la bienvenida ya pasó; en el primer mensaje no', stateOf(seen.at(-2)).includes('la bienvenida ya pasó') && !stateOf(seen[0]).includes('la bienvenida ya pasó'), [stateOf(seen[0]), stateOf(seen.at(-2))]);

// El cliente confirma: Athena registraría la venta, pero no escribe en el formulario.
write(C1, 'sí', null);
await poll();
d = await conv(list[0].id);
check('en sombra no registra la venta de verdad', posts.length === 0 && d.conversation.orderCode === 'SOMBRA' && d.messages.some((m) => m.role === 'sistema' && m.body.startsWith('En sombra: aquí Athena registraría la venta')), [posts, d.conversation.orderCode, d.messages.filter((m) => m.role === 'sistema')]);
write(C1, 'quiero hablar con un asesor', null);
await poll();
d = await conv(list[0].id);
check('en sombra no cambia quién lleva la conversación ni pide atención', d.conversation.status === 'bot' && d.conversation.attention === false && d.messages.some((m) => m.role === 'sistema' && m.body.includes('habría pasado la conversación a una persona')), d.conversation);
check('nunca le escribe a Pancake', writes.length === 0, writes);

// ── Solo lectura y separada de las bandejas ──
check('no se puede escribir ni tomar una conversación en sombra', (await call('POST', `/api/athena/conversations/${list[0].id}/message`, sup, { body: 'hola' })).json.error?.code === 'solo_lectura' && (await call('POST', `/api/athena/conversations/${list[0].id}/takeover`, sup, { human: true })).json.error?.code === 'solo_lectura');
r = await call('GET', '/api/athena/conversations', sup);
check('la sombra no aparece en las bandejas normales ni en sus contadores', r.json.conversations.length === 0 && r.json.counts.total === 0 && r.json.counts.attention === 0 && r.json.counts.shadow === 1, r.json.counts);

// ── Tope diario ──
write(`${PAGE}_573001114444`, 'hola', null);
write(`${PAGE}_573001115555`, 'hola', null);
await poll();
check('respeta el tope de conversaciones nuevas por día', (await shadowList()).conversations.length === 2 && (await call('GET', '/api/athena/shadow', sup)).json.today === 2, (await shadowList()).conversations.length);

// ── De qué anuncio llegó ──
await call('PUT', '/api/athena/shadow', adm, { pageId: PAGE, enabled: true, dailyLimit: 10 });
const prod = (await call('GET', '/api/athena/products', sup)).json.products[0];
r = await call('PUT', `/api/athena/products/${prod.id}`, sup, { name: prod.name, price: prod.price, offers: prod.offers, category: prod.category, adLinks: ['https://fb.me/AbC123?x=1', 'fb.me/AbC123/', ' '] });
check('el producto guarda sus enlaces de anuncio en forma corta y sin repetir', r.status === 200 && JSON.stringify((await call('GET', '/api/athena/products', sup)).json.products[0].adLinks) === '["fb.me/AbC123"]', (await call('GET', '/api/athena/products', sup)).json.products[0]);
const estado = () => seen.at(-1).messages.find((m) => typeof m.content === 'string' && m.content.startsWith('<estado>')).content;
write(`${PAGE}_573001116666`, 'Hola. ¿Puedo obtener más información sobre esto?', null, new Date(), [{ type: 'ad_click', url: 'https://fb.me/AbC123' }]);
await poll();
d = await conv((await shadowList()).conversations.find((c) => c.phone.endsWith('3001116666')).id);
check('un chat que llega por un anuncio conocido le dice a Athena de qué producto es', estado().includes('Producto del anuncio por el que llegó el cliente: Camisetas Básicas') && d.messages[0].role === 'sistema' && d.messages[0].body.includes('fb.me/AbC123') && d.messages[0].body.includes('«Camisetas Básicas»') && d.messages[1].role === 'cliente', [estado(), d.messages]);
write(`${PAGE}_573001117777`, 'Hola', null, new Date(), [{ type: 'ad_click', url: 'https://fb.me/OtroAnuncio9' }]);
await poll();
d = await conv((await shadowList()).conversations.find((c) => c.phone.endsWith('3001117777')).id);
check('si el anuncio no está asignado, Athena no supone el producto y el chat muestra el enlace para asignarlo', !estado().includes('Producto del anuncio') && d.messages[0].role === 'sistema' && d.messages[0].body.includes('fb.me/OtroAnuncio9') && d.messages[0].body.includes('no está asignado'), [estado(), d.messages]);
check('la regla de preguntar primero por el producto va en las instrucciones', JSON.stringify(seen.at(-1).system).includes('preguntarle qué producto le interesa'));
check('un lugar de fuera de Colombia que nombre el cliente es un diseño, no su ciudad; y a marcas y modelos se les dice que sí', JSON.stringify(seen.at(-1).system).includes('Diseños, no ciudades') && JSON.stringify(seen.at(-1).system).includes('Notre Dame') && JSON.stringify(seen.at(-1).system).includes('Marcas, modelos y diseños sí se manejan') && JSON.stringify(seen.at(-1).system).includes('sigue tú con la venta') && !JSON.stringify(seen.at(-1).system).includes('El cliente pregunta por un modelo en particular'));
check('si pide el catálogo, Athena no le dice que no lo tiene: le manda fotos', JSON.stringify(seen.at(-1).system).includes('pide expresamente el catálogo') && (!JSON.stringify(seen.at(-1).system).includes('(tiene fotos)') || JSON.stringify(seen.at(-1).system).includes('Nunca le digas que no tienes el catálogo')));
check('y esa pregunta va abierta, sin darle opciones al cliente', JSON.stringify(seen.at(-1).system).includes('sin darle opciones') && !JSON.stringify(seen.at(-1).system).includes('nómbrale los'));
let ads = (await call('GET', '/api/athena/ads', sup)).json.ads;
check('la lista de anuncios muestra los que han traído clientes y de qué producto es cada uno', ads.length === 2 && ads.find((x) => x.link === 'fb.me/AbC123').productName === 'Camisetas Básicas' && ads.find((x) => x.link === 'fb.me/AbC123').chats === 1 && ads.find((x) => x.link === 'fb.me/OtroAnuncio9').productId === null && (await call('GET', '/api/athena/ads', v1)).status === 403, ads);
r = await call('PUT', '/api/athena/ads', sup, { link: 'https://fb.me/OtroAnuncio9?x=1', productId: prod.id });
ads = (await call('GET', '/api/athena/ads', sup)).json.ads;
check('un anuncio se asigna a su producto con un clic', r.status === 200 && ads.every((x) => x.productId === prod.id) && (await call('GET', '/api/athena/products', sup)).json.products[0].adLinks.length === 2, [r.json, ads]);
write(`${PAGE}_573001117778`, 'Hola', null, new Date(), [{ type: 'ad_click', url: 'https://fb.me/OtroAnuncio9' }]);
await poll();
check('desde el siguiente chat de ese anuncio, Athena ya sabe el producto', estado().includes('Producto del anuncio por el que llegó el cliente: Camisetas Básicas'), estado());
write(`${PAGE}_573001117778`, 'Hola de nuevo', null, new Date(), [{ type: 'ad_click', url: 'https://fb.me/AbC123' }]);
await poll();
const again = await conv((await shadowList()).conversations.find((c) => c.phone.endsWith('3001117778')).id);
check('si el cliente vuelve por otro anuncio, vale el más reciente', again.messages.some((m) => m.role === 'sistema' && m.body.startsWith('Volvió a escribir desde otro anuncio fb.me/AbC123')), again.messages.filter((m) => m.role === 'sistema'));
r = await call('PUT', '/api/athena/ads', sup, { link: 'fb.me/OtroAnuncio9', productId: null });
check('y se puede dejar sin asignar', (await call('GET', '/api/athena/ads', sup)).json.ads.find((x) => x.link === 'fb.me/OtroAnuncio9').productId === null && (await call('GET', '/api/athena/products', sup)).json.products[0].adLinks.length === 1);
await poll();
check('el aviso del anuncio no se repite', (await conv(d.conversation.id)).messages.filter((m) => m.role === 'sistema').length === 1);

// ── Fotos del cliente ──
const CF = `${PAGE}_573001118888`;
const foto = (n) => ({ type: 'photo', url: `https://content.pancake.test/${n}` });
write(CF, 'quiero esta', null, new Date(), [foto('f1')]);
await poll();
let imgs = seen.at(-1).messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((x) => x.type === 'image');
d = await conv((await shadowList()).conversations.find((c) => c.phone.endsWith('3001118888')).id);
check('Athena ve la foto que manda el cliente', imgs.length === 1 && imgs[0].source.type === 'url' && imgs[0].source.url === 'https://content.pancake.test/f1' && d.messages.at(-1).role === 'athena' && seen.at(-1).messages.some((m) => Array.isArray(m.content) && m.content.some((x) => x.type === 'text' && x.text === 'quiero esta')), [imgs, d.messages]);
await wait(1100);
write(CF, null, null, new Date(), [foto('f2'), foto('f3')]);
await wait(1100);
write(CF, 'y esta otra', null, new Date(), [foto('f4')]);
await poll();
imgs = seen.at(-1).messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((x) => x.type === 'image').map((x) => x.source.url.split('/').pop());
d = await conv(d.conversation.id);
check('solo ve las tres fotos más recientes, y un mensaje que es solo foto queda como «[Foto]»', imgs.join() === 'f2,f3,f4' && d.messages.some((m) => m.role === 'cliente' && m.body === '[Foto]'), [imgs, d.messages.map((m) => m.body)]);
check('las fotos del equipo no se le pasan como imagen', !JSON.stringify(seen.slice(0, -2)).includes('"type":"image"'));
const CR = `${PAGE}_573001119999`;
write(CR, 'mira', null, new Date(), [foto('foto-rota')]);
r = await poll();
d = await conv((await shadowList()).conversations.find((c) => c.phone.endsWith('3001119999')).id);
check('si la IA no puede abrir la foto, responde sin ella en vez de fallar', r.suggestions === 1 && d.messages.at(-1).role === 'athena' && !JSON.stringify(seen.at(-1).messages).includes('foto-rota') && JSON.stringify(seen.at(-1).messages).includes('no se pudo abrir'), [r, d.messages]);

// ── Audios ──
const CA = `${PAGE}_573001110101`;
write(CA, null, null, new Date(), [{ type: 'audio', url: 'https://content.pancake.test/nota' }]);
await poll();
d = await conv((await shadowList()).conversations.find((c) => c.phone.endsWith('3001110101')).id);
check('una nota de voz le llega a Athena como «[Audio]» y la regla le dice que pida el mensaje por escrito', d.messages[0].body === '[Audio]' && d.messages.at(-1).body.includes('SUGERENCIA para: [Audio]') && JSON.stringify(seen.at(-1).system).includes('no puedes escuchar audios'), d.messages);

{
  const cfg = (await call('GET', '/api/athena/settings', adm)).json.settings;
  await call('PUT', '/api/athena/settings', adm, { ...cfg, audioToHuman: true });
  const CB = `${PAGE}_573001110102`;
  write(CB, null, null, new Date(), [{ type: 'audio', url: 'https://content.pancake.test/nota' }]);
  await poll();
  d = await conv((await shadowList()).conversations.find((c) => c.phone.endsWith('3001110102')).id);
  check('con los audios para un asesor, en sombra anota que lo habría pasado y no sugiere respuesta', !d.messages.some((m) => m.role === 'athena') && d.messages.some((m) => m.role === 'sistema' && /habría pasado.*audio/.test(m.body)), d.messages);
  await call('PUT', '/api/athena/settings', adm, { ...cfg, audioToHuman: false });
}

// ── Un mismo producto vendido desde varias páginas: la venta se anota con la página del anuncio ──
await call('PUT', '/api/athena/shadow', adm, { pageId: PAGE, enabled: true, dailyLimit: 50 });
const formPages = (await call('GET', '/api/athena/forms', adm)).json.pages.filter((x) => x.toLowerCase() !== 'tienda 35');
const MAIN = formPages[0], OTHER = formPages[1];
const multi = (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.name === 'Camisetas Básicas');
const multiBody = { name: multi.name, price: multi.price, offers: multi.offers, category: multi.category };
r = await call('PUT', `/api/athena/products/${multi.id}`, sup, { ...multiBody, formPage: MAIN, adLinks: ['fb.me/AbC123', 'fb.me/DeLaOtra1'], extraPages: [{ page: OTHER, adLinks: ['https://fb.me/DeLaOtra1?x=2', 'fb.me/DeLaOtra2'] }, { page: OTHER, adLinks: ['fb.me/Repetida'] }, { page: MAIN, adLinks: ['fb.me/NoVa'] }] });
let mp = (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.id === multi.id);
check('un producto guarda otras páginas con sus enlaces; un enlace queda en una sola página y la principal no se repite', r.status === 200 && mp.formPage === MAIN && JSON.stringify(mp.extraPages) === JSON.stringify([{ page: OTHER, links: ['fb.me/DeLaOtra1', 'fb.me/DeLaOtra2'] }]) && JSON.stringify(mp.adLinks) === '["fb.me/AbC123","fb.me/DeLaOtra1","fb.me/DeLaOtra2"]', mp);
const saleNote = async (phone) => (await conv((await shadowList()).conversations.find((c) => c.phone.endsWith(phone)).id)).messages.filter((m) => m.role === 'sistema' && m.body.includes('registraría la venta')).at(-1)?.body ?? '';
const CM1 = `${PAGE}_573001120001`, CM2 = `${PAGE}_573001120002`, CM3 = `${PAGE}_573001120003`;
write(CM1, 'soy de cartagena, carrera 15 # 20-19 barrio Remanso', null, new Date(), [{ type: 'ad_click', url: 'https://fb.me/DeLaOtra2' }]);
write(CM2, 'soy de cartagena, carrera 15 # 20-19 barrio Remanso', null, new Date(), [{ type: 'ad_click', url: 'https://fb.me/AbC123' }]);
write(CM3, 'soy de cartagena, carrera 15 # 20-19 barrio Remanso', null);
await poll();
write(CM1, 'sí', null); write(CM2, 'sí', null); write(CM3, 'sí', null);
await poll();
check('si el cliente llegó por el anuncio de otra página, la venta se anota con esa página', (await saleNote('3001120001')).includes(`página ${OTHER}`), await saleNote('3001120001'));
check('si llegó por un anuncio de la principal, se anota con la principal', (await saleNote('3001120002')).includes(`página ${MAIN}`), await saleNote('3001120002'));
check('si llegó sin anuncio, se anota con la principal', (await saleNote('3001120003')).includes(`página ${MAIN}`), await saleNote('3001120003'));
r = await call('PUT', '/api/athena/ads', sup, { link: 'fb.me/AbC123', productId: multi.id, page: OTHER });
mp = (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.id === multi.id);
check('desde la lista de anuncios se le cambia la página a un anuncio', r.json.page === OTHER && mp.extraPages[0].links.includes('fb.me/AbC123') && mp.adLinks.length === 3 && (await call('GET', '/api/athena/ads', sup)).json.ads.find((x) => x.link === 'fb.me/AbC123').page === OTHER, [r.json, mp]);
r = await call('PUT', '/api/athena/ads', sup, { link: 'fb.me/AbC123', productId: multi.id, page: '' });
mp = (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.id === multi.id);
check('y se devuelve a la principal', r.json.page === MAIN && !mp.extraPages[0].links.includes('fb.me/AbC123') && mp.adLinks.includes('fb.me/AbC123'), [r.json, mp]);
r = await call('PUT', '/api/athena/ads', sup, { link: 'fb.me/DeLaOtra2', productId: null });
mp = (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.id === multi.id);
check('al quitarle un anuncio al producto, también sale de su página', !mp.adLinks.includes('fb.me/DeLaOtra2') && !mp.extraPages[0].links.includes('fb.me/DeLaOtra2'), mp);

// Dos mensajes seguidos del cliente, sin que el equipo responda: en el segundo Athena ya saludó.
const CW = `${PAGE}_573001113131`;
write(CW, 'Hola, info', null);
await poll();
const firstState = stateOf(seen.at(-1));
write(CW, 'les hablo desde Neiva, cómo es el envío?', null);
await poll();
check('si Athena ya preparó su respuesta y el cliente escribe otra vez, no repite la bienvenida', !firstState.includes('la bienvenida ya pasó') && stateOf(seen.at(-1)).includes('Ya le respondiste antes al cliente') && stateOf(seen.at(-1)).includes('la bienvenida ya pasó'), [firstState, stateOf(seen.at(-1))]);

// ── El cliente está escogiendo: manda fotos de lo que quiere, una tras otra ──
const CE = `${PAGE}_573001114242`;
const FOTO = [{ type: 'photo', url: 'https://content.pancake.test/escogida.jpg' }];
write(CE, 'Hola, info', null);
await poll();
write(CE, null, 'Carolina', new Date(), [{ type: 'photo' }]);
write(CE, 'De aquí la blanca 1', null);
write(CE, null, null, new Date(), FOTO);
const beforeHold = seen.length;
await poll();
write(CE, 'y de aquí la negra', null);
write(CE, null, null, new Date(), FOTO);
await poll();
check('mientras el cliente escoge con fotos, Athena espera en vez de responder a cada mensaje', seen.length === beforeHold, seen.length - beforeHold);
await new Promise((r) => setTimeout(r, 10500));
const afterHold = JSON.stringify(seen.at(-1)?.messages ?? '');
check('y al terminar la espera responde una sola vez, con todo lo que el cliente mandó', seen.length === beforeHold + 1 && afterHold.includes('De aquí la blanca 1') && afterHold.includes('y de aquí la negra'), [seen.length - beforeHold, afterHold.slice(-400)]);
write(CE, 'cuánto vale el envío?', null);
await poll();
check('si la foto ya quedó atrás, una pregunta se responde de una', seen.length === beforeHold + 2, seen.length - beforeHold);

// ── Manda las fotos y después escribe «así»: ya terminó de escoger, se responde casi de una ──
const CSI = `${PAGE}_573001114343`;
write(CSI, 'Hola, info', null);
await poll();
write(CSI, null, 'Carolina', new Date(), [{ type: 'photo' }]);
write(CSI, null, null, new Date(), FOTO);
write(CSI, null, null, new Date(), FOTO);
const beforeAsi = seen.length;
await poll();
check('con solo fotos, sigue esperando', seen.length === beforeAsi, seen.length - beforeAsi);
await new Promise((r) => setTimeout(r, 50));
write(CSI, 'Así', null);
await poll();
await new Promise((r) => setTimeout(r, 3000));
const afterAsi = JSON.stringify(seen.at(-1)?.messages ?? '');
check('si después de las fotos escribe «así», responde en segundos y no espera los minutos completos', seen.length === beforeAsi + 1 && afterAsi.includes('Así'), [seen.length - beforeAsi, afterAsi.slice(-300)]);

// ── Chats con la etiqueta de venta: en sombra tampoco se prepara respuesta ──
const lineQ = (await call('GET', '/api/athena/lines', adm)).json.lines[0].id;
await call('PUT', `/api/athena/lines/${lineQ}`, adm, { quietTag: 'venta' });
const CQ = `${PAGE}_573001115151`;
write(CQ, 'Hola, info', null);
await poll();
tagsOf[CQ] = [{ id: 7, text: 'Venta' }];
const beforeQuiet = seen.length;
write(CQ, 'gracias, ya lo recibí', null);
await poll();
let dq = await conv((await shadowList()).conversations.find((c) => c.phone.endsWith('3001115151')).id);
check('en sombra, a un chat con la etiqueta de venta no se le prepara respuesta', seen.length === beforeQuiet + 1 && dq.messages.filter((m) => m.role === 'athena').length === 1 && dq.messages.some((m) => m.role === 'sistema' && m.body.includes('tiene la etiqueta «venta»')) && dq.conversation.attention === false, [seen.length - beforeQuiet, dq.messages.slice(-3)]);
write(CQ, 'pero me llegó dañado', null);
await poll();
dq = await conv(dq.conversation.id);
check('y si es un reclamo queda marcado para una persona, con el motivo', dq.conversation.attention === true && /Reclamo de un cliente que ya compró: .*dañado/.test(dq.conversation.handoffReason ?? '') && dq.messages.filter((m) => m.role === 'athena').length === 1 && dq.messages.some((m) => m.role === 'sistema' && m.body.startsWith('En sombra: Athena no habría respondido')), [dq.conversation, dq.messages.slice(-2)]);
await call('PUT', `/api/athena/lines/${lineQ}`, adm, { quietTag: '' });

// ── Apagar ──
r = await call('PUT', '/api/athena/shadow', adm, { pageId: PAGE, enabled: false });
check('se apaga conservando la página y el token', r.json.enabled === false && r.json.hasToken === true);
write(C1, 'siguen ahí?', null);
r = await poll();
check('apagada, no lee nada', r.status === 'apagado' && (await conv(list[0].id)).messages.at(-1).body !== 'siguen ahí?', r);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
