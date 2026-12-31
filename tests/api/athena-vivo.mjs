// Athena en vivo: responde de verdad por WhatsApp (a través de Pancake) las conversaciones nuevas, envía fotos,
// registra la venta y se aparta cuando entra una persona. Usa un Pancake imitado (4199), una IA imitada (4200) y un Google imitado (4192).
// Uso: node athena-vivo.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 900)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Pancake imitado ──
const PAGE = 'waba_tienda', TOKEN = 'tok-vivo-1234567890';
const stamp = (d = new Date()) => d.toISOString().replace('Z', '000'); // como Pancake: UTC, sin zona
const convs = {}; const updated = {}; const tagsOf = {}; const sent = []; const unread = []; const tagged = []; let uploads = 0; let seq = 0; const uploadNames = [];
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', async () => {
    const reply = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    if (url.searchParams.get('page_access_token') !== TOKEN) return reply(401, { success: false });
    const m = /^\/(v1|v2)\/pages\/([^/]+)\/(users|upload_contents|tags|conversations|conversations\/([^/]+)\/(messages|unread|tags))$/.exec(url.pathname);
    if (!m || m[2] !== PAGE) return reply(404, { success: false });
    if (m[3] === 'users') return reply(200, { success: true, users: [] });
    if (m[3] === 'tags') return reply(200, { success: true, tags: [{ id: 11, text: 'Venta' }, { id: 12, text: 'Atencion' }] });
    if (m[3] === 'upload_contents') { uploads++; uploadNames.push(/filename="([^"]+)"/.exec(Buffer.concat(chunks).toString('latin1'))?.[1] ?? ''); return reply(200, { success: true, id: `content_${uploads}`, attachment_type: 'PHOTO' }); }
    if (m[3] === 'conversations') {
      const since = Number(url.searchParams.get('since')) * 1000;
      return reply(200, { success: true, conversations: Object.entries(updated).filter(([, at]) => at.getTime() >= since).map(([id, at]) => ({ id, type: 'INBOX', updated_at: stamp(at), tags: tagsOf[id] ?? [] })) });
    }
    const conv = decodeURIComponent(m[4]);
    if (m[5] === 'unread') { unread.push(conv); return reply(200, { success: true }); }
    if (m[5] === 'tags') { tagged.push({ conv, ...JSON.parse(Buffer.concat(chunks).toString() || '{}') }); return reply(200, { success: true }); }
    if (req.method === 'GET') return reply(200, { success: true, messages: convs[conv] ?? [] });
    // Envío: Pancake lo acepta y después lo devuelve en la lectura como mensaje de la página, con otro identificador.
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    // WhatsApp rechaza por un momento los textos de este chat (lo que se vio en producción: fotos sí, texto no).
    // Un envío que se demora (muchas fotos): mientras tanto el cliente puede escribir otra cosa.
    if (slowSend[conv]) { const at = slowSend[conv]; delete slowSend[conv]; await wait(400); write(conv, at, null); await wait(400); }
    if (body.message && failText[conv] > 0) { failText[conv]--; failed.push(conv); return reply(200, { success: false, message_code: 'waba_1999667' }); }
    const id = `out_${++seq}`;
    sent.push({ conv, id, ...body });
    (convs[conv] ??= []).unshift({ id: `eco_${seq}`, message: body.message ?? null, attachments: body.content_ids ? [{ type: 'photo', url: 'https://content.pancake.test/eco' }] : [], inserted_at: stamp(), from: { id: PAGE, admin_name: 'Public API' } });
    updated[conv] = new Date();
    reply(200, { success: true, id });
  });
}).listen(4199, '127.0.0.1');
/** Alguien escribe en la conversación real. `staff` = nombre de la persona del equipo, o nada si es el cliente. */
const write = (conv, message, staff, at = new Date(), attachments = undefined) => {
  (convs[conv] ??= []).unshift({ id: `m_${++seq}`, message, attachments, inserted_at: stamp(at), from: staff ? { admin_id: 'u1', admin_name: staff } : { id: 'cliente', name: 'Cliente' } });
  updated[conv] = new Date();
};
const sentTo = (conv) => sent.filter((s) => s.conv === conv);
const failText = {}; const failed = []; const slowSend = {};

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
const seen = []; let aiDown = false; let downAfterTool = false;
/** Lo que pasa en el chat mientras la IA prepara la respuesta a ese texto. */
const meanwhile = {};
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    const b = JSON.parse(body || '{}');
    // El último turno del historial llega como un bloque marcado para la caché: aquí se lee como texto, igual que los demás.
    for (const m of b.messages ?? []) if (Array.isArray(m.content) && m.content.length === 1 && m.content[0].type === 'text') { m.cached = Boolean(m.content[0].cache_control); m.content = m.content[0].text; }
    // La cuenta de la IA se quedó sin saldo o llegó a su tope de gasto.
    if (aiDown) { res.statusCode = 400; res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'You have reached your specified API usage limits.' } })); }
    seen.push(b);
    const msg = (content, stop) => ({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 20 } });
    const tool = (name, input) => msg([{ type: 'tool_use', id: `toolu_${seen.length}`, name, input }], 'tool_use');
    const last = b.messages.at(-1);
    res.setHeader('content-type', 'application/json');
    // El filtro de reclamos (chats con la etiqueta de venta): no es una respuesta al cliente.
    if (JSON.stringify(b.system ?? '').includes('filtro del equipo')) return res.end(JSON.stringify(msg([{ type: 'text', text: /dañad|devoluci/i.test(last.content.split('</chat>')[0].split('\n').filter((l) => l.startsWith('Cliente:')).at(-1) ?? '') ? 'RECLAMO: el pedido llegó dañado' : 'NO' }], 'end_turn')));
    if (Array.isArray(last.content) && last.content[0]?.type === 'tool_result' && downAfterTool) { seen.pop(); res.statusCode = 400; return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'You have reached your specified API usage limits.' } })); }
    if (Array.isArray(last.content) && last.content[0]?.type === 'tool_result') return res.end(JSON.stringify(msg([{ type: 'text', text: `RESULTADO: ${last.content[0].content}` }], 'end_turn')));
    const said = b.messages.filter((x) => x.role === 'user' && typeof x.content === 'string' && !x.content.startsWith('<estado>')).at(-1)?.content ?? '';
    if (typeof last.content === 'string' && last.content.includes('Indicación del equipo') && /registra la venta/i.test(last.content)) return res.end(JSON.stringify(tool('crear_pedido', {})));
    // Una IA que no acepta las marcas de caché en los mensajes: rechaza la consulta que las trae.
    if (/rechaza la caché/i.test(said) && b.messages.some((m) => m.cached)) { res.statusCode = 400; return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'cache_control no aceptado' } })); }
    if (/despacio/i.test(said)) await wait(1500);
    if (meanwhile[said]) { const act = meanwhile[said]; delete meanwhile[said]; act(); await wait(300); }
    const out = /^s[ií]$/i.test(said.trim()) ? tool('crear_pedido', {})
      : /nota interna/i.test(said) ? msg([{ type: 'text', text: '<bienvenida producto="Camisetas Básicas">\nHola, bienvenido 😊\n¿En qué ciudad te ubicas? 📍\n</bienvenida>\n\n---\n\nNota para el equipo: por error llamé a pasar_a_humano con un motivo inválido, así que la conversación quedó transferida.' }], 'end_turn')
      : /sin motivo/i.test(said) ? tool('pasar_a_humano', { motivo: ' - ' })
      : /momentico/i.test(said) ? msg([{ type: 'text', text: 'Dame un momentico y ya te confirmo 😊' }], 'end_turn')
      : /lleg[oó] roto/i.test(said) ? tool('pasar_a_humano', { motivo: 'El cliente ya compró y reclama: el pedido le llegó roto' })
      : /todo perfecto/i.test(said) ? msg([{ type: 'text', text: 'Con gusto, Indira.\n\nCualquier cosa me escribes 😊' }], 'end_turn')
      : /asesor/i.test(said) ? tool('pasar_a_humano', { motivo: 'El cliente pide una persona' })
      : /fotos/i.test(said) ? tool('enviar_fotos', { producto: 'Camisetas Básicas' })
      : /pedido para (bogot|medell)/i.test(said) ? tool('guardar_datos', { nombre: 'Ana Ruiz', productos: '5 camisetas', total: 99900, categoria: 'camisetas basicas', entrega: 'domicilio', ciudad: /bogot/i.test(said) ? 'Bogotá' : 'Medellín', direccion: 'carrera 15 # 20-19', barrio: 'Centro' })
      : /cartagena/i.test(said) ? tool('guardar_datos', { nombre: 'Laura Gómez', productos: '5 camisetas', total: 99900, categoria: 'camisetas basicas', entrega: 'domicilio', ciudad: 'Cartagena', direccion: 'carrera 15 # 20-19', barrio: 'Remanso' })
      : msg([{ type: 'text', text: `RESPUESTA a: ${said}` }], 'end_turn');
    res.end(JSON.stringify(out));
  });
}).listen(4200, '127.0.0.1');

