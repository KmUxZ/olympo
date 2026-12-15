// Athena con varias líneas de WhatsApp: cada una con su conexión, su modo, sus productos y su bienvenida,
// y sin tocar a los clientes que Hermes atiende por la misma línea. Usa un Pancake imitado (4199) y una IA imitada (4200).
// Uso: node athena-lineas.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 900)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Pancake imitado, con dos páginas y un token por página ──
const A = 'waba_boxer', B = 'waba_gadgets';
const TOKENS = { [A]: 'tok-linea-a-1234567890', [B]: 'tok-linea-b-1234567890' };
const stamp = (d = new Date()) => d.toISOString().replace('Z', '000');
const convs = {}; const reads = {}; const updated = {}; const sent = []; const broken = {}; let seq = 0;
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', () => {
    const reply = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    const m = /^\/(v1|v2)\/pages\/([^/]+)\/(users|upload_contents|conversations|conversations\/([^/]+)\/(messages|unread))$/.exec(url.pathname);
    if (!m || !TOKENS[m[2]]) return reply(404, { success: false });
    if (url.searchParams.get('page_access_token') !== TOKENS[m[2]]) return reply(401, { success: false });
    if (m[3] === 'users') return reply(200, { success: true, users: [] });
    if (m[3] === 'upload_contents') return reply(200, { success: true, id: 'content_1' });
    if (m[3] === 'conversations') {
      if (broken[m[2]]) return reply(500, { success: false });
      const since = Number(url.searchParams.get('since')) * 1000;
      return reply(200, { success: true, conversations: Object.entries(updated).filter(([id, at]) => id.startsWith(`${m[2]}_`) && at.getTime() >= since).map(([id, at]) => ({ id, type: 'INBOX', updated_at: stamp(at) })) });
    }
    const conv = decodeURIComponent(m[4]);
    if (m[5] === 'unread') return reply(200, { success: true });
    if (req.method === 'GET') { reads[conv] = (reads[conv] ?? 0) + 1; return reply(200, { success: true, messages: convs[conv] ?? [] }); }
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (conv.endsWith('573008887766') && body.message) return reply(200, { success: false, message_code: 'outside_24h_window' });
    const id = `out_${++seq}`;
    sent.push({ page: m[2], conv, id, ...body });
    (convs[conv] ??= []).unshift({ id: `eco_${seq}`, message: body.message ?? '(plantilla)', inserted_at: stamp(), from: { id: m[2], admin_name: 'Public API' } });
    updated[conv] = new Date();
    reply(200, { success: true, id });
  });
}).listen(4199, '127.0.0.1');
const write = (conv, message, at = new Date(), attachments = undefined) => {
  (convs[conv] ??= []).unshift({ id: `m_${++seq}`, message, attachments, inserted_at: stamp(at), from: { id: 'cliente', name: 'Cliente' } });
  updated[conv] = new Date();
};
const athenaTo = (conv) => sent.filter((s) => s.conv === conv && typeof s.message === 'string' && s.message.startsWith('RESPUESTA'));

// ── IA imitada ──
const seen = [];
let inFlight = 0, peak = 0;
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    const b = JSON.parse(body || '{}');
    // El último turno del historial llega como un bloque marcado para la caché: aquí se lee como texto, igual que los demás.
    for (const m of b.messages ?? []) if (Array.isArray(m.content) && m.content.length === 1 && m.content[0].type === 'text') { m.cached = Boolean(m.content[0].cache_control); m.content = m.content[0].text; }
    seen.push(b);
    const said = b.messages.filter((x) => x.role === 'user' && typeof x.content === 'string' && !x.content.startsWith('<estado>')).at(-1)?.content ?? '';
    // Una respuesta lenta, para ver cuántas se atienden a la vez.
    if (/lentisimo/.test(said)) await wait(12000);
    if (/despacio/.test(said)) { inFlight++; peak = Math.max(peak, inFlight); await wait(900); inFlight--; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: `RESPUESTA a: ${said}` }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: /cara/.test(said) ? 200_000_000 : 100, output_tokens: 20 } }));
  });
}).listen(4200, '127.0.0.1');
const promptFor = (text) => seen.filter((b) => b.messages.some((m) => m.content === text)).at(-1)?.system[0].text ?? '';

const adm = await login('admin'), sup = await login('supervisora'), v1 = await login('vendedora1');
// Si justo corre la lectura automática, la manual responde «ocupado»: se espera y se repite.
const poll = async () => { for (;;) { const j = (await call('POST', '/api/athena/shadow/poll', sup, {})).json; if (j.status !== 'ocupado') return j; await wait(400); } };
const inbox = async (qs = '') => (await call('GET', `/api/athena/conversations${qs}`, sup)).json.conversations;
await call('PUT', '/api/athena/settings', adm, { enabled: false, assistantName: 'Camila', businessAbout: 'Tienda.', tone: '', shippingPolicy: 'Todo el país.', paymentPolicy: 'Contraentrega.', extraRules: '', model: 'claude-haiku-5-5', createOrders: true, welcomeMessage: 'BIENVENIDA GENERAL' });

