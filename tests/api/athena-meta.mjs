// Anuncios desde Meta: con el permiso de leer las cuentas publicitarias, Athena sabe de qué producto es cada anuncio.
// Usa un Meta imitado (4194), enlaces cortos imitados (4195), un Pancake imitado (4199) y una IA imitada (4200).
// Uso: node athena-meta.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 900)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(250); } return false; };

// ── Meta imitado: dos cuentas publicitarias, con sus anuncios y las páginas que publican ──
const GOOD = 'EAAprueba1234567890abcdefghij';
let accepted = GOOD;
const leaked = [];
const creatives = {
  111: [
    { id: 'c1', body: '🔥 Combo 12 bóxers + 12 medias gratis por $99.900', title: 'Chatea con nosotros', effective_object_story_id: 'P1_122150809407477746' },
    { id: 'c2', body: 'Polos del verde: 1 por $69.900, 2 por $89.900', title: 'Chatea con nosotros', effective_object_story_id: 'P2_122153628051477746' },
    // Anuncio de Instagram: el cliente llega con el enlace de la publicación de Instagram, no con uno corto.
    { id: 'c7', body: 'Bóxers en Instagram: 12 + 12 medias', title: '', effective_object_story_id: 'P1_122160000000111111', instagram_permalink_url: 'https://www.instagram.com/p/DfxIgPrueba_1/' },
    { id: 'c0', body: '', title: '', effective_object_story_id: 'P1_122100000000477746', object_story_spec: { page_id: 'P1', video_data: { message: 'Bóxers viejos' } } },
  ],
  222: [
    { id: 'c3', body: 'Reloj inteligente resistente al agua a solo $79.900. 2 por $139.900', effective_object_story_id: '30003_1154741510778127' },
    { id: 'c5', body: 'Reloj inteligente: el más vendido, $79.900', effective_object_story_id: '30003_1154741510778999' },
    // Anuncio de video con varios textos: el texto no viene en «body» y el enlace lleva el número del video.
    { id: 'c6', body: '', effective_object_story_id: '30003_1167486115858509', object_story_spec: { page_id: '30003', video_data: { video_id: '1148361861446988' } }, asset_feed_spec: { bodies: [{ text: 'Reloj inteligente sumergible, $79.900' }, { text: 'Otro texto' }], videos: [{ video_id: '1625567469091796' }] } },
  ],
};
// La cuenta 222 no entrega la lista de sus páginas: el nombre se le pregunta a Meta por el número de la página.
const pagesOf = { 111: [{ id: 'P1', name: 'King Boxer Oficial' }, { id: 'P2', name: 'Verdolaga Sport' }] };
const nodes = {
  '/30003': { name: 'Gadgets Store' },
  // Un código de publicación (pfbid…): Meta dice a qué publicación corresponde.
  '/61500000000001_pfbid0CodigoBoxer': { id: 'P1_122150809407477746' },
};
const metaAsked = [];
const tooBig = [];
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const reply = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
  if (url.searchParams.has('access_token')) leaked.push(url.pathname);
  if (req.headers.authorization !== `Bearer ${accepted}`) return reply(400, { error: { message: 'Error validating access token', type: 'OAuthException', code: 190 } });
  const path = url.pathname;
  if (path === '/me') return reply(200, { id: '900', name: 'Dueño Prueba' });
  if (path === '/me/adaccounts') return reply(200, { data: [{ account_id: '111', id: 'act_111' }, { account_id: '222', id: 'act_222' }] });
  if (path === '/debug_token') return reply(200, { data: { expires_at: Math.floor(Date.now() / 1000) + 50 * 86400 } });
  if (nodes[path]) { metaAsked.push(path); return reply(200, nodes[path]); }
  const m = /^\/act_(\d+)\/(adcreatives|promote_pages)$/.exec(path);
  if (!m) { metaAsked.push(path); return reply(404, { error: { message: 'no existe', code: 803 } }); }
  if (m[2] === 'promote_pages') return pagesOf[m[1]] ? reply(200, { data: pagesOf[m[1]] }) : reply(400, { error: { message: 'sin permiso para las páginas', code: 100 } });
  // Como Meta con anuncios pesados: una página de más de 50 se rechaza y hay que pedirla más chica.
  if (m[2] === 'adcreatives' && Number(url.searchParams.get('limit') || 25) > 50) { tooBig.push(url.searchParams.get('limit')); return reply(500, { error: { message: "Please reduce the amount of data you're asking for, then retry your request", code: 1 } }); }
  // De a dos por página, para que se lea más de una.
  const all = creatives[m[1]] ?? [];
  const from = Number(url.searchParams.get('after') || 0);
  const data = all.slice(from, from + 2);
  return reply(200, { data, paging: from + 2 < all.length ? { cursors: { after: String(from + 2) }, next: 'https://graph.test/next' } : { cursors: { after: String(from + 2) } } });
}).listen(4194, '127.0.0.1');

