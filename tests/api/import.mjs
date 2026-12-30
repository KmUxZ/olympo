import { readFileSync } from 'node:fs';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 600)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const sup = await login('supervisora'), v1 = await login('vendedora1');
const good = (name, phone, extra = {}) => ({ customerName: name, phone, address: 'Calle 10 # 5-20 apto 201', neighborhood: 'Centro', city: 'Cali', products: '2 fajas talla M', total: '120.000', ...extra });

// Bloqueados
let r = await call('POST', '/api/hermes/blocked', sup, { phone: '300 111 2233', name: 'Mala Paga', reason: 'Rechazó tres pedidos' });
check('bloquear', r.status === 200 || r.status === 201, r);
r = await call('GET', '/api/hermes/blocked', sup);
check('lista de bloqueados', r.json.blocked?.length === 1 && r.json.blocked[0].reason === 'Rechazó tres pedidos' && r.json.blocked[0].createdByName === 'Supervisora Demo', r.json);
const bphone = r.json.blocked[0].phone;
r = await call('POST', '/api/hermes/orders', sup, { customerName: 'Mala Paga', phone: '3001112233', address: 'Calle 10 # 5-20', neighborhood: 'Centro', city: 'Cali', items: [{ name: 'Faja', qty: 1, price: 90000 }] });
check('crear a bloqueado → 409', r.status === 409 && JSON.stringify(r.json).includes('bloque'), r);
r = await call('POST', '/api/hermes/validate', v1, { phone: '3001112233', address: 'Calle 10 # 5-20', neighborhood: 'Centro', city: 'Cali' });
check('validador avisa bloqueado', r.json.blocked?.reason === 'Rechazó tres pedidos', r.json);
check('vendedora no gestiona bloqueados', (await call('GET', '/api/hermes/blocked', v1)).status === 403 && (await call('POST', '/api/hermes/blocked', v1, { phone: '3009998877', reason: 'xxxx' })).status === 403);

// Vista previa
const rows = [
  good('Laura Uno', '3002000001'),
  good('Pedro Dos', '3002000002', { address: 'por la iglesia', neighborhood: '' }),
  good('Mala Paga', '3001112233'),
  good('Sin Tel', '123'),
  good('Laura Repetida', '3002000001'),
  good('Nora Seis', '300 200 0006', { total: '$ 85,000', seller: 'Vendedora 1' }),
];
r = await call('POST', '/api/hermes/import/preview', sup, { rows });
const pv = r.json;
check('vista previa responde', r.status === 200 && pv.total === 6, r);
check('fila buena lista', pv.rows[0].ok === true, pv.rows[0]);
check('dirección incompleta solo avisa', pv.rows[1].ok === true && pv.rows[1].warnings.some((w) => w.includes('Revisa la dirección')), pv.rows[1]);
check('bloqueado se rechaza', pv.rows[2].ok === false && pv.rows[2].errors.join(' ').toLowerCase().includes('bloque'), pv.rows[2]);
check('teléfono inválido se rechaza', pv.rows[3].ok === false, pv.rows[3]);
check('repetido dentro del archivo se señala', pv.rows[4].ok === false || pv.rows[4].warnings.length > 0, pv.rows[4]);
check('la vista previa no crea nada', (await call('GET', '/api/hermes/orders', sup)).json.orders.length === 0);
console.log('fila 5:', JSON.stringify(pv.rows[4]), '\nfila 6:', JSON.stringify(pv.rows[5]), '\nvalid', pv.valid);

// Importar
r = await call('POST', '/api/hermes/import', sup, { rows });
check('importa las válidas y omite el resto', r.status === 200 && r.json.created.length === pv.valid - (pv.rows[4].ok ? 1 : 0) + (pv.rows[4].ok ? 1 : 0) && r.json.skipped.length === 6 - r.json.created.length, r.json);
console.log('creados', JSON.stringify(r.json.created), 'omitidos', JSON.stringify(r.json.skipped));
const orders = (await call('GET', '/api/hermes/orders', sup)).json.orders;
check('pedidos creados', orders.length === r.json.created.length, orders.length);
const o6 = orders.find((o) => o.customerName === 'Nora Seis');
const d6 = o6 && (await call('GET', `/api/hermes/orders/${o6.id}`, sup)).json;
check('valor y confirmación del importado', d6 && Number(d6.order.total) === 85000 && d6.order.status === 'por_confirmar' && d6.messages.length >= 1, d6?.order);
const tpl = await fetch(`${BASE}/api/hermes/import/template`, { headers: { cookie: sup } });
const tplBytes = new Uint8Array(await tpl.arrayBuffer());
check('la plantilla se descarga como libro de Excel', tpl.status === 200 && tpl.headers.get('content-disposition').includes('plantilla-pedidos-hermes.xlsx') && tplBytes[0] === 0x50 && tplBytes[1] === 0x4b, [tpl.status, tpl.headers.get('content-disposition')]);
check('vendedora no importa', (await call('POST', '/api/hermes/import', v1, { rows })).status === 403);
r = await call('POST', '/api/hermes/import/preview', sup, { rows: [good('Larga Barrio', '3002000077', { neighborhood: 'Los Almendros '.repeat(10) })] });
check('un barrio demasiado largo no tumba el lote: se recorta y se avisa', r.status === 200 && r.json.rows[0].ok === true && r.json.rows[0].warnings.some((w) => /barrio.*recortó/.test(w)), r.json);
check('lote vacío se rechaza', (await call('POST', '/api/hermes/import', sup, { rows: [] })).status === 400);
r = await call('GET', '/api/audit', await login('admin'));
check('queda en auditoría', JSON.stringify(r.json).includes('hermes.importacion') && JSON.stringify(r.json).includes('hermes.cliente_bloqueado'), Object.keys(r.json));