// ── Crear líneas ──
let r = await call('GET', '/api/athena/lines', sup);
check('al empezar no hay líneas, y la supervisora las puede ver', r.status === 200 && r.json.lines.length === 0, r.json);
check('solo el administrador conecta líneas', (await call('POST', '/api/athena/lines', sup, { name: 'X', pageId: A, token: TOKENS[A] })).status === 403 && (await call('GET', '/api/athena/lines', v1)).status === 403);
check('un token que Pancake rechaza no se guarda', (await call('POST', '/api/athena/lines', adm, { name: 'Bóxer', pageId: A, token: 'token-equivocado-123' })).json.error?.code === 'pancake_rechazo');
r = await call('POST', '/api/athena/lines', adm, { name: 'Bóxer', pageId: A, token: TOKENS[A], enabled: true, liveEnabled: true, formPages: ['King Boxer'] });
const LA = r.json.id;
check('conecta la primera línea, en vivo y con sus páginas, sin devolver el token', r.status === 200 && r.json.name === 'Bóxer' && r.json.enabled && r.json.liveEnabled && r.json.formPages[0] === 'King Boxer' && !JSON.stringify(r.json).includes(TOKENS[A]), r.json);
check('la misma página no se conecta dos veces', (await call('POST', '/api/athena/lines', adm, { name: 'Otra', pageId: A, token: TOKENS[A] })).json.error?.code === 'pagina_repetida');
r = await call('POST', '/api/athena/lines', adm, { name: 'Gadgets', pageId: B, token: TOKENS[B], enabled: true, formPages: ['Gadgets Store'] });
const LB = r.json.id;
check('la segunda línea queda solo en sombra', r.status === 200 && r.json.enabled && !r.json.liveEnabled && (await call('GET', '/api/athena/lines', sup)).json.lines.length === 2, r.json);

// ── Productos por línea ──
await call('POST', '/api/athena/products', sup, { name: 'Combo de bóxers', price: 99900, formPage: 'King Boxer' });
await call('POST', '/api/athena/products', sup, { name: 'Audífonos inalámbricos', price: 59900, formPage: 'Gadgets Store' });
await call('POST', '/api/athena/products', sup, { name: 'Bolsa de regalo', price: 5000 });
r = await call('GET', '/api/athena/products', sup);
check('cada producto guarda su página, y ya no se le marcan líneas a mano', r.json.products.find((p) => p.name === 'Combo de bóxers').formPage === 'King Boxer' && r.json.products.every((p) => p.lineIds === undefined), r.json.products.map((p) => [p.name, p.formPage]));

// ── Cada línea atiende lo suyo ──
await wait(1100);
const CA = `${A}_573001110001`, CB = `${B}_573002220002`;
write(CA, 'hola desde bóxer');
write(CB, 'hola desde gadgets');
await poll();
check('la línea en vivo le responde a su cliente por su propia página', athenaTo(CA).length === 1 && athenaTo(CA)[0].page === A, sent);
check('la línea en sombra no le escribe a nadie', athenaTo(CB).length === 0 && !sent.some((s) => s.page === B), sent);
let pa = promptFor('hola desde bóxer'), pb = promptFor('hola desde gadgets');
check('cada línea ofrece solo los productos de sus páginas; uno sin página no sale en ninguna', pa.includes('Combo de bóxers') && !pa.includes('Bolsa de regalo') && !pa.includes('Audífonos') && pb.includes('Audífonos inalámbricos') && !pb.includes('Bolsa de regalo') && !pb.includes('Combo de bóxers'), [pa.slice(0, 300), pb.slice(0, 300)]);
check('la bienvenida ya no va por línea: sin una propia del producto, vale la general', pa.includes('BIENVENIDA GENERAL') && pb.includes('BIENVENIDA GENERAL'), [pa.includes('BIENVENIDA GENERAL'), pb.includes('BIENVENIDA GENERAL')]);
const ofA = await inbox(`?line=${LA}`), ofB = await inbox(`?view=sombra&line=${LB}`);
check('los chats se pueden filtrar por línea y dicen de cuál son', ofA.length === 1 && ofA[0].lineName === 'Bóxer' && ofA[0].isLive && ofB.length === 1 && ofB[0].lineName === 'Gadgets' && (await inbox(`?line=${LB}`)).length === 0, [ofA, ofB]);
const both = await inbox(`?view=sombra&line=${LA},${LB}`), bothCounts = (await call('GET', `/api/athena/conversations?line=${LA},${LB}`, sup)).json.counts;
const onlyA = (await call('GET', `/api/athena/conversations?line=${LA}`, sup)).json.counts;
check('se pueden escoger varias líneas a la vez', both.length === 1 && bothCounts.shadow === 1 && bothCounts.total === 1, [both, bothCounts]);
check('y los totales de la bandeja son de las líneas escogidas', onlyA.shadow === 0 && onlyA.total === 1, onlyA);
check('una línea mal escrita no se acepta', (await call('GET', `/api/athena/conversations?line=${LA},nada`, sup)).status === 400);
await call('POST', '/api/athena/simulate', sup, { text: 'hola de prueba' });
const pt = promptFor('hola de prueba');
check('una conversación de prueba, que no tiene línea, ve todo el catálogo', pt.includes('Combo de bóxers') && pt.includes('Audífonos inalámbricos'), pt.slice(0, 300));