const adm = await login('admin'), sup = await login('supervisora'), v1 = await login('vendedora1');
const conv = async (id) => (await call('GET', `/api/athena/conversations/${id}`, sup)).json;
const inbox = async (view = '') => (await call('GET', `/api/athena/conversations${view ? `?view=${view}` : ''}`, sup)).json.conversations;
const byPhone = async (phone, view) => (await inbox(view)).find((c) => c.phone.endsWith(phone));
// Si justo corre la lectura automática, la manual responde «ocupado»: se espera y se repite.
const poll = async () => { for (;;) { const j = (await call('POST', '/api/athena/shadow/poll', sup, {})).json; if (j.status !== 'ocupado') return j; await wait(400); } };
const settings = { enabled: false, assistantName: 'Camila', businessAbout: 'Ropa.', tone: '', shippingPolicy: 'Todo el país.', paymentPolicy: 'Contraentrega.', extraRules: '', model: 'claude-haiku-5-5', createOrders: true };
await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', formHomeUrl: `https://docs.google.com/forms/d/e/${HOME}/viewform`, formSeller: 'asesora numero 4', formPage: 'tienda 35' });
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg' + 'A'.repeat(40) + '==';
const pid = (await call('POST', '/api/athena/products', sup, { name: 'Camisetas Básicas', price: 39900, offers: '5 x $99.900', category: 'Camisetas Basicas' })).json.id;
await call('POST', `/api/athena/products/${pid}/images`, sup, { mime: 'image/png', data: PIXEL });
await call('POST', `/api/athena/products/${pid}/images`, sup, { mime: 'image/png', data: PIXEL });

// ── Encender ──
let r = await call('PUT', '/api/athena/live', adm, { enabled: true });
check('sin la página conectada no se puede encender en vivo', r.json.error?.code === 'sin_pagina', r.json);
await call('PUT', '/api/athena/shadow', adm, { pageId: PAGE, token: TOKEN, enabled: true, dailyLimit: 50 });
check('la supervisora y la vendedora no pueden encender Athena en vivo', (await call('PUT', '/api/athena/live', sup, { enabled: true })).status === 403 && (await call('PUT', '/api/athena/live', v1, { enabled: true })).status === 403);
await wait(1100);
const C0 = `${PAGE}_573001110000`, CX = `${PAGE}_573001110001`, CY = `${PAGE}_573001110002`;
write(C0, 'Hola, info', null);
write(CX, 'Hola, precio?', null); await wait(20); write(CX, 'Son $39.900', 'Carolina');
write(CY, 'Hola', null, new Date(Date.now() - 3 * 3600_000));
await poll();
check('con solo la sombra encendida no se le escribe a nadie', sent.length === 0 && Boolean(await byPhone('3001110000', 'sombra')), sent);
check('un horario a medias no se acepta', (await call('PUT', '/api/athena/live', adm, { enabled: true, from: '22:00' })).json.error?.code === 'horario_incompleto');
r = await call('PUT', '/api/athena/live', adm, { enabled: true });
check('el administrador enciende Athena en vivo', r.status === 200 && r.json.liveEnabled === true && Boolean(r.json.liveSince), r.json);
await wait(1100);

// ── Los que estaban esperando ──
await poll();
const c0 = await byPhone('3001110000', 'bot');
let d0 = await conv(c0?.id);
check('al encender, toma el chat que llevaba poco esperando sin respuesta del equipo', sentTo(C0).length === 1 && sentTo(C0)[0].message === 'RESPUESTA a: Hola, info' && c0?.isLive === true && !c0.isShadow, [sentTo(C0), c0]);
check('y la sugerencia de la sombra, que nunca se envió, ya no está en la conversación', !d0.messages.some((m) => m.meta.shadow) && d0.messages.filter((m) => m.role === 'athena').length === 1, d0.messages);
check('no toma el que ya tenía respuesta de una persona ni el que lleva más de dos horas', sentTo(CX).length === 0 && sentTo(CY).length === 0 && Boolean(await byPhone('3001110001', 'sombra')), [sentTo(CX), sentTo(CY)]);

// ── Responde de verdad ──
const C1 = `${PAGE}_573001112233`;
// ── Un texto que WhatsApp rechaza por un momento se reintenta; si no sale, el chat pasa a una persona ──
{
  const CR = `${PAGE}_573007776601`, CX = `${PAGE}_573007776602`;
  failText[CR] = 1;
  write(CR, 'Hola, quiero información', null);
  await poll();
  const okNow = await byPhone('3007776601', 'bot');
  check('si WhatsApp rechaza el texto una vez, se reintenta y le llega sin soltar el chat', failed.filter((x) => x === CR).length === 1 && sentTo(CR).filter((s) => s.message).length === 1 && !!okNow, [failed, sentTo(CR), okNow]);
  failText[CX] = 9;
  write(CX, 'Hola, quiero información', null);
  await poll();
  const gone = (await inbox('espera')).find((c) => c.phone.endsWith('3007776602'));
  check('si lo sigue rechazando, pasa a una persona con el motivo', sentTo(CX).filter((s) => s.message).length === 0 && failed.filter((x) => x === CX).length === 3 && /No se pudo enviar la respuesta por WhatsApp.*waba_1999667/.test(gone?.handoffReason ?? ''), [failed.filter((x) => x === CX).length, gone]);
}
write(C1, 'Hola, quiero información', null);
r = await poll();
let c1 = await byPhone('3001112233', 'bot');
let d = await conv(c1?.id);
check('una conversación nueva recibe la respuesta de Athena por WhatsApp', sentTo(C1).length === 1 && sentTo(C1)[0].action === 'reply_inbox' && sentTo(C1)[0].message === 'RESPUESTA a: Hola, quiero información' && c1?.isLive === true && !c1.isShadow, [r, sent, c1]);
check('la respuesta queda en la conversación marcada como enviada', d.messages.length === 2 && d.messages[1].role === 'athena' && d.messages[1].meta.sent === true && !d.messages[1].meta.shadow, d.messages);
const tm = d.messages[1].meta.timing;
check('con la respuesta queda anotado cuánto tardó cada parte', Boolean(tm) && tm.total >= tm.ai && tm.ai >= 0 && tm.send >= 0 && tm.wait >= 0 && tm.total < 120000, d.messages[1].meta);
let sp = (await call('GET', '/api/athena/speed', sup)).json;
check('el medidor muestra el tiempo de respuesta de hoy, en total y por línea', sp.all?.today.replies >= 1 && sp.all.hour.replies >= 1 && sp.all.today.total >= 0 && sp.lines?.length >= 1 && sp.lines.every((l) => l.today.replies >= 1), sp);
r = await call('PUT', '/api/athena/settings', adm, { ...settings, replyWaitSeconds: 4 });
check('la espera antes de responder se guarda en los ajustes', r.status === 200 && (await call('GET', '/api/athena/settings', adm)).json.settings.replyWaitSeconds === 4, r);
check('la espera solo acepta de 1 a 10 segundos', (await call('PUT', '/api/athena/settings', adm, { ...settings, replyWaitSeconds: 60 })).status === 400);
r = await call('PUT', '/api/athena/settings', adm, { ...settings, replyWaitSeconds: null });
check('vacía vuelve al valor por defecto y lo demás no cambia', r.status === 200 && (await call('GET', '/api/athena/settings', adm)).json.settings.replyWaitSeconds === null && (await call('GET', '/api/athena/settings', adm)).json.settings.orderDestination === 'formulario', r);
await poll(); await poll();
d = await conv(c1.id);
check('lo que Athena envió vuelve en la lectura y no se toma por una persona ni se repite', sentTo(C1).length === 1 && d.conversation.status === 'bot' && d.messages.length === 2, [sentTo(C1), d.messages]);
write(CX, 'sigo aquí', null);
await poll();
check('una conversación que ya llevaba el equipo sigue en sombra: no se le escribe', sentTo(CX).length === 0, sentTo(CX));

// ── Fotos ──
write(C1, 'mándame fotos', null);
await poll();
d = await conv(c1.id);
const afterPhotos = sentTo(C1).slice(1);
check('las fotos se suben a Pancake y salen una por mensaje, antes del texto', uploads === 2 && afterPhotos.length === 3 && afterPhotos[0].content_ids?.length === 1 && afterPhotos[1].content_ids?.[0] === 'content_2' && afterPhotos[0].message === undefined && typeof afterPhotos[2].message === 'string', afterPhotos);
await poll();
d = await conv(c1.id);
check('el eco de las fotos tampoco se toma por una persona', d.conversation.status === 'bot' && !d.messages.some((m) => m.role === 'persona'), d.messages.map((m) => [m.role, m.body]));

// ── Venta real ──
write(C1, 'soy de cartagena, carrera 15 # 20-19 barrio Remanso', null);
await poll();
write(C1, 'sí', null);
await poll();
d = await conv(c1.id);
check('en vivo la venta sí se registra en el formulario', posts.length === 1 && d.conversation.orderCode === 'FORMULARIO' && d.messages.some((m) => m.role === 'sistema' && m.body.startsWith('Athena registró la venta')), [posts, d.conversation.orderCode]);

const ventas = await inbox('venta');
check('la venta queda en la bandeja de Ventas, con producto, valor y fecha', ventas.length === 1 && ventas[0].id === c1.id && ventas[0].saleProducts === '5 camisetas' && Number(ventas[0].saleTotal) === 99900 && Boolean(ventas[0].soldAt) && !ventas.some((v) => v.isShadow || v.isTest), ventas);

