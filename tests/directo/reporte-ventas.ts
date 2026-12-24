// Reporte de ventas en Telegram: cómo se cuentan las hojas y lo que reportan los vendedores, la imagen, los comandos
// del grupo (/ventas y /reporte) y el envío de cada hora. Telegram y las hojas son de mentira: un servidor local.
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const calls: { path: string; body: Buffer }[] = [];
const hoja = (filas: string[]) => ['Marca temporal,VENDEDOR,PÁGINA DE VENTA,CELULAR 1,CELULAR 2,VALOR', ...filas].join('\n');
const HOJAS: Record<string, string> = {
  hojaDePaisYBogota000000001: hoja([
    '9/12/2026 8:05:11,Athena,THE BASIC,3001112233,,99900',
    '9/12/2026 9:15:00,athena,the basic,3001112233,,99900', // mismo celular: cuenta como repetido
    '9/12/2026 10:40:02,Laura,Basico Store,573004445566,3009998877,120000',
    '9/12/2026 17:38:40,Laura,basico  store,3110000000,,120000',
    '9/12/2026 11:00:00,Camilo,Oulet Colombia,3120000000,,80000',
  ]),
  segundaPaisYBogota00000003: hoja(['23/12/2026 21:30:00,Athena,EFFI 1,3140000000,,1', '24/12/2026 10:26:30,Luis,EFFI 2,3150000000,,1']),
  segundaDeOficina0000000004: hoja(['24/12/2026 13:01:04,Javier,EFFI 3,3160000000,,1']),
  hojaDeOficina0000000000002: hoja(['9/12/2026 7:00:00,Athena,Moteros Club,3130000000,,50000']),
};
// Meta de mentira: una cuenta, lo gastado hoy por anuncio, la página de cada anuncio y el nombre de cada página.
const graphCalls: string[] = [];
const consultas: string[] = [];
const META: Record<string, unknown> = {
  '/me/adaccounts': { data: [{ account_id: '111', currency: 'COP' }] },
  '/act_111/insights': { data: [{ ad_id: 'a1', spend: '60000' }, { ad_id: 'a2', spend: '30000.4' }, { ad_id: 'a3', spend: '50000' }, { ad_id: 'a4', spend: '0' }, { ad_id: 'a5', spend: '25000' }] },
  '/p1': { name: 'THE BASIC' }, '/p2': { name: 'Básicas Store' }, '/p3': { name: 'Punto Tenis' },
};
const ADS: Record<string, unknown> = {
  a1: { creative: { effective_object_story_id: 'p1_9' } }, a2: { creative: { object_story_spec: { page_id: 'p1' } } },
  a3: { creative: { effective_object_story_id: 'p2_8' } }, a5: { creative: { object_story_id: 'p3_7' } },
};
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname.startsWith('/graph/')) {
      graphCalls.push(url.pathname + url.search);
      const route = url.pathname.slice('/graph'.length);
      const body = META[route] ?? (route === '/' ? Object.fromEntries((url.searchParams.get('ids') ?? '').split(',').map((id) => [id, ADS[id]])) : undefined);
      const bad = !body || (body as { error?: unknown }).error;
      res.writeHead(bad ? 400 : 200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(body ?? { error: { message: 'no existe', code: 100 } }));
    }
    const sheet = /^\/spreadsheets\/d\/([^/]+)\/gviz\/tq$/.exec(url.pathname)?.[1];
    if (sheet) consultas.push(`${sheet} ${url.searchParams.get('tq')}`);
    if (sheet) { res.writeHead(HOJAS[sheet] ? 200 : 404, { 'content-type': 'text/csv; charset=utf-8' }); return res.end(HOJAS[sheet] ?? ''); }
    calls.push({ path: url.pathname, body: Buffer.concat(chunks) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: [] }));
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const TOKEN = '123456:tokenDePrueba';
Object.assign(process.env, { ATHENA_FORMS_URL: base, TELEGRAM_API_URL: base, TELEGRAM_TOKEN: TOKEN, TELEGRAM_CHAT: '-100200', HOJAS_VENTAS: 'hojaDePaisYBogota000000001:42,hojaDeOficina0000000000002', META_GRAPH_URL: `${base}/graph` });

