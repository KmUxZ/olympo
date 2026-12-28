// Barrido por turnos: a qué hora le toca a cada línea, en la hora local de la empresa (Colombia, UTC−5).
const { lastSweepSlot, sweepDue } = await import('../../apps/server/src/athena/shadow.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

const TURNOS = ['06:00', '10:00', '14:00', '18:00', '22:00'];
const TZ = 'America/Bogota';
let at = lastSweepSlot(TURNOS, TZ, new Date('2026-12-07T15:30:00Z')); // 10:30 en Colombia
check('a las 10:30 el último barrido es el de las 10:00', at?.toISOString() === '2026-12-07T15:00:00.000Z', at);
at = lastSweepSlot(TURNOS, TZ, new Date('2026-12-07T15:00:00Z')); // 10:00 en punto
check('a las 10:00 en punto ya cuenta el de las 10:00', at?.toISOString() === '2026-12-07T15:00:00.000Z', at);
at = lastSweepSlot(TURNOS, TZ, new Date('2026-12-07T10:00:00Z')); // 05:00 en Colombia
check('de madrugada el último es el de las 22:00 de ayer', at?.toISOString() === '2026-12-07T03:00:00.000Z', at);
at = lastSweepSlot(['6:00'], TZ, new Date('2026-12-07T11:05:00Z')); // 06:05
check('acepta la hora sin el cero adelante', at?.toISOString() === '2026-12-07T11:00:00.000Z', at);
check('sin horas no hay barrido', lastSweepSlot([], TZ, new Date()) === null);
check('una hora mal escrita se ignora', lastSweepSlot(['nada', '99'], TZ, new Date()) === null);

// Barrido al empezar el horario y al prender Athena: primero los que quedaron esperando.
const T = (iso: string) => new Date(iso);
let due = sweepDue({ live_from: '06:00', live_to: '23:59', timezone: TZ, sweep_done_at: T('2026-12-07T02:00:00Z') }, T('2026-12-07T11:01:00Z')); // 06:01
check('al empezar el horario (6:00) le toca un barrido', due?.at.toISOString() === '2026-12-07T11:00:00.000Z' && /al empezar el horario \(06:00\)/.test(due.label), due);
due = sweepDue({ live_from: '06:00', live_to: '23:59', timezone: TZ, sweep_done_at: T('2026-12-07T11:00:30Z') }, T('2026-12-07T11:05:00Z'));
check('ya barrido a esa hora, no se repite', due === null, due);
due = sweepDue({ live_from: '', live_to: '', timezone: TZ, live_since: T('2026-12-07T16:00:00Z'), sweep_done_at: T('2026-12-07T11:00:00Z') }, T('2026-12-07T16:00:40Z'));
check('al prender Athena le toca un barrido aunque no tenga horas', due?.at.toISOString() === '2026-12-07T16:00:00.000Z' && due.label === 'Barrido al prender Athena', due);
due = sweepDue({ live_from: '', live_to: '', timezone: TZ, live_since: T('2026-12-07T16:00:00Z'), sweep_done_at: T('2026-12-07T16:00:20Z') }, T('2026-12-07T16:01:00Z'));
check('y una sola vez', due === null, due);
due = sweepDue({ live_from: '14:00', live_to: '23:59', timezone: TZ, live_since: T('2026-12-07T15:00:00Z'), sweep_done_at: null }, T('2026-12-07T15:00:30Z')); // 10:00, fuera de horario
check('fuera del horario de Athena no se barre (le toca al equipo)', due === null, due);
due = sweepDue({ sweep_times: ['06:00'], live_from: '06:00', live_to: '23:59', timezone: TZ, sweep_done_at: null }, T('2026-12-07T11:01:00Z'));
check('si la hora de barrido es la misma de empezar, sale como barrido de esa hora', due?.label === 'Barrido de las 06:00', due);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