// ── Enlaces cortos imitados: a qué publicación lleva cada uno ──
const SHORT = {
  boxer1: 'https://www.facebook.com/story.php?story_fbid=122150809401477746&id=61594332388056',
  polo1: 'https://www.facebook.com/story.php?story_fbid=122153628045477746&id=61500000000002&post_id=61500000000002_122153628045477746',
  reloj1: 'https://www.facebook.com/61500000000003/posts/1154741510778127/',
  reloj2: 'https://www.facebook.com/story.php?story_fbid=1154741510778999&id=61500000000003',
  perdido1: 'https://www.facebook.com/story.php?story_fbid=pfbid0abcdef&id=61599999999999',
  reloj3: 'https://www.facebook.com/reel/1625567469091796/',
  reloj4: 'https://www.facebook.com/story.php?story_fbid=1148361861446988&id=61500000000003',
  codigo1: 'https://www.facebook.com/61500000000001/posts/pfbid0CodigoBoxer/',
  tarde1: 'https://www.facebook.com/story.php?story_fbid=122177000001333333&id=61594332388056',
  boxer2:'https://www.facebook.com/story.php?story_fbid=122150900001477746&id=61594332388056',
  calef1: 'https://www.facebook.com/story.php?story_fbid=122190000001555555&id=61594332388056',
  bateria1: 'https://www.facebook.com/story.php?story_fbid=122190000002666666&id=61594332388056',
  mudo1: 'https://www.facebook.com/story.php?story_fbid=122190000003111222&id=61594332388056',
  mudo2: 'https://www.facebook.com/story.php?story_fbid=122190000004222333&id=61594332388056',
  mudo3: 'https://www.facebook.com/story.php?story_fbid=122190000005444888&id=61594332388056',
  // Enlaces de «Compartir» de Facebook: no son los del clic, pero llevan al video o a la publicación del anuncio.
  'share/v/videoreloj/': 'https://www.facebook.com/61500000000003/videos/1625567469091796/?rdid=abc&share_url=x',
  'share/p/polos/': 'https://www.facebook.com/story.php?story_fbid=122153628045477746&id=61500000000002',
  'share/v/otro/': 'https://www.facebook.com/61500000000009/videos/999999999999999/',
};
createServer((req, res) => {
  const code = req.url.slice(1);
  if (!SHORT[code]) { res.writeHead(404); return res.end(); }
  res.writeHead(302, { location: SHORT[code] });
  res.end();
}).listen(4195, '127.0.0.1');

