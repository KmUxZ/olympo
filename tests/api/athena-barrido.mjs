// Athena · barrido por turnos: a las horas que se pongan en la línea, retoma los chats donde el cliente quedó esperando
// respuesta (la vendedora terminó su turno sin contestarle). Respeta la etiqueta de venta, los chats que Athena dejó para
// una persona, los muy recientes y los de más de un día. Usa un Pancake imitado (4199) y una IA imitada (4200).
// Uso: node athena-barrido.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 900)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ago = (min) => new Date(Date.now() - min * 60_000);

// ── Pancake imitado ──
const PAGE = 'waba_turnos', TOKEN = 'tok-turnos-1234567890';
const stamp = (d = new Date()) => d.toISOString().replace('Z', '000');
const convs = {}; const updated = {}; const tagsOf = {}; const sent = []; let seq = 0;
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', () => {
    const reply = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
    if (url.searchParams.get('page_access_token') !== TOKEN) return reply(401, { success: false });
    const m = /^\/(v1|v2)\/pages\/([^/]+)\/(users|conversations|conversations\/([^/]+)\/(messages|unread))$/.exec(url.pathname);
    if (!m || m[2] !== PAGE) return reply(404, { success: false });
    if (m[3] === 'users') return reply(200, { success: true, users: [] });
    if (m[3] === 'conversations') {
      const since = Number(url.searchParams.get('since')) * 1000;
      return reply(200, { success: true, conversations: Object.entries(updated).filter(([, at]) => at.getTime() >= since).map(([id, at]) => ({ id, type: 'INBOX', updated_at: stamp(at), tags: tagsOf[id] ?? [] })) });
    }
    const conv = decodeURIComponent(m[4]);
    if (m[5] === 'unread') return reply(200, { success: true });
    if (req.method === 'GET') return reply(200, { success: true, messages: convs[conv] ?? [] });
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const id = `out_${++seq}`;
    sent.push({ conv, id, ...body });
    (convs[conv] ??= []).unshift({ id: `eco_${seq}`, message: body.message ?? null, attachments: [], inserted_at: stamp(), from: { id: PAGE, admin_name: 'Public API' } });
    updated[conv] = new Date();
    reply(200, { success: true, id });
  });
}).listen(4199, '127.0.0.1');
/** Alguien escribe en el chat. `staff` = nombre de la vendedora, o nada si es el cliente. */
const write = (conv, message, staff, at = new Date()) => {
  (convs[conv] ??= []).unshift({ id: `m_${++seq}`, message, inserted_at: stamp(at), from: staff ? { admin_id: 'u1', admin_name: staff } : { id: 'cliente', name: 'Cliente' } });
  updated[conv] = new Date();
};
const sentTo = (conv) => sent.filter((s) => s.conv === conv);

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
    const last = b.messages.at(-1);
    res.setHeader('content-type', 'application/json');
    if (JSON.stringify(b.system ?? '').includes('filtro del equipo')) return res.end(JSON.stringify(msg([{ type: 'text', text: 'NO' }], 'end_turn')));
    if (Array.isArray(last.content) && last.content[0]?.type === 'tool_result') return res.end(JSON.stringify(msg([{ type: 'text', text: `RESULTADO: ${last.content[0].content}` }], 'end_turn')));
    const said = b.messages.filter((x) => x.role === 'user' && typeof x.content === 'string' && !x.content.startsWith('<estado>')).at(-1)?.content ?? '';
    const out = /asesor/i.test(said) ? msg([{ type: 'tool_use', id: `toolu_${seen.length}`, name: 'pasar_a_humano', input: { motivo: 'El cliente pide una persona' } }], 'tool_use')
      : msg([{ type: 'text', text: `RESPUESTA a: ${said}` }], 'end_turn');
    res.end(JSON.stringify(out));
  });
}).listen(4200, '127.0.0.1');
/** Lo que la IA recibió para responder un mensaje del cliente: el estado y la conversación. */
const askedAbout = (text) => seen.filter((b) => JSON.stringify(b.messages).includes(text)).map((b) => JSON.stringify(b.messages)).join(' ');

const adm = await login('admin'), sup = await login('supervisora');
const inbox = async () => (await call('GET', '/api/athena/conversations?view=bot', sup)).json.conversations ?? [];
const conv = async (id) => (await call('GET', `/api/athena/conversations/${id}`, sup)).json;
await call('PUT', '/api/athena/settings', adm, { enabled: false, assistantName: 'Camila', businessAbout: 'Ropa.', tone: '', shippingPolicy: 'Todo el país.', paymentPolicy: 'Contraentrega.', extraRules: '', model: 'claude-haiku-5-5', createOrders: false });
await call('POST', '/api/athena/products', sup, { name: 'Camisetas Básicas', price: 39900, offers: '5 x $99.900' });