// ── Prender y apagar cada línea por separado ──
r = await call('PUT', `/api/athena/lines/${LB}`, adm, { liveEnabled: true });
check('se enciende en vivo la segunda línea sin volver a pegar el token', r.status === 200 && r.json.liveEnabled && r.json.hasToken, r.json);
await wait(1100);
const CB2 = `${B}_573002220003`;
write(CB2, 'quiero audífonos');
await poll();
check('ahora la segunda línea también responde, por su página', athenaTo(CB2).length === 1 && athenaTo(CB2)[0].page === B, athenaTo(CB2));
// ── Una línea atiende varias páginas del formulario, y eso define qué productos ofrece ──
r = await call('PUT', `/api/athena/lines/${LB}`, adm, { formPages: ['King Boxer', 'Elite underwear', 'King Boxer'] });
check('una línea guarda varias páginas, sin repetir', r.status === 200 && JSON.stringify(r.json.formPages) === '["King Boxer","Elite underwear"]', r.json.formPages);
write(CB2, 'qué más tienen?');
await poll();
let pp = promptFor('qué más tienen?');
check('al cambiarle las páginas, la línea pasa a ofrecer lo de las nuevas y deja lo de antes', pp.includes('Combo de bóxers') && !pp.includes('Audífonos inalámbricos') && !pp.includes('Bolsa de regalo'), pp.slice(0, 300));
await call('POST', '/api/athena/products', sup, { name: 'Bóxer Elite', price: 45000, formPage: 'Elite underwear' });
await call('POST', '/api/athena/products', sup, { name: 'Tenis Código', price: 120000, formPage: 'Codigo Tenis', adLinks: ['https://fb.me/tenis1'] });
write(CB2, 'y qué otros modelos?');
write(CA, 'qué venden aquí?');
await poll();
pp = promptFor('y qué otros modelos?');
check('la línea ofrece los productos de todas sus páginas, y nada más', pp.includes('Bóxer Elite') && pp.includes('Combo de bóxers') && !pp.includes('Audífonos inalámbricos') && !pp.includes('Tenis Código') && !pp.includes('Bolsa de regalo'), pp.slice(0, 400));
const pOther = promptFor('qué venden aquí?');
check('la otra línea sigue con lo de su página', pOther.includes('Combo de bóxers') && !pOther.includes('Bóxer Elite') && !pOther.includes('Audífonos'), pOther.slice(0, 400));
// Un producto con varias páginas sale en toda línea que atienda alguna de ellas, no solo la principal.
const multiId = (await call('POST', '/api/athena/products', sup, { name: 'Medias Compartidas', price: 9000, formPage: 'Pagina De Otro Lado', extraPages: [{ page: 'King Boxer', adLinks: [] }] })).json.id;
write(CA, 'y medias?');
write(CB2, 'y medias aquí?');
await poll();
check('un producto con varias páginas se ofrece en la línea que atiende cualquiera de ellas', promptFor('y medias?').includes('Medias Compartidas') && promptFor('y medias aquí?').includes('Medias Compartidas'), [promptFor('y medias?').slice(0, 400)]);
await call('DELETE', `/api/athena/products/${multiId}`, sup);
// Un anuncio de un producto que esta línea no ofrece no cuenta: Athena no debe creer que el cliente llegó por él.
const CA3 = `${A}_573001110077`;
write(CA3, 'info del anuncio', new Date(), [{ type: 'ad_click', url: 'https://fb.me/tenis1' }]);
await poll();
const adReq = seen.filter((b) => b.messages.some((m) => m.content === 'info del anuncio')).at(-1);
check('el anuncio de un producto que la línea no ofrece no se le pasa a Athena como «el producto del anuncio»', adReq && !JSON.stringify(adReq.messages).includes('Producto del anuncio'), adReq?.messages);
await call('PUT', `/api/athena/lines/${LB}`, adm, { formPages: [] });
write(CB2, 'y sin páginas?');
await poll();
check('una línea sin páginas marcadas ofrece todo el catálogo', promptFor('y sin páginas?').includes('Audífonos inalámbricos') && promptFor('y sin páginas?').includes('Bolsa de regalo') && promptFor('y sin páginas?').includes('Tenis Código'), promptFor('y sin páginas?').slice(0, 400));