// ── Pancake imitado, una página ──
const PG = 'waba_meta', TOKEN = 'tok-meta-1234567890';
const stamp = (d = new Date()) => d.toISOString().replace('Z', '000');
const convs = {}; const updated = {}; const sent = []; let seq = 0;
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', () => {
    const reply = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    const m = /^\/(v1|v2)\/pages\/([^/]+)\/(users|upload_contents|conversations|conversations\/([^/]+)\/(messages|unread))$/.exec(url.pathname);
    if (!m || m[2] !== PG || url.searchParams.get('page_access_token') !== TOKEN) return reply(401, { success: false });
    if (m[3] === 'users') return reply(200, { success: true, users: [] });
    if (m[3] === 'upload_contents') return reply(200, { success: true, id: 'content_1' });
    if (m[3] === 'conversations') {
      const since = Number(url.searchParams.get('since')) * 1000;
      return reply(200, { success: true, conversations: Object.entries(updated).filter(([, at]) => at.getTime() >= since).map(([id, at]) => ({ id, type: 'INBOX', updated_at: stamp(at) })) });
    }
    const conv = decodeURIComponent(m[4]);
    if (m[5] === 'unread') return reply(200, { success: true });
    if (req.method === 'GET') return reply(200, { success: true, messages: convs[conv] ?? [] });
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const id = `out_${++seq}`;
    sent.push({ conv, id, ...body });
    (convs[conv] ??= []).unshift({ id: `eco_${seq}`, message: body.message ?? '(plantilla)', inserted_at: stamp(), from: { id: PG, admin_name: 'Public API' } });
    updated[conv] = new Date();
    reply(200, { success: true, id });
  });
}).listen(4199, '127.0.0.1');
const write = (conv, message, code) => {
  (convs[conv] ??= []).unshift({ id: `m_${++seq}`, message, attachments: code ? [{ type: 'ad_click', url: code.startsWith('http') ? code : `https://fb.me/${code}` }] : undefined, inserted_at: stamp(), from: { id: 'cliente', name: 'Cliente' } });
  updated[conv] = new Date();
};

// ── IA imitada: decide el producto de un anuncio por palabras, y responde los chats ──
const seen = [];
const matches = [];
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const b = JSON.parse(body || '{}');
    // El último turno del historial llega como un bloque marcado para la caché: aquí se lee como texto, igual que los demás.
    for (const m of b.messages ?? []) if (Array.isArray(m.content) && m.content.length === 1 && m.content[0].type === 'text') { m.cached = Boolean(m.content[0].cache_control); m.content = m.content[0].text; }
    seen.push(b);
    res.setHeader('content-type', 'application/json');
    const out = (text) => res.end(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 20 } }));
    if (b.system?.[0]?.text?.startsWith('Ordenas el catálogo')) {
      const asked = b.messages[0].content;
      matches.push(asked);
      const list = [...asked.matchAll(/^(\d+)\. (.+?) — /gm)].map((x) => ({ n: Number(x[1]), name: x[2] }));
      const n = (name) => list.find((p) => p.name === name)?.n ?? null;
      const text = /Texto: (.*)/.exec(asked)?.[1] ?? '';
      if (/Climatizador/.test(text)) return out(`{"producto": ${n('Calefactor')}, "pagina": "", "seguridad": "media", "nuevo": null, "otros": [${n('Calefactor promo 2')}], "motivo": "Hay dos calefactores"}`);
      if (/batería/i.test(text)) return out(`{"producto": ${n('Bateria')}, "pagina": "", "seguridad": "media", "nuevo": null, "otros": [], "motivo": "Es la batería, con otro precio"}`);
      if (/bóxers/i.test(text)) return out(`{"producto": ${n('Combo de bóxers')}, "pagina": "King Boxer", "seguridad": "alta", "nuevo": null, "motivo": "Combo de 12 bóxers con medias"}`);
      if (/Polos/.test(text)) return out(`{"producto": ${n('Polo Nacional')}, "pagina": "", "seguridad": "media", "nuevo": null, "motivo": "Puede ser el polo o la camiseta"}`);
      if (/Reloj/.test(text)) return out(n('Reloj inteligente') ? `{"producto": ${n('Reloj inteligente')}, "pagina": "", "seguridad": "alta", "nuevo": null, "motivo": "El reloj"}` : '{"producto": null, "pagina": "", "seguridad": "alta", "nuevo": {"nombre": "Reloj inteligente", "precio": 79900, "ofertas": "2 por $139.900"}, "motivo": "No está en el catálogo"}');
      // Sin texto del anuncio, la IA arriesga con la página.
      return out(`{"producto": ${n('Combo de bóxers')}, "pagina": "", "seguridad": "alta", "nuevo": null, "motivo": "Solo por la página"}`);
    }
    const said = b.messages.filter((x) => x.role === 'user' && typeof x.content === 'string' && !x.content.startsWith('<estado>')).at(-1)?.content ?? '';
    out(`RESPUESTA a: ${said}`);
  });
}).listen(4200, '127.0.0.1');

