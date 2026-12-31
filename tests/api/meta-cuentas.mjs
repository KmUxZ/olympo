// Meta con varias cuentas publicitarias: se leen completas, una bloqueada no tumba las demás, se avisa la que el permiso
// ya no alcanza, y un bloqueo que Meta quita se arregla solo.
// Usa un Meta imitado (4194), enlaces cortos imitados (4195), un Pancake imitado (4199) y una IA imitada (4200).
// Uso: node meta-cuentas.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 900)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const body = m !== 'GET' && m !== 'DELETE'; const r = await fetch(BASE + p, { method: m, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(250); } return false; };
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

// ── Meta imitado ──
const ad = (id, story, page = '10001') => ({ id, body: `12 bóxers por $99.900 (${id})`, title: '', effective_object_story_id: `${page}_${story}` });
const creatives = { 111: [ad('a1', '122150000001111111'), ad('a2', '122150000002222222'), ad('a3', '122150000003333333')], 222: [ad('b1', '122160000001444444', '20002')] };
let accounts = ['111', '222'];
const denied = new Set();
let blocked = false, deprecated = 0;
const NO = { error: { message: 'API access blocked.', type: 'OAuthException', code: 200 } };
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (blocked) return json(res, 400, NO);
  if (url.pathname === '/me') return json(res, 200, { id: '900', name: 'Dueño Prueba' });
  if (url.pathname === '/me/adaccounts') return json(res, 200, { data: accounts.map((id) => ({ account_id: id, id: `act_${id}` })) });
  if (url.pathname === '/debug_token') return json(res, 200, { data: {} });
  const m = /^\/act_(\d+)\/(adcreatives|promote_pages)$/.exec(url.pathname);
  // Lo que Meta responde al preguntarle por un enlace viejo: dice «OAuthException», pero el permiso está bien.
  if (!m) { deprecated++; return json(res, 400, { error: { message: '(#12) singular statuses API is deprecated', type: 'OAuthException', code: 12 } }); }
  if (denied.has(m[1])) return json(res, 400, NO);
  if (m[2] === 'promote_pages') return json(res, 200, { data: [] });
  // De a dos por página.
  const all = creatives[m[1]], from = Number(url.searchParams.get('after') || 0), next = String(from + 2);
  json(res, 200, { data: all.slice(from, from + 2), paging: { cursors: { after: next }, ...(from + 2 < all.length ? { next: 'https://graph.test/next' } : {}) } });
}).listen(4194, '127.0.0.1');

const SHORT = {
  uno: 'story_fbid=122150000001111111&id=61500000000001',
  dos: 'story_fbid=122160000001444444&id=61500000000002',
  fondo: 'story_fbid=122150000009555555&id=61500000000001',
  otra: 'story_fbid=122160000009666666&id=61500000000002',
  codigo: 'story_fbid=pfbid0NoSeSabe&id=61500000000001',
};
createServer((req, res) => {
  const to = SHORT[req.url.slice(1)];
  res.writeHead(to ? 302 : 404, to ? { location: `https://www.facebook.com/story.php?${to}` } : {});
  res.end();
}).listen(4195, '127.0.0.1');

// ── Pancake imitado ──
const PG = 'waba_cuentas', TOKEN = 'tok-cuentas-1234567890';
const stamp = (d = new Date()) => d.toISOString().replace('Z', '000');
const convs = {}, updated = {}; let seq = 0;
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const m = /\/pages\/([^/]+)\/(users|conversations|conversations\/([^/]+)\/messages)$/.exec(url.pathname);
  if (!m || m[1] !== PG) return json(res, 401, { success: false });
  if (m[2] === 'users') return json(res, 200, { success: true, users: [] });
  if (m[2] === 'conversations') return json(res, 200, { success: true, conversations: Object.entries(updated).filter(([, at]) => at.getTime() >= Number(url.searchParams.get('since')) * 1000).map(([id, at]) => ({ id, type: 'INBOX', updated_at: stamp(at) })) });
  json(res, 200, { success: true, messages: convs[decodeURIComponent(m[3])] ?? [] });
}).listen(4199, '127.0.0.1');
const write = (phone, code) => {
  const conv = `${PG}_${phone}`;
  (convs[conv] ??= []).unshift({ id: `m_${++seq}`, message: 'Hola, quiero información', attachments: [{ type: 'ad_click', url: `https://fb.me/${code}` }], inserted_at: stamp(), from: { id: 'cliente', name: 'Cliente' } });
  updated[conv] = new Date();
};

