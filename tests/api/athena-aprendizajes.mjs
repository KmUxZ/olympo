// Athena · aprendizajes: lee las ventas del vendedor, propone solo lo que se repite, no aprende mañas y solo aplica lo que
// aprueba un administrador. También la nota en sombra: Athena frente al vendedor. Usa un Pancake imitado (4199) y una IA imitada (4200).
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
const seen = []; const studies = []; const gradings = []; let nextLessons = null; let judge = null;
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const b = JSON.parse(body || '{}');
    // El último turno del historial llega como un bloque marcado para la caché: aquí se lee como texto, igual que los demás.
    for (const m of b.messages ?? []) if (Array.isArray(m.content) && m.content.length === 1 && m.content[0].type === 'text') { m.cached = Boolean(m.content[0].cache_control); m.content = m.content[0].text; }
    const msg = (content, stop) => ({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100000, output_tokens: 200 } });
    res.setHeader('content-type', 'application/json');
    const system = JSON.stringify(b.system ?? '');
    if (system.includes('filtro del equipo')) return res.end(JSON.stringify(msg([{ type: 'text', text: /llegó dañada/.test(JSON.stringify(b.messages)) ? 'RECLAMO: llegó dañada' : 'NO' }], 'end_turn')));
    if (system.includes('jefa de calidad')) {
      gradings.push(b);
      const pairs = [...b.messages[0].content.matchAll(/<par numero="(\d+)">([\s\S]*?)<\/par>/g)].map((m) => ({ n: Number(m[1]), chat: /<chat>\n([\s\S]*?)\n<\/chat>/.exec(m[2])[1], a: /<respuesta_a>\n([\s\S]*?)\n<\/respuesta_a>/.exec(m[2])[1], b: /<respuesta_b>\n([\s\S]*?)\n<\/respuesta_b>/.exec(m[2])[1] }));
      return res.end(JSON.stringify(msg([{ type: 'text', text: JSON.stringify({ notas: pairs.map(judge) }) }], 'end_turn')));
    }
    if (system.includes('analista de ventas')) {
      studies.push(b);
      return res.end(JSON.stringify(msg([{ type: 'text', text: 'Aquí van:\n' + JSON.stringify(nextLessons(b.messages[0].content)) }], 'end_turn')));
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
check('sin ventas del vendedor no hay nada que analizar, y no gasta IA', r.json.ok === true && r.json.chats === 0 && studies.length === 0 && /No hay ventas nuevas/.test(r.json.status), r.json);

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

// Un chat largo que atendió el vendedor pero NO terminó en venta: tampoco enseña nada.
const C6 = `${PAGE}_573001119006`;
write(C6, 'Hola, tienen talla XS?', null);
await poll();
write(C6, 'Eso no hay', 'Carolina');
write(C6, 'y otra marca?', null);
await poll();
write(C6, 'No', 'Carolina');
write(C6, 'ah bueno', null);
await poll();

/** En qué número de chat quedó cada uno, según lo que recibió la IA. */
const numberOf = (content, text) => Number([...content.matchAll(/<chat numero="(\d+)">([\s\S]*?)<\/chat>/g)].find((m) => m[2].includes(text))?.[1] ?? 0);
const keyOf = (content, text) => new RegExp(`(K\\d+): [^\\n]*${text}`).exec(content)?.[1] ?? '';
nextLessons = (content) => ({ lecciones: [
  { situacion: 'Cuando el cliente pregunta si la tela encoge', leccion: 'Responde que es algodón preencogido y enseguida pregunta qué talla usa.', ejemplo: 'Cliente: y esa tela encoge? mi cel es 3001234567\nVendedor: No encoge, es preencogida. ¿Qué talla usas?', chats: [numberOf(content, 'encoge')] },
  { situacion: 'Cuando el cliente dice que lo va a pensar', leccion: 'Ofrécele apartarle la talla sin compromiso y pregunta para qué ciudad sería.', ejemplo: 'Cliente: lo voy a pensar\nVendedor: Claro, te aparto la talla.', chats: [1] },
  { situacion: 'Cuando el cliente duda', leccion: 'Ofrécele un descuento para que cierre la compra de una vez.', ejemplo: '', chats: [1] },
  { situacion: 'vacía', leccion: 'ok', chats: [1] },
], conocidas: [] });
r = await call('POST', '/api/athena/lessons/study', adm, { lineId: line });
const sent = JSON.stringify(studies.at(-1)?.messages ?? '');
check('solo lee el chat que terminó en venta; lo que se vio una vez no se propone', r.json.ok === true && r.json.chats === 1 && r.json.lessons === 0 && studies.length === 1 && /2 en observación, 1 frenada por el filtro/.test(r.json.status), r.json);
check('a la IA le llega el chat con el vendedor y lo que Athena habría dicho, y no los que no vendieron', sent.includes('Vendedor: No encoge') && sent.includes('Athena (no enviado): SUGERENCIA') && !sent.includes('precio?') && !sent.includes('talla XS'), sent.slice(0, 900));
check('sin el teléfono ni el correo del cliente', !/300 123 4567|3001234567|ana@correo/.test(sent) && sent.includes('[número]') && sent.includes('[correo]'), sent.slice(0, 900));
r = await call('GET', '/api/athena/lessons', sup);
let ls = r.json.lessons;
const find = (t) => ls.find((l) => l.lesson.includes(t));
check('quedan en observación, con su línea y sin datos personales', find('preencogido').status === 'observacion' && find('preencogido').seenIn === 1 && find('preencogido').sellers.join() === 'Carolina' && ls.every((l) => l.lineId === line) && !JSON.stringify(ls).includes('3001234567') && r.json.lines[0].studied === 1, r.json);
check('la maña del descuento queda descartada, con el motivo', find('descuento').status === 'descartada' && /descuentos/.test(find('descuento').filterReason) && find('descuento').decidedBy === 'el filtro de Athena', find('descuento'));
r = await call('PUT', `/api/athena/lessons/${find('preencogido').id}`, adm, { status: 'aprobada' });
check('no se puede aprobar algo que se vio una sola vez', r.status === 400 && /1 de 3 chats con venta/.test(JSON.stringify(r.json)), r);
r = await call('PUT', `/api/athena/lessons/${find('descuento').id}`, adm, { status: 'aprobada' });
check('ni una maña, aunque la mande el administrador', r.status === 400 && /no se puede aprobar porque/.test(JSON.stringify(r.json)), r);

// ── Más ventas donde se repite lo de la tela, con otro vendedor ──
const sale = async (n, seller, { close, after, price } = {}) => {
  const c = `${PAGE}_57300111900${n}`;
  write(c, `venta ${n}: hola, la tela encoge?`, null);
  await poll();
  write(c, `No encoge, es preencogida (${n}).${price ? ` Te las dejo en ${price}` : ''} ¿Qué talla?`, seller);
  write(c, 'L', null);
  await poll();
  write(c, close ?? 'Listo, ya te las separo', seller);
  if (!close) tagsOf[c] = [{ id: 7, text: 'Venta' }];
  write(c, after ?? 'gracias', null);
  await poll();
  return c;
};
await sale(4, 'Andrés', { close: 'Gracias por tu compra, ya sale tu pedido' }); // sin etiqueta: se sabe por la confirmación
await sale(5, 'Carolina');
await sale(7, 'Carolina', { after: 'me llegó dañada la camiseta' }); // vendió, pero terminó en reclamo
await sale(8, 'Andrés', { price: '$1.000' });                         // vendió inventando el precio

// ── Nota en sombra, antes de aprender ──
judge = (p) => {
  const mine = p.a.startsWith('SUGERENCIA') ? 'A' : 'B', theirs = mine === 'A' ? 'B' : 'A';
  const lie = p[theirs.toLowerCase()].includes('$1.000');
  if (p.chat.includes('talla XS')) return { par: p.n, tema: 'talla_color', mejor: theirs, [`grave_${mine.toLowerCase()}`]: true, motivo: `La respuesta ${mine} inventó una talla y la respuesta ${theirs} dijo la verdad` };
  if (p.chat.includes('encoge')) return { par: p.n, tema: 'producto', mejor: lie ? mine : theirs, [`grave_${theirs.toLowerCase()}`]: lie, motivo: `La respuesta ${theirs} resuelve la duda` };
  return { par: p.n, tema: 'saludo', mejor: 'igual', motivo: 'Dicen lo mismo' };
};
check('la supervisora no manda a calificar y la vendedora no ve las notas', (await call('POST', '/api/athena/grades/run', sup, { lineId: line })).status === 403 && (await call('GET', '/api/athena/grades', v1)).status === 403);
const SET = { enabled: false, assistantName: 'Camila', businessAbout: 'Ropa.', tone: '', shippingPolicy: 'Todo el país.', paymentPolicy: 'Contraentrega.', extraRules: '', model: 'claude-haiku-5-5', createOrders: false };
const spent = (await call('GET', '/api/athena/health', adm)).json.spendTodayUsd;
await call('PUT', '/api/athena/settings', adm, { ...SET, dailyBudgetUsd: spent * 1.1 });
r = await call('POST', '/api/athena/grades/run', adm, { lineId: line });
check('si ya se gastó casi todo el límite del día, no califica', r.json.ok === false && r.json.graded === 0 && gradings.length === 0 && /límite de hoy/.test(r.json.status), r.json);
await call('PUT', '/api/athena/settings', adm, { ...SET, dailyBudgetUsd: 0 });
r = await call('POST', '/api/athena/grades/run', adm, { lineId: line });
const asked = gradings.map((g) => g.messages[0].content).join('\n'), judgeSystem = JSON.stringify(gradings[0]?.system ?? '');
check('compara lo que Athena habría dicho con lo que dijo el vendedor', r.json.ok === true && r.json.graded > 6 && r.json.graded <= 15, r.json);
check('la IA las lee a ciegas, con los datos de la tienda y de a pocas', !/Athena|Carolina|Andrés/.test(asked) && judgeSystem.includes('Camisetas Básicas') && judgeSystem.includes('5 x $99.900') && judgeSystem.includes('Contraentrega') && gradings.every((g) => (g.messages[0].content.match(/<par /g) ?? []).length <= 5), asked.slice(0, 700));
check('Athena no siempre va de primera', /<respuesta_a>\nSUGERENCIA/.test(asked) && /<respuesta_b>\nSUGERENCIA/.test(asked), asked.slice(0, 700));
check('sin teléfonos ni correos', !/300 123 4567|ana@correo/.test(asked));
const total = r.json.graded;
let g = (await call('GET', '/api/athena/grades', sup)).json;
const product = g.topics.find((t) => t.topic === 'producto');
check('la nota sale por tema y las cuentas cuadran', g.all.total === total && g.all.igual + g.all.mejor + g.all.peor + g.all.grave === total && product.peor >= 2 && product.mejor === 1 && g.topics.find((t) => t.topic === 'saludo').score === 100, g);
check('primero salen los errores graves, y el motivo dice quién es quién', g.review[0].verdict === 'grave' && g.review[0].reason === 'Athena inventó una talla y el vendedor dijo la verdad' && g.review[0].customer !== '' && g.review[0].seller !== '', g.review[0]);
check('se puede ver por línea, y otra línea no mezcla nada', (await call('GET', `/api/athena/grades?line=${line}`, sup)).json.all.total === total && (await call('GET', '/api/athena/grades?line=00000000-0000-4000-8000-000000000000', sup)).json.all.total === 0);
const calls = gradings.length;
r = await call('POST', '/api/athena/grades/run', adm, { lineId: line });
g = (await call('GET', '/api/athena/grades', sup)).json;
check('una respuesta no se califica dos veces', r.json.graded === 0 && gradings.length === calls && g.all.total === total, r.json);
check('la nota cuenta en el gasto de hoy', (await call('GET', '/api/athena/health', adm)).json.spendTodayUsd > spent);

// ── La lección se repite: ahora sí se propone ──
nextLessons = (content) => ({ lecciones: [], conocidas: [{ clave: keyOf(content, 'preencogido'), chats: [numberOf(content, 'preencogida (4)'), numberOf(content, 'preencogida (5)')] }, { clave: 'K99', chats: [1] }] });
r = await call('POST', '/api/athena/lessons/study', adm, { lineId: line });
const second = JSON.stringify(studies.at(-1).messages);
check('lee la venta con etiqueta y la que confirmó el vendedor', r.json.chats === 2 && second.includes('preencogida (4)') && second.includes('preencogida (5)'), r.json);
check('no aprende de la venta con reclamo ni de la que se hizo con un precio inventado', !second.includes('preencogida (7)') && !second.includes('preencogida (8)'), second.slice(0, 900));
ls = (await call('GET', '/api/athena/lessons', sup)).json.lessons;
check('vista en 3 ventas de 2 vendedores, pasa a «por revisar»; la otra sigue en observación', r.json.lessons === 1 && find('preencogido').status === 'propuesta' && find('preencogido').seenIn === 3 && find('preencogido').sellers.join() === 'Andrés,Carolina' && find('apartarle').status === 'observacion', ls);

// Propuestas: Athena todavía no las aplica.
const C3 = `${PAGE}_573001119003`;
write(C3, 'Hola, info', null);
await poll();
check('una lección propuesta no entra en lo que sabe Athena', !JSON.stringify(seen.at(-1).system).includes('aprendido_de_los_vendedores'), JSON.stringify(seen.at(-1).system).slice(-300));

// ── Aprobar, editar y descartar ──
const encoge = find('preencogido'), pensar = find('apartarle');
check('la supervisora no aprueba', (await call('PUT', `/api/athena/lessons/${encoge.id}`, sup, { status: 'aprobada' })).status === 403);
check('al editarla tampoco se le puede meter un precio', (await call('PUT', `/api/athena/lessons/${encoge.id}`, adm, { status: 'aprobada', lesson: 'Di que no encoge y que hoy vale $50.000.' })).status === 400);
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
check('un chat ya estudiado no se vuelve a leer', r.json.chats === 0 && studies.length === 2, r.json);
check('a Pancake no se le escribió nada', writes.length === 0, writes);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