// Desbloquear
r = await call('DELETE', `/api/hermes/blocked/${bphone}`, sup);
check('desbloquear', r.status === 200, r);
r = await call('POST', '/api/hermes/orders', sup, { customerName: 'Mala Paga', phone: '3001112233', address: 'Calle 10 # 5-20', neighborhood: 'Centro', city: 'Cali', items: [{ name: 'Faja', qty: 1, price: 90000 }] });
check('tras desbloquear se le puede crear', r.status === 200 || r.status === 201, r);
// Ventas en $0: el cliente ya pagó o es un cambio, así que salen como pagadas y sin cobro.
r = await call('POST', '/api/hermes/import/preview', sup, { rows: [
  good('Cero Pagado', '3002000081', { total: '0' }),
  good('Cero Pesos', '3002000082', { total: '$ 0' }),
  good('Sin Valor', '3002000083', { total: '' }),
  good('Cero Contra', '3002000084', { total: '0', payment: 'Contraentrega' }),
] });
const cero = r.json.rows ?? [];
check('una venta en $0 queda lista, marcada como sin cobro y con aviso', cero[0]?.ok === true && cero[0].free === true && cero[0].warnings.some((w) => w.includes('sin cobro')) && cero[1]?.ok === true && cero[1].free === true, cero.slice(0, 2));
check('sin valor escrito sigue pidiendo el valor a cobrar', cero[2]?.ok === false && cero[2].free === false && cero[2].errors.some((e) => e.includes('valor a cobrar')), cero[2]);
check('en $0 pero marcada contraentrega no se adivina: pide el valor', cero[3]?.ok === false && cero[3].free === false, cero[3]);
r = await call('POST', '/api/hermes/import', sup, { rows: [good('Cero Pagado', '3002000081', { total: '0' })] });
const ceroId = r.json.created?.[0]?.id;
const ceroOrder = ceroId ? (await call('GET', `/api/hermes/orders/${ceroId}`, sup)).json.order : null;
check('al crearla queda como pagada y en $0', r.status === 200 && ceroOrder?.payment === 'pagado' && Number(ceroOrder?.total) === 0, [r.status, r.json, ceroOrder && { payment: ceroOrder.payment, total: ceroOrder.total }]);

// La misma hoja subida otra vez: se sigue con los pedidos que ya están, sin copias ni avisos de más.
const hoja = [good('Repite Uno', '3002000091', { seller: 'Athena' }), good('Repite Dos', '3002000092', { seller: 'Athena' })];
r = await call('POST', '/api/hermes/import/preview', sup, { rows: hoja });
check('«Athena» como vendedora no saca aviso', r.json.rows?.length === 2 && r.json.rows.every((x) => x.ok && !x.warnings.some((w) => /vendedora/.test(w))), r.json);
r = await call('POST', '/api/hermes/import/preview', sup, { rows: [good('Otra Persona', '3002000093', { seller: 'Zutana Perencejo' })] });
check('una vendedora que no existe sí avisa', r.json.rows[0].warnings.some((w) => w.includes('Zutana Perencejo')), r.json);
r = await call('POST', '/api/hermes/import', sup, { rows: hoja });
const primeros = r.json.created.map((c) => c.id);
check('la primera subida crea los dos', primeros.length === 2 && r.json.created.every((c) => !c.retried), r.json);
const cuantos = async () => (await call('GET', '/api/hermes/orders?limit=300', sup)).json.orders.length;
const antes = await cuantos();
r = await call('POST', '/api/hermes/import/preview', sup, { rows: hoja });
check('al revisar la misma hoja reconoce los pedidos y no avisa duplicado', r.json.rows.every((x) => x.ok && x.retryCode && !x.warnings.some((w) => /duplicado/.test(w))), r.json);
r = await call('POST', '/api/hermes/import', sup, { rows: hoja });
check('subirla otra vez no crea copias', r.json.created.length === 2 && r.json.created.every((c, i) => c.retried && c.id === primeros[i]) && (await cuantos()) === antes, [r.json, antes]);
r = await call('POST', '/api/hermes/import/preview', sup, { rows: [good('Repite Uno', '3002000091', { products: '1 crema', total: '50.000' })] });
check('mismo teléfono con otro producto sigue avisando duplicado', !r.json.rows[0].retryCode && r.json.rows[0].warnings.some((w) => /duplicado/.test(w)), r.json);
const otro = good('Repite Uno', '3002000091', { products: '1 crema', total: '50.000' });
await call('POST', '/api/hermes/import', sup, { rows: [otro] });
r = await call('POST', '/api/hermes/import/preview', sup, { rows: [otro] });
check('si el pedido que ya existe espera revisión, lo dice y no pide su guía', !!r.json.rows[0].retryCode && r.json.rows[0].guide === false && r.json.rows[0].warnings.some((w) => /esperando revisión/.test(w)), r.json);
r = await call('POST', '/api/hermes/import/preview', sup, { rows: [hoja[0], hoja[0]] });
check('dos filas iguales no apuntan al mismo pedido', !!r.json.rows[0].retryCode && !r.json.rows[1].retryCode && r.json.rows[1].warnings.length > 0, r.json);

console.log(f ? `\n${f} FALLOS` : '\nTODO OK'); process.exit(f ? 1 : 0);
