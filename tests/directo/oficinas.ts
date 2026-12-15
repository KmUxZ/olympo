// Las ventas de oficina se registran con la dirección real de la oficina de Interrapidísimo (lista del equipo),
// no con lo que el cliente recuerde. Si en la ciudad hay varias y no se sabe cuál, no se adivina.
const o = await import('../../apps/server/src/athena/offices.ts');
const f = await import('../../apps/server/src/athena/form-orders.ts');
let n = 0; const check = (name: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${name} ${c ? '' : JSON.stringify(x).slice(0, 500)}`); if (!c) n++; };
const base = { nombre: 'Laura Gómez', productos: '5 camisetas talla M', total: 99900, entrega: 'oficina' as const, categoria: 'Camisetas' };

check('una ciudad con una sola oficina: es esa', o.officesOf('MAGANGUE/BOLIVAR').length === 1 && o.pickOffice('MAGANGUE/BOLIVAR')?.address === 'CLL 17 #3 - 64 - AV. LEQUERICA VELEZ', o.officesOf('MAGANGUE/BOLIVAR'));
check('y así queda en el formulario, sin preguntarle nada al cliente', f.officeText({ ...base, ciudad: 'Magangué' }) === 'OFICINA INTERRAPIDISIMO CLL 17 #3 - 64 - AV. LEQUERICA VELEZ, BARRIO CENTRO' && !f.missingForForm({ ...base, ciudad: 'Magangué' }, []).some((m) => /oficina/.test(m)), [f.officeText({ ...base, ciudad: 'Magangué' }), f.missingForForm({ ...base, ciudad: 'Magangué' }, [])]);
check('aunque el cliente la describa a su manera, va la dirección de la lista', f.officeText({ ...base, ciudad: 'Soacha', oficina: 'Oficina principal de Interrapidísimo' }) === 'OFICINA INTERRAPIDISIMO CR 7 39A 43, BARRIO LEON XIII');
const cali = o.officesOf('CALI/VALLE DEL CAUCA');
check('una ciudad con varias: sin saber cuál, no se elige', cali.length > 1 && o.pickOffice('CALI/VALLE DEL CAUCA') === null && o.pickOffice('CALI/VALLE DEL CAUCA', { barrio: 'San Fernando' }) === null, cali.length);
check('con varias, se le ofrecen al cliente las de la lista', f.missingForForm({ ...base, ciudad: 'Cali' }, []).some((m) => /En su ciudad están estas/.test(m) && m.includes(cali[0].address)), f.missingForForm({ ...base, ciudad: 'Cali' }, []));
check('se reconoce por la dirección que dio', o.pickOffice('CALI/VALLE DEL CAUCA', { oficina: 'la de la carrera 85C 14A 99' })?.barrio === 'NODO INGENIO', o.pickOffice('CALI/VALLE DEL CAUCA', { oficina: 'la de la carrera 85C 14A 99' }));
check('si lo que dijo no coincide con ninguna, queda lo que dijo', f.officeText({ ...base, ciudad: 'Cali', barrio: 'barrio San Fernando' }) === 'OFICINA INTERRAPIDISIMO BARRIO SAN FERNANDO', f.officeText({ ...base, ciudad: 'Cali', barrio: 'barrio San Fernando' }));
check('una ciudad sin oficina en la lista: lleva «OFICINA INTERRAPIDISIMO» y lo que dijo', o.pickOffice('NO EXISTE/META') === null && f.officeText({ ...base, ciudad: 'Ciudad que no existe', oficina: 'Calle 1 # 2-3' }) === 'OFICINA INTERRAPIDISIMO CALLE 1 # 2-3');

console.log(n ? `\n${n} FALLARON` : '\nTODO OK');
process.exit(n ? 1 : 0);