const nA = athenaTo(CA).length, nB2 = athenaTo(CB2).length;
r = await call('PUT', `/api/athena/lines/${LA}`, adm, { liveEnabled: false });
write(CA, 'siguen ahí?');
write(CB2, 'y el precio?');
await poll();
check('apagar una línea no apaga la otra', r.json.liveEnabled === false && athenaTo(CA).length === nA && athenaTo(CB2).length === nB2 + 1, [athenaTo(CA), athenaTo(CB2)]);
check('no se puede encender en vivo una línea que no se está leyendo', (await call('PUT', `/api/athena/lines/${LA}`, adm, { enabled: false, liveEnabled: true })).json.error?.code === 'sin_pagina');

// ── Los clientes de Hermes no son de Athena ──
await call('PUT', `/api/athena/lines/${LA}`, adm, { liveEnabled: true, overStaff: true });
const T = { hermes_confirmacion: 'tpl_conf', hermes_recordatorio: 'tpl_rec', hermes_guia: 'tpl_guia', hermes_novedad: 'tpl_nov' };
await call('PUT', '/api/hermes/channel', adm, { pageId: A, token: TOKENS[A], templates: T });
await call('POST', '/api/hermes/channel/activate', adm, { active: true });
const laura = await call('POST', '/api/hermes/orders', adm, { customerName: 'Laura Gómez', phone: '3004445566', address: 'Calle 10 # 5-20', neighborhood: 'Centro', city: 'Cali', items: [{ free: true, name: '12 bóxers', qty: 1, price: 99900 }] });
const CH = `${A}_573004445566`;
for (let i = 0; i < 40 && !sent.some((s) => s.conv === CH); i++) await wait(300);
check('Hermes le escribe a su cliente por esa línea', sent.some((s) => s.conv === CH && s.template_id === 'tpl_conf'), sent.filter((s) => s.conv === CH));
write(CH, 'ok gracias');
const CN = `${A}_573001110009`;
write(CN, 'hola, info');
await poll(); await poll();
check('Athena no le responde al cliente que Hermes está atendiendo, aunque atienda todos los chats de la línea', athenaTo(CH).length === 0 && !(await inbox(`?line=${LA}`)).some((c) => c.phone.endsWith('3004445566')), [athenaTo(CH), sent.filter((s) => s.conv === CH)]);
check('pero sí a un cliente nuevo de esa misma línea', athenaTo(CN).length === 1, athenaTo(CN));
// Ese cliente que Athena ya atendía pasa a tener un pedido en Hermes: desde ahí lo que responda es para Hermes.
await call('POST', '/api/hermes/orders', adm, { customerName: 'Pedro Ruiz', phone: '3001110009', address: 'Calle 12 # 5-20', neighborhood: 'Centro', city: 'Cali', items: [{ free: true, name: '12 bóxers', qty: 1, price: 99900 }] });
for (let i = 0; i < 40 && !sent.some((s) => s.conv === CN && s.template_id === 'tpl_conf'); i++) await wait(300);
write(CN, 'sí, confirmo');
await poll(); await poll();
check('y cuando Hermes le escribe a un cliente que Athena ya atendía, Athena deja de responderle', sent.some((s) => s.conv === CN && s.template_id === 'tpl_conf') && athenaTo(CN).length === 1, [athenaTo(CN), sent.filter((s) => s.conv === CN)]);

// La otra línea no es la de Hermes: ahí la protección se activa marcándola como línea de despachos.
r = await call('PUT', `/api/athena/lines/${LB}`, adm, { skipHermes: true });
const HB = `${B}_573004445566`;
write(HB, 'hola, y mi pedido?');
await poll();
check('en una línea marcada como de despachos tampoco atiende al cliente con pedido en curso', r.json.skipHermes === true && athenaTo(HB).length === 0, athenaTo(HB));
await call('PUT', `/api/athena/lines/${LB}`, adm, { skipHermes: false });
write(HB, 'hola?');
await poll();
// Si la lectura automática iba andando con el ajuste anterior, la respuesta sale en la siguiente.
for (let i = 0; i < 10 && athenaTo(HB).length === 0; i++) { await wait(500); await poll(); }
check('sin esa marca, en una línea de ventas sí lo atiende', athenaTo(HB).length === 1, athenaTo(HB));
// Hermes le escribe (guía, confirmación…) y el cliente solo responde «gracias»: Athena no le contesta.
const nSent = sent.filter((x) => x.conv === CH).length;
await call('POST', `/api/hermes/orders/${laura.json.order?.id ?? laura.json.id}/resend-confirmation`, adm, {});
for (let i = 0; i < 40 && sent.filter((x) => x.conv === CH).length === nSent; i++) await wait(300);
await wait(1100);
write(HB, 'Gracias');
await poll(); await poll();
check('si el cliente solo agradece un mensaje de Hermes, Athena no le responde', sent.filter((x) => x.conv === CH).length > nSent && athenaTo(HB).length === 1, [athenaTo(HB), sent.filter((x) => x.conv === CH).length, nSent]);
write(HB, 'y cuánto vale el envío?');
await poll();
for (let i = 0; i < 10 && athenaTo(HB).length === 1; i++) { await wait(500); await poll(); }
check('pero si después pregunta algo, sí le responde', athenaTo(HB).length === 2, athenaTo(HB));