// ── Entra una persona ──
const before = sentTo(C1).length;
write(C1, 'Hola, soy Carolina, yo te sigo atendiendo', 'Carolina');
await wait(20);
write(C1, 'gracias', null);
await poll();
d = await conv(c1.id);
check('si alguien del equipo responde desde Pancake, Athena se aparta de ese chat', d.conversation.status === 'humano' && d.conversation.takenBy === 'Carolina' && sentTo(C1).length === before && d.messages.some((m) => m.role === 'sistema' && m.body.includes('respondió desde Pancake')), [d.conversation, sentTo(C1).length, before]);
check('y avisa que el cliente volvió a escribir', d.conversation.attention === true, d.conversation);

// ── Opción: atender también los chats que ya respondió el equipo ──
// Un chat de ayer que llevaba una vendedora (sin número visible) y donde el cliente acaba de escribir.
const CO = `${PAGE}_CO.1154963920779513`;
write(CO, 'Hola, info', null, new Date(Date.now() - 12 * 3600_000));
write(CO, 'Hola, bienvenido. ¿En qué ciudad te ubicas?', 'Karol', new Date(Date.now() - 11 * 3600_000));
write(CO, 'Me gustaría en algodón', null);
await poll();
check('con la opción apagada, un chat de ayer que lleva una vendedora no lo toca', sentTo(CO).length === 0, sentTo(CO));
r = await call('PUT', '/api/athena/live', adm, { enabled: true, overStaff: true });
check('se enciende la opción de atender chats que ya respondió el equipo', r.json.liveOverStaff === true && r.json.liveEnabled === true, r.json);
await poll();
// Si la lectura automática tenía ese chat en ese instante, la respuesta sale un momento después.
for (let i = 0; i < 40 && !sentTo(CO).length; i++) await wait(250);
d = await conv(c1.id);
const coCtx = seen.find((b) => b.messages.some((m) => m.content === 'Me gustaría en algodón'))?.messages.filter((m) => typeof m.content === 'string' && !m.content.startsWith('<estado>')) ?? [];
check('con la opción encendida toma también el chat de ayer donde el cliente estaba esperando, siguiendo el hilo', sentTo(CO).length === 1 && sentTo(CO)[0].message === 'RESPUESTA a: Me gustaría en algodón' && coCtx.some((m) => m.role === 'assistant' && m.content.startsWith('Hola, bienvenido')) && (await inbox('bot')).some((c) => c.phone === '' && c.isLive), [sentTo(CO), coCtx]);
check('con la opción encendida, Athena retoma el chat del que se había apartado y le responde al cliente', d.conversation.status === 'bot' && sentTo(C1).length === before + 1 && sentTo(C1).at(-1).message === 'RESPUESTA a: gracias', [d.conversation.status, sentTo(C1).slice(before)]);
write(C1, 'Listo, quedo atenta', 'Carolina');
await wait(20);
write(C1, 'y cuánto demora?', null);
await poll();
d = await conv(c1.id);
check('y no se aparta aunque la vendedora vuelva a escribir', d.conversation.status === 'bot' && sentTo(C1).at(-1).message === 'RESPUESTA a: y cuánto demora?' && seen.at(-1).messages.some((m) => m.role === 'assistant' && m.content === 'Listo, quedo atenta'), [d.conversation.status, sentTo(C1).at(-1)]);
// Un chat que Athena retoma tras más de un día de silencio no se reinicia con el siguiente mensaje del cliente:
// si se reiniciara, se borraría la venta que ya registró y la registraría otra vez.
const CD = `${PAGE}_573001117700`;
write(CD, 'Hola, info del polo', null, new Date(Date.now() - 3 * 86400_000));
write(CD, 'Hola, vale $59.900', 'Karol', new Date(Date.now() - 3 * 86400_000 + 60_000));
write(CD, 'Sigo interesado', null);
await poll();
for (let i = 0; i < 40 && !sentTo(CD).length; i++) await wait(250);
write(CD, 'y cuánto demora?', null);
await poll();
for (let i = 0; i < 40 && sentTo(CD).length < 2; i++) await wait(250);
const cd = await byPhone('3001117700', 'bot');
d = await conv(cd?.id);
check('un chat retomado tras más de un día no se reinicia con el siguiente mensaje (no repite la venta)', sentTo(CD).length === 2 && !d.messages.some((m) => m.role === 'sistema' && /más de un día/.test(m.body)) && d.messages.some((m) => m.body === 'RESPUESTA a: Sigo interesado'), [sentTo(CD).map((s) => s.message), d.messages.map((m) => [m.role, m.body.slice(0, 80)])]);
r = await call('PUT', '/api/athena/live', adm, { enabled: true, overStaff: false });
write(C1, 'Te confirmo en un momento', 'Carolina');
await wait(20);
write(C1, 'bueno', null);
await poll();
d = await conv(c1.id);
check('al apagar la opción vuelve lo normal: si la vendedora responde, Athena se aparta', r.json.liveOverStaff === false && d.conversation.status === 'humano' && sentTo(C1).at(-1).message === 'RESPUESTA a: y cuánto demora?', [d.conversation.status, sentTo(C1).at(-1)]);
check('guardar el horario no cambia esa opción', (await call('PUT', '/api/athena/live', adm, { enabled: true })).json.liveOverStaff === false);

// ── El cliente escribe mientras Athena responde a otra cosa ──
// Caso real (26 de diciembre): la clienta preguntó «Vienen con medias sierto» mientras salía la despedida, y después mandó «❓».
{
  const talk = (b) => b.messages.filter((m) => typeof m.content === 'string' && !m.content.startsWith('<estado>')).map((m) => m.content);
  const stateOf = (b) => b.messages.at(-1).content;
  const texts = (id) => sentTo(id).filter((s) => s.message).map((s) => s.message);
  const until = async (ok) => { for (let i = 0; i < 40 && !ok(); i++) { await poll(); await wait(200); } };
  const BYE = 'Con gusto, Indira.\n\nCualquier cosa me escribes 😊';

  const I1 = `${PAGE}_573005550001`;
  meanwhile['Está todo perfecto, lo espero mañana'] = () => write(I1, 'Vienen con medias sierto', null);
  write(I1, 'Está todo perfecto, lo espero mañana', null);
  await until(() => texts(I1).length >= 2);
  const asked = seen.find((b) => talk(b).at(-1) === 'Vienen con medias sierto');
  check('la pregunta que llega mientras Athena se despide recibe su propia respuesta', texts(I1).join('|') === `${BYE}|RESPUESTA a: Vienen con medias sierto`, texts(I1));
  check('y la IA la lee después de la despedida, sabiendo que quedó sin responder', Boolean(asked) && talk(asked).at(-2) === BYE && /llegó mientras le enviabas tu mensaje anterior/.test(stateOf(asked)), asked?.messages);
  await poll(); await poll();
  const i1 = await conv((await byPhone('3005550001', 'bot'))?.id);
  check('se responde una sola vez y la despedida de varios renglones no se toma por una persona', texts(I1).length === 2 && !i1.messages.some((m) => m.role === 'persona'), [texts(I1), i1.messages.map((m) => [m.role, m.body])]);

  const I2 = `${PAGE}_573005550002`;
  write(I2, 'Está todo perfecto', null);
  await until(() => texts(I2).length >= 1);
  write(I2, '❓', null);
  await until(() => texts(I2).length >= 2);
  const mark = seen.find((b) => talk(b).at(-1) === '❓');
  check('un «❓» después de la despedida se responde', texts(I2).length === 2 && /solo un signo de pregunta/.test(mark ? stateOf(mark) : ''), [texts(I2), mark?.messages]);

  const I3 = `${PAGE}_573005550003`;
  slowSend[I3] = 'Para saber si envían x6 unidades?';
  write(I3, 'mándame las fotos', null);
  await until(() => texts(I3).length >= 2);
  check('lo que pregunta mientras salen las fotos también se responde', texts(I3).at(-1) === 'RESPUESTA a: Para saber si envían x6 unidades?' && texts(I3).length === 2, texts(I3));

  const I4 = `${PAGE}_573005550004`;
  slowSend[I4] = 'Muchas gracias';
  write(I4, 'Está todo perfecto', null);
  await until(() => texts(I4).length >= 1);
  await poll(); await poll();
  write(I4, 'ok gracias', null);
  await poll(); await poll();
  check('un «gracias», cruzado con la despedida o después de ella, sigue sin repetirla', texts(I4).join('|') === BYE, texts(I4));

  // Si una persona ya le contestó lo que se cruzó, Athena no vuelve sobre eso.
  const I5 = `${PAGE}_573005550005`;
  meanwhile['Está todo perfecto, espero el pedido'] = () => { write(I5, 'Vienen con medias sierto', null); setTimeout(() => write(I5, 'Sí, trae 12 pares', 'Carolina'), 50); };
  write(I5, 'Está todo perfecto, espero el pedido', null);
  await until(() => texts(I5).length >= 1);
  await poll(); await poll();
  check('si una persona ya contestó lo que se cruzó, Athena no lo responde otra vez', texts(I5).length === 1 && !texts(I5).some((t) => t.includes('medias')), texts(I5));
}

