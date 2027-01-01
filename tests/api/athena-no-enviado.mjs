// Athena · respuestas que WhatsApp no dejó salir (la suscripción de Pancake vencida, una caída): no cuentan como contestadas. Al
// devolverle el chat o en el barrido, Athena le responde al cliente, sin dar por dicho lo que nunca recibió y sin repetir lo que sí llegó.
// Usa un Pancake imitado (4199) y una IA imitada (4200).
// Uso: node athena-no-enviado.mjs <credenciales>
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
const PAGE = 'waba_caida', TOKEN = 'tok-caida-1234567890';
const stamp = (d = new Date()) => d.toISOString().replace('Z', '000');
const convs = {}; const updated = {}; const tagsOf = {}; const sent = [], tried = []; let seq = 0;
/** La suscripción de Pancake vencida: no deja salir ningún mensaje. */
let down = false, liar = false;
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
    if (down) {
      tried.push({ conv, ...body });
      // A veces Pancake dice que no, pero el mensaje sí queda en el chat.
      if (liar) (convs[conv] ??= []).unshift({ id: `eco_${++seq}`, message: body.message ?? null, attachments: [], inserted_at: stamp(), from: { id: PAGE, admin_name: 'Public API' } });
      return reply(200, { success: false, message: 'Subscription not found' });
    }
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

const find = async (phone) => ['bot', 'persona', 'cerrada'].reduce(async (p, view) => (await p) ?? ((await call('GET', `/api/athena/conversations?view=${view}`, sup)).json.conversations ?? []).find((c) => c.phone.endsWith(phone.slice(-10))), undefined);
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(150); } return false; };
const back = (id) => call('POST', `/api/athena/conversations/${id}/takeover`, sup, { human: false });
const adopt = (chat) => call('POST', '/api/athena/live/adopt', sup, { chat });
const chat = (n) => `${PAGE}_57300333000${n}`;

let r = await call('POST', '/api/athena/lines', adm, { name: 'Caída', pageId: PAGE, token: TOKEN, enabled: true, liveEnabled: true });
check('se conecta la línea en vivo', r.status < 300, r.json);
const line = (await call('GET', '/api/athena/lines', adm)).json.lines.find((l) => l.pageId === PAGE);
const sweep = () => call('POST', `/api/athena/lines/${line.id}/sweep`, sup);

// ── Pancake no deja salir nada ──
down = true;
const [A, B, C, D, E] = [1, 2, 3, 4, 5].map(chat);
write(A, 'Hola, quiero información', null, ago(300));
write(B, 'Precio de las camisetas?', null, ago(200));
write(C, 'Tienen talla L?', null, ago(190));
write(D, 'Hacen envíos a Cali?', null, ago(180));
for (const x of [A, B, C, D]) await adopt(x);
liar = true; write(E, 'Qué colores hay?', null, ago(170)); await adopt(E); liar = false;
const a = await find(A), b = await find(B), c = await find(C), d = await find(D), e = await find(E);
check('si el mensaje no sale, el chat queda para una persona con el motivo', [a, b, c, d, e].every((x) => x?.status === 'humano' && /No se pudo enviar la respuesta por WhatsApp/.test(x.handoffReason)) && sent.length === 0, [a, b, e]);

// Mientras sigue caído, el barrido insiste hasta tres veces por mensaje y para.
await call('POST', `/api/athena/conversations/${c.id}/takeover`, sup, { human: true });
await sweep(); await sweep();
const many = tried.filter((x) => x.conv === B).length;
await sweep();
check('con Pancake caído el barrido no insiste sin fin', tried.filter((x) => x.conv === B).length === many && sent.length === 0 && (await find(B)).status === 'humano', [many, tried.filter((x) => x.conv === B).length]);

// ── Pancake vuelve ──
down = false;
await sweep();
check('los que ya gastaron los tres intentos siguen esperando a una persona', sent.length === 0 && (await find(D)).status === 'humano', sent);

// Devolverle el chat a Athena: le responde aunque el cliente lleve cinco horas esperando.
seen.length = 0;
await back(a.id);
await until(() => sentTo(A).length > 0);
check('al devolverle el chat, Athena responde el mensaje que nunca salió', sentTo(A).length === 1 && sentTo(A)[0].message === 'RESPUESTA a: Hola, quiero información', sentTo(A));
check('se disculpa por la demora', /disculpa breve por la demora/.test(askedAbout('quiero información')));
check('y no cree que ya le había dicho algo', !askedAbout('quiero información').includes('RESPUESTA a:'), askedAbout('quiero información').slice(0, 900));
await back(a.id); await call('POST', '/api/athena/shadow/poll', sup, { lineId: line.id }); await wait(600);
check('devolverlo otra vez no repite la respuesta', sentTo(A).length === 1, sentTo(A));
check('devolver un chat solo le escribe a ese cliente', sent.every((x) => x.conv === A), sent);

// Pancake dijo que no, pero el mensaje sí está en el chat: no se le escribe dos veces.
await back(e.id); await wait(1200);
check('si el mensaje sí aparece en el chat, no lo repite', sentTo(E).length === 0, sentTo(E));

// ── Una caída corta: el barrido siguiente los atiende solo ──
const F = chat(6), G = chat(7);
down = true;
write(F, 'Cuánto demora el envío?', null, ago(100)); await adopt(F);
write(G, 'Quiero dos camisetas', null, ago(90)); await adopt(G);
await call('POST', `/api/athena/conversations/${(await find(G)).id}/takeover`, sup, { human: true });
down = false;
r = await sweep();
check('el barrido retoma el chat cuya respuesta no salió', r.json.taken === 1 && sentTo(F).length === 1 && sentTo(F)[0].message === 'RESPUESTA a: Cuánto demora el envío?' && (await find(F)).status === 'bot', [r.json, sentTo(F)]);
check('pero no el que ya tomó una persona del equipo', sentTo(G).length === 0 && sentTo(C).length === 0 && (await find(G)).status === 'humano', [sentTo(G), sentTo(C)]);
await sweep();
check('un segundo barrido no repite', sentTo(F).length === 1, sentTo(F));

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
