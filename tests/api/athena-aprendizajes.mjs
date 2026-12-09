// Athena · aprendizajes: lee los chats que atendió el vendedor, propone lecciones y solo aplica las que aprueba
// un administrador. Usa un Pancake imitado (4199) y una IA imitada (4200).
// Uso: node athena-aprendizajes.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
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

// ── IA imitada ──
const seen = []; const studies = [];
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const b = JSON.parse(body || '{}');
    // El último turno del historial llega como un bloque marcado para la caché: aquí se lee como texto, igual que los demás.
    for (const m of b.messages ?? []) if (Array.isArray(m.content) && m.content.length === 1 && m.content[0].type === 'text') { m.cached = Boolean(m.content[0].cache_control); m.content = m.content[0].text; }
    const msg = (content, stop) => ({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 200 } });
    res.setHeader('content-type', 'application/json');
    const system = JSON.stringify(b.system ?? '');
    if (system.includes('filtro del equipo')) return res.end(JSON.stringify(msg([{ type: 'text', text: 'NO' }], 'end_turn')));
    if (system.includes('analista de ventas')) {
      studies.push(b);
      return res.end(JSON.stringify(msg([{ type: 'text', text: 'Aquí van:\n' + JSON.stringify({ lecciones: [
        { situacion: 'Cuando el cliente pregunta si la tela encoge', leccion: 'Responde que es algodón preencogido y enseguida pregunta qué talla usa.', ejemplo: 'Cliente: y esa tela encoge? mi cel es 3001234567\nVendedor: No encoge, es preencogida. ¿Qué talla usas?' },
        { situacion: 'Cuando el cliente dice que lo va a pensar', leccion: 'Ofrécele apartarle la talla sin compromiso y pregunta para qué ciudad sería.', ejemplo: 'Cliente: lo voy a pensar\nVendedor: Claro, te aparto la talla.' },
        { situacion: 'vacía', leccion: 'ok' },
      ] }) }], 'end_turn')));
    }
    seen.push(b);
    const said = b.messages.filter((x) => x.role === 'user' && typeof x.content === 'string' && !x.content.startsWith('<estado>')).at(-1)?.content ?? '';
    res.end(JSON.stringify(msg([{ type: 'text', text: `SUGERENCIA para: ${said}` }], 'end_turn')));
  });
}).listen(4200, '127.0.0.1');

const adm = await login('admin'), sup = await login('supervisora'), v1 = await login('vendedora1');
const poll = async () => { for (;;) { const j = (await call('POST', '/api/athena/shadow/poll', sup, {})).json; if (j.status !== 'ocupado') return j; await new Promise((r) => setTimeout(r, 400)); } };
await call('PUT', '/api/athena/settings', adm, { enabled: false, assistantName: 'Camila', businessAbout: 'Ropa.', tone: '', shippingPolicy: 'Todo el país.', paymentPolicy: 'Contraentrega.', extraRules: '', model: 'claude-haiku-5-5', createOrders: false });
await call('POST', '/api/athena/products', sup, { name: 'Camisetas Básicas', price: 39900, offers: '5 x $99.900', category: 'Camisetas Basicas' });
let r = await call('PUT', '/api/athena/shadow', adm, { pageId: PAGE, token: TOKEN, enabled: true, dailyLimit: 50 });
const line = (await call('GET', '/api/athena/lines', adm)).json.lines[0].id;
await call('PUT', `/api/athena/lines/${line}`, adm, { quietTag: 'venta' });
await wait(1100);

r = await call('GET', '/api/athena/lessons', sup);
check('al empezar no hay lecciones y sale la línea', r.status === 200 && r.json.lessons.length === 0 && r.json.lines.length === 1 && r.json.lines[0].id === line, r.json);
check('la vendedora no ve los aprendizajes', (await call('GET', '/api/athena/lessons', v1)).status === 403);
check('solo el administrador manda a analizar', (await call('POST', '/api/athena/lessons/study', sup, { lineId: line })).status === 403);
r = await call('POST', '/api/athena/lessons/study', adm, { lineId: line });
check('sin chats del vendedor no hay nada que analizar, y no gasta IA', r.json.ok === true && r.json.chats === 0 && studies.length === 0 && /No hay chats nuevos/.test(r.json.status), r.json);

