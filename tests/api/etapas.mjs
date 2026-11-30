// Hermes · en Chats se puede filtrar por la etapa de la guía que informa Hoko (activa, tránsito, bodega, reparto, finalizada…).
// Uso: node etapas.mjs <credenciales>
import { readFileSync } from 'node:fs';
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

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
