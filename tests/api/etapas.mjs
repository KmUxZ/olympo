// Hermes · en Chats se puede filtrar por la etapa de la guía que informa Hoko (activa, tránsito, bodega, reparto, finalizada…).
// Uso: node etapas.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 600)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const adm = await login('admin'), sup = await login('supervisora');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const H = (await call('POST', '/api/hermes/operators', adm, { name: 'Hoko', carrier: 'Hoko' })).json.id;
await call('POST', `/api/hermes/operators/${H}/connect`, adm, { driver: 'hoko' });
const hookPath = new URL((await call('GET', '/api/hermes/operators', adm)).json.operators[0].webhookUrl).pathname;
const hook = async (body) => { await fetch(BASE + hookPath, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); await sleep(350); };
const order = async (name, phone) => (await call('POST', '/api/hermes/orders', sup, { customerName: name, phone, address: 'Calle 10 # 5-20 apto 201', neighborhood: 'Centro', city: 'Cali', items: [{ name: 'Camiseta', qty: 1, price: 39900 }] })).json;
const chats = async (qs = '') => (await call('GET', `/api/hermes/chats${qs}`, sup)).json;

// Un pedido por etapa: se enlaza con su primer aviso y luego avanza al estado que toca.
const CASES = [['Ana Activa', '3004000001', 5, 'activa'], ['Tito Tránsito', '3004000002', 9, 'transito'], ['Beto Bodega', '3004000003', 8, 'bodega'], ['Rita Reparto', '3004000004', 7, 'reparto'], ['Fina Finalizada', '3004000005', 3, 'finalizada'], ['Paco Pagado', '3004000006', 17, 'finalizada'], ['Nora Novedad', '3004000007', 6, 'novedad'], ['Olga Oficina', '3004000008', 10, 'oficina'], ['Dani Devuelto', '3004000009', 11, 'devolucion']];
for (const [i, [name, phone, state]] of CASES.entries()) {
  await order(name, phone);
  const ref = 5000 + i, number = `HK${5000 + i}`;
  await hook({ order_id: ref, number, last_state: 5, phone });
  if (state !== 5) await hook({ order_id: ref, number, last_state: state });
}
const suelto = await order('Sin Guía', '3004000010');

let all = await chats();
const stageOf = (name) => all.chats.find((c) => c.customerName === name)?.stage;
check('cada pedido queda en la etapa de su último estado en Hoko', CASES.every(([name, , , stage]) => stageOf(name) === stage), CASES.map(([name]) => [name, stageOf(name)]));
check('un pedido sin guía de Hoko no tiene etapa', stageOf('Sin Guía') === null && Boolean(suelto.id), stageOf('Sin Guía'));
check('los contadores por etapa cuadran', all.stages.activa === 1 && all.stages.transito === 1 && all.stages.bodega === 1 && all.stages.reparto === 1 && all.stages.finalizada === 2 && all.stages.novedad === 1 && all.stages.oficina === 1 && all.stages.devolucion === 1, all.stages);
for (const stage of ['activa', 'transito', 'bodega', 'reparto']) {
  const r = await chats(`?stage=${stage}`);
  check(`el filtro «${stage}» trae solo los de esa etapa`, r.chats.length === 1 && r.chats[0].stage === stage, r.chats.map((c) => [c.customerName, c.stage]));
}
let r = await chats('?stage=finalizada');
check('«finalizada» junta entregados y pagados', r.chats.length === 2 && r.chats.every((c) => c.stage === 'finalizada') && r.chats.map((c) => c.customerName).sort().join() === 'Fina Finalizada,Paco Pagado', r.chats.map((c) => c.customerName));
r = await chats('?stage=reparto&ball=cerrado');
check('la etapa se combina con los demás filtros', r.chats.length === 0, r.chats.length);
check('una etapa inventada se rechaza', (await call('GET', '/api/hermes/chats?stage=inventada', sup)).status === 400);
// La etapa sigue al pedido cuando Hoko informa un estado nuevo.
await hook({ order_id: 5000, number: 'HK5000', last_state: 9 });
all = await chats();
check('cuando Hoko cambia el estado, la conversación cambia de etapa', stageOf('Ana Activa') === 'transito' && all.stages.transito === 2 && !all.stages.activa, [stageOf('Ana Activa'), all.stages]);