// ── Límite de gasto de la IA ──
const SETTINGS = { enabled: false, assistantName: 'Camila', businessAbout: 'Tienda.', tone: '', shippingPolicy: 'Todo el país.', paymentPolicy: 'Contraentrega.', extraRules: '', model: 'claude-haiku-5-5', createOrders: true };
const health = async () => (await call('GET', '/api/athena/health', sup)).json;
const bell = async () => (await call('GET', '/api/argos/notifications', sup)).json;
let h = await health();
check('lleva la cuenta del gasto de hoy y, sin límite, no avisa nada', h.spendTodayUsd >= 0 && h.spendTodayUsd < 1 && h.budgetUsd === 0 && !h.overBudget && h.warnings.length === 0 && (await bell()).athenaWarnings === 0 && (await call('GET', '/api/athena/health', v1)).status === 403, h);
await call('POST', '/api/athena/simulate', sup, { text: 'una respuesta cara' });
h = await health();
check('cada respuesta suma su costo estimado según el modelo', Math.abs(h.spendTodayUsd - 20) < 0.5, h);
await call('PUT', '/api/athena/settings', adm, { ...SETTINGS, dailyBudgetUsd: 24 });
h = await health();
check('al pasar del 80 % del límite, avisa', h.budgetUsd === 24 && !h.overBudget && h.warnings.length === 1 && h.warnings[0].includes('US$24.00') && (await bell()).athenaWarnings === 1, h);
await call('PUT', '/api/athena/settings', adm, { ...SETTINGS, dailyBudgetUsd: 10 });
h = await health();
check('al llegar al límite lo dice claro', h.overBudget && h.warnings[0].startsWith('Se alcanzó el límite de gasto'), h);
const CG = `${A}_573001110005`;
write(CG, 'hola, cuánto vale?');
await poll();
const cg = (await inbox('?view=espera')).find((c) => c.phone.endsWith('3001110005'));
check('con el límite alcanzado Athena no responde: el chat pasa a una persona', athenaTo(CG).length === 0 && Boolean(cg) && cg.handoffReason.includes('límite de gasto'), [athenaTo(CG), cg]);
check('guardar otros ajustes no borra el límite', (await call('PUT', '/api/athena/settings', adm, SETTINGS)).status === 200 && (await health()).budgetUsd === 10);
await call('PUT', '/api/athena/settings', adm, { ...SETTINGS, dailyBudgetUsd: 0 });
const CG2 = `${A}_573001110006`;
write(CG2, 'hola, info');
await poll();
check('al quitar el límite vuelve a responder', athenaTo(CG2).length === 1 && (await health()).warnings.length === 0, athenaTo(CG2));

// ── Línea caída ──
broken[A] = true;
await poll();
await wait(2600);
await poll();
h = await health();
const la = (await call('GET', '/api/athena/lines', sup)).json.lines.find((l) => l.id === LA);
check('si una línea deja de leerse, avisa cuál y que Athena no está respondiendo ahí', h.lines.length === 1 && h.lines[0].id === LA && h.warnings[0].includes('«Bóxer»') && h.warnings[0].includes('no está respondiendo') && (await bell()).athenaWarnings === 1 && la.status.includes('Pancake no entregó'), [h, la]);
broken[A] = false;
await poll();
h = await health();
check('cuando la línea vuelve a leerse, el aviso se quita solo', h.lines.length === 0 && h.warnings.length === 0, h);

