// Aviso de silencio: la lectura no da error, pero los clientes dejaron de aparecer (1 de enero de 2027, Pancake entregó sus
// chats con más de una hora de atraso). Avisa una vez, no avisa de noche ni donde casi nadie escribe, y cuenta cuando vuelven.
import { createServer } from 'node:http';
const sent: string[] = [];
const server = createServer((req, res) => {
  let body = ''; req.on('data', (d) => (body += d));
  req.on('end', () => { sent.push((JSON.parse(body || '{}') as { text?: string }).text ?? ''); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true,"result":{}}'); });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
Object.assign(process.env, { TELEGRAM_API_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`, TELEGRAM_TOKEN: '123456:tokenDePrueba', TELEGRAM_CHAT: '-100200', ATHENA_SILENCE_HOURS: '0-24' });
delete process.env.TELEGRAM_ALERT_CHAT;
const { db } = await import('../../apps/server/src/db/db.ts');
const health = await import('../../apps/server/src/athena/health.ts');
const alerts = await import('../../apps/server/src/athena/alerts.ts');
const { encryptSecret } = await import('../../apps/server/src/core/secrets.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 500)}`); if (!c) f++; };

const company = (await db.query(`SELECT id FROM core_companies ORDER BY created_at LIMIT 1`)).rows[0].id as string;
const line = async (name: string) => {
  const id = (await db.query(`INSERT INTO athena_lines (company_id, name, pancake_page_id, pancake_token, shadow_enabled, live_enabled, shadow_since, shadow_checked_at)
    VALUES ($1, $2, $3, $4, true, true, now() - interval '9 days', now()) RETURNING id`, [company, name, `waba_${name}`, encryptSecret('token-de-prueba')])).rows[0].id as string;
  const conv = (await db.query(`INSERT INTO athena_conversations (company_id, phone, is_live, external_id, line_id) VALUES ($1, '573000000000', true, $2, $3) RETURNING id`, [company, `waba_${name}_1`, id])).rows[0].id as string;
  return { id, conv };
};
/** Mensajes de clientes repartidos parejo entre hace `from` y hace `to` minutos (contados desde `now`). */
const write = (conv: string, from: number, to: number, count: number, now = new Date()) => db.query(
  `INSERT INTO athena_messages (company_id, conversation_id, role, body, created_at)
   SELECT $1, $2, 'cliente', 'Hola', $3::timestamptz - ($5 + ($4::float - $5) * (i - 0.5) / $6) * interval '1 minute' FROM generate_series(1, $6::int) AS i`, [company, conv, now, from, to, count]);
const clear = (conv: string, minutes: number) => db.query(`DELETE FROM athena_messages WHERE conversation_id = $1 AND created_at > now() - ($2 || ' minutes')::interval`, [conv, String(minutes)]);
const states = async (now?: Date) => { health.forgetUsual(); return Object.fromEntries((await health.silenceOf(company, now)).map((s) => [s.key, s.state])); };
const review = async () => { health.forgetUsual(); return alerts.checkCompany(company); };

// Una línea grande (100 mensajes cada 20 minutos) y una pequeña (3).
const big = await line('Grande'), small = await line('Chica');
check('sin historia no se puede saber: no avisa', (await states()).silencio === 'sin_dato');
for (const [l, per20] of [[big, 100], [small, 3]] as const) {
  await write(l.conv, 380, 20, per20 * 18);
  for (let d = 1; d <= 7; d++) await write(l.conv, d * 1440 + 40, d * 1440 - 20, per20 * 3);
  await write(l.conv, 20, 0, per20);
}
let s = await states();
check('con el movimiento de siempre, todo bien', s.silencio === 'bien' && s[`silencio:${big.id}`] === 'bien', s);
check('y no manda ningún aviso', (await review()) === 0 && sent.length === 0, sent);

await clear(small.conv, 20);
s = await states();
check('una línea pequeña sin mensajes en 20 minutos es normal', s.silencio === 'bien' && s[`silencio:${small.id}`] === 'sin_dato', s);

// La línea grande deja de verse y otra, casi tan grande, sigue: el aviso es de esa línea.
const other = await line('Otra');
await write(other.conv, 380, 20, 1500); for (let d = 1; d <= 7; d++) await write(other.conv, d * 1440 + 40, d * 1440 - 20, 250); await write(other.conv, 20, 0, 80);
await clear(big.conv, 20);
s = await states();
check('si solo una línea grande se calla, el aviso es de esa línea', s.silencio === 'bien' && s[`silencio:${big.id}`] === 'callado' && s[`silencio:${other.id}`] === 'bien', s);

// Se callan todas: un solo aviso.
await clear(other.conv, 20); await write(big.conv, 18, 2, 4);
let n = await review();
check('cuando dejan de verse mensajes, manda un solo aviso por Telegram', n === 1 && sent.length === 1 && /entraron 4 y a esta hora suelen entrar unos 1[78]\d/.test(sent[0]), sent);
n = await review();
check('no lo repite mientras siga igual', n === 0 && sent.length === 1, sent);

// De noche no se sabe si volvieron: el aviso sigue pendiente, no dice «ya volvió».
process.env.ATHENA_SILENCE_HOURS = '0-0';
await clear(big.conv, 20);
s = await states();
check('fuera del horario no avisa', s.silencio === 'sin_dato', s);
await review();
check('y no dice que volvió sin haber visto mensajes', sent.length === 1, sent);
process.env.ATHENA_SILENCE_HOURS = '0-24';
await write(big.conv, 20, 0, 100); await write(other.conv, 20, 0, 80);
await review();
check('cuando vuelven los mensajes, avisa que ya está normal', sent.length === 2 && /Ya volvió a la normalidad/.test(sent[1]), sent);

// Anochecer: entra poco, pero es lo de siempre a esa hora.
await db.query(`DELETE FROM athena_messages WHERE company_id = $1`, [company]);
await write(big.conv, 380, 20, 1800); for (let d = 1; d <= 7; d++) await write(big.conv, d * 1440 + 40, d * 1440 - 20, 12);
s = await states();
check('si a esa hora siempre escriben pocos, no avisa aunque la tarde haya sido fuerte', s.silencio === 'sin_dato', s);

// Horario normal: de 7 a. m. a 10 p. m. en la hora de la empresa.
delete process.env.ATHENA_SILENCE_HOURS;
await db.query(`DELETE FROM athena_messages WHERE company_id = $1`, [company]);
const at = async (hhmm: string) => {
  const t = new Date(`2026-12-20T${hhmm}:00-05:00`);
  await db.query(`DELETE FROM athena_messages WHERE company_id = $1`, [company]);
  await write(big.conv, 380, 20, 1800, t); for (let d = 1; d <= 7; d++) await write(big.conv, d * 1440 + 40, d * 1440 - 20, 300, t);
  return (await states(t)).silencio;
};
const byHour = [await at('02:00'), await at('06:50'), await at('12:00'), await at('21:50'), await at('22:10')];
check('avisa de 7 a. m. a 10 p. m., hora de Colombia', JSON.stringify(byHour) === JSON.stringify(['sin_dato', 'sin_dato', 'callado', 'callado', 'sin_dato']), byHour);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
