// Athena · quién puede qué en Catálogo y Ajustes, y que cada empresa solo vea lo suyo.
// La vista compacta del supervisor cambia la presentación, no los permisos: esta prueba fija lo que decide el servidor.
// Uso: node athena-permisos.mjs <credenciales>
import { readFileSync } from 'node:fs';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 500)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (email, password = pass) => (await call('POST', '/api/auth/login', null, { email, password })).cookie;
const adm = await login('admin@demo.olympo.test'), sup = await login('supervisora@demo.olympo.test'), ven = await login('vendedora1@demo.olympo.test');
const NONE = '00000000-0000-4000-8000-000000000000';
const statuses = async (who, routes) => Object.fromEntries(await Promise.all(routes.map(async ([m, p]) => [`${m} ${p}`, (await call(m, p, who, {})).status])));
const all = (map, code) => Object.values(map).every((s) => s === code);

// ── Lo que consultan las dos pantallas ──
const READS = [['GET', '/api/athena/settings'], ['GET', '/api/athena/forms'], ['GET', '/api/athena/products'], ['GET', '/api/athena/knowledge'], ['GET', '/api/athena/ads'], ['GET', '/api/athena/meta'],
  ['GET', '/api/athena/lines'], ['GET', '/api/athena/health'], ['GET', '/api/athena/speed'], ['GET', '/api/athena/alerts'], ['GET', '/api/athena/followups']];
// ── Lo que solo hace el administrador ──
const ADMIN_ONLY = [['PUT', '/api/athena/settings'], ['PUT', '/api/athena/meta'], ['PATCH', '/api/athena/meta'], ['DELETE', '/api/athena/meta'], ['PUT', '/api/athena/alerts'], ['POST', '/api/athena/alerts/test'],
  ['PUT', '/api/athena/followups'], ['POST', '/api/athena/lines'], ['PUT', `/api/athena/lines/${NONE}`], ['DELETE', `/api/athena/lines/${NONE}`], ['POST', `/api/athena/lines/${NONE}/ads-backfill`]];
// ── Lo que el supervisor sí puede escribir en el catálogo ──
const CATALOG_WRITES = [['POST', '/api/athena/products'], ['PUT', `/api/athena/products/${NONE}`], ['PATCH', `/api/athena/products/${NONE}`], ['DELETE', `/api/athena/products/${NONE}`],
  ['POST', '/api/athena/knowledge'], ['PUT', `/api/athena/knowledge/${NONE}`], ['DELETE', `/api/athena/knowledge/${NONE}`], ['PUT', '/api/athena/ads'], ['POST', '/api/athena/meta/review'],
  ['POST', `/api/athena/lines/${NONE}/sweep`], ['POST', '/api/athena/shadow/poll']];

let r = await statuses(null, [...READS, ...ADMIN_ONLY, ...CATALOG_WRITES]);
check('sin sesión no se entra a nada de Athena', all(r, 401), r);
r = await statuses(ven, [...READS, ...ADMIN_ONLY, ...CATALOG_WRITES]);
check('la vendedora queda fuera del catálogo y de los ajustes, también entrando directo a la API', all(r, 403), r);
r = await statuses(sup, READS);
check('la supervisora consulta el catálogo y los ajustes', all(r, 200), r);
r = await statuses(adm, READS);
check('el administrador consulta el catálogo y los ajustes', all(r, 200), r);
r = await statuses(sup, ADMIN_ONLY);
check('la supervisora no cambia ajustes, líneas, avisos, retomas ni la conexión con Meta', all(r, 403), r);
r = await statuses(sup, CATALOG_WRITES);
check('a la supervisora no se le niega ninguna acción del catálogo ni las herramientas de línea que ya tenía', Object.values(r).every((s) => s !== 401 && s !== 403), r);
r = await statuses(adm, [...ADMIN_ONLY, ...CATALOG_WRITES]);
check('al administrador no se le niega ninguna acción', Object.values(r).every((s) => s !== 401 && s !== 403), r);

// ── La supervisora encuentra un producto, le cambia la oferta y lo apaga ──
const made = await call('POST', '/api/athena/products', sup, { name: 'Polo de prueba', description: 'Tallas S a XL.', price: 60000, offers: '2 por $110.000' });
check('la supervisora añade un producto', made.status === 200 && Boolean(made.json.id), made.json);
const id = made.json.id;
const before = (await call('GET', '/api/athena/products', sup)).json.products.find((p) => p.id === id);
r = await call('PUT', `/api/athena/products/${id}`, sup, { ...before, offers: '3 por $150.000' });
let after = (await call('GET', '/api/athena/products', sup)).json.products.find((p) => p.id === id);
check('la supervisora edita la oferta y lo demás queda igual', r.status === 200 && after.offers === '3 por $150.000' && after.price === 60000 && after.description === 'Tallas S a XL.', [r.status, after]);
r = await call('PATCH', `/api/athena/products/${id}`, sup, { active: false });
after = (await call('GET', '/api/athena/products', sup)).json.products.find((p) => p.id === id);
check('la supervisora apaga el producto con el interruptor', r.status === 200 && after.active === false && after.offers === '3 por $150.000', [r.status, after]);
const faq = await call('POST', '/api/athena/knowledge', sup, { question: '¿El polo destiñe?', answer: 'No, es de algodón peinado.' });
check('la supervisora añade una pregunta frecuente', faq.status === 200 && Boolean(faq.json.id), faq.json);

