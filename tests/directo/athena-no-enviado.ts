// Athena · qué respuesta que no salió por WhatsApp puede retomar sola: las de antes de este cambio no llevan la marca y el
// barrido no las toca, para no escribirles de golpe a clientes viejos.
const { db } = await import('../../apps/server/src/db/db.ts');
const { unsentReply, unansweredAt } = await import('../../apps/server/src/athena/engine.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };
const company = (await db.query(`SELECT id FROM core_companies LIMIT 1`)).rows[0].id;
const at = new Date(Date.now() - 3 * 3_600_000);
let n = 0;
/** Un chat con un mensaje del cliente y lo que pasó después. */
const chat = async (after: [string, object][]) => {
  const id = (await db.query(`INSERT INTO athena_conversations (company_id, phone, is_live, external_id) VALUES ($1, '573000000000', true, $2) RETURNING id`, [company, `waba_x_${++n}`])).rows[0].id;
  await db.query(`INSERT INTO athena_messages (company_id, conversation_id, role, body, created_at) VALUES ($1, $2, 'cliente', 'Hola', $3)`, [company, id, at]);
  for (const [i, [role, meta]] of after.entries()) await db.query(`INSERT INTO athena_messages (company_id, conversation_id, role, body, meta, created_at) VALUES ($1, $2, $3, 'x', $4::jsonb, $5)`, [company, id, role, JSON.stringify(meta), new Date(at.getTime() + (i + 1) * 1000)]);
  return id as string;
};
const turn = at.toISOString();
let u = await unsentReply(await chat([['athena', { turn, sent: false }]]));
check('una falla de antes se reconoce como no enviada, pero el barrido no la retoma', u?.tries === 1 && u.retake === false, u);
u = await unsentReply(await chat([['athena', { turn, sent: false, retake: true }], ['athena', { turn, sent: false, retake: true }]]));
check('una falla nueva sí, y cuenta los intentos', u?.tries === 2 && u.retake === true, u);
u = await unsentReply(await chat([['athena', { turn, sent: false, retake: true }], ['cliente', {}]]));
check('si el cliente siguió escribiendo después de la falla, sigue pendiente', u?.retake === true && u.tries === 0, u);
check('si después sí salió, ya está contestado', (await unsentReply(await chat([['athena', { turn, sent: false, retake: true }], ['athena', { turn, sent: true }]]))) === null);
check('si una persona le contestó, también', (await unsentReply(await chat([['athena', { turn, sent: false, retake: true }], ['persona', {}]]))) === null);
check('una respuesta que sí salió cierra el turno', (await unansweredAt(await chat([['athena', { turn, sent: true }]]))) === null);
check('y una de prueba o de sombra, que no se envía, también', (await unansweredAt(await chat([['athena', { turn }]]))) === null);
check('solo las fotos que no salieron no cuentan como respuesta fallida', (await unsentReply(await chat([['athena', { images: ['1'], sent: false }]]))) === null);
// ── Recordatorios: lo que no salió no es «la última respuesta», así que no se le manda un recordatorio a quien aún espera ──
const { sweepCompany } = await import('../../apps/server/src/athena/followups.ts');
const line = (await db.query(`INSERT INTO athena_lines (company_id, name, pancake_page_id, pancake_token, shadow_enabled, live_enabled) VALUES ($1, 'Recordatorios', 'waba_recordatorios', '', true, true) RETURNING id`, [company])).rows[0].id;
const waiting = await chat([['athena', { turn, sent: false }]]), replied = await chat([['athena', { turn, sent: true }]]);
await db.query(`UPDATE athena_conversations SET line_id = $1 WHERE id = ANY($2)`, [line, [waiting, replied]]);
await sweepCompany(company, { enabled: true, from: '00:00', to: '23:59', since: new Date(Date.now() - 86_400_000).toISOString(), steps: [{ minutes: 60, text: 'RECORDATORIO' }, { minutes: 1260, text: 'OTRO' }] } as never, 'America/Bogota');
const tried = async (id: string) => (await db.query(`SELECT followups_sent AS n FROM athena_conversations WHERE id = $1`, [id])).rows[0].n;
check('al que sí recibió respuesta y se quedó callado le toca el recordatorio', (await tried(replied)) > 0, await tried(replied));
check('al que no le salió la respuesta no', (await tried(waiting)) === 0, await tried(waiting));
console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