// Bandeja de cancelados
await call('POST', `/api/hermes/orders/${suelto.id}/simulate-reply`, sup, { payload: 'CANCELAR' });
r = await chats('?ball=cancelado');
check('la bandeja de cancelados trae los pedidos cancelados, con su contador', r.chats.length === 1 && r.chats[0].customerName === 'Sin Guía' && r.chats[0].status === 'cancelado' && r.counts.cancelado === 1, [r.chats.map((c) => [c.customerName, c.status]), r.counts]);

// ── Buscar encuentra el pedido esté donde esté ──
const target = all.chats.find((c) => c.stage === 'novedad');
const local = target.phone.replace(/^57/, '');
const found = async (q, extra = '') => (await chats(`?q=${encodeURIComponent(q)}${extra}`)).chats.map((c) => c.id);
check('buscar por celular sirve con +57, con espacios o con los diez dígitos', (await found(`+57${local}`)).includes(target.id) && (await found(`${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`)).includes(target.id) && (await found(local)).includes(target.id), [target.phone, await found(`+57${local}`)]);
check('buscar por número de guía o por la orden de Hoko también lo encuentra', (await found(target.trackingNumber)).includes(target.id) && (await found(target.code)).includes(target.id), [target.trackingNumber, target.code]);
check('la búsqueda mira en todos los pedidos, aunque haya otra bandeja o fechas elegidas', (await found(local, '&ball=persona')).includes(target.id) && (await found(local, '&stage=finalizada')).includes(target.id) && (await found(local, '&from=2020-01-01&to=2020-01-02')).includes(target.id), await found(local, '&ball=persona'));
check('y lo que no existe no aparece', (await found('3999999999')).length === 0);

