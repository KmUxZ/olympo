// Tope diario de chats de Athena: «hoy» es el día de la empresa (medianoche de Colombia), no el del servidor (UTC).
// Usa una base TEMPORAL (DATA_DIR).
const { db } = await import('../../apps/server/src/db/db.ts');
const { countToday, todayStartSql } = await import('../../apps/server/src/athena/shadow.ts');
const { startOfLocalDay } = await import('../../apps/server/src/core/time.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 500)}`); if (!c) f++; };

const company = (await db.query<{ id: string; timezone: string }>(`SELECT id, coalesce(nullif(timezone, ''), 'America/Bogota') AS timezone FROM core_companies ORDER BY created_at LIMIT 1`)).rows[0];
await db.query(`UPDATE core_companies SET timezone = 'America/Bogota' WHERE id = $1`, [company.id]);
const line = (await db.query<{ id: string }>(`INSERT INTO athena_lines (company_id, name, pancake_page_id, shadow_enabled, live_enabled) VALUES ($1, 'Tope', 'waba_tope', true, true) RETURNING id`, [company.id])).rows[0];
const s = { company_id: company.id, id: line.id, timezone: 'America/Bogota' };
const midnight = startOfLocalDay('America/Bogota');
check('la medianoche de Colombia son las 5:00 en UTC', midnight.getUTCHours() === 5 && midnight.getUTCMinutes() === 0, midnight);

let n = 0;
const chat = (at: Date, live = true) => db.query(
  `INSERT INTO athena_conversations (company_id, phone, customer_name, is_shadow, is_live, external_id, status, line_id, created_at) VALUES ($1, $2, '', $3, $4, $5, 'bot', $6, $7)`,
  [company.id, `300555${String(++n).padStart(4, '0')}`, !live, live, `waba_tope_57300555${String(n).padStart(4, '0')}`, line.id, at],
);
await chat(new Date(midnight.getTime() - 60_000)); // 11:59 p. m. de ayer en Colombia
await chat(new Date(midnight.getTime() - 4 * 3600_000)); // 8:00 p. m. de ayer: ya es «hoy» en UTC
await chat(new Date(midnight.getTime() + 60_000)); // 12:01 a. m. de hoy
await chat(new Date(Math.min(Date.now(), midnight.getTime() + 3600_000))); // en la madrugada de hoy
await chat(new Date(midnight.getTime() + 120_000), false); // uno en sombra

check('el tope de en vivo cuenta solo los chats desde la medianoche de Colombia', (await countToday(s, true)) === 2, await countToday(s, true));
check('el de sombra también', (await countToday(s, false)) === 1, await countToday(s, false));
const sqlStart = (await db.query<{ at: Date }>(`SELECT ${todayStartSql('$1')} AS at`, [company.id])).rows[0].at;
check('la pantalla de Ajustes usa la misma medianoche', new Date(sqlStart).getTime() === midnight.getTime(), [sqlStart, midnight]);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
