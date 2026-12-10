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
  hojaDeOficina0000000000002: hoja(['9/12/2026 7:00:00,Athena,Moteros Club,3130000000,,50000']),
};
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://x');
    const sheet = /^\/spreadsheets\/d\/([^/]+)\/gviz\/tq$/.exec(url.pathname)?.[1];
    if (sheet) { res.writeHead(HOJAS[sheet] ? 200 : 404, { 'content-type': 'text/csv; charset=utf-8' }); return res.end(HOJAS[sheet] ?? ''); }
    calls.push({ path: url.pathname, body: Buffer.concat(chunks) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: [] }));
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const TOKEN = '123456:tokenDePrueba';
Object.assign(process.env, { ATHENA_FORMS_URL: base, TELEGRAM_API_URL: base, TELEGRAM_TOKEN: TOKEN, TELEGRAM_CHAT: '-100200', HOJAS_VENTAS: 'hojaDePaisYBogota000000001:42,hojaDeOficina0000000000002' });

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
check('/ventas guarda lo reportado y contesta', await R.handleUpdate(s, msg(3, '/ventas VENTAS BASICO STORE: 4\nVENTAS OULET COLOMBIA: 1', ahora), ahora) === 'ventas' && calls.length === 1 && calls[0].path.endsWith('/sendMessage') && calls[0].body.toString().includes('Anotado: 5 ventas en 2 páginas'), calls.map((c) => c.path));
await R.handleUpdate(s, { update_id: 4, edited_message: msg(3, '/ventas VENTAS BASICO STORE: 2\nVENTAS OULET COLOMBIA: 1', ahora).message }, ahora);
const guardado = (await db.query<{ body: string }>(`SELECT body FROM athena_sales_report_notes`)).rows;
check('si corrigen el mensaje, queda la versión corregida y no dos', guardado.length === 1 && guardado[0].body.includes('STORE: 2'), guardado);

const rep = await R.buildReport(s, ahora);
check('cuenta las ventas de Athena por página, en las dos hojas', JSON.stringify(obj(rep.athena)) === JSON.stringify({ 'The Basic': 2, 'Moteros Club': 1 }), obj(rep.athena));
check('cuenta las de los vendedores juntando las páginas mal escritas', JSON.stringify(obj(rep.sellers)) === JSON.stringify({ 'Basicas Store': 2, 'Outlet Colombia': 1 }), obj(rep.sellers));
check('separa cada hoja, los celulares repetidos, la última fila y el corte', JSON.stringify(rep.bySheet) === JSON.stringify([{ name: 'País y Bogotá', athena: 2, sellers: 3 }, { name: 'Oficina', athena: 1, sellers: 0 }]) && rep.repeated === 1 && rep.lastRow === '17:38' && rep.cut === '5:41 p. m.', rep);
check('trae lo reportado en el grupo', JSON.stringify(obj(rep.reported)) === JSON.stringify({ 'Basicas Store': 2, 'Outlet Colombia': 1 }) && rep.reportedAt === '5:41 p. m.', obj(rep.reported));
check('el pie de la imagen solo lleva cantidades', R.caption(rep) === 'Ventas 9/12 · corte 5:41 p. m.\nAthena 3 · Vendedores 3 · Total 6', R.caption(rep));

const png = await R.drawReport(rep);
if (process.env.REPORTE_PNG) writeFileSync(process.env.REPORTE_PNG, png);
check('dibuja la imagen (PNG de 1440 de ancho)', png.subarray(1, 4).toString() === 'PNG' && png.readUInt32BE(16) === 1440 && png.length > 20_000, png.length);
const sinNotas = await R.drawReport({ ...rep, reported: new Map(), reportedAt: '' });
check('sin reportes de vendedores la imagen sale solo con lo de Athena', sinNotas.subarray(1, 4).toString() === 'PNG' && sinNotas.length !== png.length && R.caption({ ...rep, reported: new Map(), reportedAt: '' }).includes('Athena 3 · Vendedores 0 · Total 3'));
check('los vendedores cuentan por lo reportado en el grupo, no por la hoja', R.caption({ ...rep, reported: new Map([['The Basic', 7]]) }).includes('Athena 3 · Vendedores 7 · Total 10') && R.asText({ ...rep, reported: new Map([['The Basic', 7]]) }).includes('The Basic: 2 / 7 / 9'));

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

delete process.env.TELEGRAM_TOKEN;
check('sin el token queda apagado', R.settings() === null && await R.hourlyTick(t(20, 5)) === false);

server.close();
console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