// ── Avisos por WhatsApp ──
const toPhone = (digits) => sent.filter((x) => x.conv.endsWith(digits));
// En esta prueba una línea cuenta como caída a los 2 segundos sin leerse: se lee justo antes de revisar los avisos.
const checkAlerts = async () => { await poll(); return call('POST', '/api/athena/alerts/check', adm, {}); };
check('solo el administrador configura los avisos, y sin números no hay prueba que enviar', (await call('PUT', '/api/athena/alerts', sup, { phones: ['3009998877'] })).status === 403 && (await call('POST', '/api/athena/alerts/test', adm, {})).json.error?.code === 'sin_numeros');
r = await call('PUT', '/api/athena/alerts', adm, { phones: ['300 999 8877', '3008887766', '300 999 8877'], lineId: LA, templateId: '' });
check('guarda los números de aviso sin repetir', r.status === 200 && r.json.phones.length === 2 && r.json.lineId === LA, r.json);
r = await call('POST', '/api/athena/alerts/test', adm, {});
check('la prueba llega al número que tiene la ventana de 24 horas abierta y dice a cuál no', r.status === 200 && r.json.sent === 1 && r.json.failed === 1 && toPhone('573009998877').length === 1 && toPhone('573009998877')[0].message.startsWith('OLYMPO · Athena') && toPhone('573008887766').length === 0, [r.json, sent.slice(-3)]);
await call('PUT', '/api/athena/alerts', adm, { phones: ['3009998877', '3008887766'], lineId: LA, templateId: 'tpl_alerta' });
check('sin nada que avisar, no escribe', (await checkAlerts()).json.sent === 0 && toPhone('573009998877').length === 1);
await call('PUT', '/api/athena/settings', adm, { ...SETTINGS, dailyBudgetUsd: 10 });
r = await checkAlerts();
const tpl = toPhone('573008887766');
check('al alcanzarse el límite de gasto avisa por WhatsApp: con texto si se puede y, si no, con la plantilla', r.json.sent === 1 && toPhone('573009998877').at(-1).message.includes('Se alcanzó el límite de gasto') && tpl.length === 1 && tpl[0].template_id === 'tpl_alerta' && tpl[0].template_params.BODY_PARAMS.mensaje.includes('Se alcanzó el límite de gasto'), [r.json, tpl]);
const afterAlert = sent.length;
r = await checkAlerts();
check('no repite el mismo aviso mientras siga igual', r.json.sent === 0 && sent.length === afterAlert, [r.json, afterAlert, sent.slice(afterAlert - 2)]);
write(`${A}_573009998877`, 'ok, ya lo reviso');
await poll();
check('si el dueño responde al aviso por esa línea, Athena no lo atiende como cliente', athenaTo(`${A}_573009998877`).length === 0 && !(await inbox()).some((c) => c.phone.endsWith('3009998877')), [athenaTo(`${A}_573009998877`), (await inbox()).filter((c) => c.phone.endsWith('3009998877')), (await inbox('?view=sombra')).filter((c) => c.phone.endsWith('3009998877'))]);
await call('PUT', '/api/athena/settings', adm, { ...SETTINGS, dailyBudgetUsd: 0 });
await checkAlerts();
await call('PUT', '/api/athena/settings', adm, { ...SETTINGS, dailyBudgetUsd: 10 });
check('si el problema se resuelve y vuelve a pasar, avisa otra vez', (await checkAlerts()).json.sent === 1 && sent.length === afterAlert + 2);
await call('PUT', '/api/athena/settings', adm, { ...SETTINGS, dailyBudgetUsd: 0 });
await call('PUT', '/api/athena/alerts', adm, { phones: [], lineId: null, templateId: '' });

// ── Varios chats a la vez en la misma línea ──
const many = [11, 12, 13, 14, 15, 16].map((n) => `${A}_5730011100${n}`);
for (const c of many) write(c, `respóndeme despacio ${c.slice(-2)}`);
const t0 = Date.now();
await poll();
const took = Date.now() - t0;
check('seis chats que llegan juntos a una línea se atienden varios a la vez, no uno tras otro', many.every((c) => athenaTo(c).length === 1) && peak >= 3 && peak <= 5 && took < 7500, [peak, took, many.map((c) => athenaTo(c).length)]);
check('y cada cliente recibe su propia respuesta', many.every((c) => athenaTo(c)[0].message === `RESPUESTA a: respóndeme despacio ${c.slice(-2)}`), many.map((c) => athenaTo(c)[0]?.message));

// ── Avisos de Pancake: responde sin esperar a la consulta periódica ──
const mine = (await call('GET', '/api/athena/lines', adm)).json.lines.find((l) => l.id === LA);
const hookA = new URL(mine.webhookUrl).pathname;
check('cada línea tiene su dirección de avisos, y solo la ve el administrador', /^\/api\/athena\/webhook\/pancake\/[A-Za-z0-9_-]{30,80}$/.test(hookA) && (await call('GET', '/api/athena/lines', sup)).json.lines.every((l) => l.webhookUrl === null) && !('webhookKey' in mine), mine);
check('Pancake puede comprobar la dirección, y una clave equivocada no existe', (await fetch(BASE + hookA)).status === 200 && (await call('POST', hookA.replace(/.{6}$/, 'AAAAAA'), null, {})).status === 404);
const push = (conv, page = A) => call('POST', hookA, null, { page_id: page, event_type: 'messaging', data: { conversation: { id: conv, type: 'INBOX' }, message: { id: 'x', conversation_id: conv, page_id: page, type: 'INBOX', from: { id: 'cliente' } } } });
const until = async (fn, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await wait(100); } return false; };
// El primer aviso deja la línea marcada como «Pancake avisa»: desde ahí la consulta rápida ya no la toca.
const CW1 = `${A}_573001110021`;
write(CW1, 'hola por aviso');
r = await push(CW1);
check('al llegar el aviso de Pancake, Athena responde ese chat enseguida', r.status === 200 && (await until(() => athenaTo(CW1).length === 1, 8000)), [r.status, athenaTo(CW1)]);
const CW2 = `${A}_573001110022`;
write(CW2, 'primer mensaje');
await push(CW2);
write(CW2, 'segundo mensaje seguido');
await push(CW2);
await until(() => athenaTo(CW2).length >= 1);
await wait(1200);
check('dos mensajes seguidos del cliente reciben una sola respuesta, al último', athenaTo(CW2).length === 1 && athenaTo(CW2)[0].message === 'RESPUESTA a: segundo mensaje seguido', athenaTo(CW2));
const CW3 = `${B}_573002220031`;
write(CW3, 'hola en la otra línea');
await push(CW3, B);
await wait(1200);
check('un aviso de otra página por la dirección de esta línea se ignora', athenaTo(CW3).length === 0, athenaTo(CW3));
check('la línea muestra que Pancake le está avisando', Boolean((await call('GET', '/api/athena/lines', adm)).json.lines.find((l) => l.id === LA).webhookAt));
// La página de Hermes es la misma de esta línea: un aviso que llega por la dirección de Hermes también le sirve a Athena.
const hermesHook = new URL((await call('GET', '/api/hermes/channel', adm)).json.webhookUrl).pathname;
const CW4 = `${A}_573001110024`;
write(CW4, 'hola por la dirección de Hermes');
await call('POST', hermesHook, null, { page_id: A, event_type: 'messaging', data: { conversation: { id: CW4, type: 'INBOX' }, message: { id: 'y', conversation_id: CW4, page_id: A, type: 'INBOX', from: { id: 'cliente' } } } });
check('si la página ya le avisa a Hermes, Athena se entera por ahí sin otra configuración', await until(() => athenaTo(CW4).length === 1), athenaTo(CW4));

