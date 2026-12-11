import { readFileSync } from 'node:fs';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 700)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const adm = await login('admin'), sup = await login('supervisora'), v1 = await login('vendedora1');
const order = async (name, phone) => (await call('POST', '/api/hermes/orders', sup, { customerName: name, phone, address: 'Calle 10 # 5-20 apto 201', neighborhood: 'Centro', city: 'Cali', items: [{ name: 'Faja', qty: 1, price: 90000 }] })).json;
const confirm = (id) => call('POST', `/api/hermes/orders/${id}/action`, sup, { action: 'confirmar' });
const get = async (id) => (await call('GET', `/api/hermes/orders/${id}`, sup)).json;

// Operadores: permisos y alta
check('vendedora no ve operadores', (await call('GET', '/api/hermes/operators', v1)).status === 403);
check('supervisora no crea operadores', (await call('POST', '/api/hermes/operators', sup, { name: 'Uno' })).status === 403);
let r = await call('POST', '/api/hermes/operators', adm, { name: 'Operador A', carrier: 'Interrapidísimo' });
check('admin crea operador A', r.status === 200 && r.json.id, r);
const A = r.json.id;
r = await call('POST', '/api/hermes/operators', adm, { name: 'Operador B' });
const B = r.json.id;
check('admin crea operador B', r.status === 200 && B, r);
check('nombre repetido → 400', (await call('POST', '/api/hermes/operators', adm, { name: 'operador a' })).status === 400);
r = await call('GET', '/api/hermes/operators', sup);
check('lista con dos operadores', r.json.operators?.length === 2 && r.json.unassignedToDispatch === 0, r.json);

// Pedidos
const o1 = await order('Ana Uno', '3005550001'), o2 = await order('Beto Dos', '3005550002'), o3 = await order('Caro Tres', '3005550003'), o4 = await order('Dani Cuatro', '3005550004');
const o5a = await order('Eva Cinco', '3005550005'), o5b = await order('Eva Cinco', '3005550005');
for (const o of [o1, o2, o5a, o5b, o4]) await confirm(o.id);
check('pedidos creados', [o1, o2, o3, o4, o5a, o5b].every((o) => o.id), [o1, o5b]);

// Asignación
check('vendedora no asigna', (await call('POST', '/api/hermes/orders/assign-operator', v1, { orderIds: [o1.id], operatorId: A })).status === 403);
r = await call('POST', '/api/hermes/orders/assign-operator', sup, { orderIds: [o1.id, o3.id], operatorId: A });
check('asigna dos pedidos a A', r.status === 200 && r.json.assigned === 2, r);
r = await call('POST', '/api/hermes/orders/assign-operator', sup, { orderIds: [o4.id], operatorId: B });
check('asigna uno a B', r.json.assigned === 1, r);
let d = await get(o1.id);
check('el pedido muestra su operador', d.order.operatorId === A && d.order.operatorName === 'Operador A' && d.events.some((e) => e.type === 'operador_asignado'), d.order);
r = await call('GET', `/api/hermes/orders?operator=${A}`, sup);
check('filtro por operador', r.json.orders?.length === 2 && r.json.orders.every((o) => o.operatorId === A), r.json.orders?.map((o) => o.code));
r = await call('GET', '/api/hermes/orders?operator=ninguno', sup);
check('filtro sin operador', r.json.orders?.length === 3, r.json.orders?.map((o) => o.code));
check('operador de otra empresa o inexistente → 404', (await call('POST', '/api/hermes/orders/assign-operator', sup, { orderIds: [o1.id], operatorId: '00000000-0000-4000-8000-000000000000' })).status === 404);
r = await call('GET', '/api/hermes/orders', v1);
check('la vendedora no recibe datos de operador', !JSON.stringify(r.json).includes('operator'), r.json);

// Guías en lote
const rows = [
  { phone: '300 555 0001', trackingNumber: '240000000001', operatorRef: 'A-77' },           // lista
  { phone: '3005550002', trackingNumber: '240000000002' },                                    // lista, sin operador previo
  { phone: '3005550003', trackingNumber: '240000000003' },                                    // aún sin confirmar
  { phone: '3005550004', trackingNumber: '240000000004' },                                    // asignado a B
  { phone: '3005550005', trackingNumber: '240000000005' },                                    // dos confirmados
  { phone: '3009999999', trackingNumber: '240000000006' },                                    // no existe
  { phone: '3005550001', trackingNumber: '240000000007' },                                    // repetido en el archivo
  { phone: '3005550002', trackingNumber: '' },                                                // sin guía
];
check('vendedora no sube guías', (await call('POST', '/api/hermes/guides/preview', v1, { operatorId: A, rows })).status === 403);
r = await call('POST', '/api/hermes/guides/preview', sup, { operatorId: A, rows });
const pv = r.json;
check('vista previa: 2 de 8', r.status === 200 && pv.total === 8 && pv.valid === 2, pv);
check('fila 1 lista con su pedido', pv.rows[0].ok && pv.rows[0].code === o1.code && pv.rows[0].carrier === 'Interrapidísimo', pv.rows[0]);
check('sin confirmar se explica', !pv.rows[2].ok && /confirmado/.test(pv.rows[2].detail), pv.rows[2]);
check('otro operador se rechaza', !pv.rows[3].ok && /otro operador/.test(pv.rows[3].detail), pv.rows[3]);
check('dos confirmados se rechaza', !pv.rows[4].ok && /2 pedidos/.test(pv.rows[4].detail), pv.rows[4]);
check('teléfono sin pedido', !pv.rows[5].ok && /No hay un pedido/.test(pv.rows[5].detail), pv.rows[5]);
check('repetido en el archivo', !pv.rows[6].ok && /repite/.test(pv.rows[6].detail), pv.rows[6]);
check('sin guía', !pv.rows[7].ok, pv.rows[7]);
check('la vista previa no despacha', (await get(o1.id)).order.status === 'confirmado');

