// Guías cargadas por fuera de Hermes: PDF + Excel → la foto de su guía a cada cliente, aunque Hermes esté en modo simulado.
// Corre con un Pancake de mentira (4199). Todos los datos son inventados.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x)?.slice(0, 600)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', ...(c ? { cookie: c } : {}) }, body: m === 'GET' ? undefined : JSON.stringify(b ?? {}) }); return { status: r.status, json: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] }; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await sleep(200); } return false; };

const PAGE = 'waba_9', TOKEN = 'tok-bueno-1234567890';
const sent = [], convs = {}; let seq = 0;
const pancake = createServer((req, res) => {
  const url = new URL(req.url, 'http://x'); let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const reply = (s, j) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    const m = /\/conversations\/([^/]+)\/messages$/.exec(url.pathname);
    if (!m) return reply(200, { success: true, users: [], conversations: [] });
    const conv = decodeURIComponent(m[1]);
    if (req.method === 'GET') return reply(200, { success: true, messages: convs[conv] ?? [] });
    const b = JSON.parse(body || '{}');
    // Meta rechaza la foto de este cliente: tiene que salir la plantilla de texto.
    if (conv.endsWith('3005550003') && b.template_id === 'tpl_foto') return reply(200, { success: false, message: 'plantilla rechazada' });
    sent.push({ conv, ...b }); reply(200, { success: true, id: `o_${++seq}` });
  });
});
await new Promise((r) => pancake.listen(4199, '127.0.0.1', r));
const to = (p) => sent.filter((x) => x.conv === `${PAGE}_57${p}`);
const login = async (w) => (await call('POST', '/api/auth/login', null, { email: `${w}@demo.olympo.test`, password: pass })).cookie;
const adm = await login('admin'), sup = await login('supervisora');
let r = await call('PUT', '/api/hermes/channel', adm, { pageId: PAGE, token: TOKEN, templates: { hermes_guia: 'tpl_guia', hermes_guia_foto: 'tpl_foto' } });
check('línea conectada y Hermes en modo simulado', r.status === 200 && r.json.driver === 'simulado', r);

const label = (guide, name, city, value) => ['GUIA: ' + guide, 'COD POSTAL: 110111000', name, 'CL 1 # 2 - 3', city, 'COD. POSTAL: 1', 'Valor a cobrar:', '$ ' + value].join(' | ');
const G = (n) => `24006900000${n}`;
const pages = [label(G(1), 'ANA PRUEBA RUIZ RUIZ', 'CALI\\VALL\\COL', '115.800'), label(G(2), 'BETO PRUEBA', 'CALI\\VALL\\COL', '90.000'), label(G(3), 'CARLA PRUEBA', 'CALI\\VALL\\COL', '80.000'),
  label(G(4), 'DORA PRUEBA', 'CALI\\VALL\\COL', '70.000'), label(G(5), 'NADIE CONOCIDO', 'CALI\\VALL\\COL', '10.000'), label(G(6), 'EVA PRUEBA', 'CALI\\VALL\\COL', '50.000')];
const rows = [{ name: 'ANA PRUEBA RUIZ', phone: '3005550001', city: '76001000/CALI/VALLE', total: 115800 }, { name: 'BETO PRUEBA', phone: '3005550002', city: 'CALI/VALLE', total: 90000 }, { name: 'CARLA PRUEBA', phone: '3005550003', city: 'CALI/VALLE', total: 80000 },
  { name: 'DORA PRUEBA', phone: '3005550004', city: 'CALI/VALLE', total: 99999 }, { name: 'EVA PRUEBA', phone: '3005550005', city: 'CALI/VALLE', total: 50000 }, { name: 'EVA PRUEBA', phone: '3005550006', city: 'CALI/VALLE', total: 50000 }];
const preview = () => call('POST', '/api/hermes/notices/guides/preview', adm, { pages, rows });
r = await preview();
check('cruza por nombre y valor', r.status === 200 && r.json.pending.length === 3 && r.json.pending.find((x) => x.guide === G(1))?.phone === '573005550001', r);
check('no adivina: otro valor, desconocido o dos clientes iguales quedan por fuera', r.json.misses.length === 3 && [4, 5, 6].every((n) => r.json.misses.some((m) => m.guide === G(n))), r.json.misses);
check('una supervisora no puede ver ni enviar', (await call('POST', '/api/hermes/notices/guides/preview', sup, { pages, rows })).status === 403 && (await call('POST', '/api/hermes/notices/guides/send', sup, { items: [] })).status === 403);

const jpg = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.from('foto de prueba')]).toString('base64');
const items = r.json.pending.map((x) => ({ guide: x.guide, phone: x.phone, image: jpg }));
check('algo que no es JPG se rechaza', (await call('POST', '/api/hermes/notices/guides/send', adm, { items: [{ ...items[0], image: Buffer.from('hola mundo').toString('base64') }] })).status === 400);
// A Beto se la mandaron a mano desde Pancake.
convs[`${PAGE}_573005550002`] = [{ id: 'm1', message: `Hola Beto, tu guía: ${G(2)}`, inserted_at: new Date().toISOString(), from: { admin_name: 'Vendedora' } }];
const both = await Promise.all([1, 2].map(() => call('POST', '/api/hermes/notices/guides/send', adm, { items })));
check('dos envíos a la vez no repiten', both.every((x) => x.status === 200) && both.reduce((n, x) => n + x.json.queued, 0) === 3, both.map((x) => x.json));
check('salen con Hermes en modo simulado', await until(() => to('3005550001').length && to('3005550003').length), sent);
await sleep(1500);
const a = to('3005550001');
check('Ana recibe una sola plantilla con foto', a.length === 1 && a[0].template_id === 'tpl_foto' && /\/g\/[\w-]{20,}\/foto\.jpg$/.test(a[0].template_params?.HEADER_PARAMS?.IMAGE?.url ?? ''), a);
const img = await fetch(BASE + new URL(a[0].template_params.HEADER_PARAMS.IMAGE.url).pathname);
check('el enlace entrega su foto', img.status === 200 && Buffer.from(await img.arrayBuffer()).toString('base64') === jpg, img.status);
check('una clave inventada no entrega nada', (await fetch(`${BASE}/g/AAAAAAAAAAAAAAAAAAAAAAAA/foto.jpg`)).status === 404);
check('a quien ya la tenía en el chat no se le repite', to('3005550002').length === 0, to('3005550002'));
const c = to('3005550003');
check('si la foto no pasa, sale el texto con el número', c.length === 1 && c[0].template_id === 'tpl_guia' && c[0].template_params.BODY_PARAMS.tracking_number === G(3), c);
r = await preview();
check('al volver a subir los archivos ya no queda nada por enviar', r.json.pending.length === 0 && r.json.already === 3, r.json);
check('Hermes sigue en modo simulado', (await call('GET', '/api/hermes/channel', adm)).json.driver === 'simulado');
pancake.close();
console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