// ── Un chat que atiende el vendedor y termina en venta ──
const C1 = `${PAGE}_573001119001`;
write(C1, 'Hola, info de las camisetas', null);
await poll();
write(C1, 'Hola, con gusto. Son 5 por $99.900', 'Carolina');
write(C1, 'y esa tela encoge? mi cel es 300 123 4567 y mi correo ana@correo.com', null);
await poll();
write(C1, 'No encoge, es preencogida. ¿Qué talla usas?', 'Carolina');
write(C1, 'M, las quiero', null);
await poll();
tagsOf[C1] = [{ id: 7, text: 'Venta' }];
write(C1, 'gracias', null);
await poll();
// Un chat donde el vendedor casi no participó: no enseña nada.
const C2 = `${PAGE}_573001119002`;
write(C2, 'Hola', null);
await poll();
write(C2, 'Hola', 'Carolina');
write(C2, 'precio?', null);
await poll();

r = await call('POST', '/api/athena/lessons/study', adm, { lineId: line });
const sent = JSON.stringify(studies.at(-1)?.messages ?? '');
check('analiza el chat que atendió el vendedor y propone las lecciones', r.json.ok === true && r.json.chats === 1 && r.json.lessons === 2 && studies.length === 1, r.json);
check('a la IA le llega el chat con el vendedor, lo que Athena habría dicho y que terminó en venta', sent.includes('Vendedor: No encoge') && sent.includes('Athena (no enviado): SUGERENCIA') && sent.includes('terminó en venta') && !sent.includes('precio?'), sent.slice(0, 900));
check('sin el teléfono ni el correo del cliente', !/300 123 4567|3001234567|ana@correo/.test(sent) && sent.includes('[número]') && sent.includes('[correo]'), sent.slice(0, 900));
r = await call('GET', '/api/athena/lessons', sup);
let ls = r.json.lessons;
check('quedan como propuestas, con su línea y sin datos personales en el ejemplo', ls.length === 2 && ls.every((l) => l.status === 'propuesta' && l.lineId === line) && !JSON.stringify(ls).includes('3001234567') && r.json.lines[0].studied === 1 && /propuso 2 lecciones/.test(r.json.lines[0].learnStatus), r.json);

// Propuestas: Athena todavía no las aplica.
const C3 = `${PAGE}_573001119003`;
write(C3, 'Hola, info', null);
await poll();
check('una lección propuesta no entra en lo que sabe Athena', !JSON.stringify(seen.at(-1).system).includes('aprendido_de_los_vendedores'), JSON.stringify(seen.at(-1).system).slice(-300));

// ── Aprobar, editar y descartar ──
const encoge = ls.find((l) => l.lesson.includes('preencogido')), pensar = ls.find((l) => l.lesson.includes('apartarle'));
check('la supervisora no aprueba', (await call('PUT', `/api/athena/lessons/${encoge.id}`, sup, { status: 'aprobada' })).status === 403);
r = await call('PUT', `/api/athena/lessons/${encoge.id}`, adm, { status: 'aprobada', lesson: 'Di que es algodón preencogido que no encoge y pregunta la talla.' });
check('el administrador aprueba una lección, con el texto corregido', r.status === 200, r.json);
await call('PUT', `/api/athena/lessons/${pensar.id}`, adm, { status: 'descartada' });
ls = (await call('GET', '/api/athena/lessons', adm)).json.lessons;
check('queda quién decidió cada una', ls.find((l) => l.id === encoge.id).status === 'aprobada' && ls.find((l) => l.id === encoge.id).decidedBy !== '' && ls.find((l) => l.id === pensar.id).status === 'descartada', ls);
write(C3, 'cuánto valen?', null);
await poll();
const sys = JSON.stringify(seen.at(-1).system);
check('la aprobada entra en lo que sabe Athena, con el texto corregido; la descartada no', sys.includes('aprendido_de_los_vendedores') && sys.includes('Cuando el cliente pregunta si la tela encoge: Di que es algodón preencogido que no encoge') && !sys.includes('apartarle'), sys.slice(-600));

// ── No repite ──
r = await call('POST', '/api/athena/lessons/study', adm, { lineId: line });
check('un chat ya estudiado no se vuelve a leer', r.json.chats === 0 && studies.length === 1, r.json);
const spend = (await call('GET', '/api/athena/health', adm)).json;
check('el análisis cuenta en el gasto de hoy', spend.spendTodayUsd > 0, spend);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