const R = await import('../../apps/server/src/athena/sales-report.ts');
const { db } = await import('../../apps/server/src/db/db.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };
const obj = (m: Map<string, number>) => Object.fromEntries(m);

// ── Lo que pegan los vendedores ──
const pegado = `/ventas VENTAS THE BASIC: 5\nVENTAS MOTEROS CLUB: 2\nVENTAS PUNTO TENIS:\nVENTAS FEMME 1\nVENTA BASICO STORE: 13 VENTAS OULET COLOMBIA: 14\nVENTAS BASICO STORE: 16`;
const notas = obj(R.readNotes(pegado));
check('suma lo reportado por página y junta las que se escriben distinto', JSON.stringify(notas) === JSON.stringify({ 'The Basic': 5, 'Moteros Club': 2, 'Femme Collection': 1, 'Basicas Store': 29, 'Outlet Colombia': 14 }), notas);
check('un mensaje sin ventas no suma nada', R.readNotes('/ventas hola equipo').size === 0);
const t = (h: number, m: number) => new Date(Date.UTC(2026, 11, 9, h + 5, m));
const tanda = R.lastBatch([{ at: t(12, 0), body: '/ventas VENTAS THE BASIC: 9' }, { at: t(17, 30), body: '/ventas VENTAS THE BASIC: 5' }, { at: t(17, 38), body: '/ventas VENTAS MOTEROS CLUB: 2' }]);
check('solo cuenta la última tanda pegada, no la del mediodía', JSON.stringify(obj(tanda.reported)) === JSON.stringify({ 'The Basic': 5, 'Moteros Club': 2 }) && R.clock(tanda.at!) === '5:38 p. m.', [obj(tanda.reported), tanda.at]);

// ── A qué horas sale solo ──
check('antes de las 6:05 a. m. no sale', R.slotOf(t(6, 4)) === '' && R.slotOf(t(5, 30)) === '');
check('sale de 6:05 a. m. a 10 p. m.', R.slotOf(t(6, 5)) === '2026-12-09 06' && R.slotOf(t(22, 59)) === '2026-12-09 22' && R.slotOf(t(23, 10)) === '');

// ── El reporte ──
const s = R.settings()!;
check('con las tres variables queda encendido', !!s && s.sheets[0].gid === '42' && s.sheets[1].gid === '');
const ahora = t(17, 41);
await db.query(`DELETE FROM athena_sales_report_notes`);
await db.query(`DELETE FROM athena_sales_report_sent`);
const msg = (id: number, text: string, at: Date, chat = -100200) => ({ update_id: id, message: { message_id: id, date: Math.floor(at.getTime() / 1000), text, chat: { id: chat } } });

check('un mensaje de otro grupo no se atiende', await R.handleUpdate(s, msg(1, '/reporte', ahora, -999), ahora) === 'nada' && calls.length === 0, calls.length);
check('un mensaje que no es un comando no se atiende', await R.handleUpdate(s, msg(2, 'hola /reporte', ahora), ahora) === 'nada' && calls.length === 0);
check('/ventas ya no se atiende: ni se guarda ni se contesta', await R.handleUpdate(s, msg(3, '/ventas VENTAS BASICO STORE: 4\nVENTAS OULET COLOMBIA: 1', ahora), ahora) === 'nada' && calls.length === 0, calls.map((c) => c.path));
const guardado = (await db.query(`SELECT 1 FROM athena_sales_report_notes`)).rows;
check('no queda nada guardado del /ventas', guardado.length === 0, guardado);

const rep = await R.buildReport(s, ahora);
check('cuenta las ventas de Athena por página, en las dos hojas', JSON.stringify(obj(rep.athena)) === JSON.stringify({ 'The Basic': 2, 'Moteros Club': 1 }), obj(rep.athena));
check('cuenta las de los vendedores juntando las páginas mal escritas', JSON.stringify(obj(rep.sellers)) === JSON.stringify({ 'Basicas Store': 2, 'Outlet Colombia': 1 }), obj(rep.sellers));
check('separa cada hoja, los celulares repetidos, la última fila y el corte', JSON.stringify(rep.bySheet) === JSON.stringify([{ name: 'País y Bogotá', athena: 2, sellers: 3 }, { name: 'Oficina', athena: 1, sellers: 0 }]) && rep.repeated === 1 && rep.lastRow === '17:38' && rep.cut === '5:41 p. m.', rep);
check('el pie de la imagen solo lleva cantidades', R.caption(rep) === 'Ventas 9/12 · corte 5:41 p. m.\nAthena 3 · Vendedores 3 · Total 6', R.caption(rep));

const png = await R.drawReport(rep);
if (process.env.REPORTE_PNG) writeFileSync(process.env.REPORTE_PNG, png);
check('dibuja la imagen (PNG de 1440 de ancho)', png.subarray(1, 4).toString() === 'PNG' && png.readUInt32BE(16) === 1440 && png.length > 20_000, png.length);
const sinNotas = await R.drawReport({ ...rep, reported: new Map(), reportedAt: '' });
check('sin reportes del grupo la imagen sale igual, con los vendedores de la hoja', sinNotas.subarray(1, 4).toString() === 'PNG' && R.caption({ ...rep, reported: new Map(), reportedAt: '' }).includes('Athena 3 · Vendedores 3 · Total 6'));
check('los vendedores cuentan por la hoja, no por lo reportado en el grupo', R.caption({ ...rep, reported: new Map([['The Basic', 7]]) }).includes('Athena 3 · Vendedores 3 · Total 6') && R.asText({ ...rep, reported: new Map([['The Basic', 7]]) }).includes('The Basic: 2 / 0 / 2'));

// ── /reporte y el envío de cada hora ──
calls.length = 0;
check('/reporte manda la imagen al grupo', await R.handleUpdate(s, msg(5, '/reporte@reporteads_bot', ahora), ahora) === 'reporte' && calls.length === 1 && calls[0].path === `/bot${TOKEN}/sendPhoto` && calls[0].body.includes(Buffer.from('\x89PNG', 'latin1')) && calls[0].body.toString().includes('Athena 3 · Vendedores 3 · Total 6') && calls[0].body.toString().includes('-100200'), calls.map((c) => c.path));
calls.length = 0;
await R.handleUpdate(s, msg(6, '/reporte', t(17, 20)), ahora);
await R.handleUpdate(s, msg(7, '/ventas VENTAS THE BASIC: 1', t(9, 0)), ahora);
check('un comando viejo que Telegram vuelve a entregar no se contesta', calls.length === 0, calls.map((c) => c.path));

check('a la hora manda el reporte', await R.hourlyTick(ahora) === true && calls.length === 1 && calls[0].path.endsWith('/sendPhoto'), calls.map((c) => c.path));
check('en la misma hora no lo repite, ni tras un reinicio', await R.hourlyTick(t(17, 55)) === false && calls.length === 1);
check('a la hora siguiente sale otra vez', await R.hourlyTick(t(18, 5)) === true && calls.length === 2);
check('fuera del horario no sale', await R.hourlyTick(t(23, 30)) === false && calls.length === 2);

// Si la hoja no se puede leer, la casilla de la hora se suelta para volver a intentarlo.
process.env.HOJAS_VENTAS = 'hojaQueNoExiste00000000001,hojaDeOficina0000000000002';
const fallo = await R.hourlyTick(t(19, 5)).then(() => '', (e: Error) => e.message);
const casilla = (await db.query(`SELECT 1 FROM athena_sales_report_sent WHERE slot = '2026-12-09 19'`)).rows.length;
check('si la hoja falla no manda nada y lo reintenta después', fallo === 'hoja_no_legible' && casilla === 0 && calls.length === 2, [fallo, casilla]);
check('el error no lleva el token ni la hoja', !fallo.includes(TOKEN) && !fallo.includes('hojaQueNoExiste'));

// ── Una segunda empresa, en su propio grupo ──
process.env.HOJAS_VENTAS = 'hojaDePaisYBogota000000001:42,hojaDeOficina0000000000002';
check('sin las variables de la segunda empresa solo hay un reporte', R.allSettings().length === 1 && R.settings('_2') === null);
Object.assign(process.env, { TELEGRAM_CHAT_2: '-300400', REPORTE_NOMBRE_2: 'Tienda Dos', HOJAS_VENTAS_2: 'segundaPaisYBogota00000003:7@America/Los_Angeles,segundaDeOficina0000000004:8' });
const dos = R.settings('_2')!;
check('con ellas hay dos, y el principal queda igual', R.allSettings().length === 2 && JSON.stringify(R.settings()) === JSON.stringify(s) && dos.sheets[0].tz === 'America/Los_Angeles' && dos.sheets[1].tz === undefined, R.allSettings());
const n24 = (h: number, m: number) => new Date(Date.UTC(2026, 11, 24, h + 5, m));
consultas.length = 0;
const rep2 = await R.buildReport(dos, n24(13, 54));
check('la hoja en otra zona se pide por el día de Colombia, y la otra igual que siempre', consultas[0].includes(`>= datetime '2026-12-23 21:00:00' and A < datetime '2026-12-24 21:00:00'`) && consultas[1].includes(`>= datetime '2026-12-24 00:00:00' and A < datetime '2026-12-25 00:00:00'`), consultas);
check('cuenta la segunda empresa aparte, con la última venta en hora de Colombia', R.caption(rep2) === 'Ventas Tienda Dos 24/12 · corte 1:54 p. m.\nAthena 1 · Vendedores 2 · Total 3' && rep2.lastRow === '13:26' && rep2.spend === null, rep2);
check('una zona mal escrita apaga solo ese reporte', (() => { const v = process.env.HOJAS_VENTAS_2; process.env.HOJAS_VENTAS_2 = v!.replace('Los_Angeles', 'Los_Angelitos'); const n = R.allSettings().length; process.env.HOJAS_VENTAS_2 = v; return n === 1; })());
calls.length = 0;
const pide = msg(20, '/reporte', n24(13, 54), -300400);
check('/reporte en el segundo grupo contesta solo ahí', await R.handleUpdate(s, pide, n24(13, 54)) === 'nada' && await R.handleUpdate(dos, pide, n24(13, 54)) === 'reporte' && calls.length === 1 && calls[0].body.toString().includes('-300400') && !calls[0].body.toString().includes('-100200'));
calls.length = 0;
await Promise.all([R.sendReport(s, n24(14, 0)), R.sendReport(dos, n24(14, 0))]);
check('si se piden a la vez, cada grupo recibe el suyo', calls.length === 2 && ['-100200', '-300400'].every((g) => calls.filter((c) => c.body.toString().includes(g)).length === 1));
calls.length = 0;
check('a la hora salen los dos, una sola vez', await R.hourlyTick(n24(14, 5)) === true && calls.length === 2 && await R.hourlyTick(n24(14, 9)) === false && calls.length === 2, calls.length);
process.env.HOJAS_VENTAS = 'hojaQueNoExiste00000000001,hojaDeOficina0000000000002';
calls.length = 0;
const falla1 = await R.hourlyTick(n24(15, 5)).then(() => '', (e: Error) => e.message);
check('si una empresa falla, la otra recibe el suyo', falla1 === 'hoja_no_legible' && calls.length === 1 && calls[0].body.toString().includes('-300400'), [falla1, calls.length]);
for (const k of ['TELEGRAM_CHAT_2', 'REPORTE_NOMBRE_2', 'HOJAS_VENTAS_2']) delete process.env[k];

delete process.env.TELEGRAM_TOKEN;
check('sin el token queda apagado', R.settings() === null && await R.hourlyTick(t(20, 5)) === false);

// ── Costo por venta con Meta ──
check('el gasto pasa a la página del reporte sin importar tildes ni mayúsculas, y la que no casa queda con su nombre',
  JSON.stringify(obj(R.spendOnPages([{ pageId: '1', name: 'THE BASIC', spend: 10 }, { pageId: '2', name: 'básicas  store', spend: 5 }, { pageId: '3', name: 'Moteros Club Oficial', spend: 4 }, { pageId: '4', name: 'Otra Tienda', spend: 1 }], ['The Basic', 'Basicas Store', 'Moteros Club'])))
    === JSON.stringify({ 'The Basic': 10, 'Basicas Store': 5, 'Moteros Club': 4, 'Otra Tienda': 1 }));
check('los pesos van con punto de mil y sin decimales', R.money(1234567.6) === '$1.234.568' && R.money(950) === '$950' && R.money(12, 'USD') === '12 USD');
check('sin Meta conectado el reporte sale igual, sin costo', rep.spend === null && !R.caption(rep).includes('Gasto'), rep.spend);

const { encryptSecret } = await import('../../apps/server/src/core/secrets.ts');
const companyId = (await db.query(`SELECT id FROM core_companies ORDER BY created_at LIMIT 1`)).rows[0].id as string;
const antes = (await db.query(`SELECT * FROM athena_meta WHERE company_id = $1`, [companyId])).rows[0] as Record<string, unknown> | undefined;
await db.query(`DELETE FROM athena_meta WHERE company_id = $1`, [companyId]);
await db.query(`INSERT INTO athena_meta (company_id, token, user_name, accounts, status) VALUES ($1, $2, 'prueba', 1, '')`, [companyId, encryptSecret('tokenMeta')]);
process.env.REPORTE_EMPRESA = companyId;
try {
  const conMeta = await R.buildReport(s, ahora);
  check('suma el gasto de hoy por página: dos anuncios de The Basic, uno de Basicas Store y uno de una página sin ventas',
    JSON.stringify(obj(conMeta.spend?.byPage ?? new Map())) === JSON.stringify({ 'The Basic': 90000.4, 'Basicas Store': 50000, 'Punto Tenis': 25000 }) && conMeta.spend?.total === 165000.4 && conMeta.spend?.error === '', conMeta.spend && { ...conMeta.spend, byPage: obj(conMeta.spend.byPage) });
  check('lee el gasto solo del día del reporte', graphCalls.some((c) => c.includes('/act_111/insights') && decodeURIComponent(c).includes('"since":"2026-12-09","until":"2026-12-09"')), graphCalls);
  check('el costo por venta es el gasto de la página entre sus ventas', R.costOf(conMeta, 'The Basic') === '$45.000' && R.costOf(conMeta, 'Basicas Store') === '$25.000', [R.costOf(conMeta, 'The Basic'), R.costOf(conMeta, 'Basicas Store')]);
  check('una página que gastó sin vender se ve, y una que no gastó queda vacía', R.costOf(conMeta, 'Punto Tenis') === 'sin ventas' && R.costOf(conMeta, 'Moteros Club') === '' && R.asText(conMeta).includes('Punto Tenis: 0 / 0 / 0 / sin ventas'), R.asText(conMeta));
  check('el pie trae el gasto y el costo por venta del día', R.caption(conMeta) === 'Ventas 9/12 · corte 5:41 p. m.\nAthena 3 · Vendedores 3 · Total 6\nGasto Meta $165.000 · Costo por venta $27.500', R.caption(conMeta));
  const conCosto = await R.drawReport(conMeta);
  if (process.env.REPORTE_PNG) writeFileSync(process.env.REPORTE_PNG.replace(/\.png$/, '-costo.png'), conCosto);
  check('dibuja la imagen con la columna de costo', conCosto.subarray(1, 4).toString() === 'PNG' && conCosto.length > 20_000);
  const leidos = graphCalls.filter((c) => c.startsWith('/graph/?')).length;
  await R.buildReport(s, ahora);
  check('la página de cada anuncio se pregunta una sola vez', leidos === 1 && graphCalls.filter((c) => c.startsWith('/graph/?')).length === 1, graphCalls);

  // Meta pide esperar en una cuenta ya leída hoy y en otra que todavía no se había podido leer.
  const bien = META['/act_111/insights'];
  META['/me/adaccounts'] = { data: [{ account_id: '111', currency: 'COP' }, { account_id: '222', currency: 'COP' }] };
  META['/act_111/insights'] = { error: { message: 'There have been too many calls to this ad-account. Wait a bit and try again.', code: 80004, type: 'OAuthException' } };
  META['/act_222/insights'] = { error: { message: 'User request limit reached', code: 17 } };
  const espera = await R.buildReport(s, ahora);
  check('si Meta pide esperar, usa el último gasto leído de esa cuenta y no quita el costo', espera.spend?.error === '' && espera.spend?.total === 165000.4 && R.costOf(espera, 'The Basic') === '$45.000', espera.spend && { ...espera.spend, byPage: obj(espera.spend.byPage) });
  check('…y lo avisa al pie: qué cuenta va con el gasto de antes y cuál quedó sin leer', /^1 cuenta\(s\) con el gasto de las \d+:\d\d [ap]\. m\. y 1 cuenta\(s\) sin leer: Meta pidió esperar$/.test(espera.spend?.note ?? '') && (await R.drawReport(espera)).subarray(1, 4).toString() === 'PNG', espera.spend?.note);
  META['/act_111/insights'] = bien;
  delete META['/act_222/insights'];
  META['/me/adaccounts'] = { data: [{ account_id: '111', currency: 'COP' }] };
  const otraVez = await R.buildReport(s, ahora);
  check('cuando Meta vuelve a responder, el gasto sale al día y sin aviso', otraVez.spend?.note === '' && otraVez.spend?.total === 165000.4, otraVez.spend?.note);

  META['/act_111/insights'] = { error: { message: 'Error validating access token', code: 190 } };
  const caido = await R.buildReport(s, ahora);
  check('si Meta falla el reporte sale igual, sin costo y con el aviso', !!caido.spend?.error && R.caption(caido).startsWith('Ventas 9/12 · corte 5:41 p. m.\nAthena 3 · Vendedores 3 · Total 6\nSin costo por venta: ') && (await R.drawReport(caido)).subarray(1, 4).toString() === 'PNG', caido.spend);
  delete process.env.REPORTE_EMPRESA;
  await db.query(`UPDATE athena_meta SET failing_since = now(), status = 'Meta no aceptó el permiso' WHERE company_id = $1`, [companyId]);
  const desconectado = await R.buildReport(s, ahora);
  check('con Meta conectado pero caído, el reporte dice por qué no hay costo', /Meta está desconectado/.test(desconectado.spend?.error ?? '') && R.caption(desconectado).includes('Sin costo por venta: Meta está desconectado'), desconectado.spend);
} finally {
  await db.query(`DELETE FROM athena_meta WHERE company_id = $1`, [companyId]);
  await db.query(`DELETE FROM athena_meta_pages WHERE company_id = $1 AND page_id IN ('p1', 'p2', 'p3')`, [companyId]);
  if (antes) {
    const cols = Object.keys(antes);
    await db.query(`INSERT INTO athena_meta (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((c) => antes[c]));
  }
  delete process.env.REPORTE_EMPRESA;
}

server.close();
console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
