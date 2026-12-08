// Barrido por turnos: a qué hora le toca a cada línea, en la hora local de la empresa (Colombia, UTC−5).
const { lastSweepSlot } = await import('../../apps/server/src/athena/shadow.ts');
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

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
