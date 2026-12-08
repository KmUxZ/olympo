// Athena · al conectar una línea, lee los anuncios de los chats de los últimos 7 días: así aparecen de una en el catálogo
// sin esperar clientes nuevos. No guarda conversaciones ni usa IA. Usa un Pancake imitado (4199).
// Uso: node athena-anuncios-previos.mjs <credenciales>
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const BASE = 'http://127.0.0.1:4100';
const pass = /cuentas\): (\S+)/.exec(readFileSync(process.argv[2], 'utf8'))[1];
let f = 0; const check = (n, c, x = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 900)}`); if (!c) f++; };
const call = async (m, p, c, b) => { const r = await fetch(BASE + p, { method: m, headers: { ...(m !== 'GET' && m !== 'DELETE' ? { 'content-type': 'application/json' } : {}), ...(c ? { cookie: c } : {}) }, body: m !== 'GET' && m !== 'DELETE' ? JSON.stringify(b ?? {}) : undefined }); return { status: r.status, json: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };
const login = async (who) => (await call('POST', '/api/auth/login', null, { email: `${who}@demo.olympo.test`, password: pass })).cookie;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const daysAgo = (d) => new Date(Date.now() - d * 24 * 3600_000);

// ── Pancake imitado ──
const PAGE = 'waba_previos', TOKEN = 'tok-previos-1234567890';
const stamp = (d) => d.toISOString().replace('Z', '000');
const convs = {}; const updated = {}; let seq = 0; let reads = 0;
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const reply = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
  if (url.searchParams.get('page_access_token') !== TOKEN) return reply(401, { success: false });
  const m = /^\/(v1|v2)\/pages\/([^/]+)\/(users|conversations|conversations\/([^/]+)\/messages)$/.exec(url.pathname);
  if (!m || m[2] !== PAGE) return reply(404, { success: false });
  if (m[3] === 'users') return reply(200, { success: true, users: [] });
  if (m[3] === 'conversations') {
    const since = Number(url.searchParams.get('since')) * 1000;
    return reply(200, { success: true, conversations: Object.entries(updated).filter(([, at]) => at.getTime() >= since).map(([id, at]) => ({ id, type: 'INBOX', updated_at: stamp(at) })) });
  }
  reads++;
  return reply(200, { success: true, messages: convs[decodeURIComponent(m[4])] ?? [] });
}).listen(4199, '127.0.0.1');
/** El cliente escribe en `at`; `code` = el anuncio por el que llegó. */
const write = (conv, message, at, code) => {
  (convs[conv] ??= []).unshift({ id: `m_${++seq}`, message, attachments: code ? [{ type: 'ad_click', url: `https://fb.me/${code}` }] : undefined, inserted_at: stamp(at), from: { id: 'cliente', name: 'Cliente' } });
  updated[conv] = at;
};
write(`${PAGE}_573009990001`, 'Hola, info del reloj', daysAgo(3), 'previo1');
write(`${PAGE}_573009990002`, 'Precio?', daysAgo(6), 'previo2');
write(`${PAGE}_573009990002`, 'Y el envío?', daysAgo(5.9));
write(`${PAGE}_573009990003`, 'Hola', daysAgo(2)); // sin anuncio
write(`${PAGE}_573009990004`, 'Hola, info', daysAgo(9), 'muyviejo'); // de hace más de 7 días

const adm = await login('admin'), sup = await login('supervisora');
const lineOf = async () => (await call('GET', '/api/athena/lines', adm)).json.lines.find((l) => l.pageId === PAGE);
const doneReading = async () => { for (let i = 0; i < 40; i++) { const l = await lineOf(); if (l?.adsBackfill && !l.adsBackfill.startsWith('Leyendo')) return l; await wait(250); } return lineOf(); };

// ── Al conectar la línea ──
let r = await call('POST', '/api/athena/lines', adm, { name: 'Previos', pageId: PAGE, token: TOKEN, adsOnly: true });
check('se conecta la línea para leer anuncios', r.status < 300, r.json);
let line = await doneReading();
check('al conectarla lee los chats de los últimos 7 días', /se revisaron 3 chats; 2 llegaron por 2 anuncios/.test(line?.adsBackfill ?? ''), line?.adsBackfill);
const ads = (await call('GET', '/api/athena/ads', sup)).json.ads;
const ad = (code) => ads.find((a) => a.link === `fb.me/${code}`);
check('sus anuncios ya salen en el catálogo, con la línea', ad('previo1')?.lineName === 'Previos' && ad('previo2')?.lineName === 'Previos' && ad('previo1').chats === 1, [ad('previo1'), ad('previo2')]);
check('no toma los de hace más de 7 días', !ad('muyviejo'));
check('no guarda las conversaciones: solo los anuncios', !((await call('GET', '/api/athena/conversations?view=sombra', sup)).json.conversations ?? []).some((c) => c.phone.includes('300999')));

// ── El botón, para las líneas que ya estaban conectadas ──
check('la supervisora no lo puede usar', (await call('POST', `/api/athena/lines/${line.id}/ads-backfill`, sup)).status === 403);
const before = reads;
r = await call('POST', `/api/athena/lines/${line.id}/ads-backfill`, adm);
check('el administrador lo puede volver a leer', r.status === 200 && r.json.started === true, r.json);
line = await doneReading();
const again = (await call('GET', '/api/athena/ads', sup)).json.ads.find((a) => a.link === 'fb.me/previo1');
check('volver a leer no cuenta dos veces el mismo chat', reads > before && again?.chats === 1 && /2 llegaron por 2 anuncios/.test(line.adsBackfill), [again, line.adsBackfill]);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