// ── El administrador guarda el envío de Bogotá sin perder lo demás ──
const s0 = (await call('GET', '/api/athena/settings', adm)).json.settings;
r = await call('PUT', '/api/athena/settings', adm, { ...s0, shippingCostBogota: 7000, assistantName: 'Valentina' });
const s1 = (await call('GET', '/api/athena/settings', sup)).json.settings;
check('el administrador guarda el envío de Bogotá junto con un cambio pendiente de otra sección', r.status === 200 && s1.shippingCostBogota === 7000 && s1.assistantName === 'Valentina' && s1.shippingCost === s0.shippingCost, [r.status, r.json, s1.shippingCostBogota, s1.assistantName]);
r = await call('PUT', '/api/athena/settings', sup, { ...s1, shippingCostBogota: 1 });
check('la supervisora no puede cambiar el envío de Bogotá', r.status === 403 && (await call('GET', '/api/athena/settings', adm)).json.settings.shippingCostBogota === 7000, r.json);

// ── Otra empresa: solo ve y toca lo suyo ──
const c = await call('POST', '/api/platform/companies', adm, { name: 'Cliente Athena B', timezone: 'America/Bogota', adminName: 'Admin B', adminEmail: 'admin@athenab.test', products: ['athena'] });
check('se crea otra empresa con Athena', c.status === 200 && Boolean(c.json.tempPassword), c.json);
let b = await login('admin@athenab.test', c.json.tempPassword);
await call('POST', '/api/auth/change-password', b, { current: c.json.tempPassword, next: 'clave-athena-b-123' });
b = await login('admin@athenab.test', 'clave-athena-b-123');
r = await statuses(b, READS);
check('la otra empresa entra a su propio catálogo y ajustes', all(r, 200), r);
const bProducts = (await call('GET', '/api/athena/products', b)).json.products;
const bFaqs = (await call('GET', '/api/athena/knowledge', b)).json.items;
check('la otra empresa no ve los productos ni las preguntas de la primera', bProducts.length === 0 && bFaqs.length === 0, [bProducts.length, bFaqs.length]);
const bSettings = (await call('GET', '/api/athena/settings', b)).json.settings;
check('la otra empresa tiene sus propios ajustes', bSettings.shippingCostBogota !== 7000 && bSettings.assistantName !== 'Valentina', [bSettings.shippingCostBogota, bSettings.assistantName]);
r = { put: (await call('PUT', `/api/athena/products/${id}`, b, { ...before, name: 'Tomado' })).status, patch: (await call('PATCH', `/api/athena/products/${id}`, b, { active: true })).status, del: (await call('DELETE', `/api/athena/products/${id}`, b)).status,
  faqPut: (await call('PUT', `/api/athena/knowledge/${faq.json.id}`, b, { question: '¿Tomada?', answer: 'Sí', active: true })).status, faqDel: (await call('DELETE', `/api/athena/knowledge/${faq.json.id}`, b)).status };
after = (await call('GET', '/api/athena/products', sup)).json.products.find((p) => p.id === id);
const faqAfter = (await call('GET', '/api/athena/knowledge', sup)).json.items.find((x) => x.id === faq.json.id);
check('la otra empresa no puede editar, encender ni quitar un producto o una pregunta ajenos', Object.values(r).every((s) => s === 404) && after?.name === 'Polo de prueba' && after.active === false && faqAfter?.question === '¿El polo destiñe?', [r, after?.name, faqAfter?.question]);
const bMade = await call('POST', '/api/athena/products', b, { name: 'Producto de B', price: 1000 });
check('la primera empresa no ve los productos de la otra', bMade.status === 200 && !(await call('GET', '/api/athena/products', adm)).json.products.some((p) => p.id === bMade.json.id));
r = await call('PUT', '/api/athena/settings', b, { ...bSettings, shippingCostBogota: 3000 });
check('guardar los ajustes de una empresa no toca los de la otra', r.status === 200 && (await call('GET', '/api/athena/settings', adm)).json.settings.shippingCostBogota === 7000 && (await call('GET', '/api/athena/settings', b)).json.settings.shippingCostBogota === 3000, r.json);

// ── Quitar: lo hace la supervisora desde la ficha ──
r = await call('DELETE', `/api/athena/products/${id}`, sup);
check('la supervisora quita el producto', r.status === 200 && !(await call('GET', '/api/athena/products', sup)).json.products.some((p) => p.id === id), r.json);
console.log(f ? `\n${f} FALLOS` : '\nTODO OK'); process.exit(f ? 1 : 0);