// ── IA imitada: todo anuncio con texto es del único producto ──
createServer((req, res) => {
  req.resume();
  req.on('end', () => json(res, 200, { id: 'msg', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: '{"producto": 1, "pagina": "", "seguridad": "alta", "nuevo": null, "motivo": "Son bóxers"}' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } }));
}).listen(4200, '127.0.0.1');

const adm = (await call('POST', '/api/auth/login', null, { email: 'admin@demo.olympo.test', password: pass })).cookie;
const meta = async () => (await call('GET', '/api/athena/meta', adm)).json.meta;
const adOf = async (code) => (await call('GET', '/api/athena/ads', adm)).json.ads.find((a) => a.link === `fb.me/${code}`);
const poll = async () => { for (;;) { const j = (await call('POST', '/api/athena/shadow/poll', adm, {})).json; if (j.status !== 'ocupado') return j; await wait(300); } };
const review = async () => { await until(async () => !(await meta()).reviewing); await call('POST', '/api/athena/meta/review', adm, {}); await until(async () => !(await meta()).reviewing); return meta(); };

const boxer = (await call('POST', '/api/athena/products', adm, { name: 'Combo de bóxers', price: 99900, formPage: 'King Boxer' })).json.id;
await call('POST', '/api/athena/lines', adm, { name: 'Tienda', pageId: PG, token: TOKEN, adsOnly: true });
await wait(1100);
write('573002000001', 'uno');
write('573002000002', 'dos');
await poll();
await call('PUT', '/api/athena/meta', adm, { token: 'EAApruebaCuentas1234567890' });
await until(async () => !(await meta()).reviewing);
check('lee las dos cuentas y asigna los anuncios', (await adOf('uno'))?.productId === boxer && (await adOf('dos'))?.productId === boxer && (await meta()).ads === 4, [await meta(), await adOf('uno'), await adOf('dos')]);
check('con todas las cuentas a la vista no avisa nada', (await meta()).lostAccounts.length === 0, await meta());

// ── Un anuncio que Meta entrega al final, después de los que ya se conocían ──
creatives[111].push(ad('a9', '122150000009555555'));
write('573002000003', 'fondo');
await poll();
await until(async () => (await adOf('fondo'))?.info);
check('la lectura rápida no lo alcanza a ver', !(await adOf('fondo'))?.productId, await adOf('fondo'));
let m = await review();
check('la lectura completa recorre toda la cuenta y lo asigna', m.ads === 5 && (await adOf('fondo'))?.productId === boxer, [m, await adOf('fondo')]);

// ── Un error que no es del permiso ──
write('573002000004', 'codigo');
await poll();
await until(async () => (await adOf('codigo'))?.info);
const c = await adOf('codigo');
check('un «OAuthException» que no es del permiso no se anota como permiso vencido', deprecated > 0 && /deprecated/.test(c?.info?.reason ?? '') && !/no aceptó el permiso/.test(c.info.reason), c);

// ── Una cuenta bloqueada ──
denied.add('222');
creatives[111].push(ad('a10', '122150000010777777'));
m = await review();
check('una cuenta bloqueada no tumba la lectura de las demás', !m.failing && m.ads === 6, m);
denied.delete('222');

// ── El permiso deja de alcanzar una cuenta ──
accounts = ['111'];
write('573002000005', 'otra');
write('573002000006', 'otra');
await poll();
m = await review();
check('avisa la cuenta que ya no alcanza y cuántos clientes siguen llegando por ella', m.lostAccounts.length === 1 && m.lostAccounts[0].id === '222' && m.lostAccounts[0].chats === 2, m);
const w = (await call('GET', '/api/athena/health', adm)).json.warnings;
check('y también en la salud de Athena', w.some((x) => /cuenta/.test(x) && /222/.test(x)), w);
accounts = ['111', '222'];
creatives[222].push(ad('b9', '122160000009666666', '20002'));
m = await review();
check('al recuperar el acceso, el aviso se quita y el anuncio queda asignado', m.lostAccounts.length === 0 && (await adOf('otra'))?.productId === boxer, [m, await adOf('otra')]);

// ── Meta bloquea todo y después lo quita ──
blocked = true;
m = await review();
check('si Meta bloquea el permiso entero, queda marcado', m.failing === true, m);
blocked = false;
check('cuando Meta lo desbloquea, vuelve a funcionar solo', await until(async () => !(await meta()).failing, 25000), await meta());

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
