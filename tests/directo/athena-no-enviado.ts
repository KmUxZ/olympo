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
check('si después sí salió, ya está contestado', (await unsentReply(await chat([['athena', { turn, sent: false, retake: true }], ['athena', { turn, sent: true }]]))) === null);
check('si una persona le contestó, también', (await unsentReply(await chat([['athena', { turn, sent: false, retake: true }], ['persona', {}]]))) === null);
check('una respuesta que sí salió cierra el turno', (await unansweredAt(await chat([['athena', { turn, sent: true }]]))) === null);
check('y una de prueba o de sombra, que no se envía, también', (await unansweredAt(await chat([['athena', { turn }]]))) === null);
check('solo las fotos que no salieron no cuentan como respuesta fallida', (await unsentReply(await chat([['athena', { images: ['1'], sent: false }]]))) === null);
console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