r = await call('POST', '/api/hermes/guides', sup, { operatorId: A, rows });
check('despacha 2 y omite 6', r.status === 200 && r.json.dispatched?.length === 2 && r.json.skipped?.length === 6, r.json);
d = await get(o1.id);
check('pedido 1 despachado con guía, operador y referencia', d.order.status === 'despachado' && d.order.trackingNumber === '240000000001' && d.order.carrier === 'Interrapidísimo' && d.order.operatorId === A && d.order.operatorRef === 'A-77', d.order);
check('al cliente se le avisa la guía', d.messages.some((m) => m.direction === 'out' && m.body.includes('240000000001')), d.messages.map((m) => m.body));
d = await get(o2.id);
check('pedido 2 queda con el operador del archivo', d.order.status === 'despachado' && d.order.operatorId === A, d.order);
check('pedido de B intacto', (await get(o4.id)).order.status === 'confirmado');
r = await call('POST', '/api/hermes/guides/preview', sup, { operatorId: A, rows: [rows[0]] });
check('subir dos veces la misma guía no repite', r.json.valid === 0 && /ya tenía esta guía/.test(r.json.rows[0].detail), r.json);
r = await call('POST', '/api/hermes/orders/assign-operator', sup, { orderIds: [o1.id], operatorId: B });
check('no se reasigna un pedido ya despachado', r.json.assigned === 0 && r.json.skipped === 1, r.json);

// Despacho a mano con operador
r = await call('POST', `/api/hermes/orders/${o4.id}/action`, sup, { action: 'despachar', carrier: 'Interrapidísimo', trackingNumber: '240000000044' });
d = await get(o4.id);
check('despacho a mano conserva el operador asignado', r.status === 200 && d.order.status === 'despachado' && d.order.operatorId === B, d.order);
r = await call('POST', `/api/hermes/orders/${o5a.id}/action`, sup, { action: 'despachar', carrier: 'Interrapidísimo', trackingNumber: '240000000055', operatorId: B, operatorRef: 'B-9' });
d = await get(o5a.id);
check('despacho a mano eligiendo operador', r.status === 200 && d.order.operatorId === B && d.order.operatorRef === 'B-9', d.order);

// Edición y panel
r = await call('PATCH', `/api/hermes/operators/${B}`, adm, { name: 'Operador B', carrier: '', active: false });
check('admin desactiva B', r.status === 200, r);
check('no se asigna a un operador desactivado', (await call('POST', '/api/hermes/orders/assign-operator', sup, { orderIds: [o3.id], operatorId: B })).status === 400);
r = await call('GET', '/api/hermes/operators', sup);
const a = r.json.operators.find((x) => x.id === A);
check('conteos por operador', a.onTheWay === 2 && a.toDispatch === 0, r.json);
r = await call('GET', '/api/hermes/panel', sup);
check('panel por operador', r.json.byOperator?.length === 2 && r.json.byOperator.find((x) => x.name === 'Operador A')?.total === 3, r.json.byOperator);

