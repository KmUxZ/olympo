// Athena registra la venta en el formulario de Google del equipo en vez de crear el pedido en Hermes.
// Usa una IA imitada (puerto 4200) y un Google imitado (puerto 4192) que sirve copias de los formularios de ventas.
// Uso: node athena-form.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 700)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const fixture = (name) => readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8');

// ── Google imitado ──
const HOME = 'FORMULARIO-PAIS-DE-PRUEBA-0001', OFFICE = 'FORMULARIO-OFICINA-DE-PRUEBA-01';
const posts = []; let reject = false; let flaky = 0; let fakeOk = false;
const SHEET_HOME = 'HOJA-DE-VENTAS-PAIS-DE-PRUEBA-01', SHEET_OFFICE = 'HOJA-DE-VENTAS-OFICINA-PRUEBA-1';
const sheetHits = []; let sheetDown = false; let officeSheetDown = false;
let extraRows = ''; // filas que la prueba le agrega a la hoja de País y Bogotá
const sheetCsv = '"Marca temporal","VENDEDOR:","PÁGINA:","CELULAR 1:","CELULAR 2:","VALOR DE VENTA: (SIN PUNTOS)"\n"7/12/2026 15:20:11","Carolina","tienda 35","3007779001","","116800"\n"7/12/2026 16:02:40","Juan David","tienda 35","3110000000","3007779003","97800"\n';
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const m = /^\/forms\/d\/e\/([^/]+)\/(viewform|formResponse)/.exec(req.url ?? '');
    if (m && req.method === 'GET' && m[2] === 'viewform' && (m[1] === HOME || m[1] === OFFICE)) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(fixture(m[1] === HOME ? 'form-pais.html' : 'form-oficina.html')); }
    if (m && req.method === 'POST' && m[2] === 'formResponse') {
      // Google falla un momento: no guarda nada y responde con error del servidor.
      if (flaky > 0) { flaky--; res.writeHead(503); return res.end('error'); }
      // Responde 200 pero devuelve el formulario con errores: tampoco guardó.
      if (fakeOk) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html><div>Esta pregunta es obligatoria</div></html>'); }
      posts.push({ id: m[1], a: Object.fromEntries(new URLSearchParams(body)) }); res.writeHead(reject ? 400 : 200); return res.end('ok');
    }
    // Hojas de respuestas: la consulta de las ventas de los últimos días, como CSV.
    const g = /^\/spreadsheets\/d\/([^/]+)\/gviz\/tq\?(.*)$/.exec(req.url ?? '');
    if (g && req.method === 'GET') {
      sheetHits.push({ id: g[1], q: Object.fromEntries(new URLSearchParams(g[2])) });
      if (sheetDown || (g[1] === SHEET_OFFICE && officeSheetDown)) { res.writeHead(302, { location: 'https://accounts.google.com/' }); return res.end(); }
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8' });
      return res.end(g[1] === SHEET_HOME ? sheetCsv + extraRows : '"Marca temporal","VENDEDOR","CELULAR 1 (SIN PUNTOS NI ESPACIOS)","CELULAR 2","VALOR VENTA"\n');
    }
    res.writeHead(404); res.end();
  });
}).listen(4192, '127.0.0.1');

