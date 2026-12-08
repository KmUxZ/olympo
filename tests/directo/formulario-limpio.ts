// Al formulario de ventas solo van datos limpios: en «Barrio» el barrio (y apartamento o torre), sin observaciones,
// y en «Pedido» las prendas con talla y color confirmados, sin «por confirmar» ni notas entre paréntesis.
const fo = await import('../../apps/server/src/athena/form-orders.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 500)}`); if (!c) f++; };

const cfg = { homeId: 'CASA', officeId: 'OFI', seller: 'Athena', page: 'Tienda 1' };
const base = { nombre: 'Laura Gómez', ciudad: 'Villavicencio', departamento: 'Meta', entrega: 'domicilio' as const, total: 90000, categoria: 'Polos', productos: '1 polo blanco talla XL' };

// Dirección
const v1 = fo.formValues(cfg, '573001234567', { ...base, direccion: 'Calle 10 # 5-20 es el negocio donde trabajo', barrio: 'El Centro', indicaciones: 'frente al parque, llamar antes' });
check('las indicaciones no van en Barrio', v1.values.barrio === 'El Centro', v1.values);
check('lo que sobra de la dirección no va en Barrio', !/negocio|parque|llamar/i.test(`${v1.values.barrio} ${v1.address}`), v1);
const v2 = fo.formValues(cfg, '573001234567', { ...base, direccion: 'Carrera 15 # 20-19 apto 301, torre 2, al lado de la tienda', barrio: 'Remanso (cerca al colegio)' });
check('apartamento y torre sí van; la referencia y el paréntesis no', v2.values.barrio === 'Remanso, apto 301, torre 2', v2.values.barrio);
check('las casillas de la placa no cambian', v2.values.viaTipo === 'KR' && v2.values.viaNumero === '15' && v2.values.placa1 === '20' && v2.values.placa2 === '19', v2.values);

const noBarrio = fo.missingForForm({ ...base, direccion: 'Calle 10 # 5-20 frente a la iglesia' }, ['Polos']);
check('sin barrio pide el barrio, aunque la dirección traiga una referencia', noBarrio.some((m) => m.startsWith('barrio')), noBarrio);
check('con todo completo no falta nada', fo.missingForForm({ ...base, direccion: 'Calle 10 # 5-20', barrio: 'El Centro' }, ['Polos']).length === 0, fo.missingForForm({ ...base, direccion: 'Calle 10 # 5-20', barrio: 'El Centro' }, ['Polos']));

// Productos
const ok = { ...base, direccion: 'Calle 10 # 5-20', barrio: 'El Centro' };
for (const p of ['1 polo blanco talla XL y 1 polo talla 3XL (color por confirmar, el cliente indicó azul)', '2 buzos talla por confirmar', '1 camiseta negra talla ?', '1 polo azul, talla pendiente', '1 jean talla 32 (el cliente dijo que azul oscuro)']) {
  const m = fo.missingForForm({ ...ok, productos: p }, ['Polos']);
  check(`no registra «${p}»`, m.some((x) => x.startsWith('productos sin dudas')), m);
}
for (const p of ['1 polo blanco talla XL y 1 polo azul talla 3XL', '2 fajas talla M y 1 crema', '3 buzos: 1 negro talla L, 1 gris talla M y 1 azul talla S']) {
  check(`registra «${p}»`, fo.missingForForm({ ...ok, productos: p }, ['Polos']).length === 0, fo.missingForForm({ ...ok, productos: p }, ['Polos']));
}

console.log(f ? `${f} FALLAS` : 'TODO OK');
process.exit(f ? 1 : 0);
