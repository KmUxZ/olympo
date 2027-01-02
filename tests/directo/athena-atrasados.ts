// @ts-nocheck
// Athena · chats que Pancake entrega tarde. Su lista suele llegar con medio minuto de atraso, y el 1 de enero de 2027 pasó de
// una hora: la lectura solo repasaba el último minuto y esos clientes se perdían sin ningún error. También cubre el chat cuyos
// mensajes Pancake no entrega y la lista que repite la misma página. Pancake imitado (4199) e IA imitada (4200).
import { createServer } from 'node:http';
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 900)}`); if (!c) f++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ago = (min) => new Date(Date.now() - min * 60_000);

// ── Pancake imitado ──
const PAGE = 'waba_atrasos', TOKEN = 'tok-atrasos-1234567890';
const stamp = (d = new Date()) => d.toISOString().replace('Z', '000');
/** Chats que Pancake todavía no muestra en su lista, los que no dejan leer sus mensajes, y cuántas veces se abrió cada uno. */
const hidden = new Set(), broken = new Set(), opened = {}; let listDown = 0, repeatPages = false;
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
      const since = Number(url.searchParams.get('since')) * 1000, until = Number(url.searchParams.get('until')) * 1000;
      // `listDown`: solo falla el repaso largo (pide más de media hora hacia atrás).
      if (listDown > 0 && Date.now() - since > 30 * 60_000) { listDown--; return reply(500, { success: false }); }
      const all = Object.entries(updated).filter(([id, at]) => !hidden.has(id) && at.getTime() >= since && at.getTime() <= until).sort((x, y) => y[1] - x[1]);
      const after = url.searchParams.get('last_conversation_id');
      const from = after && !repeatPages ? all.findIndex(([id]) => id === after) + 1 : 0;
      return reply(200, { success: true, conversations: all.slice(from, from + 60).map(([id, at]) => ({ id, type: 'INBOX', updated_at: stamp(at), tags: tagsOf[id] ?? [] })) });
    }
    const conv = decodeURIComponent(m[4]);
    if (m[5] === 'unread') return reply(200, { success: true });
    if (req.method === 'GET') opened[conv] = (opened[conv] ?? 0) + 1;
    if (req.method === 'GET' && broken.has(conv)) return reply(500, { success: false });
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
  updated[conv] = at;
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

const { db } = await import('../../apps/server/src/db/db.ts');
const shadow = await import('../../apps/server/src/athena/shadow.ts');
const { encryptSecret } = await import('../../apps/server/src/core/secrets.ts');
const company = (await db.query(`SELECT id FROM core_companies ORDER BY created_at LIMIT 1`)).rows[0].id;
await db.query(`INSERT INTO athena_products (company_id, name, price) VALUES ($1, 'Camisetas Básicas', 39900)`, [company]);
// La línea lleva seis horas conectada y en vivo, y su última lectura fue hace nada.
const line = (await db.query(
  `INSERT INTO athena_lines (company_id, name, pancake_page_id, pancake_token, shadow_enabled, live_enabled, shadow_daily_limit, shadow_since, live_since, shadow_cursor, shadow_checked_at)
   VALUES ($1, 'Atrasos', $2, $3, true, true, 500, now() - interval '6 hours', now() - interval '6 hours', now(), now()) RETURNING id`, [company, PAGE, encryptSecret(TOKEN)])).rows[0];
const poll = async (times = 1) => { let last; for (let i = 0; i < times; i++) { last = await shadow.pollCompany(company, line.id); await wait(30); } return last; };
const chat = (n) => `${PAGE}_57300333${String(n).padStart(4, '0')}`;
await poll(2);

// ── El cliente escribió hace 10 minutos y Pancake apenas lo muestra ahora ──
const A = chat(1);
hidden.add(A); write(A, 'Hola, precio de las camisetas?', null, ago(10));
await poll(2);
check('mientras Pancake no lo muestra, no hay nada que responder', sentTo(A).length === 0, sentTo(A));
hidden.delete(A);
await poll(2);
check('cuando aparece, aunque llegue con 10 minutos de atraso, Athena le responde', sentTo(A).length === 1 && /precio de las camisetas/.test(sentTo(A)[0].message), sentTo(A));
await poll(3);
check('y no le responde dos veces', sentTo(A).length === 1, sentTo(A));

// ── Lo muy viejo no se contesta solo ──
const B = chat(2);
write(B, 'Hola, info', null, ago(200));
await poll(2);
check('un mensaje de hace más de dos horas y media no se contesta solo', sentTo(B).length === 0, sentTo(B));

// ── Un chat ya leído no se vuelve a abrir en cada repaso ──
await wait(2200); await poll(2);
const before = opened[A];
await poll(4);
check('un chat ya leído no se vuelve a abrir en cada repaso', opened[A] === before, [before, opened[A]]);

// ── Pancake muestra el chat pero no entrega sus mensajes ──
const C = chat(3);
broken.add(C); write(C, 'Tienen talla L?', null, ago(3));
await poll(5);
check('si Pancake no entrega los mensajes, no se responde a ciegas', sentTo(C).length === 0 && opened[C] >= 4, [sentTo(C), opened[C]]);
broken.delete(C);
await poll(2);
check('y cuando los entrega, Athena responde aunque hubiera fallado muchas veces', sentTo(C).length === 1, sentTo(C));

// ── Ningún chat se puede abrir: la línea queda con error ──
await wait(2200); await poll(); // lo ya contestado queda leído
const many = [4, 5, 6].map(chat);
for (const c of many) { broken.add(c); write(c, 'Hola', null, ago(4)); }
let r = await poll();
const now = (await db.query(`SELECT shadow_status, shadow_error_since FROM athena_lines WHERE id = $1`, [line.id])).rows[0];
check('si no se puede abrir ningún chat, la línea lo dice en vez de darse por leída', r.status === 'error' && /no los mensajes/.test(now.shadow_status) && now.shadow_error_since, [r.status, now]);
for (const c of many) broken.delete(c);
r = await poll(2);
check('y se recupera sola', r.status === 'ok' && many.every((c) => sentTo(c).length === 1), [r.status, many.map((c) => sentTo(c).length)]);

// ── El repaso largo falla: la lectura rápida sigue ──
const D = chat(7), E = chat(8);
write(D, 'Hacen envíos a Cali?', null); write(E, 'Y a Pasto?', null, ago(15));
listDown = 1;
r = await poll();
check('si el repaso largo falla, se sigue atendiendo a quien acaba de escribir', r.status === 'ok' && sentTo(D).length === 1, [r, sentTo(D)]);
await poll(2);
check('y el atrasado entra en el repaso siguiente', sentTo(E).length === 1, sentTo(E));

// ── Más chats de los que caben en una página, y Pancake repite la página ──
repeatPages = true;
// 65 chats que ya contestó una vendedora llenan la primera página; los cinco que siguen esperando quedan en la segunda.
for (let i = 0; i < 65; i++) { write(chat(100 + i), 'Hola', null, ago(16)); write(chat(100 + i), 'Ya te ayudo', 'Carolina', ago(11 + i / 20)); }
const lots = Array.from({ length: 5 }, (_, i) => chat(200 + i));
lots.forEach((c, i) => write(c, `Hola, quiero info ${i}`, null, ago(20 + i)));
await poll(3);
check('con más de una página y Pancake repitiéndola, entran todos y una sola vez', lots.every((c) => sentTo(c).length === 1), lots.map((c) => sentTo(c).length));

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