// Chats de la mañana que la vendedora dejó sin responder.
const A = `${PAGE}_573002220001`; // el cliente preguntó hace 5 horas y nadie le contestó
const B = `${PAGE}_573002220002`; // el cliente acaba de escribir: la vendedora aún puede responder (en la prueba la espera mínima es de 8 s)
const C = `${PAGE}_573002220003`; // la vendedora fue la última en escribir
const D = `${PAGE}_573002220004`; // el cliente escribió hace más de un día: WhatsApp ya no deja escribirle
const E = `${PAGE}_573002220005`; // tiene la etiqueta de venta
const F = `${PAGE}_573002220006`; // Athena lo dejó para una persona porque pidió un asesor
write(A, 'Hola, precio de las camisetas?', null, ago(360)); write(A, 'Valen $39.900', 'Carolina', ago(330)); write(A, 'Y también trabajan en Cali?', null, ago(300));
write(B, 'Hola', null, ago(60)); write(B, 'Hola, cuéntame', 'Carolina', ago(50));
write(C, 'Hola, info', null, ago(200)); write(C, 'Claro, ¿qué talla?', 'Carolina', ago(190));
write(D, 'Hola, tienen tallas grandes?', null, ago(25 * 60));
write(E, 'Ya me llegó, gracias', null, ago(120)); tagsOf[E] = [{ id: 7, text: 'venta' }];
write(F, 'Hola', null, ago(250)); write(F, 'quiero hablar con un asesor', null, ago(240));
const G = `${PAGE}_573002220007`; // la vendedora ya le cerró la venta y el cliente solo respondió «ok, gracias»
write(G, 'Quiero 5 camisetas', null, ago(200)); write(G, '✨ Confirmación de tu pedido ✨ Producto: 5 Camisetas básicas. Valor: $99.900. Pago contra entrega', 'Carolina', ago(180)); write(G, 'Okey gracias', null, ago(170));

const H = `${PAGE}_573002220008`; // la vendedora le pidió la guía y el cliente solo respondió «a ok gracias»
write(H, 'No me ha llegado el pedido', null, ago(200)); write(H, 'Hola, me podrías enviar la guía para ver dónde está tu paquete', 'Carolina', ago(180)); write(H, 'a ok gracias 👍', null, ago(170));
// ── La línea en vivo, con la etiqueta de venta ──
let r = await call('POST', '/api/athena/lines', adm, { name: 'Turnos', pageId: PAGE, token: TOKEN, enabled: true, liveEnabled: true, quietTag: 'venta' });
check('se conecta la línea en vivo', r.status < 300 && Boolean(r.json.id ?? r.json.line?.id), r.json);
const lines = (await call('GET', '/api/athena/lines', adm)).json.lines;
const line = lines.find((l) => l.pageId === PAGE);
// La lectura normal (la de al encender) no toma ninguno: o los respondió una vendedora o llevan más de dos horas.
await call('POST', '/api/athena/shadow/poll', sup, { lineId: line.id });
await wait(500);
check('sin barrido, Athena no toma los chats viejos ni los que llevaba una vendedora', sent.length === 0, sent);

// ── Las horas del barrido ──
r = await call('PUT', `/api/athena/lines/${line.id}`, adm, { sweepTimes: ['6:00', '10:00', '14:00', '18:00', '22:00', '14:00'] });
check('las horas del barrido se guardan ordenadas y sin repetir', r.status < 300, r.json);
let saved = (await call('GET', '/api/athena/lines', adm)).json.lines.find((l) => l.id === line.id);
check('y la línea las muestra', JSON.stringify(saved.sweepTimes) === JSON.stringify(['06:00', '10:00', '14:00', '18:00', '22:00']), saved.sweepTimes);
check('una hora mal escrita no se acepta', (await call('PUT', `/api/athena/lines/${line.id}`, adm, { sweepTimes: ['25:00'] })).status === 400);
check('la vendedora no puede barrer', (await call('POST', `/api/athena/lines/${line.id}/sweep`, await login('vendedora1'))).status === 403);

// Athena le pasa a una persona el que pide un asesor (se le pasó a mano: lo responde aunque el mensaje tenga cuatro horas).
r = await call('POST', '/api/athena/live/adopt', sup, { chat: F });
const fConv = (await conv(r.json.conversationId)).conversation ?? {};
check('un chat que se le pasa a Athena a mano se atiende aunque el cliente lleve horas esperando', r.status === 200 && fConv.status === 'humano' && Boolean(fConv.handoffReason), [r.json, fConv.status, fConv.handoffReason]);
// Y el cliente vuelve a escribir sin que nadie del equipo le conteste.
write(F, 'Hola? alguien?', null);
await wait(9000); // pasa la espera mínima; la lectura en vivo lo anota en el chat (lo lleva una persona, así que Athena no responde)
const fSent = sentTo(F).length;