// ── La IA falla: el cliente sigue esperando ──
// Caso real (28 de diciembre): se llegó al tope de gasto de la IA, y al devolverle los chats Athena no les escribía.
{
  const texts = (id) => sentTo(id).filter((s) => s.message).map((s) => s.message);
  const until = async (ok) => { for (let i = 0; i < 40 && !ok(); i++) { await poll(); await wait(200); } };
  const give = async (id) => call('POST', `/api/athena/conversations/${id}/takeover`, sup, { human: false });
  const F1 = `${PAGE}_573005550011`, F2 = `${PAGE}_573005550012`, F3 = `${PAGE}_573005550013`, F4 = `${PAGE}_573005550014`;
  aiDown = true;
  for (const id of [F1, F2, F4]) write(id, '¡Hola! Quiero más información', null);
  for (let i = 0; i < 40 && !(await byPhone('3005550014', 'persona')); i++) { await poll(); await wait(200); }
  const f1 = await byPhone('3005550011', 'persona'), f2 = await byPhone('3005550012', 'persona'), f4 = await byPhone('3005550014', 'persona');
  check('si la IA falla no se le escribe nada al cliente y el chat pasa a una persona', Boolean(f1 && f2 && f4) && [F1, F2, F4].every((id) => texts(id).length === 0), [f1, f2, f4]);
  await give(f1.id);
  await wait(800);
  await poll(); await poll();
  let df = await conv(f1.id);
  check('si se devuelve mientras la IA sigue caída, vuelve a la persona sin quedarse reintentando', df.conversation.status === 'humano' && df.messages.filter((m) => /no pudo preparar la respuesta/.test(m.body)).length === 2, [df.conversation.status, df.messages.map((m) => m.body)]);
  aiDown = false;
  await poll(); await poll();
  check('al volver la IA, el chat que está con una persona no lo toma sola', [F1, F2, F4].every((id) => texts(id).length === 0), [F1, F2, F4].map(texts));
  await give(f1.id);
  for (let i = 0; i < 40 && !texts(F1).length; i++) await wait(200);
  await poll(); await poll();
  check('al devolvérselo, Athena le responde el mensaje que se quedó sin respuesta, una sola vez', texts(F1).join('|') === 'RESPUESTA a: ¡Hola! Quiero más información', texts(F1));
  await call('POST', `/api/athena/conversations/${f2.id}/message`, sup, { body: 'Hola, soy Greycel, con gusto te cuento' });
  await give(f2.id);
  await wait(800);
  await poll(); await poll();
  check('si una persona ya le contestó, al devolverlo Athena no le repite', texts(F2).join('|') === 'Hola, soy Greycel, con gusto te cuento', texts(F2));

  // La venta alcanzó a registrarse y la IA falló antes de confirmársela al cliente: no se registra dos veces.
  write(F3, 'soy de cartagena, carrera 15 # 20-19 barrio Remanso', null);
  await until(() => texts(F3).length >= 1);
  const sales = posts.length;
  downAfterTool = true;
  write(F3, 'sí', null);
  for (let i = 0; i < 40 && !(await byPhone('3005550013', 'persona')); i++) { await poll(); await wait(200); }
  downAfterTool = false;
  const f3 = await byPhone('3005550013', 'persona');
  const once = posts.length - sales;
  await give(f3?.id);
  for (let i = 0; i < 40 && texts(F3).length < 2; i++) await wait(200);
  await poll(); await poll();
  check('si falló justo después de registrar la venta, al retomarlo no la registra otra vez', Boolean(f3) && once === 1 && posts.length - sales === 1 && texts(F3).length === 2, [once, posts.length - sales, texts(F3), (await conv(f3?.id)).messages?.map((m) => [m.role, m.body])]);
}

// ── Pasa a una persona ──
r = await call('PUT', `/api/athena/lines/${(await call('GET', '/api/athena/lines', adm)).json.lines[0].id}`, adm, { handoffTag: 'Atención' });
check('la línea guarda la etiqueta que se pone al pasar un chat', r.status === 200 && r.json.handoffTag === 'Atención', r.json);
const C2 = `${PAGE}_573001113344`;
write(C2, 'quiero hablar con un asesor', null);
await poll();
const c2 = await byPhone('3001113344', 'persona');
for (let i = 0; i < 20 && !tagged.some((t) => t.conv === C2); i++) await wait(150);
check('al pasarlo, le pone en Pancake la etiqueta de la línea (sin importar la tilde)', tagged.some((t) => t.conv === C2 && t.action === 'add' && t.tag_id === '12'), tagged);
check('cuando Athena pasa el chat a una persona, se despide, lo deja en «Te esperan» y no leído en Pancake', Boolean(c2) && c2.attention === true && sentTo(C2).length === 1 && sentTo(C2)[0].message.startsWith('RESULTADO: Conversación pasada') && unread.includes(C2), [c2, sentTo(C2), unread]);
write(C2, 'hola?', null);
await poll();
check('después de pasarla ya no responde ahí', sentTo(C2).length === 1, sentTo(C2));
r = await call('POST', `/api/athena/conversations/${c2.id}/message`, sup, { body: 'Hola, soy Greycel, ya te atiendo' });
check('lo que escribe una persona desde OLYMPO sale por WhatsApp', r.status === 200 && sentTo(C2).at(-1).message === 'Hola, soy Greycel, ya te atiendo', [r.json, sentTo(C2)]);
await poll();
d = await conv(c2.id);
check('y su eco no se duplica en la conversación', d.messages.filter((m) => m.body === 'Hola, soy Greycel, ya te atiendo').length === 1, d.messages.map((m) => [m.role, m.body]));

// ── Una queja: un solo mensaje y pasa a una persona ──
{
  const CN = `${PAGE}_573001117788`;
  write(CN, 'me llegó mal el pedido, un momentico', null);
  await poll();
  const cn = await byPhone('3001117788', 'persona');
  let dn = cn ? await conv(cn.id) : { messages: [] };
  check('si Athena le dice al cliente que ya le confirma y no pasó el chat, el chat se pasa solo a una persona', Boolean(cn) && cn.attention === true && sentTo(CN).length === 1 && sentTo(CN)[0].message.startsWith('Dame un momentico') && dn.messages.some((m) => m.role === 'sistema' && m.body.includes('Athena le dijo al cliente que ya le confirmaba')), [cn?.status, sentTo(CN), dn.messages.map((m) => [m.role, m.body])]);
  write(CN, 'sigo esperando un momentico', null);
  await poll();
  check('y ahí ya no le vuelve a responder', sentTo(CN).length === 1, sentTo(CN));
  if (cn) {
    r = await call('POST', `/api/athena/conversations/${cn.id}/takeover`, sup, { human: false });
    await poll();
    write(CN, 'otro momentico, nadie me responde', null);
    await poll();
    dn = await conv(cn.id);
    check('si vuelve a manos de Athena y nadie del equipo le ha escrito, lo pasa otra vez sin repetirle el mismo mensaje', r.status === 200 && dn.conversation.status === 'humano' && sentTo(CN).length === 1 && dn.messages.some((m) => m.role === 'sistema' && m.body.includes('no le repitió')), [r.status, dn.conversation.status, sentTo(CN), dn.messages.map((m) => [m.role, m.body])]);
  }
}

// ── Un cliente antiguo vuelve a escribir ──
const CV = `${PAGE}_573001119900`;
write(CV, 'Hola, cuánto valen?', null, new Date(Date.now() - 15 * 86400_000));
write(CV, 'Paso por aquí porque tenemos un obsequio especial', 'Carolina', new Date(Date.now() - 15 * 86400_000 + 60_000));
write(CV, '¡Hola! Quiero más información.', null);
await poll();
const cv = await byPhone('3001119900', 'bot');
d = await conv(cv?.id);
const asked = seen.at(-1).messages.filter((m) => typeof m.content === 'string' && !m.content.startsWith('<estado>')).map((m) => m.content);
check('a un cliente antiguo que vuelve después de más de un día se le responde como conversación nueva', sentTo(CV).length === 1 && sentTo(CV)[0].message === 'RESPUESTA a: ¡Hola! Quiero más información.' && cv?.isLive === true, [sentTo(CV), cv]);
check('y lo que se habló hace días no entra como contexto ni queda en la conversación', asked.length === 1 && asked[0] === '¡Hola! Quiero más información.' && !d.messages.some((m) => m.body.includes('obsequio')), [asked, d.messages.map((m) => m.body)]);

// ── Un cliente con un reclamo vuelve días después, con el chat ya cerrado: no se le saluda de nuevo ──
const CR = `${PAGE}_573001119911`;
write(CR, 'hola, me llegó roto el pedido', null);
await poll();
let cr = await byPhone('3001119911');
const crSent = sentTo(CR).length;
check('un reclamo pasa a una persona', cr?.status === 'humano' && /reclama/.test(cr?.handoffReason ?? ''), cr);
await call('POST', `/api/athena/conversations/${cr.id}/close`, sup, {});
const later = Date.now() + 2 * 86400_000; // vuelve a escribir dos días después
write(CR, 'hola?', null, new Date(later));
write(CR, 'nadie me responde lo del pedido', null, new Date(later + 60_000));
await poll();
cr = await byPhone('3001119911');
d = await conv(cr.id);
check('si vuelve a escribir días después, Athena lo saluda una sola vez y le dice que ya lo pasó a una persona', sentTo(CR).length === crSent + 1 && /Hola de nuevo/.test(sentTo(CR).at(-1).message) && /persona del equipo/.test(sentTo(CR).at(-1).message), sentTo(CR).slice(crSent));
check('…y el chat queda otra vez con una persona, con el mismo motivo', d.conversation.status === 'humano' && d.conversation.attention === true && /reclama/.test(d.conversation.handoffReason) && d.messages.some((m) => m.role === 'sistema' && m.body.includes('mismo caso')) && !d.messages.some((m) => m.body.includes('conversación nueva')), [d.conversation.status, d.conversation.handoffReason, d.messages.filter((m) => m.role === 'sistema').map((m) => m.body.slice(0, 80))]);
write(CR, 'aló??', null, new Date(later + 120_000));
await poll();
check('si sigue escribiendo, no le repite nada', sentTo(CR).length === crSent + 1, sentTo(CR).slice(crSent));
// Aunque cierren el chat otra vez y el cliente vuelva a escribir, el saludo del caso no se repite.
await call('POST', `/api/athena/conversations/${cr.id}/close`, sup, {});
write(CR, 'Ya la pedí', 'Laura', new Date(later + 2 * 86400_000));
write(CR, 'gracias, quedo atento', null, new Date(later + 2 * 86400_000 + 60_000));
await poll();
check('el saludo del caso sale una sola vez aunque el chat se cierre y el cliente vuelva', sentTo(CR).filter((x) => /Hola de nuevo/.test(x.message ?? '')).length === 1, sentTo(CR).slice(crSent));