// PDF de etiquetas de Interrapidísimo: cada página se casa con su pedido por nombre + ciudad + valor, o por código H-.
{
  const label = (guide, name, city, value, obs = '') => `Horario el día 8:00 a. m. | FECHA | Admision: 11/12/2026 | GUIA: ${guide} | 900123456 / 000 - TIENDA PRUEBA | BOGOTA\\CUNDINAMARCA\\COL | COD POSTAL: 110111 | ${name} | Calle 10 # 5-20 | apto 201 | ${city}\\VALLE DEL CAUCA\\COL | COD. POSTAL: 760001 | BOLSA: # | OBS: ${obs} | Valor a cobrar: | PAGO EN CASA | $ ${value.toLocaleString('de-DE')}`;
  const p1 = await order('Fabio Seis Pdf', '3005550061'), p2 = await order('Gloria Siete Pdf', '3005550071'), p3 = await order('Hugo Ocho Pdf', '3005550081');
  const t1 = await order('Ivan Repetido Pdf', '3005550091'), t2 = await order('Ivan Repetido Pdf', '3005550092');
  for (const o of [p1, p2, p3, t1, t2]) await confirm(o.id);
  const total = async (o) => (await get(o.id)).order.total;
  const pages = [
    label('240000000061', 'FABIO SEIS PDF', 'CALI', await total(p1)),
    label('240000000071', 'Gloria Siete', 'CALI', await total(p2)),
    label('240000000081', 'Otro Nombre Cualquiera', 'CALI', 1000, `Pedido ${p3.code}`),
    label('240000000091', 'IVAN REPETIDO PDF', 'CALI', await total(t1)),
    label('240000000099', 'Nadie Existe Aqui', 'CALI', 50000),
    'una página sin guía',
  ];
  check('vendedora no lee el PDF de guías', (await call('POST', '/api/hermes/guides/pdf/match', v1, { pages })).status === 403);
  r = await call('POST', '/api/hermes/guides/pdf/match', sup, { pages });
  const m = r.json;
  const codeOf = (g) => m.rows?.find((x) => x.trackingNumber === g)?.code;
  check('el PDF se lee: 5 etiquetas de 6 páginas', r.status === 200 && m.labels === 5 && m.pages === 6, m);
  check('casa por nombre + ciudad + valor, aunque falte un apellido, y por el código H- de las observaciones', codeOf('240000000061') === p1.code && codeOf('240000000071') === p2.code && codeOf('240000000081') === p3.code, m.rows);
  check('dos pedidos con el mismo nombre, ciudad y valor no se adivinan', !codeOf('240000000091') && m.misses.some((x) => x.guide === '240000000091' && x.candidates.length === 2), m.misses);
  check('un nombre que no existe queda para revisar a mano', m.misses.some((x) => x.guide === '240000000099' && /Ningún pedido/.test(x.detail)), m.misses);
  check('cada fila trae el teléfono del pedido para la revisión normal', m.rows.every((x) => /^57?3\d{9}$/.test(x.phone.replace(/\D/g, '')) || x.phone.replace(/\D/g, '').length >= 10), m.rows);
  const pv = (await call('POST', '/api/hermes/guides/preview', sup, { operatorId: A, rows: m.rows })).json;
  check('la revisión normal acepta las guías del PDF', pv.valid === 3, pv);
  r = await call('POST', '/api/hermes/guides', sup, { operatorId: A, rows: m.rows });
  check('se despachan con su guía de Interrapidísimo', r.json.dispatched?.length === 3 && (await get(p1.id)).order.trackingNumber === '240000000061' && (await get(p3.id)).order.status === 'despachado', r.json);
  r = await call('POST', '/api/hermes/guides/pdf/match', sup, { pages: [pages[0]] });
  // Pedidos que Hoko despachó con su referencia «HK…»: el PDF les pone la guía real de Inter y se le avisa al cliente.
  const hk = await order('Julia Hoko Pdf', '3005550101');
  await confirm(hk.id);
  r = await call('POST', '/api/hermes/guides', sup, { operatorId: B, rows: [{ phone: '3005550101', trackingNumber: 'HK3200000101' }] });
  check('el pedido queda despachado con la referencia HK de Hoko', (await get(hk.id)).order.trackingNumber === 'HK3200000101', r.json);
  const hkPage = label('240000000101', 'JULIA HOKO PDF', 'CALI', await total(hk));
  r = await call('POST', '/api/hermes/guides/pdf/match', sup, { pages: [hkPage] });
  check('el PDF casa también con un despachado por Hoko con HK, y dice que cambia el número', r.json.rows?.[0]?.code === hk.code && r.json.rows[0].replace === true && r.json.rows[0].previous === 'HK3200000101', r.json);
  r = await call('POST', '/api/hermes/guides/pdf', sup, { operatorId: A, pages: [hkPage] });
  const hkAfter = await get(hk.id);
  check('se cambia la HK por la guía de Inter sin tocar el estado ni el operador, y queda en el historial', r.json.dispatched?.length === 1 && hkAfter.order.trackingNumber === '240000000101' && hkAfter.order.status === 'despachado' && hkAfter.order.operatorId === B && hkAfter.events.some((e) => e.type === 'guia_cambiada' && /antes HK3200000101/.test(e.detail ?? e.description ?? JSON.stringify(e))), [r.json, hkAfter.order.trackingNumber, hkAfter.events.map((e) => e.type)]);
  check('vendedora no aplica el PDF', (await call('POST', '/api/hermes/guides/pdf', v1, { operatorId: A, pages: [hkPage] })).status === 403);
  r = await call('POST', '/api/hermes/guides/pdf/match', sup, { pages: [pages[0]] });
  check('subir el mismo PDF otra vez no repite: dice que la guía ya está puesta', r.json.rows.length === 0 && /ya está puesta/.test(r.json.misses[0]?.detail ?? ''), r.json);
}
console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