// ── El barrido ──
write(B, 'Cuánto vale el envío?', null);
r = await call('POST', `/api/athena/lines/${line.id}/sweep`, sup);
check('el barrido responde', r.status === 200 && r.json.ok === true, r.json);
check('retoma el chat que llevaba horas esperando y le responde por WhatsApp', sentTo(A).length === 1 && sentTo(A)[0].message === 'RESPUESTA a: Y también trabajan en Cali?', sent);
check('y le pide a la IA que se disculpe por la demora', /disculpa breve por la demora/.test(askedAbout('trabajan en Cali')), askedAbout('trabajan en Cali').slice(0, 600));
check('lee lo que habló la vendedora para seguir el hilo', askedAbout('trabajan en Cali').includes('Valen $39.900'));
check('no toca el que lleva pocos minutos, el que respondió la vendedora, el de más de un día ni el de la etiqueta de venta', !sentTo(B).length && !sentTo(C).length && !sentTo(D).length && !sentTo(E).length, sent.map((s) => s.conv));
check('ni el chat donde la vendedora ya le había confirmado el pedido al cliente', !sentTo(G).length, sentTo(G));
check('ni el chat donde la vendedora escribió y el cliente solo respondió «ok, gracias»', !sentTo(H).length, sentTo(H));
check('ni el que Athena dejó para una persona', sentTo(F).length === fSent && (await conv(fConv.id)).conversation?.status === 'humano');
check('cuenta lo que hizo', r.json.taken === 1 && /retomó 1 chat/.test(r.json.status) && /1 esperan? a una persona/.test(r.json.status), r.json);
const a = (await inbox()).find((c) => c.phone.endsWith('3002220001'));
const aMsgs = a ? (await conv(a.id)).messages : [];
check('el chat queda con Athena y con la nota del barrido', Boolean(a) && aMsgs.some((m) => m.role === 'sistema' && /Barrido manual de las \d\d:\d\d: el cliente llevaba 5 h esperando/.test(m.body)), aMsgs.map((m) => m.body));
saved = (await call('GET', '/api/athena/lines', adm)).json.lines.find((l) => l.id === line.id);
check('la línea muestra el último barrido', /retomó 1 chat/.test(saved.sweepStatus), saved.sweepStatus);

// ── Un segundo barrido no repite ──
const before = sent.length;
r = await call('POST', `/api/athena/lines/${line.id}/sweep`, sup);
check('un segundo barrido no le vuelve a escribir a quien ya se le respondió', sent.length === before && r.json.taken === 0 && /no había chats esperando/.test(r.json.status), [r.json, sent.length - before]);
// Una persona cierra el chat que esperaba (la bandeja queda en cero): el barrido no lo reabre ni lo retoma.
r = await call('POST', `/api/athena/conversations/${fConv.id}/close`, sup);
check('la supervisora cierra el chat', r.status < 300, r.json);
const fBefore = sentTo(F).length;
r = await call('POST', `/api/athena/lines/${line.id}/sweep`, sup);
const fClosed = (await conv(fConv.id)).conversation ?? {};
check('el barrido no reabre un chat cerrado si el cliente no volvió a escribir', fClosed.status === 'cerrada' && fClosed.attention === false && sentTo(F).length === fBefore, [fClosed.status, fClosed.attention, sentTo(F).length - fBefore]);
// El visto se guarda en el servidor: lo ven todos los computadores que entran a la bandeja.
r = await call('POST', `/api/athena/conversations/${fConv.id}/seen`, sup);
const seenList = (await call('GET', '/api/athena/conversations?view=cerrada', adm)).json.conversations ?? [];
check('abrir un chat lo deja visto para todos', r.status < 300 && Boolean(seenList.find((c) => c.id === fConv.id)?.seenAt), [r.status, seenList.find((c) => c.id === fConv.id)?.seenAt]);
check('la vendedora no puede marcar vistos en la bandeja de Athena', (await call('POST', `/api/athena/conversations/${fConv.id}/seen`, await login('vendedora1'))).status === 403);

// ── Si el cliente responde, Athena sigue la conversación ──
write(A, 'Listo, quiero 5', null);
await call('POST', '/api/athena/shadow/poll', sup, { lineId: line.id });
await wait(300);
check('cuando el cliente vuelve a escribir, Athena le sigue respondiendo de inmediato', sentTo(A).length === 2 && sentTo(A)[1].message === 'RESPUESTA a: Listo, quiero 5', sentTo(A));
check('y esa vez no se disculpa: no hubo demora', !/disculpa breve/.test(JSON.stringify(seen.at(-1)?.messages ?? '')));

// ── Con Athena en vivo apagada no hay barrido ──
await call('PUT', `/api/athena/lines/${line.id}`, adm, { liveEnabled: false });
r = await call('POST', `/api/athena/lines/${line.id}/sweep`, sup);
check('con Athena en vivo apagada no se puede barrer', r.status === 400, r.json);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
