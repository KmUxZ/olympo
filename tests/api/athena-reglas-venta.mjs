// Athena · reglas fijas al registrar una venta: lugares sin cobertura, lugares solo a domicilio y pago por adelantado desde un valor.
// Usa una IA imitada (puerto 4200) que guarda los datos según el mensaje y repite lo que respondió la herramienta.
// Uso: node athena-reglas-venta.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 700)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); const t = await r.text(); let json = null; try { json = JSON.parse(t); } catch { /* texto */ } return { status: r.status, json, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;

// ── IA imitada ──
const base = { nombre: 'Laura Gómez', direccion: 'Calle 10 # 5-20', barrio: 'Centro', productos: '2 fajas talla M', total: 180000, producto_catalogo: 'Faja reductora' };
const SCRIPT = [
  [/bah[ií]a solano/i, { ...base, ciudad: 'BAHIA SOLANO/CHOCO' }],
  [/ci[eé]naga de oro/i, { ...base, ciudad: 'Ciénaga de Oro', departamento: 'Córdoba' }],
  [/ci[eé]naga/i, { ...base, ciudad: 'Ciénaga' }],
  [/oficina en quibd/i, { ...base, ciudad: 'Quibdó, Chocó', entrega: 'oficina', oficina: 'Interrapidísimo centro' }],
  [/casa en quibd/i, { ...base, ciudad: 'Quibdó', entrega: 'domicilio' }],
  [/mayor/i, { ...base, ciudad: 'Cali', productos: '4 fajas talla M', total: 320000 }],
  [/normal/i, { ...base, ciudad: 'Cali' }],
];
const seen = [];
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const b = JSON.parse(body || '{}');
    for (const m of b.messages ?? []) if (Array.isArray(m.content) && m.content.length === 1 && m.content[0].type === 'text') m.content = m.content[0].text;
    seen.push(b);
    const msg = (content, stop) => ({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 20 } });
    const tool = (name, input) => msg([{ type: 'tool_use', id: `toolu_${seen.length}`, name, input }], 'tool_use');
    const last = b.messages.at(-1);
    res.setHeader('content-type', 'application/json');
    if (Array.isArray(last.content) && last.content[0]?.type === 'tool_result') return res.end(JSON.stringify(msg([{ type: 'text', text: `RESULTADO: ${last.content[0].content}` }], 'end_turn')));
    const said = b.messages.filter((x) => x.role === 'user' && typeof x.content === 'string' && !x.content.startsWith('<estado>')).at(-1)?.content ?? '';
    const hit = SCRIPT.find(([re]) => re.test(said));
    res.end(JSON.stringify(/^s[ií]$/i.test(said.trim()) ? tool('crear_pedido', {}) : hit ? tool('guardar_datos', hit[1]) : msg([{ type: 'text', text: '¡Hola! ¿En qué te ayudo?' }], 'end_turn')));
  });
}).listen(4200, '127.0.0.1');

const adm = await login('admin'), sup = await login('supervisora');
const conv = async (id) => (await call('GET', `/api/athena/conversations/${id}`, sup)).json;
const lastBot = (d) => d.messages.filter((m) => m.role === 'athena').at(-1)?.body ?? '';
const say = async (phone, text) => (await call('POST', '/api/athena/inbound', adm, { phone, name: '', text })).json;
const orders = async () => (await call('GET', '/api/hermes/orders', sup)).json.orders.length;
const settings = { enabled: false, assistantName: 'Sofi', businessAbout: 'Fajas.', tone: '', shippingPolicy: 'Todo el país.', paymentPolicy: 'Contraentrega.', extraRules: '', model: 'claude-opus-5-5', createOrders: true };

// ── Ajustes ──
let r = await call('GET', '/api/athena/settings', adm);
check('por defecto no hay reglas', r.json.settings.noCoverage === '' && r.json.settings.homeOnly === '' && r.json.settings.prepayFrom === null, r.json.settings);
r = await call('PUT', '/api/athena/settings', adm, { ...settings, noCoverage: 'Bahía Solano, Inírida\nBarrancominas; Ciénaga', homeOnly: 'Quibdó', prepayFrom: 300000 });
const s1 = (await call('GET', '/api/athena/settings', adm)).json.settings;
check('el administrador guarda las tres reglas', r.status === 200 && s1.noCoverage.includes('Barrancominas') && s1.homeOnly === 'Quibdó' && s1.prepayFrom === 300000, [r.status, s1]);
check('la supervisora no las puede cambiar', (await call('PUT', '/api/athena/settings', sup, { ...settings, prepayFrom: null })).status === 403 && (await call('GET', '/api/athena/settings', adm)).json.settings.prepayFrom === 300000);
r = await call('PUT', '/api/athena/settings', adm, { ...settings, noCoverage: s1.noCoverage, homeOnly: s1.homeOnly });
check('guardar otra sección sin mandar las reglas no las borra', r.status === 200 && (await call('GET', '/api/athena/settings', adm)).json.settings.prepayFrom === 300000);
check('un tope de pago por adelantado sin sentido se rechaza', (await call('PUT', '/api/athena/settings', adm, { ...settings, prepayFrom: -5 })).status === 400);