const adm = await login('admin'), sup = await login('supervisora');
const poll = async () => { for (;;) { const j = (await call('POST', '/api/athena/shadow/poll', sup, {})).json; if (j.status !== 'ocupado') return j; await wait(400); } };
const ads = async () => (await call('GET', '/api/athena/ads', sup)).json.ads;
const adOf = async (code) => (await ads()).find((a) => a.link === `fb.me/${code}`);
const meta = async () => (await call('GET', '/api/athena/meta', sup)).json.meta;
await call('PUT', '/api/athena/settings', adm, { enabled: false, assistantName: 'Camila', businessAbout: 'Tienda.', tone: '', shippingPolicy: 'Todo el país.', paymentPolicy: 'Contraentrega.', extraRules: '', model: 'claude-haiku-5-5', createOrders: true });

// ── Catálogo y una línea que solo lee anuncios ──
const boxerId = (await call('POST', '/api/athena/products', sup, { name: 'Combo de bóxers', price: 99900, offers: '12 bóxers + 12 medias', formPage: 'King Boxer' })).json.id;
const poloId = (await call('POST', '/api/athena/products', sup, { name: 'Polo Nacional', price: 69900, formPage: 'Verdolaga' })).json.id;
await call('POST', '/api/athena/products', sup, { name: 'Camiseta Nacional', price: 99900, formPage: 'Verdolaga' });
const long = await call('POST', '/api/athena/products', sup, { name: 'Producto con descripción larga', price: 1000, active: false, description: 'Detalle. '.repeat(440) });
check('la descripción de un producto acepta hasta 4.000 letras', long.status < 300 && Boolean(long.json.id), long);
const line = (await call('POST', '/api/athena/lines', adm, { name: 'Tienda', pageId: PG, token: TOKEN, adsOnly: true })).json;
check('la línea queda leyendo anuncios', line.adsOnly === true, line);
await wait(1100);
const chats = { boxer1: '573001000001', polo1: '573001000002', reloj1: '573001000003', reloj2: '573001000004', perdido1: '573001000005', reloj3: '573001000006', reloj4: '573001000007', codigo1: '573001000010', tarde1: '573001000011', 'https://www.instagram.com/p/DfxIgPrueba_1/': '573001000012' };
for (const [code, phone] of Object.entries(chats)) write(`${PG}_${phone}`, 'Hola, quiero información', code);
await poll();
check('sin Meta conectado, los anuncios quedan sin asignar y sin leer', (await ads()).length === 10 &&(await ads()).every((a) => !a.productId && !a.info), await ads());

// ── Conectar Meta ──
let m = await meta();
check('al empezar Meta no está conectado', m.connected === false, m);
check('solo el administrador conecta Meta', (await call('PUT', '/api/athena/meta', sup, { token: GOOD })).status === 403);
let r = await call('PUT', '/api/athena/meta', adm, { token: 'EAAotroTokenQueMetaNoAcepta123' });
check('un permiso que Meta no acepta no se guarda', r.status === 400 && r.json.error?.code === 'meta_rechazo' && !(await meta()).connected, r.json);
r = await call('PUT', '/api/athena/meta', adm, { token: GOOD });
check('con un permiso bueno queda conectado, con sus cuentas y la fecha en que vence, sin devolver el permiso', r.status === 200 && r.json.meta.connected && r.json.meta.accounts === 2 && r.json.meta.userName === 'Dueño Prueba' && r.json.meta.expiresAt && !JSON.stringify(r.json).includes(GOOD), r.json);
check('al conectar, revisa de una vez los anuncios que estaban sin producto', await until(async () => { const x = await meta(); return !x.reviewing && /Revisados/.test(x.status); }), await meta());
check('si Meta pide menos datos por página, la lectura sigue con páginas más chicas', tooBig.length > 0 && /Anuncios leídos|Revisados/.test((await meta()).status), [tooBig, (await meta()).status]);
m = await meta();
check('lee los anuncios de todas las cuentas, pasando de página', m.ads === 7, m);
check('el permiso va en la cabecera, nunca en la dirección', leaked.length === 0, leaked);
check('lo que cuesta decidir el producto de cada anuncio cuenta en el gasto de la IA de hoy', (await call('GET', '/api/athena/health', sup)).json.spendTodayUsd > 0, (await call('GET', '/api/athena/health', sup)).json);