// ── IA imitada: elige la herramienta por una palabra del mensaje y luego repite lo que respondió la herramienta ──
const base = { nombre: 'Laura Gómez', productos: '2 buzos talla L', total: 97800, categoria: 'promo buzos' };
const SCRIPT = [
  [/los buzos del catálogo/i, { producto_catalogo: 'buzo' }],
  [/cartagena/i, { ...base, entrega: 'domicilio', ciudad: 'Cartagena', direccion: 'carrera 15 # 20-19 apto 2', barrio: 'Remanso', indicaciones: 'portería', celular2: '310 555 0000' }],
  [/bogot/i, { ...base, entrega: 'domicilio', ciudad: 'Bogotá', direccion: 'Manzana 7 casa 8', barrio: 'La Madrid' }],
  [/recoger/i, { ...base, entrega: 'oficina', ciudad: 'Soacha', oficina: 'Oficina principal de Interrapidísimo' }],
  [/no sé la dirección/i, { ...base, entrega: 'oficina', ciudad: 'Cali', barrio: 'barrio San Fernando' }],
  [/oficina sin nada/i, { ...base, entrega: 'oficina', ciudad: 'Cali' }],
  [/fotos/i, null],
  [/buenavista/i, { ...base, entrega: 'domicilio', ciudad: 'Buenavista', direccion: 'Calle 1 # 2-3', barrio: 'Centro' }],
  [/magdalena/i, { departamento: 'Magdalena' }],
  [/sin datos/i, { nombre: 'Pepe Ruiz', ciudad: 'Cali' }],
  [/gorra/i, { nombre: 'Ana Ruiz', productos: '2 gorras', total: 60000, categoria: 'promo buzos', producto_catalogo: 'Gorra Trucker', entrega: 'domicilio', ciudad: 'Cartagena', direccion: 'carrera 15 # 20-19', barrio: 'Remanso' }],
  [/esquina/i, { ...base, entrega: 'domicilio', ciudad: 'Cali', direccion: 'por la esquina de la iglesia', barrio: 'Centro' }],
];
const seen = [];
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const b = JSON.parse(body || '{}');
    // El último turno del historial llega como un bloque marcado para la caché: aquí se lee como texto, igual que los demás.
    for (const m of b.messages ?? []) if (Array.isArray(m.content) && m.content.length === 1 && m.content[0].type === 'text') { m.cached = Boolean(m.content[0].cache_control); m.content = m.content[0].text; }
    seen.push(b);
    const msg = (content, stop) => ({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 20 } });
    const last = b.messages.at(-1);
    res.setHeader('content-type', 'application/json');
    if (Array.isArray(last.content) && last.content[0]?.type === 'tool_result') return res.end(JSON.stringify(msg([{ type: 'text', text: `RESULTADO: ${last.content[0].content}` }], 'end_turn')));
    const said = b.messages.filter((x) => x.role === 'user' && typeof x.content === 'string' && !x.content.startsWith('<estado>')).at(-1)?.content ?? '';
    const hit = SCRIPT.find(([re]) => re.test(said));
    const out = /^s[ií]$/i.test(said.trim()) ? msg([{ type: 'tool_use', id: `toolu_${seen.length}`, name: 'crear_pedido', input: {} }], 'tool_use')
      : /en rojo/i.test(said) ? msg([{ type: 'tool_use', id: `toolu_${seen.length}`, name: 'pasar_a_humano', input: { motivo: 'El cliente pregunta si los buzos vienen en rojo. El color rojo no está escrito en el catálogo, hay que confirmarlo' } }], 'tool_use')
      : /dos tallas/i.test(said) ? msg([{ type: 'tool_use', id: `toolu_${seen.length}`, name: 'guardar_datos', input: { ...base, productos: '1 buzo talla M y 1 buzo talla XL', entrega: 'domicilio', ciudad: 'Cartagena', direccion: 'carrera 15 # 20-19', barrio: 'Remanso' } }], 'tool_use')
      : hit && hit[1] === null ? msg([{ type: 'tool_use', id: `toolu_${seen.length}`, name: 'enviar_fotos', input: { producto: 'buzo' } }], 'tool_use')
      : hit ? msg([{ type: 'tool_use', id: `toolu_${seen.length}`, name: 'guardar_datos', input: hit[1] }], 'tool_use')
      : msg([{ type: 'text', text: '¡Hola! ¿En qué te ayudo?' }], 'end_turn');
    res.end(JSON.stringify(out));
  });
}).listen(4200, '127.0.0.1');

const adm = await login('admin'), sup = await login('supervisora');
const promptText = () => seen.at(-1).system[0].text;
const conv = async (id) => (await call('GET', `/api/athena/conversations/${id}`, sup)).json;
const lastBot = (d) => d.messages.filter((m) => m.role === 'athena').at(-1)?.body ?? '';
const say = async (phone, text) => (await call('POST', '/api/athena/inbound', adm, { phone, name: '', text })).json;
const url = (id) => `https://docs.google.com/forms/d/e/${id}/viewform`;
const settings = { enabled: false, assistantName: 'Sofi', businessAbout: 'Ropa.', tone: '', shippingPolicy: 'Todo el país.', paymentPolicy: 'Contraentrega.', extraRules: '', model: 'claude-opus-5-5', createOrders: true };