await call('POST', '/api/athena/products', sup, { name: 'Faja reductora', price: 90000 });
const before = await orders();

// ── Sin cobertura ──
let s = await say('3007780001', 'soy de bahia solano');
let d = await conv(s.conversationId);
check('las reglas le llegan a la IA', seen.at(-1).system[0].text.includes('No hay cobertura en: Bahía Solano, Inírida, Barrancominas, Ciénaga') && seen.at(-1).system[0].text.includes('En Quibdó los envíos llegan solo a domicilio') && seen.at(-1).system[0].text.includes('más de $300.000'), seen.at(-1).system[0].text.slice(-1500));
check('apenas sabe la ciudad, la herramienta le dice que no hay cobertura', lastBot(d).includes('No hay cobertura en Bahía Solano') && !lastBot(d).includes('registra el pedido ya'), lastBot(d));
await say('3007780001', 'sí');
d = await conv(s.conversationId);
check('aunque la IA intente registrarla, la venta no entra', lastBot(d).startsWith('RESULTADO: No se registró') && !d.conversation.orderCode && d.conversation.status === 'bot' && await orders() === before, [lastBot(d), d.conversation.orderCode]);
check('queda una nota para el equipo', d.messages.some((m) => m.role === 'sistema' && m.body.includes('no hay cobertura en Bahía Solano')));
s = await say('3007780002', 'es en cienaga');
check('«Ciénaga» también se frena', lastBot(await conv(s.conversationId)).includes('No hay cobertura en Ciénaga'));
s = await say('3007780003', 'es en cienaga de oro');
check('pero «Ciénaga de Oro» no es Ciénaga', lastBot(await conv(s.conversationId)).includes('Los datos están completos'), lastBot(await conv(s.conversationId)));

// ── Solo a domicilio ──
s = await say('3007780004', 'quiero recoger en oficina en quibdó');
check('en Quibdó no se registra para recoger en oficina', lastBot(await conv(s.conversationId)).includes('solo a domicilio'), lastBot(await conv(s.conversationId)));
await say('3007780004', 'sí');
check('ni aunque lo intente', lastBot(await conv(s.conversationId)).includes('No se registró') && await orders() === before);
s = await say('3007780005', 'a mi casa en quibdó');
check('a domicilio en Quibdó sí se puede', lastBot(await conv(s.conversationId)).includes('Los datos están completos'), lastBot(await conv(s.conversationId)));

// ── Mensajes propios de la empresa para esos casos ──
r = await call('PUT', '/api/athena/settings', adm, { ...settings, noCoverage: s1.noCoverage, homeOnly: s1.homeOnly, prepayFrom: 300000, noCoverageMessage: 'Lo sentimos, no llegamos a {ciudad}.', homeOnlyMessage: 'Para {ciudad} solo enviamos a la casa con pago al recibir.' });
const s2 = (await call('GET', '/api/athena/settings', adm)).json.settings;
check('se guardan los mensajes de sin cobertura y de solo domicilio', r.status === 200 && s2.noCoverageMessage === 'Lo sentimos, no llegamos a {ciudad}.' && s2.homeOnlyMessage.startsWith('Para {ciudad}'), [r.status, s2.noCoverageMessage, s2.homeOnlyMessage]);
s = await say('3007780011', 'soy de bahia solano');
check('sin cobertura, Athena manda el mensaje de la empresa con el lugar puesto', lastBot(await conv(s.conversationId)).includes('exactamente este mensaje') && lastBot(await conv(s.conversationId)).includes('«Lo sentimos, no llegamos a Bahía Solano.»'), lastBot(await conv(s.conversationId)));
check('y la IA lo sabe desde el principio', seen.at(-1).system[0].text.includes('Lo sentimos, no llegamos a {ciudad}.'), seen.at(-1).system[0].text.slice(-900));
s = await say('3007780012', 'quiero recoger en oficina en quibdó');
check('para oficina donde solo es domicilio, manda el mensaje de la empresa', lastBot(await conv(s.conversationId)).includes('«Para Quibdó solo enviamos a la casa con pago al recibir.»'), lastBot(await conv(s.conversationId)));

// ── Pago por adelantado ──
s = await say('3007780006', 'quiero al por mayor');
await say('3007780006', 'sí');
d = await conv(s.conversationId);
check('un pedido de más de $300.000 no se registra contraentrega: pasa a una persona', d.conversation.status === 'humano' && /Pago por adelantado/.test(d.conversation.handoffReason) && d.conversation.handoffReason.includes('$320.000') && !d.conversation.orderCode && await orders() === before, d.conversation);
check('y a la IA le dice qué contestar', lastBot(d).includes('se pagan por adelantado'), lastBot(d));

// ── Un pedido normal sigue igual ──
s = await say('3007780007', 'pedido normal');
await say('3007780007', 'sí');
d = await conv(s.conversationId);
check('un pedido normal se registra como siempre', Boolean(d.conversation.orderCode) && await orders() === before + 1, [lastBot(d), d.conversation.orderCode]);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