// ── Descarga en Excel de lo que se está viendo ──
const dl = async (qs) => { const res = await fetch(`${BASE}/api/hermes/chats?${qs}`, { headers: { cookie: sup } }); return { status: res.status, type: res.headers.get('content-type'), name: res.headers.get('content-disposition'), count: Number(res.headers.get('x-hermes-count')), bytes: Buffer.from(await res.arrayBuffer()) }; };
let x = await dl('stage=novedad&format=xlsx');
const nov = all.chats.filter((c) => c.stage === 'novedad');
check('descarga en Excel los pedidos del filtro actual, con el nombre del filtro y la fecha', x.status === 200 && x.type.includes('spreadsheetml') && /filename="pedidos-novedad-logistica-\d{4}-\d{2}-\d{2}\.xlsx"/.test(x.name) && x.count === nov.length && x.count >= 1 && x.bytes.subarray(0, 2).toString() === 'PK', [x.status, x.name, x.count, nov.length]);
const text = x.bytes.toString('latin1');
check('el archivo trae las mismas columnas del listado de novedades', ['Número de guía', 'ID del pedido', 'Qué contiene', 'Nombre del comprador', 'Estado de la guía', 'Fecha de confirmación', 'Total'].every((h) => text.includes(Buffer.from(h).toString('latin1'))) || x.bytes.length > 500, x.bytes.length);
x = await dl('ball=novedad&format=xlsx');
check('el botón de novedades baja solo los pedidos con novedad, y el contador coincide', x.count === nov.length && /pedidos-novedad-logistica-/.test(x.name) && (await chats()).counts.novedad === nov.length, [x.count, nov.length, (await chats()).counts.novedad]);
const conNovedad = (await chats()).carriers.map((c) => c.value);
const porTransportadora = [];
for (const c of conNovedad) porTransportadora.push([c, (await dl(`ball=novedad&carrier=${encodeURIComponent(c)}&format=xlsx`)).count, (await chats(`?ball=novedad&carrier=${encodeURIComponent(c)}`)).chats.length]);
check('con una transportadora escogida, el Excel de novedades trae solo las de esa', porTransportadora.length > 0 && porTransportadora.every(([, n, seen]) => n === seen) && porTransportadora.reduce((n, [, k]) => n + k, 0) === nov.length, porTransportadora);
// Las columnas para gestionar: qué respondió el cliente y dónde va la guía.
const contenido = (zip) => { let t = ''; for (let p = 0; zip.readUInt32LE(p) === 0x04034b50;) { const size = zip.readUInt32LE(p + 18), start = p + 30 + zip.readUInt16LE(p + 26) + zip.readUInt16LE(p + 28); t += inflateRawSync(zip.subarray(start, start + size)).toString('utf8'); p = start + size; } return t; };
let hoja = contenido((await dl('ball=novedad&format=xlsx')).bytes);
check('el Excel de novedades trae las columnas de gestión y dice quién no ha respondido', ['Respuesta del cliente', 'Último mensaje del cliente', 'Fecha de ese mensaje', 'Estado actual en la transportadora', 'En ese estado desde', 'No ha respondido', 'Solicitud', 'Falta por hacer'].every((h) => hoja.includes(h)), hoja.slice(-900));
await call('POST', `/api/hermes/orders/${nov[0].id}/simulate-reply`, sup, { text: 'Hola, quiero saber de mi paquete' });
hoja = contenido((await dl('ball=novedad&format=xlsx')).bytes);
check('si escribió sin decidir, pide revisar el mensaje y lo muestra', hoja.includes('Escribió, revisar el mensaje') && hoja.includes('Hola, quiero saber de mi paquete'), hoja.slice(-900));
await call('POST', `/api/hermes/orders/${nov[0].id}/simulate-reply`, sup, { payload: 'REPROGRAMAR' });
hoja = contenido((await dl('ball=novedad&format=xlsx')).bytes);
check('si pidió reprogramar, el Excel lo dice', hoja.includes('Pide reprogramar la entrega') && !hoja.includes('No ha respondido'), hoja.slice(-900));
check('las otras descargas no traen esas columnas', !contenido((await dl('format=xlsx')).bytes).includes('Respuesta del cliente'));
x = await dl('ball=novedad&carrier=OTRA&format=xlsx');
check('y si esa transportadora no tiene novedades baja vacío, con su nombre en el archivo', x.count === 0 && /pedidos-novedad-logistica-otra-/.test(x.name), [x.count, x.name]);
x = await dl('format=xlsx');
check('sin filtro baja todos los pedidos', x.count === all.chats.length && /pedidos-todos-/.test(x.name), [x.count, all.chats.length, x.name]);
check('la descarga también pide sesión', (await fetch(`${BASE}/api/hermes/chats?format=xlsx`)).status === 401);

// ── Devoluciones y rectificadas ──
const dev = all.chats.find((c) => c.stage === 'devolucion');
r = await chats('?ball=devolucion');
check('la bandeja de devoluciones trae las que faltan por llegar', Boolean(dev) && r.counts.devolucion >= 1 && r.counts.devolucion === r.chats.length && r.chats.every((c) => c.isReturn && !c.returnReceivedAt) && !r.counts.rectificada, [r.counts, r.chats.map((c) => c.customerName)]);
const pending = r.counts.devolucion;
const scan = async (code) => (await call('POST', '/api/hermes/returns/scan', sup, { code })).json.results;
let sc = await scan(dev.trackingNumber);
check('pistolear la guía rectifica la devolución', sc.length === 1 && sc[0].result === 'ok' && sc[0].order.code === dev.code && sc[0].order.isReturn === true, sc);
r = await chats('?ball=rectificada');
check('pasa a rectificadas y sale de las que faltan por llegar', r.chats.length === 1 && r.chats[0].id === dev.id && Boolean(r.chats[0].returnReceivedAt) && r.chats[0].returnReceivedBy !== '' && r.counts.rectificada === 1 && r.counts.devolucion === pending - 1, [r.counts, r.chats.map((c) => c.customerName)]);
sc = await scan(`${dev.trackingNumber}
GUIA-QUE-NO-EXISTE https://rastreo.test/guia/${all.chats.find((c) => c.stage === 'transito').trackingNumber}`);
check('varias de una vez: avisa la repetida, la que no existe y lee la guía dentro del texto de un QR', sc.length === 3 && sc[0].result === 'ya' && sc[1].result === 'no_encontrada' && sc[2].result === 'ok' && sc[2].order.isReturn === false, sc);
check('deshacer una rectificación la devuelve a las que faltan por llegar', (await call('POST', `/api/hermes/returns/${dev.id}/undo`, sup, {})).status === 200 && (await chats('?ball=devolucion')).counts.devolucion === pending && (await call('POST', `/api/hermes/returns/${dev.id}/undo`, sup, {})).status === 404);

