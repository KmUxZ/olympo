// Argos · intensidad: segundos con teclado o ratón sobre el tiempo trabajado. Prueba directa contra la base temporal.
// El caso que la motivó: quien toca el ratón una vez por minuto salía con «100 % con actividad», igual que quien trabaja sin parar.
const { db } = await import('../../apps/server/src/db/db.ts');
const { computeSummary } = await import('../../apps/server/src/argos/summary.ts');
const { intensityOf } = await import('../../apps/server/src/argos/dashboard.routes.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 500)}`); if (!c) f++; };

const MIN = 60_000;
const users = (await db.query(`SELECT id, company_id, team_id FROM core_users WHERE email LIKE 'vendedora%@demo.olympo.test' ORDER BY email`)).rows;
const tools = (await db.query(`SELECT id FROM argos_tools WHERE company_id = $1 ORDER BY name`, [users[0].company_id])).rows;
const start = Math.floor((Date.now() - 3 * 3_600_000) / MIN) * MIN;

/** Turno cerrado de `minutes` minutos; `perMinute(i)` dice cuántos segundos activos hubo en cada herramienta ese minuto. */
async function shift(user: any, minutes: number, perMinute: (i: number) => number[], pause?: [number, number]) {
  const s = (await db.query(`INSERT INTO argos_shifts (company_id, user_id, team_id, status, started_at, ended_at, end_reason) VALUES ($1,$2,$3,'ended',$4,$5,'usuario') RETURNING *`,
    [user.company_id, user.id, user.team_id, new Date(start), new Date(start + minutes * MIN)])).rows[0];
  for (let i = 0; i < minutes; i++) {
    const at = new Date(start + i * MIN);
    await db.query(`INSERT INTO argos_presence_minutes (shift_id, minute_start, company_id, user_id, system_state) VALUES ($1,$2,$3,$4,'active')`, [s.id, at, user.company_id, user.id]);
    for (const [t, secs] of perMinute(i).entries()) {
      if (secs > 0) await db.query(`INSERT INTO argos_activity_minutes (shift_id, minute_start, tool_id, company_id, user_id, focus_seconds, active_seconds) VALUES ($1,$2,$3,$4,$5,60,$6)`, [s.id, at, tools[t].id, user.company_id, user.id, secs]);
    }
  }
  if (pause) await db.query(`INSERT INTO argos_breaks (company_id, shift_id, user_id, reason, started_at, ended_at) VALUES ($1,$2,$3,'almuerzo',$4,$5)`, [user.company_id, s.id, user.id, new Date(start + pause[0] * MIN), new Date(start + pause[1] * MIN)]);
  return computeSummary(db, s);
}
const pct = (s: { activeSeconds?: number; observedMinutes: number; noActivityMinutes: number; noDataMinutes: number }) => Math.round(((s.activeSeconds ?? 0) / ((s.observedMinutes + s.noActivityMinutes + s.noDataMinutes) * 60)) * 100);

// Mueve el ratón unos segundos en cada minuto.
const light = await shift(users[0], 20, () => [6]);
check('quien toca el equipo 6 s por minuto sigue con todos los minutos «con actividad»', light.observedMinutes === 20 && light.noActivityMinutes === 0, light);
check('…pero su tiempo activo es 20 %: cada minuto cuenta en proporción a medio minuto de uso', light.activeSeconds === 240 && pct(light) === 20 && light.activeRule === 30, [light.activeSeconds, pct(light)]);

// Trabaja de corrido.
const heavy = await shift(users[1], 20, () => [54]);
check('quien trabaja de corrido tiene la misma «actividad» y 100 % de tiempo activo', heavy.observedMinutes === 20 && heavy.activeSeconds === 1200 && pct(heavy) === 100, [heavy.activeSeconds, pct(heavy)]);
// Ritmo normal de chat: escribe unos 35 s de cada minuto y el resto lee.
const normal = await shift(users[3] ?? users[1], 20, (i) => [i % 4 === 3 ? 15 : 35]);
check('un ritmo normal de chat (35 s de uso por minuto, con algún minuto flojo) queda cerca de 90 %', pct(normal) === 88, [normal.activeSeconds, pct(normal)]);

// Dos herramientas a la vez no pueden sumar más de 60 s en un minuto; la pausa no cuenta ni arriba ni abajo.
const mixed = await shift(users[2], 20, (i) => (i < 10 ? [50, 40] : i < 15 ? [30] : [0]), [10, 15]);
check('un minuto nunca suma más de 60 s, aunque haya dos herramientas', mixed.activeSeconds === 600, mixed.activeSeconds);
check('la pausa no entra en la intensidad', mixed.breakMinutes === 5 && mixed.observedMinutes === 10 && mixed.noActivityMinutes === 5 && pct(mixed) === 67, [mixed.breakMinutes, mixed.observedMinutes, mixed.noActivityMinutes, pct(mixed)]);

// Cálculo en vivo del tablero.
check('en vivo: 30 min trabajados con 900 s activos son 50 %', intensityOf(900, 30 * MIN) === 50);
check('en vivo: nunca pasa de 100 % ni baja de 0 %', intensityOf(99_999, 10 * MIN) === 100 && intensityOf(0, 10 * MIN) === 0);
check('en vivo: antes del primer minuto no se muestra', intensityOf(10, 30_000) === null);

// Turnos anteriores a esta medida: el dato se completa desde la actividad guardada.
const old = (await db.query(`INSERT INTO argos_shifts (company_id, user_id, team_id, status, started_at, ended_at, end_reason, summary) VALUES ($1,$2,$3,'ended', now() - interval '2 days', now() - interval '47 hours','usuario','{"observedMinutes":2,"noActivityMinutes":0,"noDataMinutes":0,"breakMinutes":0}'::jsonb) RETURNING id`,
  [users[0].company_id, users[0].id, users[0].team_id])).rows[0];
for (const [i, secs] of [[0, 30], [1, 45]]) await db.query(`INSERT INTO argos_activity_minutes (shift_id, minute_start, tool_id, company_id, user_id, focus_seconds, active_seconds) VALUES ($1, date_trunc('minute', now() - interval '2 days') + ($2 || ' minutes')::interval, $3,$4,$5,60,$6)`, [old.id, String(i), tools[0].id, users[0].company_id, users[0].id, secs]);
const { readFileSync } = await import('node:fs');
const { fileURLToPath } = await import('node:url');
await db.query(readFileSync(fileURLToPath(new URL('../../apps/server/src/db/migrations/031_argos_intensidad.sql', import.meta.url)), 'utf8'));
const filled = (await db.query(`SELECT summary FROM argos_shifts WHERE id = $1`, [old.id])).rows[0].summary;
check('los turnos ya cerrados reciben su intensidad desde la actividad guardada', filled.activeSeconds === 75 && filled.observedMinutes === 2, filled);

// Los turnos cerrados con la regla anterior se recalculan una vez con la nueva.
const { refreshOldSummaries } = await import('../../apps/server/src/argos/jobs.ts');
await refreshOldSummaries();
const redone = (await db.query(`SELECT summary FROM argos_shifts WHERE id = $1`, [old.id])).rows[0].summary;
check('un turno cerrado con la regla anterior se recalcula con la nueva', redone.activeSeconds === 120 && redone.activeRule === 30, redone);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
await db.close();
process.exit(f ? 1 : 0);