// ── Lo que decidió con cada anuncio ──
let a = await adOf('boxer1');
check('un anuncio claro queda asignado solo, aunque su número no sea idéntico al del enlace', a.productId === boxerId && a.info.decision === 'auto' && a.page === 'King Boxer', a);
check('y se ve qué dice el anuncio y desde qué página se publica, sin el «Chatea con nosotros»', a.info.pageName === 'King Boxer Oficial' && a.info.text.includes('12 bóxers') && !a.info.text.includes('Chatea'), a.info);
a = await adOf('polo1');
check('si duda, no lo asigna: deja la sugerencia', !a.productId && a.info.decision === 'sugerido' && a.info.product?.id === poloId && a.info.product.confidence === 'media' && a.info.pageName === 'Verdolaga Sport', a);
const products = (await call('GET', '/api/athena/products', sup)).json.products;
const drafts = products.filter((p) => p.name === 'Reloj inteligente');
check('un anuncio de algo que no está en el catálogo crea un borrador apagado, con precio, ofertas y el texto del anuncio', drafts.length === 1 && !drafts[0].active && drafts[0].origin === 'anuncio' && drafts[0].price === 79900 && drafts[0].offers === '2 por $139.900' && drafts[0].description.includes('Reloj inteligente'), drafts);
check('dos anuncios del mismo producto nuevo usan el mismo borrador', drafts[0]?.adLinks.includes('fb.me/reloj1') && drafts[0]?.adLinks.includes('fb.me/reloj2'), drafts[0]?.adLinks);
check('el borrador se le muestra a quien revisa', (await adOf('reloj1')).info.decision === 'nuevo' && (await adOf('reloj1')).productId === drafts[0]?.id);
check('y el aviso de borrador solo aplica mientras el producto siga apagado', (await ads()).every((x) => !x.info?.product || x.info.product.active === (x.info.product.id !== drafts[0]?.id)), (await ads()).map((x) => x.info?.product));
for (const code of ['reloj3', 'reloj4']) {
  a = await adOf(code);
  check(`un anuncio de video con varios textos se encuentra por el número del video (${code}) y se lee su texto`, a.productId === drafts[0]?.id && a.info.text.includes('sumergible') && a.info.pageName === 'Gadgets Store', a);
}
// ── Instagram, códigos de publicación y páginas sin lista ──
a = (await ads()).find((x) => x.link === 'instagram.com/p/DfxIgPrueba_1');
check('un anuncio de Instagram se encuentra por el código de su publicación y queda asignado', a?.productId === boxerId && a.info.decision === 'auto' && a.info.text.includes('Instagram'), a);
a = await adOf('codigo1');
check('un enlace que lleva a un código de publicación (pfbid) se le pregunta a Meta y queda asignado', a.productId === boxerId && a.info.decision === 'auto' && metaAsked.includes('/61500000000001_pfbid0CodigoBoxer'), [a, metaAsked]);
check('si la cuenta no entrega sus páginas, el nombre se le pregunta a Meta por el número', metaAsked.includes('/30003') && (await adOf('reloj1')).info.pageName === 'Gadgets Store', metaAsked);
a = await adOf('tarde1');
check('un anuncio que todavía no está en Meta no se asigna: solo se sabe la página', !a.productId && a.info.status === 'sin_texto' && !a.info.text, a);
a = await adOf('perdido1');
check('al que lleva a un código que Meta no reconoce se le anota lo que Meta respondió, y se pregunta una sola vez', /Al preguntarle a Meta/.test(a.info.reason) && metaAsked.filter((x) => x.includes('pfbid0abcdef')).length === 2, [a.info.reason, metaAsked]);
check('un anuncio que no aparece en Meta no se asigna solo', !a.productId && a.info && a.info.decision !== 'auto', a);

