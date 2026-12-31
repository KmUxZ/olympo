// Hoja de novedades de LogiGho: solo se llena «SOLICITUD» vacía, en la pestaña del mes, y nunca una devolución. Google es de mentira.
import { createServer } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';

const T = 'Enero 2027';
const head = [['', '', '', 'CENTRO DE NOVEDADES'], ['FECHA', '# GUIA', 'TIENDA (COMERCIO EN LOGI)', 'CANAL GESTIONADO', 'SOLICITUD', 'OBSERVACIÓN']];
const row = (g: string, s = '') => (s ? ['31/12/2026', g, 'TU COMPRA SEGURA', 'WHATSAPP', s] : ['31/12/2026', g, 'TU COMPRA SEGURA', 'WHATSAPP']);
const tabs: Record<string, string[][]> = {
  Oculta: [...head, row('240000000001')],
  [T]: [...head, row('240000000001', 'PQR'), row('0240000000001'), row('240000000002'), row('240000000003'), row('240000000004'), row('240000000005'), row('999999999999'), row('240000000006')],
  'Diciembre 2026': [...head, row('240000000001')],
};
const writes: { range: string; values: string[][] }[] = [];
let beforeSecondRead: (() => void) | null = null, reads = 0, tokens = 0;
const server = createServer((req, res) => {
  let body = ''; req.on('data', (d) => (body += d));
  req.on('end', () => {
    const url = decodeURIComponent((req.url ?? '').replace(/\+/g, ' '));
    const send = (o: object, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url === '/token') { tokens++; return send({ access_token: 'llave' }); }
    if (req.headers.authorization !== 'Bearer llave') return send({}, 401);
    if (url.includes('values:batchUpdate')) { const { data } = JSON.parse(body); writes.push(...data); return send({}); }
    if (url.includes('?fields=')) return send({ sheets: Object.keys(tabs).map((title) => ({ properties: { title, hidden: title === 'Oculta' } })) });
    const m = /values\/'(.+)'!A(\d+):/.exec(url)!;
    if (m[2] !== '1' && ++reads === 2) beforeSecondRead?.();
    send({ values: tabs[m[1]].slice(Number(m[2]) - 1, m[2] === '1' ? 5 : undefined) });
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
process.env.GOOGLE_TOKEN_URL = `${base}/token`; process.env.GOOGLE_SHEETS_URL = base;

const { db } = await import('../../apps/server/src/db/db.ts');
const { fillRequests } = await import('../../apps/server/src/hermes/request-sheet.ts');
let failures = 0;
const check = (n: string, ok: boolean, extra: unknown = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${n} ${ok ? '' : JSON.stringify(extra)}`); if (!ok) failures++; };
const run = async () => { reads = 0; return fillRequests(() => {}); };

const company = (await db.query<{ id: string; name: string }>(`SELECT id, name FROM core_companies ORDER BY created_at LIMIT 1`)).rows[0];
const order = async (guide: string, choice: string | null, extra: { status?: string; platform?: string; said?: boolean } = {}) => {
  const id = (await db.query(`INSERT INTO hermes_orders (company_id, code, customer_name, phone, address, city, items, total, status, tracking_number, carrier, guide_platform) VALUES ($1, $2, 'Prueba', '573000000000', 'Calle 1', 'Cali', '[]', 1, $3, $4, 'Interrapidísimo', $5) RETURNING id`,
    [company.id, 'H-S' + guide.slice(-4), extra.status ?? 'novedad', guide, extra.platform ?? 'Intento de entrega'])).rows[0].id;
  await db.query(`INSERT INTO hermes_incidents (company_id, order_id, type, description, customer_choice, created_at) VALUES ($1, $2, 'ausente', 'Intento de entrega', $3, now() - interval '2 hours')`, [company.id, id, choice ?? '']);
  if (extra.said) await db.query(`INSERT INTO hermes_messages (company_id, order_id, phone, direction, body) VALUES ($1, $2, '573000000000', 'in', 'Hola')`, [company.id, id]);
};
await order('240000000001', 'reprogramar');
await order('240000000002', 'rechaza');
await order('240000000003', null);
await order('240000000004', null, { said: true });
await order('240000000005', 'reprogramar', { platform: 'Reparto' });
await order('240000000006', 'corrige_direccion');

check('sin configurar no hace nada', (await run()).written.length === 0 && tokens === 0);
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
Object.assign(process.env, { HOJA_NOVEDADES_ID: 'hoja', HOJA_NOVEDADES_EMPRESA: company.name, HOJA_NOVEDADES_MODO: 'prueba', GOOGLE_CUENTA_SERVICIO: JSON.stringify({ client_email: 'a@b.c', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }) });
check('a una fila recién vista le da una pasada de espera', (await run()).proposed.length === 0);
const p = await run();
check('en prueba dice qué pondría y no escribe', p.proposed.join() === '240000000001,240000000003,240000000006' && writes.length === 0, [p, writes]);

process.env.HOJA_NOVEDADES_MODO = 'activo';
beforeSecondRead = () => { tabs[T][9][4] = 'PQR'; }; // alguien llena la última justo antes de escribir
const w = await run();
check('escribe solo donde sigue vacía', w.written.join() === '240000000001,240000000003', w);
check('solo la columna SOLICITUD de la pestaña del mes, con el texto exacto', writes.map((x) => x.range).join() === `'${T}'!E4,'${T}'!E6` && writes.every((x) => x.values[0][0] === 'VOLVER A OFRECER '), writes);
check('queda en el historial del pedido', Number((await db.query(`SELECT count(*) AS n FROM hermes_events WHERE type = 'solicitud_hoja'`)).rows[0].n) === 2);
for (const x of writes) tabs[T][Number(x.range.split('!E')[1]) - 1][4] = x.values[0][0];
beforeSecondRead = null; const before = writes.length;
await run(); await run();
check('no vuelve a escribir, ni devoluciones, ni guías movidas o desconocidas', writes.length === before, writes);
// ── Desde el Claude de la persona: ver, aprobar y escribir ──
const { NOVELTY_TOOLS } = await import('../../apps/server/src/mcp/novelties.ts');
const access = { scope: 'novedades', keyId: 'k', keyName: 'Novedades', companyId: company.id, companyName: company.name, timezone: 'America/Bogota', products: ['hermes'] } as never;
const tool = async (name: string, args: object = {}) => { const t = NOVELTY_TOOLS.find((x) => x.name === name)!; return await t.run(access, t.input.parse(args) as never) as Record<string, any>; };
delete process.env.HOJA_NOVEDADES_MODO;
tabs[T].push(row('240000000001'));
await run(); await run();
check('sin modo no se llena solo', writes.length === before);
const seen = await tool('hoja_ver_solicitudes');
const at = (g: string) => seen.filas.find((x: { guia: string }) => x.guia === g);
check('muestra las vacías con la solicitud sugerida y no escribe', seen.pestana === T && seen.filas_sin_solicitud === 5 && at('240000000001').solicitud_sugerida === 'VOLVER A OFRECER' && at('240000000001').fila === 11 && at('240000000002').solicitud_sugerida === 'DEVOLVER AL REMITENTE' && at('240000000004').solicitud_sugerida === '' && /No está en Hermes/.test(at('999999999999').falta_por_hacer) && writes.length === before, seen);
const out = await tool('hoja_llenar_solicitudes', { solicitudes: [
  { fila: 11, guia: '240000000001', solicitud: 'VOLVER A OFRECER' }, { fila: 5, guia: '240000000002', solicitud: 'DEVOLVER AL REMITENTE' },
  { fila: 7, guia: '240000000004', solicitud: 'PQR' }, { fila: 3, guia: '240000000001', solicitud: 'PQR' }, { fila: 8, guia: '240000000002', solicitud: 'PQR' }] });
check('escribe las aprobadas; no la ya escrita, la de otra guía ni la devolución sin confirmar', out.escritas.map((x: { fila: number }) => x.fila).join() === '11,7' && out.no_se_escribieron.length === 3 && writes.slice(before).map((x) => x.range + x.values[0][0]).join() === `'${T}'!E11VOLVER A OFRECER ,'${T}'!E7PQR`, [out, writes.slice(before)]);
const dev = await tool('hoja_llenar_solicitudes', { solicitudes: [{ fila: 5, guia: '240000000002', solicitud: 'DEVOLVER AL REMITENTE', cliente_confirmo: true }] });
check('la devolución confirmada sí se escribe y queda quién la puso', dev.escritas.length === 1 && writes.at(-1)!.values[0][0] === 'DEVOLVER AL REMITENTE' && (await db.query(`SELECT 1 FROM hermes_events WHERE type = 'solicitud_hoja' AND actor = 'Claude · Novedades' AND detail LIKE '%DEVOLVER%'`)).rows.length === 1, dev);
const total = writes.length;
check('otra empresa no ve ni toca la hoja', /no está conectada/.test(((await NOVELTY_TOOLS.find((x) => x.name === 'hoja_ver_solicitudes')!.run({ ...(access as object), companyName: 'Otra' } as never, {} as never)) as { error: string }).error));
process.env.HOJA_NOVEDADES_MODO = 'activo';
tabs[T][1][4] = 'OTRA COSA'; tabs['Diciembre 2026'][1][4] = 'OTRA COSA';
check('si cambian las columnas avisa y no escribe', await run().then(() => false, (e) => /ya no tiene las columnas/.test(e.message)) && writes.length === total);

server.close();
console.log(failures ? `${failures} fallas` : 'TODO OK');
process.exit(failures ? 1 : 0);
