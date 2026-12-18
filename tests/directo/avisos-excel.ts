// Prueba directa (sin servidor) de los avisos desde el Excel de LogiGho: qué aviso le toca a cada fila y con qué datos.
const n = await import('../../apps/server/src/hermes/notices.ts');
let f = 0; const check = (name: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${name} ${c ? '' : JSON.stringify(x).slice(0, 500)}`); if (!c) f++; };
const row = (o: Record<string, string>) => ({ phone: '', name: '', city: '', guide: '', state: '', carrier: 'INTERRAPIDISIMO', total: '', ...o });

check('reclame en oficina → oficina', n.noticeGroup('Reclame en oficina') === 'oficina');
check('intento de entrega y «en novedad por…» → novedad', n.noticeGroup('Intento de entrega') === 'novedad' && n.noticeGroup('EN NOVEDAD POR CALI') === 'novedad' && n.noticeGroup('Telemercadeo') === 'novedad');
check('«en reparto en…» → reparto', n.noticeGroup('EN REPARTO EN MEDELLIN') === 'reparto');
check('pagada, devolución o en tránsito → no se avisa', n.noticeGroup('Pagada') === null && n.noticeGroup('Devolucion Completada') === null && n.noticeGroup('Transito nacional') === null);

const { plans, finished, noPhone } = n.planNotices([
  row({ phone: '3001112233', name: 'LAURA GOMEZ', city: 'CALI/VALLE', guide: '240011', state: 'Reclame en oficina', total: '120000' }),
  row({ phone: '3001112233', name: 'LAURA GOMEZ', guide: '240012', state: 'EN REPARTO EN CALI', total: '90000' }),
  row({ phone: '573004445566', name: 'pedro', guide: '240013', state: 'Telemercadeo' }),
  row({ phone: '12345', state: 'Reclame en oficina' }),
  row({ phone: '3009998877', state: 'Pagada' }),
]);
check('un aviso por teléfono: gana oficina sobre reparto', plans.length === 2 && plans.find((p) => p.phone === '573001112233')?.group === 'oficina', plans);
const of = plans.find((p) => p.group === 'oficina')!;
check('oficina lleva nombre, ciudad, guía y valor', of.params.customer_name === 'Laura' && of.params.city === 'Cali' && of.params.tracking_number === '240011' && of.params.payment === 'Ten listos $120.000 para recibirlo' && of.params.carrier === 'Interrapidísimo', of.params);
const nov = plans.find((p) => p.group === 'novedad')!;
check('novedad con el teléfono normalizado y su motivo', nov.phone === '573004445566' && nov.params.reason.includes('comunicarse'), nov);
check('cuenta las terminadas y las sin celular', finished === 1 && noPhone === 1, { finished, noPhone });
console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