// ── Buscar un anuncio con el enlace de «Compartir» de Facebook ──
const find = async (url) => (await call('GET', `/api/athena/ads/find?url=${encodeURIComponent(url)}`, sup)).json;
let fnd = await find('https://www.facebook.com/share/v/videoreloj/https://www.facebook.com/share/v/videoreloj/');
check('el enlace de compartir un video encuentra los anuncios de ese video, aunque se pegue dos veces', fnd.ok && [...fnd.links].sort().join() === 'fb.me/reloj3,fb.me/reloj4', fnd);
fnd = await find('https://www.facebook.com/share/p/polos/');
check('el de compartir una publicación encuentra su anuncio', fnd.ok && fnd.links.join() === 'fb.me/polo1', fnd);
fnd = await find('https://www.facebook.com/reel/1625567469091796/');
check('y también el enlace directo del reel', [...fnd.links].sort().join() === 'fb.me/reloj3,fb.me/reloj4', fnd);
fnd = await find('https://www.facebook.com/share/v/otro/');
check('un video que no es de ningún anuncio lo dice', fnd.ok && !fnd.links.length && /Ningún anuncio/.test(fnd.reason), fnd);
fnd = await find('https://www.google.com/algo');
check('un enlace que no es de Facebook no se busca', !fnd.ok && !fnd.links.length, fnd);
const picked = (await call('GET', `/api/athena/ads?links=${encodeURIComponent('fb.me/reloj3,fb.me/reloj4')}`, sup)).json.ads;
check('la lista trae justo esos anuncios para poder corregirlos', picked.map((x) => x.link).sort().join() === 'fb.me/reloj3,fb.me/reloj4' && picked.every((x) => x.info?.text), picked);
check('la vendedora no puede buscar anuncios', (await call('GET', `/api/athena/ads/find?url=${encodeURIComponent('https://www.facebook.com/share/v/videoreloj/')}`, await login('vendedora1'))).status === 403);

// ── Mientras la sugerencia espera, Athena ya presenta el producto sugerido ──
await call('PUT', `/api/athena/lines/${line.id}`, adm, { adsOnly: false, enabled: true, liveEnabled: true });
await wait(1100);
{
  const P = `${PG}_573001000020`;
  const before = seen.length;
  write(P, 'info', 'polo1');
  await poll();
  const askedP = seen.slice(before).find((b) => !b.system?.[0]?.text?.startsWith('Ordenas el catálogo') && JSON.stringify(b).includes('573001000020'));
  check('con el anuncio solo sugerido, Athena ya sabe que el cliente viene por el polo y no pregunta cuál producto', JSON.stringify(askedP ?? {}).includes('Producto del anuncio por el que llegó el cliente: Polo Nacional'), (JSON.stringify(askedP ?? {}).match(/Tel.fono del cliente.{0,300}/) ?? ['sin estado'])[0]);
  check('y la sugerencia sigue esperando que alguien la confirme', !(await adOf('polo1')).productId && (await adOf('polo1')).info.decision === 'sugerido', await adOf('polo1'));
}

// ── Aceptar una sugerencia ──
r = await call('PUT', '/api/athena/ads', sup, { link: 'fb.me/polo1', productId: poloId });
a = await adOf('polo1');
check('al aceptar la sugerencia queda asignado y la sugerencia se da por resuelta', r.status === 200 && a.productId === poloId && a.info.decision === 'manual', a);