// ── Un chat que no ha cambiado no se vuelve a abrir en cada revisión ──
const R1 = `${A}_573001110901`;
write(R1, 'hola, una pregunta');
await poll();
await wait(2600); await poll();
await wait(2600); await poll();
const readsR1 = reads[R1];
await poll(); await poll();
check('un chat sin cambios no se vuelve a leer de Pancake en cada revisión', athenaTo(R1).length === 1 && readsR1 >= 1 && reads[R1] === readsR1, [athenaTo(R1).length, readsR1, reads[R1]]);
write(R1, 'otra pregunta');
await poll();
check('y cuando el cliente vuelve a escribir, se lee y se le responde', athenaTo(R1).length === 2 && reads[R1] > readsR1, [athenaTo(R1), reads[R1]]);

// ── Un chat lento no deja esperando a los demás de la línea (líneas sin avisos de Pancake) ──
const S1 = `${A}_573001110801`, S2 = `${A}_573001110802`;
write(S1, 'respóndeme lentisimo');
const slowPass = call('POST', '/api/athena/shadow/poll', sup, { overlap: true });
// Se espera a que esa pasada termine de leer los demás chats y solo le quede el lento.
await wait(4000);
write(S2, 'yo llegué después');
const tSlow = Date.now();
const pass2 = (await call('POST', '/api/athena/shadow/poll', sup, { overlap: true })).json;
check('mientras un chat tarda en responderse, el cliente que escribe después recibe su respuesta sin esperarlo', athenaTo(S2).length === 1 && athenaTo(S1).length === 0 && pass2.status === 'ok', [athenaTo(S1).length, athenaTo(S2).length, Date.now() - tSlow, pass2.status, pass2.conversations, pass2.suggestions, pass2.error]);
await slowPass;
check('y el chat lento recibe la suya al terminar', await until(() => athenaTo(S1).length === 1, 15000), athenaTo(S1));
await wait(1500);
await poll();
check('sin que nadie reciba una respuesta repetida', athenaTo(S1).length === 1 && athenaTo(S2).length === 1, [athenaTo(S1), athenaTo(S2)]);