// ── Devolverle el chat a Athena ──
const sentC2 = sentTo(C2).length;
write(C2, 'sigo esperando', null);
await poll();
check('mientras la lleva una persona, Athena no responde', sentTo(C2).length === sentC2, sentTo(C2));
r = await call('POST', `/api/athena/conversations/${c2.id}/takeover`, sup, { human: false });
await wait(2500);
check('al devolvérsela, Athena le responde de una vez al cliente que quedó esperando', r.status === 200 && sentTo(C2).length === sentC2 + 1 && sentTo(C2).at(-1).message === 'RESPUESTA a: sigo esperando', sentTo(C2).slice(sentC2));
await call('POST', `/api/athena/conversations/${c2.id}/takeover`, sup, { human: true });
await call('POST', `/api/athena/conversations/${c2.id}/takeover`, sup, { human: false });
await wait(1500);
check('si no hay nada pendiente del cliente, devolverla no manda nada', sentTo(C2).length === sentC2 + 1, sentTo(C2).slice(sentC2));

// ── Pasarle un chat a mano ──
const CW = `${PAGE}_573001110003`;
write(CW, 'Hola, precio?', null); await wait(20); write(CW, 'Son $39.900', 'Carolina'); await wait(20); write(CW, 'listo, lo quiero', null);
await poll();
check('un chat que ya atiende una vendedora no lo toma Athena sola', sentTo(CW).length === 0, sentTo(CW));
check('la vendedora no puede pasarle chats a Athena, y un número que no existe se avisa', (await call('POST', '/api/athena/live/adopt', v1, { chat: '3001110003' })).status === 403 && (await call('POST', '/api/athena/live/adopt', sup, { chat: '3009990000' })).json.error?.code === 'no_se_pudo');
r = await call('POST', '/api/athena/live/adopt', sup, { chat: '300 111 0003' });
const cx = await byPhone('3001110003', 'bot');
const ctx = seen.at(-1).messages.filter((m) => typeof m.content === 'string' && !m.content.startsWith('<estado>'));
check('un chat que llevaba una vendedora se le puede pasar a Athena con el celular: lo toma y le responde al cliente', r.status === 200 && r.json.replied === true && cx?.isLive === true && sentTo(CW).length === 1 && sentTo(CW)[0].message === 'RESPUESTA a: listo, lo quiero', [r.json, cx, sentTo(CW)]);
check('y sigue el hilo con lo que ya había dicho la vendedora', ctx.some((m) => m.role === 'assistant' && m.content === 'Son $39.900') && ctx[0].content === 'Hola, precio?', ctx);
await poll();
check('después sigue atendiéndolo sin apartarse por los mensajes viejos de la vendedora', (await conv(cx.id)).conversation.status === 'bot' && sentTo(CW).length === 1, sentTo(CW));

// ── Dos lecturas a la vez no duplican la respuesta ──
const C3 = `${PAGE}_573001114455`;
write(C3, 'respóndeme despacio', null);
await Promise.all([poll(), poll(), poll()]);
await poll();
check('dos lecturas a la vez responden una sola vez', sentTo(C3).length === 1, sentTo(C3));

// ── Si la IA rechaza las marcas de caché, Athena responde igual, sin ellas ──
{
  const CX = `${PAGE}_573009990077`;
  write(CX, 'rechaza la caché por favor', null);
  await poll();
  check('una consulta rechazada por las marcas de caché se repite sin ellas y el cliente recibe su respuesta', sentTo(CX).some((x) => String(x.message ?? '').includes('RESPUESTA a: rechaza la caché')), sentTo(CX));
}


