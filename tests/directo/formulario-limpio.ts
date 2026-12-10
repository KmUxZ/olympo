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

// El pedido va corto en la hoja, al estilo de los vendedores, sin perder cantidades, tallas ni colores.
const so = fo.shortOrder;
check('las prendas iguales de la misma talla se juntan en un renglón', so('1 camiseta negra talla S, 1 camiseta roja talla S, 1 camiseta azul oscuro talla S') === '3 CAMISETAS T:S NEGRA, ROJA, AZUL OSCURO', so('1 camiseta negra talla S, 1 camiseta roja talla S, 1 camiseta azul oscuro talla S'));
check('un combo de 12 son 12 prendas', so('1 combo de 12 bóxers para hombre talla XL') === '12 BÓXERS HOMBRE T:XL', so('1 combo de 12 bóxers para hombre talla XL'));
check('lo que tienen en común va junto al nombre', so('1 tenis air force talla 40 color negro y 1 tenis air force talla 40 color blanco') === '2 TENIS AIR FORCE T:40 NEGRO, BLANCO', so('1 tenis air force talla 40 color negro y 1 tenis air force talla 40 color blanco'));
check('tallas distintas van en renglones distintos', so('1 camiseta blanca talla L, 1 camiseta negra con París talla S, 1 camiseta negra talla S') === '1 CAMISETA BLANCA T:L + 2 CAMISETAS T:S NEGRA CON PARÍS, NEGRA', so('1 camiseta blanca talla L, 1 camiseta negra con París talla S, 1 camiseta negra talla S'));
check('un pedido sin tallas queda igual, en mayúsculas', so('2 intercomunicadores') === '2 INTERCOMUNICADORES', so('2 intercomunicadores'));
check('si no se puede contar con seguridad, solo se abrevia', so('buzo negro y gris talla M') === 'BUZO NEGRO Y GRIS T:M' && so('3 pijamas navideñas talla M: reno, árbol y Santa').includes('RENO, ÁRBOL Y SANTA'), [so('buzo negro y gris talla M'), so('3 pijamas navideñas talla M: reno, árbol y Santa')]);
check('nunca se pierde una talla ni queda más largo', ['5 camisetas basicas talla XL de colores surtidos y 5 camisetas basicas talla L de colores surtidos', '1 camiseta Puma roja talla M, 1 camiseta Puma negra talla S, 1 camiseta Versace negra talla M'].every((t) => so(t).length < t.length && ['XL', 'L', 'M', 'S'].filter((z) => new RegExp(`talla ${z}\\b`).test(t)).every((z) => so(t).includes(`T:${z}`))));
// El equipo, la marca o la línea salen del producto del catálogo cuando Athena no los escribió en el pedido.
check('el equipo del polo va en el pedido aunque Athena solo haya escrito colores', so('1 polo talla M blanco, 1 polo talla M negro, 1 polo talla M azul', 'Polo Millonarios') === '3 POLOS MILLONARIOS T:M BLANCO, NEGRO, AZUL', so('1 polo talla M blanco, 1 polo talla M negro, 1 polo talla M azul', 'Polo Millonarios'));
check('si ya lo escribió, no se repite', so('2 tenis air force talla 42', 'Tenis air force') === '2 TENIS AIR FORCE T:42' && !/MILLONARIOS.*MILLONARIOS/.test(so('1 polo Millonarios talla M blanco, 1 polo talla M negro', 'Polo Millonarios')), [so('2 tenis air force talla 42', 'Tenis air force'), so('1 polo Millonarios talla M blanco, 1 polo talla M negro', 'Polo Millonarios')]);
check('palabras como «combo» o «promo» del nombre no se meten al pedido', so('1 combo de 12 bóxers para hombre talla XL', 'Combo de bóxers') === '12 BÓXERS HOMBRE T:XL' && so('5 camisetas talla L de colores surtidos', 'Promo 5 Camisetas Básicas').includes('CAMISETAS BÁSICAS') && !/PROMO/.test(so('5 camisetas talla L de colores surtidos', 'Promo 5 Camisetas Básicas')), [so('1 combo de 12 bóxers para hombre talla XL', 'Combo de bóxers'), so('5 camisetas talla L de colores surtidos', 'Promo 5 Camisetas Básicas')]);
check('y llega a la casilla Pedido con el equipo', fo.formValues(cfg, '573001234567', { ...base, productos: '1 polo talla M blanco, 1 polo talla M negro', producto_catalogo: 'Polo Millonarios', direccion: 'Calle 10 # 5-20', barrio: 'El Centro' }).values.pedido === '2 POLOS MILLONARIOS T:M BLANCO, NEGRO', fo.formValues(cfg, '573001234567', { ...base, productos: '1 polo talla M blanco, 1 polo talla M negro', producto_catalogo: 'Polo Millonarios', direccion: 'Calle 10 # 5-20', barrio: 'El Centro' }).values.pedido);
check('así llega a la casilla Pedido del formulario',fo.formValues(cfg, '573001234567', { ...base, direccion: 'Calle 10 # 5-20', barrio: 'El Centro' }).values.pedido === '1 POLO BLANCO T:XL', fo.formValues(cfg, '573001234567', { ...base, direccion: 'Calle 10 # 5-20', barrio: 'El Centro' }).values.pedido);

console.log(f ? `${f} FALLAS` : 'TODO OK');
process.exit(f ? 1 : 0);
