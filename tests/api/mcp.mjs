// Conexión con Claude y Codex (MCP): quién entra, qué ve y que nunca salgan datos de clientes. Usa el cliente oficial.
import { readFileSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let failures = 0;
const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : x}`); if (!c) failures++; };
async function call(method, path, cookie, body) {
  const res = await fetch(BASE + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => ({})), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const login = async (email, p = pass) => (await call('POST', '/api/auth/login', null, { email, password: p })).cookie;
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
const raw = (key, { headers = {}, body = LIST, method = 'POST' } = {}) => fetch(`${BASE}/mcp`, {
  method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers }, body: method === 'POST' ? JSON.stringify(body) : undefined,
});
async function connect(key, options) {
  const client = new Client({ name: 'prueba', version: '1' }, options);
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  return client;
}

const admin = await login('admin@demo.olympo.test');
const sup = await login('supervisora@demo.olympo.test');
const companies = async () => (await call('GET', '/api/platform/companies', admin)).json.companies;
const demoId = (await companies()).find((c) => c.name === 'Empresa de demostración').id;
const turn = (id, on) => call('PATCH', `/api/platform/companies/${id}`, admin, { mcpEnabled: on });

// ── Apagada al principio ──
check('nace apagada en todas las empresas', (await companies()).every((c) => c.mcpEnabled === false));
check('apagada: la empresa no la ve', JSON.stringify((await call('GET', '/api/settings/mcp', admin)).json) === '{"enabled":false}');
check('apagada: no se pueden crear claves', (await call('POST', '/api/settings/mcp/keys', admin, { name: 'Prueba', days: 30 })).status === 404);
check('sin clave no entra', (await raw('')).status === 401);

// ── Encender y crear claves ──
check('la plataforma la enciende para una empresa', (await turn(demoId, true)).status === 200);
const after = await companies();
check('solo queda encendida en esa empresa', after.filter((c) => c.mcpEnabled).map((c) => c.id).join() === demoId);
check('cambiar otra cosa de la empresa no la apaga', (await call('PATCH', `/api/platform/companies/${demoId}`, admin, { limits: {} })).status === 200 && (await companies()).find((c) => c.id === demoId).mcpEnabled === true);
check('una supervisora no la maneja', (await call('GET', '/api/settings/mcp', sup)).status === 403 && (await call('POST', '/api/settings/mcp/keys', sup, { name: 'Prueba', days: 30 })).status === 403);
check('una duración que no existe se rechaza', (await call('POST', '/api/settings/mcp/keys', admin, { name: 'Prueba', days: 9999 })).status === 400);
const made = await call('POST', '/api/settings/mcp/keys', admin, { name: 'Claude de prueba', days: 90 });
const key = made.json.key;
check('crear la clave la muestra completa', made.status === 200 && /^olympo_mcp_[\w-]{43}$/.test(key), JSON.stringify(made.json));
const shown = (await call('GET', '/api/settings/mcp', admin)).json;
check('después solo se ve el final', shown.enabled && !JSON.stringify(shown).includes(key) && shown.keys.some((k) => k.hint === `…${key.slice(-4)}`), JSON.stringify(shown));

// ── Quién no entra ──
check('una clave inventada no entra', (await raw('olympo_mcp_inventada')).status === 401);
check('una clave vencida no entra', (await raw('olympo_mcp_vencida')).status === 401);
check('la clave de quien no es administrador no entra', (await raw('olympo_mcp_de_vendedora')).status === 401);
check('la sesión de la web no sirve como clave', (await raw('', { headers: { cookie: admin } })).status === 401 && (await raw(admin.split('=')[1])).status === 401);
check('la clave no sirve para entrar a la plataforma', (await fetch(`${BASE}/api/hermes/orders`, { headers: { authorization: `Bearer ${key}` } })).status === 401);
check('una página ajena no puede llamar', (await raw(key, { headers: { origin: 'https://malo.test' } })).status === 403);
check('Claude sí puede llamar desde su página', (await raw(key, { headers: { origin: 'https://claude.ai' } })).status === 200);
check('la clave también vale sola o en x-api-key', (await raw('', { headers: { authorization: key } })).status === 200 && (await raw('', { headers: { 'x-api-key': key } })).status === 200);
check('solo acepta POST', (await raw(key, { method: 'GET' })).status === 405);
check('no acepta varias peticiones juntas', (await raw(key, { body: [LIST, LIST] })).status === 400);

// ── Conexión real, con la versión anterior y la nueva ──
const NAMES = ['hermes_resumen', 'hermes_sin_guia', 'hermes_por_grupo', 'hermes_novedades', 'hermes_necesitan_persona', 'athena_ventas', 'athena_chats_por_atender', 'athena_estado'];
let client;
for (const [label, options] of [['anterior', {}], ['de 2026', { versionNegotiation: { mode: { pin: '2026-07-28' } } }]]) {
  client = await connect(key, options);
  const { tools } = await client.listTools();
  check(`versión ${label}: se conecta y ve las 8 consultas`, tools.map((t) => t.name).sort().join() === [...NAMES].sort().join(), tools.map((t) => t.name).join());
  check(`versión ${label}: todas se anuncian de solo lectura`, tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false));
  const r = await client.callTool({ name: 'hermes_sin_guia', arguments: {} });
  check(`versión ${label}: una consulta responde`, !r.isError && r.structuredContent.sin_guia === 3, JSON.stringify(r));
}
const everything = [];
const ask = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); everything.push(JSON.stringify(r)); return r.structuredContent ?? r; };

// ── Que las cuentas sean correctas ──
const sum = await ask('hermes_resumen', { dias: 1 });
check('resumen: cantidades del día', sum.pedidos === 10 && sum.entregados === 2 && sum.devueltos === 1 && sum.porcentaje_de_entrega === 66.7 && sum.valor_entregado === 180000 && sum.por_estado.confirmado === 4, JSON.stringify(sum));
const guide = await ask('hermes_sin_guia');
const why = (list, code) => list.find((m) => m.codigos.includes(code))?.motivo ?? '';
check('sin guía: separa los que se están creando', guide.creandose_ahora === 1 && !JSON.stringify(guide).includes('H-900004'), JSON.stringify(guide));
check('sin guía: motivos por categoría', why(guide.motivos, 'H-900001').startsWith('La transportadora no llega') && why(guide.motivos, 'H-900002').startsWith('No se sabe si la guía') && why(guide.motivos, 'H-900003') === 'Hay un dato del pedido por corregir', JSON.stringify(guide));
const city = await ask('hermes_por_grupo', { agrupar: 'ciudad' });
check('por ciudad: junta el código DANE con el nombre', city.grupos.find((g) => g.nombre === 'BOGOTÁ')?.pedidos === 2, JSON.stringify(city));
const carrier = await ask('hermes_por_grupo', { agrupar: 'transportadora', dias: 7 });
check('por transportadora: junta las formas de escribirla', carrier.grupos.find((g) => g.nombre === 'INTERRAPIDISIMO')?.entregados === 2, JSON.stringify(carrier));
await ask('hermes_por_grupo', { agrupar: 'tienda' });
await ask('hermes_por_grupo', { agrupar: 'operador' });
const inc = await ask('hermes_novedades');
check('novedades abiertas con su código', inc.abiertas_ahora === 1 && inc.por_gestionar[0].codigos[0] === 'H-900010', JSON.stringify(inc));
const need = await ask('hermes_necesitan_persona');
check('esperan a una persona: categoría, no el texto', need.esperando === 2 && why(need.motivos, 'H-900008') === 'Posible pedido repetido' && why(need.motivos, 'H-900009') === 'Otro motivo', JSON.stringify(need));
const sales = await ask('athena_ventas');
check('ventas de Athena por línea', sales.ventas === 2 && sales.chats_atendidos === 4 && sales.por_linea.length === 2 && sales.por_linea.every((l) => l.ventas === 1), JSON.stringify(sales));
const chats = await ask('athena_chats_por_atender');
check('chats por atender: motivo y línea', chats.esperando === 3 && chats.por_motivo.map((m) => m.motivo).sort().join('|') === 'El cliente mandó un audio|Otro motivo|Reclamo de un cliente que ya compró' && chats.por_linea.find((l) => l.linea === 'Línea Hogar').chats === 2, JSON.stringify(chats));
const state = await ask('athena_estado');
check('estado de Athena: líneas, velocidad y gasto', state.lineas.length === 2 && state.gasto_ia_hoy_usd === 1 && state.velocidad.hoy.respuestas === 4, JSON.stringify(state));

// ── Nada de clientes ni de otras empresas ──
const all = everything.join('\n');
for (const [what, re] of [['nombres', /marina|quintero/i], ['celulares', /300\s?444\s?0911/], ['direcciones', /calle 45|carrera 7|lagos/i], ['números de guía', /2400696937/], ['textos de chats', /\broto\b|leg[oó] roto|llamen|le lleg/i], ['otra empresa', /H-777777|ajen/i]]) {
  check(`ninguna respuesta lleva ${what}`, !re.test(all), all.slice(Math.max(0, all.search(re) - 40), all.search(re) + 40));
}

// ── Clave de novedades: ve los datos del cliente, y nada más ──
check('un tipo de clave inventado se rechaza', (await call('POST', '/api/settings/mcp/keys', admin, { name: 'Prueba', days: 30, scope: 'todo' })).status === 400);
const nov = (await call('POST', '/api/settings/mcp/keys', admin, { name: 'Novedades', days: 30, scope: 'novedades' })).json;
const nc = await connect(nov.key);
const ntools = (await nc.listTools()).tools;
check('la clave de novedades solo ve lo suyo, y solo marcar se anuncia como que escribe', ntools.map((t) => t.name).sort().join() === 'hoja_llenar_solicitudes,hoja_ver_solicitudes,novedades_buscar,novedades_listar,novedades_marcar_gestionadas' && ntools.every((t) => t.annotations?.readOnlyHint === !['novedades_marcar_gestionadas', 'hoja_llenar_solicitudes'].includes(t.name)), ntools.map((t) => t.name).join());
const no = async (c, name) => c.callTool({ name, arguments: {} }).then((r) => r.isError === true, () => true);
check('la clave de novedades no puede usar las generales, ni al revés', (await no(nc, 'hermes_resumen')) && (await no(client, 'novedades_listar')) && (await no(client, 'novedades_buscar')) && (await no(client, 'novedades_marcar_gestionadas')));
const list = (await nc.callTool({ name: 'novedades_listar', arguments: {} })).structuredContent;
const one = list.novedades?.[0] ?? {};
check('lista la novedad con los datos para gestionarla', list.total === 1 && one.pedido === 'H-900010' && one.cliente === 'Marina Quintero' && one.celular === '3004440911' && one.direccion.includes('Calle 45') && one.motivo.includes('no vive') && one.respuesta_del_cliente === 'Escribió, revisar el mensaje' && one.solicitud === '' && one.falta_por_hacer === 'Leer el mensaje del cliente' && one.ultimo_mensaje_del_cliente.includes('llamen al'), JSON.stringify(list));
const ask2 = async (args) => (await nc.callTool({ name: 'novedades_listar', arguments: args })).structuredContent;
check('los filtros funcionan', (await ask2({ respuesta: 'rechaza' })).total === 0 && (await ask2({ respuesta: 'escribio' })).total === 1 && (await ask2({ transportadora: 'HOKO' })).total === 0 && (await ask2({ nuevas_en_horas: 1 })).total === 1);
const f = (await nc.callTool({ name: 'novedades_buscar', arguments: { guias: ['0240069693785', '014167999001', '01014167999001', '999999999999', '12'], celulares: ['+57 300 444 0911', '3110000000'] } })).structuredContent;
const hit = (g) => f.guias_encontradas.find((x) => x.buscada === g);
check('busca la guía aunque traiga ceros adelante', hit('0240069693785')?.pedidos[0].pedido === 'H-900010' && hit('0240069693785').es_guia_de_regreso === false, JSON.stringify(f).slice(0, 600));
check('reconoce la guía de regreso, también con el 010 de Envía', ['014167999001', '01014167999001'].every((g) => hit(g)?.pedidos[0].pedido === 'H-900007' && hit(g).es_guia_de_regreso === true), JSON.stringify(f).slice(0, 600));
check('dice cuáles no encontró', f.guias_no_encontradas.join() === '999999999999,12' && f.celulares_no_encontrados.join() === '3110000000', JSON.stringify([f.guias_no_encontradas, f.celulares_no_encontrados]));
check('por celular encuentra los pedidos del cliente', f.celulares_encontrados[0]?.buscado === '3004440911' && f.celulares_encontrados[0].pedidos.length === 5);
const alien = (await nc.callTool({ name: 'novedades_buscar', arguments: { guias: ['240069690000'] } })).structuredContent;
check('no encuentra guías de otra empresa', alien.guias_encontradas.length === 0 && alien.guias_no_encontradas.length === 1 && !JSON.stringify([list, f]).includes('H-777777'), JSON.stringify(alien));
check('sin hoja conectada lo dice y no escribe', /no está conectada/.test((await nc.callTool({ name: 'hoja_ver_solicitudes', arguments: {} })).structuredContent.error));
const mark = async (novedades, extra = {}) => (await nc.callTool({ name: 'novedades_marcar_gestionadas', arguments: { novedades, ...extra } })).structuredContent;
const m1 = await mark([{ guia: '0240069693785', solucion: 'Entregar mañana en la tarde' }, { guia: '240069693783', solucion: 'Nada' }, { guia: '240069690000', solucion: 'De otra empresa' }]);
check('marca la gestionada; las cerradas y las de otra empresa no', m1.marcadas.length === 1 && m1.marcadas[0].pedido === 'H-900010' && m1.no_se_pudo.length === 2 && /Ya no está en novedad/.test(m1.no_se_pudo[0].motivo), JSON.stringify(m1));
const l2x = await ask2({});
check('la gestionada sale de la lista y dice cuántas no muestra', l2x.total === 0 && l2x.ya_gestionadas_que_no_se_muestran === 1, JSON.stringify(l2x));
const l3x = await ask2({ gestionadas: true });
check('se puede ver con su solución y quién la anotó', l3x.total === 1 && l3x.novedades[0].ya_gestionada.solucion === 'Entregar mañana en la tarde' && l3x.novedades[0].ya_gestionada.por === 'Novedades' && l3x.novedades[0].ya_gestionada.volvio_a_salir === false, JSON.stringify(l3x));
const oid = (await call('GET', '/api/hermes/chats?q=H-900010', admin)).json.chats[0].id;
const det = (await call('GET', `/api/hermes/orders/${oid}`, admin)).json;
check('queda en el historial del pedido, que sigue en novedad y sin mensajes nuevos', det.order.status === 'novedad' && det.events.some((e) => e.type === 'novedad_gestionada' && /mañana en la tarde/.test(e.detail)) && det.messages.length === 1, JSON.stringify(det.events));
check('sin solución no se marca', (await mark([{ guia: '240069693785' }])).no_se_pudo.length === 1);
check('deshacer la devuelve a la lista', (await mark([{ guia: '240069693785' }], { deshacer: true })).desmarcadas.length === 1 && (await ask2({})).total === 1);
const nrow = (await call('GET', '/api/settings/mcp', admin)).json.keys.find((k) => k.name === 'Novedades');
check('la lista de claves dice cuál ve datos de clientes', nrow.scope === 'novedades' && (await call('GET', '/api/audit', admin)).json.entries.some((e) => e.action === 'mcp.clave_creada' && /mensajes de los clientes/.test(e.summary)));
check('borrarla la corta al instante', (await call('DELETE', `/api/settings/mcp/keys/${nrow.id}`, admin)).status === 200 && (await raw(nov.key)).status === 401);

// ── Pedir mal ──
const bad = await client.callTool({ name: 'hermes_resumen', arguments: { dias: 5000 } });
check('un período fuera de rango se rechaza', bad.isError === true);
const unknown = await client.callTool({ name: 'borrar_pedido', arguments: {} }).then((r) => r.isError, () => true);
check('no existe ninguna acción que cambie datos', unknown === true);

// ── Registro ──
const log = (await call('GET', '/api/settings/mcp', admin)).json;
check('el uso queda anotado por consulta', log.use.find((u) => u.tool === 'hermes_sin_guia')?.calls === 3 && log.use.every((u) => u.failed === 0) && log.keys.find((k) => k.name === 'Claude de prueba').lastUsedAt, JSON.stringify(log.use));

// ── Solo los productos que la empresa tiene ──
await call('PATCH', `/api/platform/companies/${demoId}`, admin, { products: ['argos', 'hermes'] });
const fewer = (await (await connect(key)).listTools()).tools.map((t) => t.name);
check('sin Athena contratada, sus consultas no aparecen', fewer.length === 5 && fewer.every((n) => n.startsWith('hermes_')), fewer.join());
await call('PATCH', `/api/platform/companies/${demoId}`, admin, { products: ['argos', 'hermes', 'athena'] });

// ── Otra empresa ──
const b = await call('POST', '/api/platform/companies', admin, { name: 'Cliente B', timezone: 'America/Bogota', adminName: 'Admin B', adminEmail: 'admin@clienteb.test', products: ['argos', 'hermes', 'athena'] });
let cb = await login('admin@clienteb.test', b.json.tempPassword);
await call('POST', '/api/auth/change-password', cb, { current: b.json.tempPassword, next: 'clave-cliente-b-123' });
check('otra empresa no la ve ni la puede usar', JSON.stringify((await call('GET', '/api/settings/mcp', cb)).json) === '{"enabled":false}' && (await call('POST', '/api/settings/mcp/keys', cb, { name: 'Prueba', days: 30 })).status === 404);
check('otra empresa no la puede encender', (await call('PATCH', `/api/platform/companies/${b.json.id}`, cb, { mcpEnabled: true })).status === 403);
await turn(b.json.id, true);
const keyB = (await call('POST', '/api/settings/mcp/keys', cb, { name: 'Clave B', days: 30 })).json.key;
const onlyB = await (await connect(keyB)).callTool({ name: 'hermes_resumen', arguments: { dias: 90 } });
check('la clave de B solo ve lo de B', onlyB.structuredContent.pedidos === 0, JSON.stringify(onlyB));
const idA = log.keys.find((k) => k.name === 'Claude de prueba').id;
check('B no puede borrar una clave de otra empresa', (await call('DELETE', `/api/settings/mcp/keys/${idA}`, cb)).status === 404 && (await raw(key)).status === 200);
await call('POST', '/api/settings/support-access', cb, { hours: 4 });
await call('POST', `/api/platform/companies/${b.json.id}/support`, admin);
check('en modo soporte no se crean claves', (await call('POST', '/api/settings/mcp/keys', admin, { name: 'Soporte', days: 30 })).status === 403);
await call('DELETE', '/api/settings/support-access', cb);

// ── Cortar el acceso ──
await turn(demoId, false);
check('apagarla corta las claves al instante', (await raw(key)).status === 401);
check('apagarla en una empresa no toca la otra', (await raw(keyB)).status === 200);
await turn(demoId, true);
check('al encenderla de nuevo la clave vuelve a servir', (await raw(key)).status === 200);
await call('PATCH', `/api/platform/companies/${b.json.id}`, admin, { status: 'suspended' });
check('suspender la empresa corta sus claves', (await raw(keyB)).status === 401);
check('borrar la clave la corta al instante', (await call('DELETE', `/api/settings/mcp/keys/${idA}`, admin)).status === 200 && (await raw(key)).status === 401);
const audit = (await call('GET', '/api/audit', admin)).json.entries;
check('crear, borrar, encender y apagar quedan en la auditoría', ['mcp.clave_creada', 'mcp.clave_borrada', 'plataforma.mcp'].every((a) => audit.some((e) => e.action === a)) && !JSON.stringify(audit).includes(key));

// ── Límites ──
const extra = [];
for (let i = 0; i < 6; i++) extra.push(await call('POST', '/api/settings/mcp/keys', admin, { name: `Clave ${i}`, days: 30 }));
check('hay un máximo de claves activas', extra.some((r) => r.status === 409) && extra.filter((r) => r.status === 200).length >= 3, extra.map((r) => r.status).join());
const codes = [];
for (let i = 0; i < 70; i++) codes.push((await raw(extra[0].json.key)).status);
check('cada clave tiene un límite por minuto', codes.slice(0, 60).every((c) => c === 200) && codes.at(-1) === 429, codes.join());
check('el límite de una clave no afecta a otra', (await raw(extra[1].json.key)).status === 200);
const guesses = [];
for (let i = 0; i < 40; i++) guesses.push((await raw(`olympo_mcp_adivinando${i}`)).status);
check('probar claves al azar se frena', guesses.at(-1) === 429, guesses.join());

console.log(failures ? `${failures} FALLAS` : 'TODO OK');
process.exit(failures ? 1 : 0);