// ── Ajustes ──
let r = await call('GET', '/api/athena/settings', adm);
check('por defecto las ventas van a Hermes', r.json.settings.orderDestination === 'hermes' && r.json.settings.formSeller === 'Athena', r.json.settings);
check('no se puede elegir el formulario sin pegar su enlace', (await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario' })).json.error?.code === 'falta_formulario');
check('un enlace que no es de Google se rechaza', (await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', formHomeUrl: 'https://sitio-malo.example/forms/d/e/' + HOME + '/viewform' })).json.error?.code === 'enlace_no_valido');
r = await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', formHomeUrl: url(HOME), formOfficeUrl: url(OFFICE), formSeller: 'Athena', formPage: 'tienda 35' });
check('guarda el destino y los dos formularios', r.status === 200 && (await call('GET', '/api/athena/settings', adm)).json.settings.orderDestination === 'formulario', r);
r = await call('GET', '/api/athena/forms', sup);
check('avisa que «Athena» no está en la lista de Vendedor', r.json.forms.length === 2 && r.json.forms.every((x) => !x.ok && x.problems.some((p) => p.includes('Vendedor'))), r.json.forms);
check('trae las categorías y las páginas del formulario', r.json.categories.includes('Promo buzos') && r.json.pages.includes('Tienda 35'), [r.json.categories, r.json.pages.length]);

// Con el vendedor mal configurado la venta no se pierde: pasa a una persona.
await call('POST', '/api/athena/products', sup, { name: 'Buzo', price: 48900, category: 'Promo buzos' });
let s = await say('3007770001', 'quiero dos buzos para cartagena');
check('con los datos completos, la herramienta lo confirma', lastBot(await conv(s.conversationId)).includes('Los datos están completos'), lastBot(await conv(s.conversationId)));
check('la IA recibe las categorías del formulario y la del producto', seen[0].system[0].text.includes('Debe ser exactamente una de:') && seen[0].system[0].text.includes('Promo buzos') && seen[0].system[0].text.includes('Categoría: Promo buzos'), seen[0].system[0].text.slice(-900));
await say('3007770001', 'sí');
let d = await conv(s.conversationId);
check('si el vendedor no existe en el formulario, no se envía y pasa a una persona', posts.length === 0 && d.conversation.status === 'humano' && /Athena/.test(d.conversation.handoffReason) && !d.conversation.orderCode, d.conversation);

await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', formHomeUrl: url(HOME), formOfficeUrl: url(OFFICE), formSeller: 'asesora numero 4', formPage: 'tienda 35' });
r = await call('GET', '/api/athena/forms', sup);
check('con el vendedor correcto, los dos formularios quedan listos', r.json.forms.every((x) => x.ok), r.json.forms);

// ── Venta a domicilio, País ──
s = await say('3007770002', 'quiero dos buzos para cartagena');
await say('3007770002', 'sí');
d = await conv(s.conversationId);
let a = posts.at(-1)?.a ?? {};
check('registra la venta en el formulario de País y Bogotá', posts.length === 1 && posts[0].id === HOME && d.conversation.orderCode === 'FORMULARIO' && d.messages.some((m) => m.role === 'sistema' && m.body.includes('registró la venta')), [posts.length, d.conversation]);
check('la dirección va separada en sus casillas', a['entry.1026698853'] === 'KR' && a['entry.1777544353'] === '15' && a['entry.2103579609'] === '#' && a['entry.820046072'] === '20' && a['entry.1162553361'] === '-' && a['entry.83375407'] === '19', a);
check('en Barrio va el barrio y el apartamento, sin las indicaciones', a['entry.767562270'] === 'Remanso, apto 2', a['entry.767562270']);
check('tipo País y la ciudad como está en el Excel', a['entry.372852446'] === 'País' && a['entry.169647275'] === 'CARTAGENA/BOLIVAR', [a['entry.372852446'], a['entry.169647275']]);
check('vendedor, página y categoría con la escritura exacta del formulario', a['entry.1265129504'] === 'Asesora Número 4' && a['entry.1888450940'] === 'Tienda 35' && a['entry.1141661275'] === 'Promo buzos', a);
check('celulares de 10 dígitos, valor sin puntos y el pedido', a['entry.780806907'] === '3007770002' && a['entry.2114539845'] === '3105550000' && a['entry.1945381881'] === '97800' && a['entry.1579593791'] === '2 buzos talla L', a);
check('no se crea ningún pedido en Hermes', (await call('GET', '/api/hermes/orders', sup)).json.orders.length === 0);
await say('3007770002', 'sí');
check('no se registra dos veces la misma venta', posts.length === 1);

// ── Bogotá ──
s = await say('3007770003', 'es para bogotá');
await say('3007770003', 'sí');
a = posts.at(-1).a;
check('Bogotá: tipo Bogotá, ciudad de la lista de municipios y manzana en casillas', posts.length === 2 && a['entry.372852446'] === 'Bogotá' && a['entry.169647275'] === 'BOGOTÁ, D.C. - BOGOTA' && a['entry.1026698853'] === 'MZ' && a['entry.1777544353'] === '7' && a['entry.820046072'] === 'CASA' && a['entry.83375407'] === '8', a);

// ── Recoge en oficina ──
s = await say('3007770004', 'lo quiero recoger en soacha');
await say('3007770004', 'sí');
a = posts.at(-1).a;
check('oficina: va al otro formulario, con la oficina y la ciudad de la lista de País', posts.length === 3 && posts[2].id === OFFICE && a['entry.1984856248'] === 'OFICINA INTERRAPIDISIMO CR 7 39A 43, BARRIO LEON XIII' && a['entry.1618801323'] === 'SOACHA/CUNDINAMARCA' && a['entry.970937909'] === 'ASESORA NÚMERO 4' && a['entry.1053425562'] === 'TIENDA 35' && a['entry.213284690'] === 'Promo Buzos', a);

// Si el cliente no sabe la dirección de la oficina, basta el barrio: se escribe como lo hace el equipo.
s = await say('3007770014', 'la oficina sin nada más');
check('oficina sin dirección ni barrio: pregunta por una de las dos', /dirección de la oficina/.test(lastBot(await conv(s.conversationId))) && /barrio/.test(lastBot(await conv(s.conversationId))), lastBot(await conv(s.conversationId)));
s = await say('3007770015', 'no sé la dirección, queda en san fernando');
await say('3007770015', 'sí');
check('oficina con solo el barrio: «OFICINA INTERRAPIDISIMO BARRIO …»', posts.at(-1).id === OFFICE && posts.at(-1).a['entry.1984856248'] === 'OFICINA INTERRAPIDISIMO BARRIO SAN FERNANDO' && posts.at(-1).a['entry.1618801323'] === 'CALI/VALLE DEL CAUCA', posts.at(-1).a);

// ── Lo que le falta, dicho al modelo ──
s = await say('3007770005', 'es en buenavista');
check('ciudad repetida en varios departamentos: pide el departamento', /departamento/.test(lastBot(await conv(s.conversationId))) && /MAGDALENA/.test(lastBot(await conv(s.conversationId))), lastBot(await conv(s.conversationId)));
await say('3007770005', 'magdalena');
check('con el departamento queda completo', lastBot(await conv(s.conversationId)).includes('Los datos están completos'), lastBot(await conv(s.conversationId)));
await say('3007770005', 'sí');
check('y se registra con esa ciudad', posts.at(-1).a['entry.169647275'] === 'BUENAVISTA/MAGDALENA', posts.at(-1).a['entry.169647275']);
s = await say('3007770006', 'sin datos todavía');
let t = lastBot(await conv(s.conversationId));
check('pregunta cómo lo recibe y qué falta', /cómo lo recibe/.test(t) && /productos/.test(t) && /valor total/.test(t) && /categor/i.test(t), t);
s = await say('3007770007', 'vivo por la esquina');
check('una dirección sin nomenclatura no pasa', /nomenclatura/.test(lastBot(await conv(s.conversationId))), lastBot(await conv(s.conversationId)));
const before = posts.length;
await say('3007770007', 'sí');
check('y sin los datos completos no se envía nada', posts.length === before && !(await conv(s.conversationId)).conversation.orderCode);

// ── La «Página» sale del producto que se vendió ──
const pagesNow = (await call('GET', '/api/athena/forms', adm)).json.pages;
const otherPage = pagesNow.find((x) => x.toLowerCase() !== 'tienda 35');
r = await call('POST', '/api/athena/products', sup, { name: 'Gorra Trucker', price: 30000, category: 'Promo buzos', formPage: otherPage });
check('un producto guarda su propia página del formulario', r.status === 200 && (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.name === 'Gorra Trucker').formPage === otherPage, r.json);
s = await say('3007770301', 'me llevo la gorra');
await say('3007770301', 'sí');
check('la venta de ese producto se registra con su página, no con la general', Object.values(posts.at(-1).a).includes(otherPage) && !Object.values(posts.at(-1).a).some((v) => String(v).toLowerCase() === 'tienda 35'), posts.at(-1).a);
const beforeBlind = posts.length;
s = await say('3007770302', 'quiero dos buzos para cartagena');
s = await say('3007770302', 'sí');
d = await conv(s.conversationId);
check('si no se sabe cuál producto se vendió y hay páginas distintas, la venta no se registra a ciegas: se le pide a Athena el producto', posts.length === beforeBlind && !d.conversation.orderCode && d.conversation.status !== 'humano', [posts.length - beforeBlind, d.conversation.orderCode, d.conversation.status]);
await say('3007770302', 'son los buzos del catálogo');
check('el producto queda guardado con el nombre exacto del catálogo', (await conv(s.conversationId)).conversation.draft?.producto_catalogo === 'Buzo', (await conv(s.conversationId)).conversation.draft);
await say('3007770302', 'sí');
check('y la de un producto sin página propia usa la general', Object.values(posts.at(-1).a).some((v) => String(v).toLowerCase() === 'tienda 35'), posts.at(-1).a);
await call('DELETE', `/api/athena/products/${r.json.id}`, sup);

// ── Google rechaza ──
reject = true;
s = await say('3007770008', 'quiero dos buzos para cartagena');
await say('3007770008', 'sí');
d = await conv(s.conversationId);
check('si Google rechaza la respuesta, pasa a una persona con el motivo y no dice que quedó', d.conversation.status === 'humano' && /no se pudo registrar/.test(d.conversation.handoffReason) && !d.conversation.orderCode && /no se pudo registrar/.test(lastBot(d)), d.conversation);
reject = false;
fakeOk = true;
s = await say('3007770918', 'quiero dos buzos para cartagena');
await say('3007770918', 'sí');
d = await conv(s.conversationId);
check('si Google responde bien pero devuelve el formulario con errores, no se da por registrada', d.conversation.status === 'humano' && /no se pudo registrar/.test(d.conversation.handoffReason) && !d.conversation.orderCode, d.conversation);
fakeOk = false;
const beforeRetry = posts.length;
flaky = 2;
s = await say('3007770919', 'quiero dos buzos para cartagena');
await say('3007770919', 'sí');
d = await conv(s.conversationId);
check('si Google falla un momento, se reintenta y la venta queda registrada una sola vez', flaky === 0 && posts.length === beforeRetry + 1 && d.conversation.orderCode === 'FORMULARIO' && d.conversation.status === 'bot', [flaky, posts.length - beforeRetry, d.conversation]);
flaky = 5;
s = await say('3007770920', 'quiero dos buzos para cartagena');
await say('3007770920', 'sí');
d = await conv(s.conversationId);
check('si Google sigue fallando, se deja de insistir y pasa a una persona, sin duplicar', posts.length === beforeRetry + 1 && d.conversation.status === 'humano' && !d.conversation.orderCode, [posts.length - beforeRetry, d.conversation]);
flaky = 0;

// ── Conversación de prueba ──
const n = posts.length;
s = (await call('POST', '/api/athena/simulate', sup, { text: 'quiero dos buzos para cartagena' })).json;
await call('POST', '/api/athena/simulate', sup, { text: 'sí', conversationId: s.conversationId });
d = await conv(s.conversationId);
check('una conversación de prueba no escribe en el formulario', posts.length === n && d.conversation.orderCode === 'PRUEBA' && d.messages.some((m) => m.role === 'sistema' && m.body.includes('no se envió')), d.conversation);

// ── Costo de envío ──
check('por defecto no se cobra envío aparte', (await call('GET', '/api/athena/settings', adm)).json.settings.shippingCost === 0);
await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', shippingCost: 16900 });
s = await say('3007770030', 'quiero dos buzos para cartagena');
check('la IA sabe el costo de envío y que lo paga el cliente', promptText().includes('El envío cuesta $16.900') && promptText().includes('valor del envío y total a pagar') && promptText().includes('en el mismo mensaje en que le pides la ciudad') && promptText().includes('Si el cliente pone peros por el envío') && promptText().includes('• Segundo celular (opcional)') && promptText().includes('resumen COMPLETO'), promptText().slice(-1400));
check('al completar los datos se le da el total con envío', /Total a pagar: \$114\.700 \(productos \$97\.800 \+ envío \$16\.900\)/.test(lastBot(await conv(s.conversationId))), lastBot(await conv(s.conversationId)));
await say('3007770030', 'sí');
d = await conv(s.conversationId);
check('al formulario va el valor con el envío sumado', posts.at(-1).a['entry.1945381881'] === '114700' && d.messages.some((m) => m.role === 'sistema' && m.body.includes('$114.700 (productos $97.800 + envío $16.900)')), [posts.at(-1).a['entry.1945381881'], d.messages.filter((m) => m.role === 'sistema').map((m) => m.body)]);
await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', shippingCost: 0 });

// ── Fotos del producto ──
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const buzo = (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.name === 'Buzo');
check('un producto nuevo no tiene fotos', Array.isArray(buzo.images) && buzo.images.length === 0, buzo);
s = await say('3007770031', 'me muestras fotos del buzo?');
check('sin fotos cargadas no finge enviarlas', /no tiene fotos cargadas/.test(lastBot(await conv(s.conversationId))) && !(await conv(s.conversationId)).messages.some((m) => m.meta?.images), lastBot(await conv(s.conversationId)));
check('lo que no es una imagen se rechaza', (await call('POST', `/api/athena/products/${buzo.id}/images`, sup, { mime: 'text/html', data: PNG })).status === 400 && (await call('POST', `/api/athena/products/${buzo.id}/images`, sup, { mime: 'image/png', data: '<script>alert(1)</script>'.repeat(10) })).status === 400);
r = await call('POST', `/api/athena/products/${buzo.id}/images`, sup, { mime: 'image/png', data: PNG.repeat(2).replace(/=+/g, '') + '==' });
const imageId = r.json.id;
await call('POST', `/api/athena/products/${buzo.id}/images`, sup, { mime: 'image/png', data: PNG.repeat(2).replace(/=+/g, '') + '==' });
check('sube fotos y quedan en el producto', r.status === 200 && (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.id === buzo.id).images.length === 2, r);
const img = await fetch(`${BASE}/api/athena/images/${imageId}`, { headers: { cookie: sup } });
check('la foto se sirve como imagen, solo con sesión', img.status === 200 && img.headers.get('content-type') === 'image/png' && (await fetch(`${BASE}/api/athena/images/${imageId}`)).status === 401, [img.status, img.headers.get('content-type')]);
s = await say('3007770032', 'me muestras fotos del buzo?');
d = await conv(s.conversationId);
const photoMsg = d.messages.find((m) => m.meta?.images);
check('Athena envía las fotos del producto en el chat', photoMsg?.role === 'athena' && photoMsg.meta.images.length === 2 && photoMsg.meta.images[0] === imageId && /Se enviaron 2 foto/.test(lastBot(d)), [photoMsg, lastBot(d)]);
check('la IA ve qué productos tienen fotos', promptText().includes('(tiene fotos)') && promptText().includes('enviar_fotos'), promptText().slice(0, 900));
await say('3007770032', 'mándame otra vez las fotos');
d = await conv(s.conversationId);
check('no manda las mismas fotos dos veces', d.messages.filter((m) => m.meta?.images).length === 1 && /Ya le enviaste las fotos/.test(lastBot(d)), lastBot(d));
check('quitar una foto', (await call('DELETE', `/api/athena/images/${imageId}`, sup)).status === 200 && (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.id === buzo.id).images.length === 1);

// ── Mensaje para pedir los datos ──
const promptNow = promptText;
check('por defecto pide los datos en un solo mensaje, con domicilio u oficina', promptNow().includes('<mensaje_de_datos>') && promptNow().includes('• Nombre completo') && promptNow().includes('• Barrio y un punto de referencia') && promptNow().includes('oficina de Interrapidísimo'), promptNow().slice(-1500));
await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', dataRequest: 'Regálame:\n1. Nombre\n2. Ciudad\n3. Dirección y barrio' });
await say('3007770020', 'hola');
check('si la empresa escribe su propio mensaje, se usa ese', promptNow().includes('Regálame:\n1. Nombre\n2. Ciudad\n3. Dirección y barrio') && !promptNow().includes('• Nombre completo'), promptNow().slice(-900));
await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', welcomeMessage: 'Hola, bienvenido 😊\n🩲 12 bóxer por $99.900\n\n¿En qué ciudad te ubicas?📍' });
await call('POST', '/api/athena/simulate', sup, { text: 'hola' });
check('el mensaje de bienvenida se guarda y va tal cual en las instrucciones de Athena', (await call('GET', '/api/athena/settings', adm)).json.settings.welcomeMessage.startsWith('Hola, bienvenido 😊') && promptText().includes('<bienvenida>\nHola, bienvenido 😊\n🩲 12 bóxer por $99.900\n\n¿En qué ciudad te ubicas?📍\n</bienvenida>') && promptText().includes('tu PRIMER mensaje'), promptText().slice(0, 600));
r = await call('POST', '/api/athena/products', sup, { name: 'Camiseta Nacional', price: 59900, welcomeMessage: 'Hola 💚 Esta es la camiseta del verde.\n¿Qué talla usas?' });
await call('POST', '/api/athena/simulate', sup, { text: 'hola otra vez' });
check('con mensaje general, ese es el primer mensaje aunque el producto tenga bienvenida propia', (await call('GET', '/api/athena/products', sup)).json.products.find((x) => x.name === 'Camiseta Nacional').welcomeMessage.startsWith('Hola 💚') && promptText().includes('tu PRIMER mensaje') && promptText().includes('<bienvenida>\nHola, bienvenido 😊') && !promptText().includes('<bienvenida producto='), promptText().slice(0, 900));
await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', welcomeMessage: '' });
await call('POST', '/api/athena/simulate', sup, { text: 'hola de nuevo' });
check('sin mensaje general, se usa la bienvenida del producto en el catálogo', promptText().includes('<bienvenida producto="Camiseta Nacional">\nHola 💚 Esta es la camiseta del verde.\n¿Qué talla usas?\n</bienvenida>') && promptText().includes('Nunca mandes la bienvenida de un producto distinto') && !promptText().includes('tu PRIMER mensaje'), promptText().slice(0, 900));
await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario', welcomeMessage: 'Hola, bienvenido 😊\n🩲 12 bóxer por $99.900\n\n¿En qué ciudad te ubicas?📍' });
await call('DELETE', `/api/athena/products/${r.json.id}`, sup);
check('guardar otros ajustes no borra el mensaje', (await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'formulario' })).status === 200 && (await call('GET', '/api/athena/settings', adm)).json.settings.dataRequest.startsWith('Regálame:'));

// ── No registrar dos veces la venta de un mismo celular: se consulta la hoja de respuestas ──
const sheetUrl = (id, gid) => `https://docs.google.com/spreadsheets/d/${id}/edit?gid=${gid}#gid=${gid}`;
const withForm = { ...settings, orderDestination: 'formulario' };
check('un enlace que no es de una hoja de Google se rechaza', (await call('PUT', '/api/athena/settings', adm, { ...withForm, formHomeSheetUrl: 'https://sitio-malo.example/spreadsheets/d/' + SHEET_HOME + '/edit' })).json.error?.code === 'hoja_no_valida');
sheetDown = true;
check('una hoja que no se puede leer con el enlace se rechaza', (await call('PUT', '/api/athena/settings', adm, { ...withForm, formHomeSheetUrl: sheetUrl(SHEET_HOME, 42) })).json.error?.code === 'hoja_no_legible');
sheetDown = false;
r = await call('PUT', '/api/athena/settings', adm, { ...withForm, formHomeSheetUrl: sheetUrl(SHEET_HOME, 42), formOfficeSheetUrl: sheetUrl(SHEET_OFFICE, 7) });
check('guarda las dos hojas y las lee por su pestaña', r.status === 200 && (await call('GET', '/api/athena/settings', adm)).json.settings.formHomeSheetUrl === sheetUrl(SHEET_HOME, 42) && sheetHits.some((h) => h.id === SHEET_HOME && h.q.gid === '42' && /^select \* where A >= datetime '\d{4}-\d\d-\d\d \d\d:\d\d:\d\d'$/.test(h.q.tq)), [r.json, sheetHits.at(-1)]);
// La hoja de oficina deja de poderse leer: no debe frenar las ventas.
officeSheetDown = true;
let yaEnviadas = posts.length;
s = await say('3007779000', 'quiero dos buzos para cartagena');
await say('3007779000', 'sí');
check('un celular sin pedido en la hoja se registra normal, aunque una hoja no se pueda leer', posts.length === yaEnviadas + 1, [posts.length, yaEnviadas, (await conv(s.conversationId)).messages.slice(-3)]);
yaEnviadas = posts.length;
s = await say('3007779001', 'quiero dos buzos para cartagena');
await say('3007779001', 'sí');
d = await conv(s.conversationId);
check('si el celular ya tiene un pedido en la hoja, no se registra otro y pasa a una persona', posts.length === yaEnviadas && d.conversation.status === 'humano' && d.conversation.orderCode === '' && d.messages.some((m) => m.role === 'sistema' && m.body.includes('ya tiene un pedido en la hoja de País y Bogotá') && m.body.includes('Carolina') && m.body.includes('$116.800')), [posts.length, yaEnviadas, d.conversation, d.messages.slice(-3)]);
s = await say('3007779003', 'quiero dos buzos para cartagena');
await say('3007779003', 'sí');
d = await conv(s.conversationId);
check('también lo encuentra por el segundo celular del pedido anterior', posts.length === yaEnviadas && d.conversation.status === 'humano' && d.messages.some((m) => m.role === 'sistema' && m.body.includes('Juan David')), [posts.length, yaEnviadas, d.messages.slice(-2)]);
// La persona lo revisa y le devuelve el chat a Athena: ahí sí se registra (era una compra nueva).
s = await say('3007779001', 'hola');
await call('POST', `/api/athena/conversations/${s.conversationId}/takeover`, sup, { human: false });
await say('3007779001', 'sí');
d = await conv(s.conversationId);
check('después de que una persona lo revisa y lo devuelve, Athena sí lo registra', posts.length === yaEnviadas + 1 && d.conversation.orderCode === 'FORMULARIO', [posts.length, yaEnviadas, d.conversation, d.messages.slice(-3)]);
// Pero si lo que hay en la hoja vale lo mismo que este pedido, es la misma venta: aunque le devuelvan el chat, no la sube otra vez.
s = await say('3007779003', 'hola');
await call('POST', `/api/athena/conversations/${s.conversationId}/takeover`, sup, { human: false });
await say('3007779003', 'sí');
d = await conv(s.conversationId);
check('si la hoja ya tiene esa venta con el mismo valor, no la sube otra vez aunque le devuelvan el chat', posts.length === yaEnviadas + 1 && d.conversation.orderCode === '' && d.messages.some((m) => m.role === 'sistema' && m.body.startsWith('Athena no registró la venta: ya está en la hoja con el mismo valor') && m.body.includes('Juan David')), [posts.length, yaEnviadas, d.conversation, d.messages.slice(-4).map((m) => `${m.role}: ${m.body.slice(0, 120)}`)]);

// ── Si una persona del equipo ya le confirmó el pedido al cliente en el chat, Athena no lo registra otra vez ──
yaEnviadas = posts.length;
s = await say('3007779005', 'quiero dos buzos para cartagena');
await call('POST', `/api/athena/conversations/${s.conversationId}/message`, sup, { body: '✨ Confirmación de tu pedido ✨ Producto: 2 Buzos. Valor: $97.800. Pago contra entrega' });
await call('POST', `/api/athena/conversations/${s.conversationId}/takeover`, sup, { human: false });
await say('3007779005', 'sí');
d = await conv(s.conversationId);
check('no registra una venta que una persona ya le había confirmado al cliente', posts.length === yaEnviadas && d.conversation.orderCode === '' && d.messages.some((m) => m.role === 'sistema' && m.body.startsWith('Athena no registró la venta: una persona del equipo ya le había confirmado este pedido')), d.messages.slice(-5).map((m) => `${m.role}: ${m.body.slice(0, 110)}`));
await say('3007779005', 'sí');
d = await conv(s.conversationId);
check('y si insiste, tampoco; la nota queda una sola vez', posts.length === yaEnviadas && d.messages.filter((m) => m.role === 'sistema' && m.body.startsWith('Athena no registró la venta')).length === 1, d.messages.slice(-4));

// ── Un color que no está escrito en el catálogo no saca al cliente de la venta ──
s = await say('3007779101', 'los tienen en rojo?');
d = await conv(s.conversationId);
check('Athena no pasa el chat a una persona solo por un color que no está en el catálogo', d.conversation.status === 'bot' && !d.conversation.handoffReason && /No se pasó la conversación: un color/.test(lastBot(d)), [d.conversation.status, lastBot(d)]);

// ── Pedido con varias tallas: antes de registrar se repasan contra lo que escribió el cliente ──
yaEnviadas = posts.length;
s = await say('3007779102', 'quiero dos tallas: una M y una L');
await say('3007779102', 'sí');
d = await conv(s.conversationId);
// Lo que la herramienta le respondió a la IA (al cliente no le llega: es un repaso interno).
const repaso = JSON.stringify(seen.filter((b) => Array.isArray(b.messages.at(-1).content) && b.messages.at(-1).content[0]?.type === 'tool_result').at(-1)?.messages.at(-1).content ?? '');
check('con varias tallas no registra a la primera: pide repasarlas y avisa la que el cliente no escribió', posts.length === yaEnviadas && d.conversation.orderCode === '' && /Todavía no se registró/.test(repaso) && /la talla XL no la escribió el cliente/.test(repaso) && /una M y una L/.test(repaso), repaso.slice(-600));
await say('3007779102', 'sí');
d = await conv(s.conversationId);
check('y después del repaso sí registra la venta', posts.length === yaEnviadas + 1 && d.conversation.orderCode === 'FORMULARIO', [posts.length, yaEnviadas, lastBot(d)]);

// ── Auditor de ventas: señala las ventas de Athena que un vendedor también subió a la hoja ──
officeSheetDown = false;
// Un vendedor sube ahora mismo a la hoja un pedido de un cliente al que Athena ya le registró la venta.
const co = new Date(Date.now() - 5 * 3_600_000);
extraRows = `"${co.getUTCDate()}/${co.getUTCMonth() + 1}/${co.getUTCFullYear()} ${co.getUTCHours()}:${String(co.getUTCMinutes()).padStart(2, '0')}:${String(co.getUTCSeconds()).padStart(2, '0')}","Carolina","tienda 35","3007770005","","97800"
`;
r = await call('GET', '/api/athena/audit?days=2', sup);
let au = r.json;
const first = au.sales?.find((x) => x.phone.endsWith('3007770005'));
check('el auditor lista las ventas que registró Athena y lee las dos hojas', r.status === 200 && au.summary.total === au.sales.length && au.sales.length >= 2 && au.sheets.home === 'ok' && au.sheets.office === 'ok' && au.byDay.length >= 1 && au.byDay.reduce((n, x) => n + x.total, 0) === au.sales.length, [au.sheets, au.sales.map((x) => [x.phone, x.level, x.flags.map((y) => y.code).join('+')])]);
check('marca en rojo la venta cuyo celular tiene otro pedido de un vendedor en la hoja', first?.level === 'rojo' && first.flags.some((x) => x.code === 'ya_en_hoja' && x.level === 'rojo' && /Carolina/.test(x.text) && /País y Bogotá/.test(x.text) && /\$\s?97\.800/.test(x.text)), first);
check('y no marca así las ventas de otros celulares que no están repetidos', au.sales.some((x) => !x.flags.some((y) => y.code === 'ya_en_hoja')) && au.summary.rojo + au.summary.amarillo + au.summary.ok === au.summary.total, au.sales.map((x) => [x.phone, x.level, x.flags.map((y) => y.code)]));
const pendientes = au.summary.pending;
r = await call('PUT', `/api/athena/audit/${first.id}`, sup, { verdict: 'repetida' });
au = (await call('GET', '/api/athena/audit?days=2', sup)).json;
check('quien revisa deja dicho que es repetida y sale de las pendientes', r.status === 200 && au.sales.find((x) => x.id === first.id)?.verdict === 'repetida' && au.sales.find((x) => x.id === first.id)?.reviewedBy === 'Supervisora Demo' && au.summary.pending === pendientes - 1, [r.json, au.summary, pendientes]);
const ventas = async () => (await call('GET', '/api/athena/conversations?view=venta', sup)).json;
let vs = await ventas();
check('la venta marcada como repetida deja de contar: sale de la bandeja de Ventas y de los totales', !vs.conversations.some((x) => x.id === first.id) && au.summary.repeated === 1 && au.summary.total === au.sales.length - 1 && au.byDay.reduce((n, x) => n + x.total, 0) === au.summary.total, [au.summary, vs.counts]);
const contadas = vs.counts.orders;
await call('PUT', `/api/athena/audit/${first.id}`, sup, { verdict: '' });
au = (await call('GET', '/api/athena/audit?days=2', sup)).json;
vs = await ventas();
check('y al quitar la revisión vuelve a contar', vs.conversations.some((x) => x.id === first.id) && vs.counts.orders === contadas + 1 && au.summary.repeated === 0, [vs.counts, contadas, au.summary]);
check('la revisión se puede quitar', au.sales.find((x) => x.id === first.id)?.verdict === '' && au.summary.pending === pendientes, au.summary);
check('una venta que no existe no se puede revisar', (await call('PUT', '/api/athena/audit/00000000-0000-4000-8000-000000000000', sup, { verdict: 'ok' })).status === 404);
check('un veredicto inventado no se acepta', (await call('PUT', `/api/athena/audit/${first.id}`, sup, { verdict: 'tal vez' })).status === 400);
check('la vendedora no ve el auditor', (await call('GET', '/api/athena/audit', await login('vendedora1'))).status === 403);
// ── Buscar un cliente en las ventas del formulario (las hojas) ──
r = await call('GET', '/api/athena/audit/search?q=300%20777%209001', sup);
check('busca por celular en las hojas y trae la venta del vendedor', r.status === 200 && r.json.sheets.home === 'ok' && r.json.sales.length === 1 && r.json.sales[0].seller === 'Carolina' && r.json.sales[0].athena === false && r.json.sales[0].sheet === 'País y Bogotá' && r.json.sales[0].value === 116800 && r.json.sales[0].page === 'tienda 35' && r.json.sales[0].at === '2026-12-07T20:20:11.000Z', r.json);
// El cliente cancela después de que Athena registró la venta: el auditor la marca para quitar la fila de la hoja.
await say('3007779000', 'mejor cancelen el pedido, ya no lo necesito');
au = (await call('GET', '/api/athena/audit?days=2', sup)).json;
const cancelada = au.sales?.find((x) => x.phone.endsWith('3007779000'));
check('marca en rojo la venta que el cliente canceló después de registrada', cancelada?.level === 'rojo' && cancelada.flags.some((x) => x.code === 'cancelo' && /cancelen el pedido/.test(x.text)) && au.sales.filter((x) => x.flags.some((y) => y.code === 'cancelo')).length === 1, [cancelada, au.sales?.map((x) => [x.phone, x.flags.map((y) => y.code)])]);
r = await call('GET', '/api/athena/audit/search?q=3007779003', sup);
check('también lo encuentra por el segundo celular', r.json.sales?.length === 1 && r.json.sales[0].seller === 'Juan David' && r.json.sales[0].phone2 === '3007779003', r.json);
r = await call('GET', '/api/athena/audit/search?q=3007770005', sup);
check('un cliente con varios pedidos sale con todos', r.json.sales?.length >= 1 && r.json.sales.some((x) => x.seller === 'Carolina'), r.json);
check('si no hay ventas de ese cliente, la lista sale vacía', (await call('GET', '/api/athena/audit/search?q=3999999999', sup)).json.sales?.length === 0);
check('una búsqueda de menos de tres letras no se acepta, y la vendedora no puede buscar', (await call('GET', '/api/athena/audit/search?q=ab', sup)).status === 400 && (await call('GET', '/api/athena/audit/search?q=3007779001', await login('vendedora1'))).status === 403);

// Con la hoja caída el auditor sigue mostrando las ventas, avisa que no la pudo leer y no inventa repetidos.
sheetDown = true;
au = (await call('GET', '/api/athena/audit?days=3', sup)).json;
check('si la hoja no se puede leer lo dice y no marca repetidos por hoja', au.sheets.home === 'no_legible' && au.sales.length >= 2 && !au.sales.some((x) => x.flags.some((y) => y.code === 'ya_en_hoja')) && au.sales.every((x) => x.inSheet === null), [au.sheets, au.summary]);
sheetDown = false;

// ── Volver a Hermes ──
await call('PUT', '/api/athena/settings', adm, { ...settings, orderDestination: 'hermes' });
r = await call('GET', '/api/athena/settings', adm);
check('al volver a Hermes se conservan los enlaces guardados', r.json.settings.orderDestination === 'hermes' && r.json.settings.formHomeUrl === url(HOME), r.json.settings);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