// ── Horario ──
const hour = (plus) => { const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', hourCycle: 'h23', hour: '2-digit' }).format(new Date(Date.now() + plus * 3600_000)); return `${String(Number(p)).padStart(2, '0')}:00`; };
r = await call('PUT', '/api/athena/live', adm, { enabled: true, from: hour(3), to: hour(5) });
check('se guarda el horario sin apagar ni reiniciar el modo en vivo', r.json.liveEnabled === true && r.json.liveFrom === hour(3) && r.json.liveTo === hour(5), r.json);
await wait(1100);
const C4 = `${PAGE}_573001115566`;
write(C4, 'hola', null);
await poll();
check('fuera del horario, un chat nuevo queda en sombra y no se le escribe', sentTo(C4).length === 0 && Boolean(await byPhone('3001115566', 'sombra')), sentTo(C4));
write(C3, 'y el envío?', null);
await poll();
check('pero los chats que ya venía atendiendo los sigue atendiendo', sentTo(C3).length === 2, sentTo(C3));

// ── Indicación del equipo ──
const c3 = await byPhone('3001114455');
const sentC3b = sentTo(C3).length;
check('la vendedora no puede darle indicaciones a Athena', (await call('POST', `/api/athena/conversations/${c3.id}/instruct`, v1, { text: 'Registra la venta ya' })).status === 403);
r = await call('POST', `/api/athena/conversations/${c3.id}/instruct`, sup, { text: 'Registra la venta ya con los datos que tienes' });
d = await conv(c3.id);
check('con una indicación del equipo, Athena actúa de una vez y le escribe al cliente sin esperar a que él escriba', r.status === 200 && sentTo(C3).length === sentC3b + 1 && sentTo(C3).at(-1).message.startsWith('RESULTADO: No se puede crear todavía') && d.messages.some((m) => m.role === 'sistema' && m.body.includes('le indicó a Athena: Registra la venta ya')), [r.json, sentTo(C3).slice(sentC3b)]);
check('y no se le puede indicar nada en un chat que lleva una persona', (await call('POST', `/api/athena/conversations/${c2.id}/takeover`, sup, { human: true })).status === 200 && (await call('POST', `/api/athena/conversations/${c2.id}/instruct`, sup, { text: 'Registra la venta ya' })).json.error?.code === 'indicacion_fallida');

// ── Lo que no es para el cliente no le llega ──
write(C3, 'prueba de nota interna', null);
await poll();
check('una nota para el equipo que la IA escriba por error no le llega al cliente', sentTo(C3).at(-1).message === 'Hola, bienvenido 😊\n¿En qué ciudad te ubicas? 📍', sentTo(C3).at(-1));
write(C3, 'prueba sin motivo', null);
await poll();
// Si la lectura automática del servidor tomó el chat justo antes, la respuesta puede venir en camino: se espera a que salga.
for (let i = 0; i < 40 && !sentTo(C3).at(-1)?.message.startsWith('RESULTADO: No se pasó'); i++) await wait(500);
d = await conv((await byPhone('3001114455')).id);
check('un pase a una persona sin motivo no saca la conversación de Athena', d.conversation.status === 'bot' && d.conversation.attention === false && !unread.includes(C3) && sentTo(C3).at(-1).message.startsWith('RESULTADO: No se pasó la conversación'), [d.conversation, sentTo(C3).at(-1)]);

// ── Videos del producto ──
const VIDEO = 'AAAAIGZ0eXBpc29t'.repeat(12);
const prodNow = async () => (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.id === pid);
check('solo se aceptan videos MP4', (await call('POST', `/api/athena/products/${pid}/videos`, sup, { mime: 'video/quicktime', data: VIDEO })).status === 400 && (await call('POST', `/api/athena/products/${pid}/videos`, v1, { mime: 'video/mp4', data: VIDEO })).status === 403);
r = await call('POST', `/api/athena/products/${pid}/videos`, sup, { mime: 'video/mp4', data: VIDEO });
const videoId = r.json.id;
const gotVideo = await fetch(`${BASE}/api/athena/videos/${videoId}`, { headers: { cookie: sup } });
check('el producto guarda su video y el equipo lo puede ver', r.status === 200 && (await prodNow()).videos.length === 1 && gotVideo.status === 200 && gotVideo.headers.get('content-type') === 'video/mp4', [r.json, gotVideo.status]);
const second = await call('POST', `/api/athena/products/${pid}/videos`, sup, { mime: 'video/mp4', data: VIDEO });
r = await call('POST', `/api/athena/products/${pid}/videos`, sup, { mime: 'video/mp4', data: VIDEO });
check('cada producto admite hasta 2 videos', second.status === 200 && r.json.error?.code === 'demasiados_videos', r.json);
r = await call('DELETE', `/api/athena/videos/${second.json.id}`, sup);
check('un video se puede quitar', r.status === 200 && (await prodNow()).videos.length === 1 && (await fetch(`${BASE}/api/athena/videos/${second.json.id}`, { headers: { cookie: sup } })).status === 404, r.json);
// Fuera del horario los chats nuevos quedan en sombra: se prueba con uno que Athena ya venía atendiendo.
const uploadsBefore = uploads, sentBeforeVideo = sentTo(C3).length;
write(C3, 'mándame fotos', null);
await poll();
const outV = sentTo(C3).slice(sentBeforeVideo);
const dV = await conv((await byPhone('3001114455')).id);
check('Athena manda las fotos y después el video, cada uno en su mensaje', uploads - uploadsBefore === 3 && uploadNames.slice(-3).join() === 'foto.png,foto.png,video.mp4' && outV.filter((s) => s.content_ids?.length === 1).length === 3 && typeof outV.at(-1).message === 'string', [uploadNames.slice(-3), outV]);
check('y en el chat queda anotado con el video', dV.messages.some((m) => m.body === '[2 fotos y 1 video de Camisetas Básicas]' && m.meta.videos?.[0] === videoId && m.meta.sent === true), dV.messages.slice(-4));

// ── Chats con la etiqueta de venta: Athena no responde; un reclamo queda para una persona ──
const filterCalls = () => seen.filter((b) => JSON.stringify(b.system ?? '').includes('filtro del equipo')).length;
const lineId = (await call('GET', '/api/athena/lines', adm)).json.lines[0].id;
r = await call('PUT', `/api/athena/lines/${lineId}`, adm, { quietTag: 'Venta' });
check('la línea guarda la etiqueta con la que Athena no responde', r.status === 200 && r.json.quietTag === 'Venta' && r.json.liveEnabled === true, r.json);
const Q1 = `${PAGE}_573001118801`, Q2 = `${PAGE}_573001118802`, Q3 = `${PAGE}_573001118803`;
tagsOf[Q1] = [{ id: 7, text: 'VENTA ✅', color: '#0a0' }];
tagsOf[Q2] = [null, { id: 7, text: 'venta' }];
tagsOf[Q3] = [{ id: 9, text: 'Preventa' }, { id: 7, text: 'venta', is_deactive: true }];
await wait(1100);
write(Q1, 'hola, cuándo me llega?', null);
write(Q2, 'buenas', null); await wait(20); write(Q2, 'me llegó dañado el pedido', null);
write(Q3, 'Hola, info', null);
const filtersBefore = filterCalls(), unreadBefore = unread.length;
await poll();
check('a un chat con la etiqueta de venta Athena no le escribe', sentTo(Q1).length === 0 && sentTo(Q2).length === 0, [sentTo(Q1), sentTo(Q2)]);
const q3 = (await byPhone('3001118803')) ?? (await byPhone('3001118803', 'sombra'));
check('una etiqueta parecida o desactivada no cuenta: ese chat se atiende normal', Boolean(q3) && (await conv(q3.id)).messages.some((m) => m.role === 'athena' && m.body.includes('RESPUESTA a: Hola, info')), q3);
check('una pregunta común no se guarda ni pide atención: la ve el equipo en Pancake', !(await byPhone('3001118801')), await byPhone('3001118801'));
let q2 = await byPhone('3001118802');
let dq = q2 ? await conv(q2.id) : null;
check('un reclamo queda en «Te toca» con el motivo, sin responderle', Boolean(dq) && dq.conversation.attention === true && dq.conversation.status === 'humano' && /Reclamo de un cliente que ya compró: .*dañado/.test(dq.conversation.handoffReason ?? '') && !dq.messages.some((m) => m.role === 'athena'), dq?.conversation);
for (let i = 0; i < 20 && !unread.slice(unreadBefore).includes(Q2); i++) await wait(150);
check('…con lo que escribió el cliente a la vista y resaltado en Pancake', Boolean(dq) && dq.messages.some((m) => m.role === 'cliente' && m.body === 'me llegó dañado el pedido') && unread.slice(unreadBefore).includes(Q2), [dq?.messages.map((m) => m.body), unread]);
check('cada chat se revisa una sola vez', filterCalls() === filtersBefore + 2, filterCalls() - filtersBefore);
await poll();
check('…y no se vuelve a revisar si no hay mensajes nuevos', filterCalls() === filtersBefore + 2 && sentTo(Q1).length === 0 && sentTo(Q2).length === 0, filterCalls() - filtersBefore);
write(Q1, 'quiero la devolución de mi plata', null);
await poll();
const q1 = await byPhone('3001118801');
check('si después escribe un reclamo, ahí sí queda para una persona', Boolean(q1) && q1.attention === true && sentTo(Q1).length === 0, q1);

// ── «Mis chats» del vendedor: toma un chat que Athena pasó a una persona y lo atiende aquí y en Pancake a la vez ──
{
  const ven1 = await login('vendedora1'), ven2 = await login('vendedora2');
  const inboxOf = async (who) => (await call('GET', '/api/athena/inbox', who)).json;
  // Dos chats propios, para no cambiarles el estado a los que se revisan más adelante.
  const M1 = `${PAGE}_573009990701`, M2 = `${PAGE}_573009990702`;
  tagsOf[M1] = [{ id: 7, text: 'venta' }]; tagsOf[M2] = [{ id: 7, text: 'venta' }];
  write(M1, 'me llegó dañado el pedido', null); write(M2, 'quiero la devolución de mi plata', null);
  await poll();
  const m1 = await byPhone('3009990701'), m2 = await byPhone('3009990702');
  const qid = m1?.id, q1id = m2?.id;
  let b1 = await inboxOf(ven1);
  check('el vendedor ve en «Mis chats» los chats que Athena pasó a una persona, con el motivo', b1.chats?.some((c) => c.id === qid && c.attention && !c.mine && /Reclamo/.test(c.handoffReason)) && b1.chats.some((c) => c.id === q1id), b1);
  check('y no ve los chats que Athena atiende sola', !b1.chats.some((c) => c.status === 'bot' && !c.attention), b1.chats?.filter((c) => c.status === 'bot'));
  const counts = (await call('GET', '/api/argos/notifications', ven1)).json;
  check('el menú del vendedor cuenta los chats que lo esperan', counts.athenaAttention >= 2, counts);
  let r = await call('GET', '/api/athena/conversations', ven1);
  check('sigue sin entrar a la bandeja completa de Athena', r.status === 403, r.status);
  r = await call('POST', `/api/athena/inbox/${qid}/take`, ven1, {});
  b1 = await inboxOf(ven1);
  const b2 = await inboxOf(ven2);
  check('al tomarlo queda a su nombre y sale de la bandeja de los demás', r.status === 200 && b1.chats.some((c) => c.id === qid && c.mine && !c.attention) && !b2.chats.some((c) => c.id === qid), [r.status, b1.chats.find((c) => c.id === qid), b2.chats.map((c) => c.id)]);
  r = await call('GET', `/api/athena/inbox/${qid}`, ven2);
  const r2 = await call('POST', `/api/athena/inbox/${qid}/message`, ven2, { body: 'hola' });
  const r3 = await call('POST', `/api/athena/inbox/${qid}/release`, ven2, {});
  check('otro vendedor no puede abrirlo, escribirle ni soltarlo', r.status === 404 && r2.status === 404 && r3.status === 404, [r.status, r2.status, r3.status]);
  const before = sentTo(M1).length;
  r = await call('POST', `/api/athena/inbox/${qid}/message`, ven1, { body: 'Hola, ya reviso tu pedido' });
  check('lo que escribe en «Mis chats» sale por WhatsApp (Pancake)', r.status === 200 && sentTo(M1).slice(before).some((x) => x.message === 'Hola, ya reviso tu pedido'), [r.status, sentTo(M1).slice(before)]);
  write(M1, 'te escribo por acá también', 'Karol');
  await poll();
  let d1 = (await call('GET', `/api/athena/inbox/${qid}`, ven1)).json;
  check('lo que se contesta en Pancake aparece en el mismo chat, con quién lo escribió, y sigue siendo suyo', d1.messages.some((m) => m.role === 'persona' && m.sender === 'Karol' && m.body === 'te escribo por acá también') && d1.chat.mine && d1.messages.filter((m) => m.body === 'Hola, ya reviso tu pedido').length === 1, d1);
  check('mientras lo tiene, Athena no le escribe', sentTo(M1).slice(before).every((x) => ['Hola, ya reviso tu pedido'].includes(x.message)), sentTo(M1).slice(before));
  write(M1, 'gracias, quedo atento', null);
  await poll();
  // Si otra lectura tenía el chat en curso, el mensaje se lee un instante después: se espera hasta 5 s.
  for (let t = 0; t < 25 && !(b1 = await inboxOf(ven1)).chats.some((c) => c.id === qid && c.attention); t++) await wait(200);
  check('si el cliente vuelve a escribir, se le avisa solo a quien lo tomó', b1.chats.some((c) => c.id === qid && c.mine && c.attention) && !(await inboxOf(ven2)).chats.some((c) => c.id === qid), b1.chats.find((c) => c.id === qid));
  r = await call('POST', `/api/athena/inbox/${q1id}/done`, ven1, {});
  check('no puede cerrar un chat que no ha tomado', r.status === 409, r.status);
  r = await call('POST', `/api/athena/inbox/${qid}/done`, ven1, {});
  b1 = await inboxOf(ven1);
  check('con «Listo» se cierra y sale de su bandeja', r.status === 200 && !b1.chats.some((c) => c.id === qid) && (await conv(qid)).conversation.status === 'cerrada', [r.status, b1.chats.map((c) => c.id)]);
  r = await call('POST', `/api/athena/inbox/${q1id}/take`, ven2, {});
  const r4 = await call('POST', `/api/athena/inbox/${q1id}/take`, ven1, {});
  check('dos vendedores no pueden tomar el mismo chat', r.status === 200 && r4.status === 404, [r.status, r4.status]);
  r = await call('POST', `/api/athena/inbox/${q1id}/release`, ven2, {});
  const back = (await conv(q1id)).conversation;
  check('«Devolver a Athena» se lo devuelve: Athena lo vuelve a atender', r.status === 200 && back.status === 'bot' && !back.attention && !(await inboxOf(ven2)).chats.some((c) => c.id === q1id), [r.status, back]);
}
// Un chat que Athena venía atendiendo y al que le ponen la etiqueta
const sentQ = sentTo(C3).length;
tagsOf[C3] = [{ id: 7, text: 'Venta' }];
write(C3, 'listo, gracias', null);
await poll();
dq = await conv((await byPhone('3001114455')).id);
check('si a un chat que Athena atendía le ponen la etiqueta, deja de responderle', sentTo(C3).length === sentQ && dq.messages.some((m) => m.role === 'sistema' && m.body.includes('tiene la etiqueta «Venta»')) && dq.conversation.attention === false, dq.messages.slice(-3));
delete tagsOf[C3];
write(C3, 'una pregunta más', null);
await poll();
// Si otra lectura tenía el chat en curso, la respuesta sale un instante después: se espera hasta 5 s.
for (let t = 0; t < 25 && sentTo(C3).length === sentQ; t++) await wait(200);
check('y si le quitan la etiqueta, vuelve a atenderlo', sentTo(C3).length === sentQ + 1, sentTo(C3).slice(sentQ));
r = await call('PUT', `/api/athena/lines/${lineId}`, adm, { quietTag: '' });
check('la opción se apaga dejando la etiqueta vacía', r.status === 200 && r.json.quietTag === '', r.json);

// ── Modelo dinámico: en un turno difícil responde Sonnet, y el siguiente vuelve a Haiku ──
const BO = `${PAGE}_573001117766`;
const modelOf = (text) => seen.filter((b) => (b.messages ?? []).filter((x) => x.role === 'user' && typeof x.content === 'string' && !x.content.startsWith('<estado>')).at(-1)?.content === text).map((b) => b.model);
write(BO, 'hola, esto parece una estafa uno');
await poll();
check('apagado, al cliente molesto le responde el modelo de siempre', modelOf('hola, esto parece una estafa uno').join() === 'claude-haiku-5-5', modelOf('hola, esto parece una estafa uno'));
r = await call('PUT', '/api/athena/settings', adm, { ...settings, boostEnabled: true, boostDailyLimit: 1 });
check('se enciende subir de modelo, con tope', r.status === 200 && (await call('GET', '/api/athena/settings', adm)).json.settings.boostEnabled === true, r.json);
write(BO, 'qué mal servicio dos');
await poll();
check('encendido, al cliente molesto le responde Sonnet', modelOf('qué mal servicio dos').join() === 'claude-sonnet-5-5', modelOf('qué mal servicio dos'));
write(BO, 'bueno gracias tres');
await poll();
check('el siguiente mensaje vuelve a Haiku', modelOf('bueno gracias tres').join() === 'claude-haiku-5-5', modelOf('bueno gracias tres'));
write(BO, 'es un robo cuatro');
await poll();
check('pasado el tope del día, sigue con Haiku', modelOf('es un robo cuatro').join() === 'claude-haiku-5-5', modelOf('es un robo cuatro'));
await call('PUT', '/api/athena/settings', adm, { ...settings, boostEnabled: false });

// ── Envío distinto en Bogotá ──
r = await call('PUT', '/api/athena/settings', adm, { ...settings, shippingCost: 17900, shippingCostBogota: 13900 });
check('se guarda un envío aparte para Bogotá', r.status === 200 && (await call('GET', '/api/athena/settings', adm)).json.settings.shippingCostBogota === 13900, r.json);
const SB = `${PAGE}_573001117701`, SM = `${PAGE}_573001117702`;
write(SB, 'pedido para bogotá');
write(SM, 'pedido para medellín');
await poll();
// A esta altura los chats nuevos entran en sombra: lo que Athena respondería queda guardado en la conversación.
const saidTo = async (phone) => { for (let i = 0; i < 40; i++) { const c = await byPhone(phone, 'sombra'); const said = c ? (await conv(c.id)).messages.filter((m) => m.role === 'athena').map((m) => m.body) : []; if (said.length) return said; await wait(250); } return []; };
const toBogota = await saidTo('3001117701'), toCountry = await saidTo('3001117702');
check('al cliente de Bogotá se le suma el envío de Bogotá', toBogota.some((t) => t.includes('$113.800') && t.includes('envío $13.900')), toBogota);
check('al del resto del país, el envío general', toCountry.some((t) => t.includes('$117.800') && t.includes('envío $17.900')), toCountry);
r = await call('PUT', '/api/athena/settings', adm, { ...settings, shippingCost: 0, shippingCostBogota: null });
check('vacío vuelve a un solo valor', r.status === 200 && (await call('GET', '/api/athena/settings', adm)).json.settings.shippingCostBogota === null, r.json);

// ── Apagar ──
// ── Retomas: mensajes fijos para el cliente que dejó de responder (en la prueba, un «minuto» dura un segundo) ──
// La tarea automática también las envía cada minuto: por eso se cuenta lo que le llegó al cliente, no quién lo mandó.
const FU = (first, second, enabled = true) => ({ enabled, from: '00:00', to: '23:59', steps: [{ minutes: 5, text: first }, { minutes: 8, text: second }] });
const runFollow = async () => (await call('POST', '/api/athena/followups/run', adm, {})).json.sent;
const retomas = (conv, text) => sentTo(conv).filter((s) => s.message === text).length;
r = await call('GET', '/api/athena/followups', sup);
check('las retomas vienen apagadas, a la hora y a las 4 horas, de 8 a 8', r.status === 200 && r.json.enabled === false && r.json.steps[0].minutes === 60 && r.json.steps[1].minutes === 240 && r.json.from === '08:00' && r.json.to === '20:00', r.json);
check('solo el administrador las cambia, y no se encienden sin mensaje', (await call('PUT', '/api/athena/followups', sup, FU('a', 'b'))).status === 403 && (await call('PUT', '/api/athena/followups', adm, FU('', 'b'))).json.error?.code === 'falta_mensaje');
await call('PUT', '/api/athena/live', adm, { enabled: true, from: '', to: '' });
await wait(1100);
const FOLD = `${PAGE}_573001119950`;
write(FOLD, 'hola, escribí antes de encender las retomas', null);
await poll();
await wait(1100);
r = await call('PUT', '/api/athena/followups', adm, FU('RETOMA UNO', 'RETOMA DOS'));
check('se encienden con sus dos mensajes', r.status === 200 && r.json.enabled === true && r.json.steps[1].text === 'RETOMA DOS', r.json);
await wait(1100);
const F1 = `${PAGE}_573001119901`, F2 = `${PAGE}_573001119902`, FH = `${PAGE}_573001119977`;
write(F1, 'hola, qué precio tiene?', null);
write(F2, 'hola, info por favor', null);
write(FH, 'hola, y el precio?', null);
// FH ya compró: tiene un pedido en Hermes con ese celular.
await call('POST', '/api/hermes/orders', adm, { customerName: 'Fabio Tres', phone: '3001119977', address: 'Calle 10 # 5-20', neighborhood: 'Centro', city: 'Cali', items: [{ free: true, name: '1 buzo', qty: 1, price: 59900 }] });
await poll();
check('antes de tiempo no sale ninguna retoma', sentTo(F1).length === 1 && (await runFollow()) === 0, sentTo(F1));
write(F2, 'ya te atiendo yo', 'Laura');
await poll();
await wait(5500);
const firstRun = await runFollow();
check('pasado el tiempo, sale la primera retoma al cliente que dejó de responder', firstRun <= 1 && retomas(F1, 'RETOMA UNO') === 1, [firstRun, sentTo(F1)]);
check('no se retoma el chat donde escribió una persona, ni a quien escribió antes de encenderlas', retomas(F2, 'RETOMA UNO') === 0 && retomas(FOLD, 'RETOMA UNO') === 0);
check('ni al cliente que ya tiene un pedido en Hermes', sentTo(FH).length >= 1 && retomas(FH, 'RETOMA UNO') === 0, sentTo(FH));
check('la segunda espera su turno', (await runFollow()) === 0 && retomas(F1, 'RETOMA DOS') === 0);
await wait(3500);
await poll();
await runFollow();
check('y sale después, una sola vez', retomas(F1, 'RETOMA DOS') === 1 && (await runFollow()) === 0 && retomas(F1, 'RETOMA DOS') === 1, sentTo(F1));
await wait(3500);
check('no hay tercera retoma', (await runFollow()) === 0 && sentTo(F1).length === 3, sentTo(F1));
write(F1, 'perdón, y el envío cuánto vale?', null);
await poll();
check('si el cliente responde, Athena sigue la conversación normal', sentTo(F1).length === 4 && sentTo(F1).at(-1).message.startsWith('RESPUESTA'), sentTo(F1));
await wait(5500);
const again = await runFollow();
check('y si vuelve a quedarse callado, las retomas empiezan de cero', again <= 1 && retomas(F1, 'RETOMA UNO') === 2, [again, sent.filter((s) => String(s.message).startsWith('RETOMA')).map((s) => [s.conv, s.message])]);
r = await call('GET', '/api/athena/followups', adm);
check('el panel cuenta las retomas enviadas y cuántas tuvieron respuesta', r.json.stats.sent === 3 && r.json.stats.answered === 2, r.json.stats);
await call('PUT', '/api/athena/followups', adm, FU('RETOMA UNO', 'RETOMA DOS', false));
await wait(3500);
check('apagadas, no sale ninguna', (await runFollow()) === 0 && retomas(F1, 'RETOMA DOS') === 1);
// Athena le contesta tarde (el cliente escribió hace rato): la retoma no sale enseguida detrás de su respuesta.
await call('PUT', '/api/athena/followups', adm, FU('RETOMA UNO', 'RETOMA DOS'));
await wait(1100);
const F3 = `${PAGE}_573001119903`;
write(F3, 'hola, me ayudas con un pedido?', null);
await wait(6000);
await poll();
check('si Athena contesta tarde, la retoma no sale enseguida: el tiempo cuenta desde su respuesta', sentTo(F3).length === 1 && (await runFollow()) === 0 && retomas(F3, 'RETOMA UNO') === 0, sentTo(F3));
await call('PUT', '/api/athena/followups', adm, FU('RETOMA UNO', 'RETOMA DOS', false));

// ── Cliente que ya compró: vuelve a escribir días después y Athena sabe que no es un cliente nuevo ──
const P1 = `${PAGE}_573001118801`, P2 = `${PAGE}_573001118802`;
const daysAgo = (d, min = 0) => new Date(Date.now() - d * 86_400_000 + min * 60_000);
write(P1, 'Quiero 5 camisetas', null, daysAgo(3)); write(P1, '✨ Confirmación de tu pedido ✨ Producto: 5 Camisetas básicas. Valor: $99.900', 'Carolina', daysAgo(3, 5)); write(P1, 'Buenas, el pedido todavía nada', null);
write(P2, 'precio?', null, daysAgo(3)); write(P2, 'Valen $39.900', 'Carolina', daysAgo(3, 5)); write(P2, 'Buenas, me cuentas otra vez de las camisetas', null);
await wait(1100);
await poll();
const told = (text) => seen.filter((b) => JSON.stringify(b.messages).includes(text)).map((b) => JSON.stringify(b.messages)).join(' ');
check('al cliente que un vendedor ya le había confirmado un pedido, Athena lo recibe sabiendo que ya compró', /Este cliente YA COMPRÓ: se le confirmó un pedido hace [23] días/.test(told('el pedido todavía nada')), told('el pedido todavía nada').slice(-700));
check('y al que solo había preguntado, lo atiende como cliente nuevo', told('otra vez de las camisetas').length > 0 && !/YA COMPRÓ/.test(told('otra vez de las camisetas')), told('otra vez de las camisetas').slice(-500));

// ── Audios: apagado Athena pide que lo escriban; con «Pasar los audios de una a un asesor» el chat pasa a una persona en silencio ──
{
  const nota = [{ type: 'audio', url: 'https://content.pancake.test/nota' }];
  const now = async () => (await call('GET', '/api/athena/settings', adm)).json.settings;
  const byPhone = async (id) => (await call('GET', `/api/athena/conversations?q=${id.slice(-10)}`, sup)).json.conversations.find((c) => c.phone.endsWith(id.slice(-10)));
  const say = async (id, text, att) => { write(id, text, null, new Date(), att); await wait(1100); await poll(); };
  const A1 = `${PAGE}_573004440901`, A2 = `${PAGE}_573004440902`, A3 = `${PAGE}_573004440903`;
  check('el ajuste de los audios viene apagado', (await now()).audioToHuman === false, await now());
  await say(A1, null, nota);
  check('apagado, Athena responde el audio como siempre', sentTo(A1).length === 1 && (await byPhone(A1))?.status === 'bot', sentTo(A1));
  check('y su instrucción es pedir que lo escriban', JSON.stringify(seen.at(-1).system).includes('no puedes escuchar audios'));
  r = await call('PUT', '/api/athena/settings', adm, { ...(await now()), audioToHuman: true });
  check('se enciende', r.status === 200 && (await now()).audioToHuman === true, r.json);
  const { audioToHuman: _a, ...viejo } = await now();
  await call('PUT', '/api/athena/settings', adm, viejo);
  check('guardar los ajustes sin ese dato no lo apaga', (await now()).audioToHuman === true);
  await say(A1, 'hola de nuevo');
  check('un audio que ya se había respondido no pasa el chat', sentTo(A1).length === 2 && (await byPhone(A1)).status === 'bot', sentTo(A1));
  const asked = seen.length;
  await say(A2, null, nota);
  let a2 = await byPhone(A2);
  check('encendido, el audio pasa el chat a una persona y le explica por qué', a2?.status === 'humano' && a2.attention === true && /audio/.test(a2.handoffReason ?? ''), a2);
  check('sin escribirle nada al cliente ni gastar IA', sentTo(A2).length === 0 && seen.length === asked, [sentTo(A2), seen.length - asked]);
  for (let i = 0; i < 20 && !(unread.includes(A2) && tagged.some((t) => t.conv === A2)); i++) await wait(150);
  check('y queda sin leer y con la etiqueta de la línea en Pancake', unread.includes(A2) && tagged.some((t) => t.conv === A2 && t.action === 'add'), [unread, tagged]);
  await say(A2, 'sigues ahí?');
  check('Athena no se mete mientras lo lleva la persona', sentTo(A2).length === 0, sentTo(A2));
  write(A3, 'precio de las camisetas?', null); await say(A3, null, nota);
  check('texto y audio seguidos: también pasa a una persona', (await byPhone(A3))?.status === 'humano' && sentTo(A3).length === 0, [await byPhone(A3), sentTo(A3)]);
  write(A2, 'Hola, ya escuché tu audio', 'Carolina'); await wait(1100); await poll();
  await call('POST', `/api/athena/conversations/${a2.id}/takeover`, sup, { human: false });
  await say(A2, 'listo, gracias por la ayuda con las camisetas');
  a2 = await byPhone(A2);
  check('cuando el equipo lo devuelve, Athena sigue normal aunque haya un audio viejo', a2.status === 'bot' && sentTo(A2).length === 1, [a2, sentTo(A2)]);
  const test = (await call('POST', '/api/athena/simulate', sup, { text: '[Audio]' })).json;
  check('en el chat de prueba también', test.mode === 'persona' && test.answered === false, test);
  await call('PUT', '/api/athena/settings', adm, { ...(await now()), audioToHuman: false });
}

const sentC3 = sentTo(C3).length;
r = await call('PUT', '/api/athena/live', adm, { enabled: false, from: '', to: '' });
check('se apaga', r.status === 200 && r.json.liveEnabled === false, r.json);
write(C3, 'siguen ahí?', null);
const C5 = `${PAGE}_573001116677`;
await wait(1100);
write(C5, 'hola', null);
await poll();
check('apagada, no le escribe a nadie: ni a los chats que atendía ni a los nuevos', sentTo(C3).length === sentC3 && sentTo(C5).length === 0, [sentTo(C3).slice(sentC3), sentTo(C5)]);

// ── Caché: el historial y los pasos de una misma respuesta se marcan para no pagarlos dos veces a precio lleno ──
{
  const replies = seen.filter((b) => !JSON.stringify(b.system ?? '').includes('filtro del equipo') && Array.isArray(b.tools));
  const marks = (b) => JSON.stringify(b).split('"cache_control"').length - 1 + b.messages.filter((m) => m.cached).length;
  const first = replies.filter((b) => typeof b.messages.at(-1).content === 'string' && b.messages.at(-1).content.startsWith('<estado>') && !JSON.stringify(b.messages).includes('rechaza la caché'));
  check('en cada consulta el historial del chat va marcado para la caché, y el estado (que cambia siempre) no', first.length > 5 && first.every((b) => b.messages.at(-2)?.cached === true && !b.messages.at(-1).cached), first.filter((b) => b.messages.at(-2)?.cached !== true).map((b) => b.messages.slice(-2)).slice(0, 2));
  const steps = replies.filter((b) => Array.isArray(b.messages.at(-1).content) && b.messages.at(-1).content[0]?.type === 'tool_result');
  check('al seguir después de usar una herramienta, lo anterior va marcado para leerlo de la caché', steps.length > 2 && steps.every((b) => b.messages.at(-1).content.at(-1).cache_control?.type === 'ephemeral'), steps.slice(0, 1).map((b) => b.messages.at(-1)));
  check('ninguna consulta pasa del máximo de marcas de caché que acepta la IA', replies.every((b) => marks(b) <= 4), replies.map(marks).filter((n) => n > 4));
}

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