// ── Athena responde solo los productos escogidos; los demás chats son del vendedor ──
const viaAd = (code) => [{ type: 'ad_click', url: `https://fb.me/${code}` }];
const pickedId = (await call('POST', '/api/athena/products', sup, { name: 'Pijama Escogida', price: 50000, formPage: 'King Boxer', adLinks: ['https://fb.me/Escogida1'] })).json.id;
await call('POST', '/api/athena/products', sup, { name: 'Pijama No Escogida', price: 50000, formPage: 'King Boxer', adLinks: ['https://fb.me/NoEscogida1'] });
r = await call('PUT', `/api/athena/lines/${LA}`, adm, { onlyProducts: [pickedId, '11111111-1111-4111-8111-111111111111'] });
check('una línea guarda los productos que Athena responde, y solo los que existen', r.status === 200 && JSON.stringify(r.json.onlyProducts) === JSON.stringify([pickedId]), r.json);
const P1 = `${A}_573001110701`, P2 = `${A}_573001110702`, P3 = `${A}_573001110703`;
write(P1, 'hola, vengo por la escogida', new Date(), viaAd('Escogida1'));
write(P2, 'hola, vengo por la otra', new Date(), viaAd('NoEscogida1'));
write(P3, 'hola, escribo sin anuncio');
const aiPicked = seen.length;
await poll(); await poll();
check('Athena responde el chat que llega por el anuncio de un producto escogido', athenaTo(P1).length === 1, athenaTo(P1));
check('y no responde, ni guarda, ni gasta IA en los de otro producto o sin anuncio', athenaTo(P2).length === 0 && athenaTo(P3).length === 0 && !JSON.stringify(seen.slice(aiPicked)).includes('vengo por la otra') && !JSON.stringify(seen.slice(aiPicked)).includes('escribo sin anuncio') && !(await inbox()).some((c) => c.phone.endsWith('1110702') || c.phone.endsWith('1110703')), [athenaTo(P2), athenaTo(P3), seen.length - aiPicked]);
write(P1, 'y también quiero la otra', new Date(), viaAd('NoEscogida1'));
await poll();
const p1 = (await inbox()).find((c) => c.phone.endsWith('1110701'));
check('si el cliente que Athena llevaba vuelve a entrar por otro producto, Athena se calla y lo deja al equipo', athenaTo(P1).length === 1 && p1?.status === 'humano', [athenaTo(P1), p1]);
r = await call('PUT', `/api/athena/lines/${LA}`, adm, { onlyProducts: [] });
write(P3, 'sigo aquí sin anuncio');
await poll();
check('sin productos marcados, Athena vuelve a responder todos los chats', r.json.onlyProducts.length === 0 && athenaTo(P3).length === 1, athenaTo(P3));
await call('PUT', `/api/athena/lines/${LA}`, adm, { onlyProducts: [pickedId] });
await call('DELETE', `/api/athena/products/${pickedId}`, sup);
check('al borrar un producto escogido sale de la lista de la línea', (await call('GET', '/api/athena/lines', sup)).json.lines.find((l) => l.id === LA).onlyProducts.length === 0);

// ── Solo leer anuncios: recolecta sin gastar IA ──
r = await call('PUT', `/api/athena/lines/${LB}`, adm, { enabled: false, liveEnabled: false, adsOnly: true });
check('una línea se puede dejar solo leyendo anuncios, sin sombra ni en vivo', r.status === 200 && r.json.adsOnly === true && !r.json.enabled && !r.json.liveEnabled, r.json);
await wait(1100);
const adClick = (code) => [{ type: 'ad_click', url: `https://fb.me/${code}` }];
const AD1 = `${B}_573002229001`, AD2 = `${B}_573002229002`, AD3 = `${B}_573002229003`;
write(AD1, 'Hola, info', new Date(), adClick('GadgetUno'));
write(AD2, 'Hola', new Date(), adClick('GadgetUno'));
write(AD3, 'cuánto valían?', new Date(Date.now() - 20 * 86400_000));
write(AD3, 'Hola, sigo interesado', new Date(), adClick('GadgetDos'));
const aiBefore = seen.length, convsBefore = (await inbox()).length + (await inbox('?view=sombra')).length;
await poll(); await poll();
let adList = (await call('GET', '/api/athena/ads', sup)).json.ads;
check('cada anuncio trae su cuenta de ventas', adList.length > 0 && adList.every((x) => Number.isInteger(x.sales)), adList.map((x) => [x.link, x.sales]));
const g1 = adList.find((x) => x.link === 'fb.me/GadgetUno'), g2 = adList.find((x) => x.link === 'fb.me/GadgetDos');
check('anota desde qué anuncio llegó cada cliente, contando cada chat una vez, también a los clientes antiguos', g1?.chats === 2 && g1.lineName === 'Gadgets' && g2?.chats === 1 && g1.productId === null, adList);
check('sin pedirle nada a la IA y sin guardar las conversaciones', seen.length === aiBefore && (await inbox()).length + (await inbox('?view=sombra')).length === convsBefore && athenaTo(AD1).length === 0, [seen.length - aiBefore]);
check('la línea dice cuántos chats ha recolectado', (await call('GET', '/api/athena/lines', sup)).json.lines.find((l) => l.id === LB).adChats === 3);

// Un mismo anuncio que trae chats a dos WhatsApp aparece con las dos líneas y la cuenta de cada una.
write(`${A}_573001110501`, 'vengo del anuncio', new Date(), [{ type: 'ad_click', url: 'https://fb.me/GadgetUno' }]);
await poll();
const two = (await call('GET', '/api/athena/ads', sup)).json.ads.find((x) => x.link === 'fb.me/GadgetUno');
check('un anuncio que llega a dos líneas muestra las dos con sus chats, y la principal es la que más trae', two?.lineName === 'Gadgets' && JSON.stringify(two.lines) === JSON.stringify([{ name: 'Gadgets', chats: 2 }, { name: 'Bóxer', chats: 1 }]), two);

// ── Quitar una línea ──
r = await call('DELETE', `/api/athena/lines/${LB}`, adm);
write(CB2, 'hola?');
await poll();
check('al quitar una línea Athena deja de atenderla, y sus conversaciones se conservan', r.status === 200 && (await call('GET', '/api/athena/lines', sup)).json.lines.length === 1 && athenaTo(CB2).length === nB2 + 1 && (await inbox()).some((c) => c.phone.endsWith('2220003')), athenaTo(CB2));

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