// ── En vivo: un anuncio que sale hoy se reconoce antes de responder ──
await call('PUT', `/api/athena/lines/${line.id}`, adm, { adsOnly: false, enabled: true, liveEnabled: true });
await wait(1100);
creatives[111].unshift({ id: 'c4', body: 'NUEVO: 12 bóxers + 12 medias gratis, envío gratis', title: '', effective_object_story_id: 'P1_122150900007477746' });
const C = `${PG}_573001000009`;
const before = seen.length;
write(C, 'hola', 'boxer2');
await poll();
const toC = sent.filter((x) => x.conv === C && String(x.message ?? '').startsWith('RESPUESTA'));
const asked = seen.slice(before).find((b) => !b.system?.[0]?.text?.startsWith('Ordenas el catálogo'));
check('Athena busca el anuncio nuevo en Meta y, antes de responder, ya sabe que es del combo de bóxers', toC.length === 1 && JSON.stringify(asked ?? {}).includes('Producto del anuncio por el que llegó el cliente: Combo de bóxers'), [toC, JSON.stringify(asked ?? {}).slice(0, 300)]);
check('y el anuncio queda asignado', (await adOf('boxer2'))?.productId === boxerId, await adOf('boxer2'));
check('a la IA le llega el catálogo con los borradores marcados', matches.some((x) => x.includes('Reloj inteligente (borrador, aún no se vende)')), matches.at(-1));

// ── Un anuncio que no se encontró se vuelve a buscar solo, pasado un rato ──
creatives[111].unshift({ id: 'c8', body: 'Bóxers de temporada: combo 12 + 12', title: '', effective_object_story_id: 'P1_122177000007333333' });
// Más que ATHENA_AD_RETRY_SECONDS (10 s). Con reintentos más seguidos, la lectura automática gastaba a veces los 4 intentos antes de llegar aquí.
await wait(10_500);
write(`${PG}_573001000011`, 'sigo esperando', 'tarde1');
await poll();
check('el anuncio que no estaba en Meta se vuelve a buscar y queda asignado', await until(async () => (await adOf('tarde1'))?.productId === boxerId), await adOf('tarde1'));

// ── Asignar sin dudar: por empresa y apagado al principio ──
await call('POST', '/api/athena/products', sup, { name: 'Calefactor', price: 100000, offers: '1 x 100.000', formPage: 'King Boxer' });
const promo2Id = (await call('POST', '/api/athena/products', sup, { name: 'Calefactor promo 2', price: 110900, offers: '1 x 110.900', formPage: 'King Boxer' })).json.id;
const batId = (await call('POST', '/api/athena/products', sup, { name: 'Bateria', price: 89900, offers: '1 por 89.900', formPage: 'King Boxer' })).json.id;
creatives[111].unshift(
  { id: 'c9', body: 'Climatizador de pared, 1800W. VALOR: $110.900', title: '', effective_object_story_id: 'P1_122190000007555555' },
  { id: 'c10', body: 'No te quedes sin batería. HOY POR SOLO $79.900', title: '', effective_object_story_id: 'P1_122190000008666666' },
);
check('viene apagado', (await meta()).sure === false, await meta());
write(`${PG}_573001000030`, 'hola', 'calef1');
write(`${PG}_573001000031`, 'Quiero la promo de 12 bóxers por 99.900', 'mudo1');
await poll();
a = await adOf('calef1');
check('apagado, entre dos calefactores sigue dejando la sugerencia', !a.productId && a.info.decision === 'sugerido', a);
check('y el mensaje del cliente no asigna el anuncio que Meta no dejó leer', !(await adOf('mudo1')).productId, await adOf('mudo1'));
check('apagado, a la IA le llegan las instrucciones de siempre', seen.filter((b) => b.system?.[0]?.text?.startsWith('Ordenas el catálogo')).every((b) => b.system.length === 1));
check('solo el administrador lo enciende', (await call('PATCH', '/api/athena/meta', sup, { sure: true })).status === 403);
r = await call('PATCH', '/api/athena/meta', adm, { sure: true });
check('se enciende sin tocar lo demás', r.status === 200 && r.json.meta.sure === true && r.json.meta.autoAssign === true, r.json);
check('al encenderlo, la sugerencia pendiente queda asignada al calefactor del precio del anuncio', await until(async () => (await adOf('calef1')).productId === promo2Id), await adOf('calef1'));
a = await adOf('mudo1');
check('y el anuncio que Meta no dejó leer se asigna por el mensaje del cliente', await until(async () => (await adOf('mudo1')).productId === boxerId) && (await adOf('mudo1')).info.status === 'chat', a);
write(`${PG}_573001000032`, 'hola', 'bateria1');
write(`${PG}_573001000033`, '¡Hola! Quiero más información.', 'mudo2');
await poll();
a = await adOf('bateria1');
check('si el precio del catálogo es otro, lo asigna igual y avisa la diferencia', a.productId === batId && a.info.decision === 'auto' && a.info.reason.startsWith('Ojo: el anuncio dice $79.900') && a.info.reason.includes('$89.900'), a);
a = await adOf('mudo2');
check('un mensaje que no dice el producto no asigna nada', !a.productId && a.info.status !== 'chat', a);
write(`${PG}_573001000034`, 'Quiero la promo de 12 bóxers por 99.900', 'mudo2');
await poll();
check('y otro chat del mismo anuncio que sí lo dice lo resuelve, sin esperar a Meta', await until(async () => (await adOf('mudo2')).productId === boxerId), await adOf('mudo2'));