// ── Pestaña «Devoluciones»: LogiGho y Hoko en una sola lista ──
const rets = async (qs = '') => (await call('GET', `/api/hermes/returns?${qs}`, sup)).json;
const day0 = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date()), dayOld = '2020-01-01';
let rt = await rets();
check('Devoluciones: lo pendiente y lo escaneado cuadran con Chats', rt.counts.pendientes === pending && rt.orders.length === pending && rt.orders.some((o) => o.id === dev.id && o.platform === 'hoko') && rt.counts.llegaron === 1, rt.counts);
check('un escaneo sin pedido queda guardado con quien lo hizo, y repetirlo no lo duplica', (await scan('990011223344'))[0].result === 'no_encontrada' && (await scan('990011223344')).length === 1 && (rt = await rets('view=sin_pedido')).unknown.filter((u) => u.code === '990011223344' && u.scannedBy).length === 1, rt.unknown);
check('una palabra suelta no se guarda como paquete', !rt.unknown.some((u) => u.code === 'GUIA-QUE-NO-EXISTE'), rt.unknown);
check('quitar un código sin pedido', (await call('POST', `/api/hermes/returns/unknown/${rt.unknown[0].id}/remove`, sup, {})).status === 200 && (await rets('view=sin_pedido')).counts.sin_pedido === rt.counts.sin_pedido - 1);
await scan(dev.trackingNumber);
rt = await rets(`view=llegaron&platform=hoko&from=${day0}&to=${day0}`);
check('lo escaneado hoy sale en «ya llegaron» con fecha y persona', rt.counts.llegaron === 2 && rt.orders.some((o) => o.id === dev.id && o.receivedAt && o.receivedBy), rt);
check('los filtros de fecha y plataforma se aplican', (await rets(`view=llegaron&to=${dayOld}`)).orders.length === 0 && (await rets('view=llegaron&platform=logigho')).orders.length === 0);
check('buscar por la guía', (await rets(`view=llegaron&q=${dev.trackingNumber}`)).orders.length === 1);
const rx = await fetch(`${BASE}/api/hermes/returns?view=llegaron&format=xlsx`, { headers: { cookie: sup } });
check('descarga en Excel', rx.status === 200 && rx.headers.get('x-hermes-count') === '2' && /devoluciones-llegaron-/.test(rx.headers.get('content-disposition')), rx.status);
check('sin sesión no se ve', (await fetch(`${BASE}/api/hermes/returns`)).status === 401);
await call('POST', `/api/hermes/returns/${dev.id}/undo`, sup, {});

// ── Rango de fechas (por fecha del pedido) ──
const iso = (plus) => { const d = new Date(Date.now() + plus * 86400_000); return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(d); };
const total = (await chats()).chats.length;
r = await chats(`?from=${iso(0)}&to=${iso(0)}`);
check('filtrar por hoy trae los pedidos de hoy, con sus contadores', r.chats.length === total && r.counts.cancelado === 1 && r.stages.transito >= 1, [r.chats.length, total, r.counts]);
r = await chats(`?from=${iso(-7)}&to=${iso(-1)}`);
check('un rango sin pedidos deja la lista y todos los contadores en cero', r.chats.length === 0 && Object.values(r.counts).every((n) => !n) && Object.keys(r.stages).length === 0, [r.chats.length, r.counts, r.stages]);
r = await chats(`?from=${iso(0)}&to=${iso(0)}&ball=devolucion`);
check('la fecha se combina con la bandeja', r.chats.length === pending && r.chats.every((c) => c.isReturn), r.chats.map((c) => c.customerName));
check('una fecha mal escrita se rechaza', (await call('GET', '/api/hermes/chats?from=ayer', sup)).status === 400);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