const largosId = (await call('POST', '/api/athena/products', sup, { name: 'Bóxers largos', price: 99900, offers: '12 por 99.900', formPage: 'King Boxer' })).json.id;
write(`${PG}_573001000037`, 'Quiero la promo de 12 bóxers por 99.900', 'mudo3');
await poll();
a = await adOf('mudo3');
check('si el mensaje sirve igual para dos productos, no asigna: lo deja sugerido', !a.productId && a.info.decision === 'sugerido' && a.info.status === 'chat', a);
await call('DELETE', `/api/athena/products/${largosId}`, sup);

// ── Solo sugerir ──
check('solo el administrador cambia si asigna solo', (await call('PATCH', '/api/athena/meta', sup, { autoAssign: false })).status === 403);
r = await call('PATCH', '/api/athena/meta', adm, { autoAssign: false });
check('se puede dejar en «solo sugiere»', r.status === 200 && r.json.meta.autoAssign === false, r.json);

// ── Meta deja de aceptar el permiso ──
accepted = 'EAAotroPermiso000000000000000';
r = await call('POST', '/api/athena/meta/review', sup, {});
check('se puede pedir otra revisión', r.status === 200 && r.json.started === true, r.json);
check('si Meta rechaza el permiso, queda marcado', await until(async () => { const x = await meta(); return x.failing && !x.reviewing; }), await meta());
const h = (await call('GET', '/api/athena/health', sup)).json;
check('y se avisa en la salud de Athena para que lo vuelvan a conectar', h.warnings.some((w) => w.includes('Meta dejó de aceptar el permiso')), h.warnings);

// ── Desconectar ──
check('solo el administrador desconecta', (await call('DELETE', '/api/athena/meta', sup)).status === 403);
r = await call('DELETE', '/api/athena/meta', adm);
check('al desconectar se borra el permiso, y lo ya asignado se queda', r.status === 200 && !(await meta()).connected && (await adOf('boxer1')).productId === boxerId, await meta());
write(`${PG}_573001000035`, 'Quiero la promo de 12 bóxers por 99.900', 'sinmeta1');
await poll();
check('sin Meta conectado, con «sin dudar» encendido el mensaje del cliente basta', await until(async () => (await adOf('sinmeta1'))?.productId === boxerId), await adOf('sinmeta1'));
await call('PATCH', '/api/athena/meta', adm, { sure: false });
write(`${PG}_573001000036`, 'Quiero la promo de 12 bóxers por 99.900', 'sinmeta2');
await poll();
check('y apagado vuelve a quedar sin asignar', !(await adOf('sinmeta2')).productId, await adOf('sinmeta2'));
check('revisar sin Meta conectado no hace nada', (await call('POST', '/api/athena/meta/review', sup, {})).json.error?.code === 'meta_sin_conectar');

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
