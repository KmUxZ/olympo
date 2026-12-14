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
check('la misma prenda en tallas distintas va en un renglón, cada grupo con su talla', so('1 camiseta blanca talla L, 1 camiseta negra con París talla S, 1 camiseta negra talla S') === '3 CAMISETAS BLANCA T:L + NEGRA CON PARÍS, NEGRA T:S', so('1 camiseta blanca talla L, 1 camiseta negra con París talla S, 1 camiseta negra talla S'));
// Los ejemplos del equipo (diciembre): corto, sin «logo», con la talla suelta reconocida y la misma prenda en un renglón.
check('la talla suelta y «logo» no repiten nada', so('1 camiseta L roja logo Puma, 1 camiseta negra logo Puma L') === '2 CAMISETAS PUMA T:L ROJA, NEGRA', so('1 camiseta L roja logo Puma, 1 camiseta negra logo Puma L'));
check('cinco colores de la misma camiseta en un renglón', so('1 camiseta XL Puma negra, 1 camiseta XL Puma roja, 1 camiseta XL Puma gris, 1 camiseta XL Puma azul, 1 camiseta XL Puma beige') === '5 CAMISETAS PUMA T:XL NEGRA, ROJA, GRIS, AZUL, BEIGE', so('1 camiseta XL Puma negra, 1 camiseta XL Puma roja, 1 camiseta XL Puma gris, 1 camiseta XL Puma azul, 1 camiseta XL Puma beige'));
check('pijamas de la familia en un renglón', so('1 pijama navidad niña talla 8, 1 pijama navidad niño talla 10, 1 pijama navidad dama talla L, 1 pijama navidad hombre talla XL') === '4 PIJAMAS NAVIDAD NIÑA T:8 + NIÑO T:10 + DAMA T:L + HOMBRE T:XL', so('1 pijama navidad niña talla 8, 1 pijama navidad niño talla 10, 1 pijama navidad dama talla L, 1 pijama navidad hombre talla XL'));
check('bóxer con medias: la talla una sola vez, al final, con los colores', so('12 bóxer talla M surtidos, 1 medias') === '12 BÓXER + MEDIAS T:M SURTIDOS' && so('2 jogger talla 32 gris') === '2 JOGGER GRIS T:32', [so('12 bóxer talla M surtidos, 1 medias'), so('2 jogger talla 32 gris')]);
check('unos tenis quedan con la talla al final', so('1 par de tenis Air Force talla 38 blanco y negro') === '1 TENIS AIR FORCE BLANCO Y NEGRO T:38', so('1 par de tenis Air Force talla 38 blanco y negro'));
check('un pedido sin tallas queda igual, en mayúsculas', so('2 intercomunicadores') === '2 INTERCOMUNICADORES', so('2 intercomunicadores'));
check('si no se puede contar con seguridad, solo se abrevia', so('buzo negro y gris talla M') === 'BUZO NEGRO Y GRIS T:M' && so('3 pijamas navideñas talla M: reno, árbol y Santa').includes('RENO, ÁRBOL Y SANTA'), [so('buzo negro y gris talla M'), so('3 pijamas navideñas talla M: reno, árbol y Santa')]);
check('nunca se pierde una talla ni queda más largo', ['5 camisetas basicas talla XL de colores surtidos y 5 camisetas basicas talla L de colores surtidos', '1 camiseta Puma roja talla M, 1 camiseta Puma negra talla S, 1 camiseta Versace negra talla M'].every((t) => so(t).length < t.length && ['XL', 'L', 'M', 'S'].filter((z) => new RegExp(`talla ${z}\\b`).test(t)).every((z) => so(t).includes(`T:${z}`))));
// El equipo, la marca o la línea salen del producto del catálogo cuando Athena no los escribió en el pedido.
check('el equipo del polo va en el pedido aunque Athena solo haya escrito colores', so('1 polo talla M blanco, 1 polo talla M negro, 1 polo talla M azul', 'Polo Millonarios') === '3 POLOS MILLONARIOS T:M BLANCO, NEGRO, AZUL', so('1 polo talla M blanco, 1 polo talla M negro, 1 polo talla M azul', 'Polo Millonarios'));
check('si ya lo escribió, no se repite', so('2 tenis air force talla 42', 'Tenis air force') === '2 TENIS AIR FORCE T:42' && !/MILLONARIOS.*MILLONARIOS/.test(so('1 polo Millonarios talla M blanco, 1 polo talla M negro', 'Polo Millonarios')), [so('2 tenis air force talla 42', 'Tenis air force'), so('1 polo Millonarios talla M blanco, 1 polo talla M negro', 'Polo Millonarios')]);
check('palabras como «combo» o «promo» del nombre no se meten al pedido', so('1 combo de 12 bóxers para hombre talla XL', 'Combo de bóxers') === '12 BÓXERS HOMBRE T:XL' && so('5 camisetas talla L de colores surtidos', 'Promo 5 Camisetas Básicas').includes('CAMISETAS BÁSICAS') && !/PROMO/.test(so('5 camisetas talla L de colores surtidos', 'Promo 5 Camisetas Básicas')), [so('1 combo de 12 bóxers para hombre talla XL', 'Combo de bóxers'), so('5 camisetas talla L de colores surtidos', 'Promo 5 Camisetas Básicas')]);
check('y llega a la casilla Pedido con el equipo', fo.formValues(cfg, '573001234567', { ...base, productos: '1 polo talla M blanco, 1 polo talla M negro', producto_catalogo: 'Polo Millonarios', direccion: 'Calle 10 # 5-20', barrio: 'El Centro' }).values.pedido === '2 POLOS MILLONARIOS T:M BLANCO, NEGRO', fo.formValues(cfg, '573001234567', { ...base, productos: '1 polo talla M blanco, 1 polo talla M negro', producto_catalogo: 'Polo Millonarios', direccion: 'Calle 10 # 5-20', barrio: 'El Centro' }).values.pedido);
check('así llega a la casilla Pedido del formulario',fo.formValues(cfg, '573001234567', { ...base, direccion: 'Calle 10 # 5-20', barrio: 'El Centro' }).values.pedido === '1 POLO BLANCO T:XL', fo.formValues(cfg, '573001234567', { ...base, direccion: 'Calle 10 # 5-20', barrio: 'El Centro' }).values.pedido);

// Celular, nombre y oficina (pedido del equipo, diciembre)
check('un celular de Colombia sirve, con o sin el 57', fo.isMobile('3001234567') && fo.isMobile('+57 300 123 4567') && fo.isMobile('573001234567'));
check('una cédula o un fijo no son celular', !fo.isMobile('1012345678') && !fo.isMobile('6012345678') && fo.contactPhoneProblem('celular', '1012345678').includes('cédula'), fo.contactPhoneProblem('celular', '1012345678'));
check('un solo nombre no alcanza: pide el apellido', fo.nameProblem('Juan').includes('apellido') && fo.nameProblem('Juan Pérez') === '' && fo.nameProblem('María José Gómez') === '');
check('sin apellido no se registra', fo.missingForForm({ ...base, direccion: 'Calle 10 # 5-20', barrio: 'El Centro', nombre: 'Laura' }, []).some((x) => x.includes('apellido')));
check('una cédula en el celular frena la venta', fo.missingForForm({ ...base, direccion: 'Calle 10 # 5-20', barrio: 'El Centro', celular: '1012345678' } as never, []).some((x) => x.includes('no es un celular')));
check('la oficina siempre dice OFICINA INTERRAPIDISIMO, aunque el cliente dé solo la dirección', fo.officeText({ ciudad: 'Villavicencio', departamento: 'Meta', oficina: 'Calle 15 # 4-20' }).startsWith('OFICINA INTERRAPIDISIMO '), fo.officeText({ ciudad: 'Villavicencio', departamento: 'Meta', oficina: 'Calle 15 # 4-20' }));
check('con solo el barrio, también', fo.officeText({ ciudad: 'Villavicencio', departamento: 'Meta', barrio: 'El Centro' }).startsWith('OFICINA INTERRAPIDISIMO'), fo.officeText({ ciudad: 'Villavicencio', departamento: 'Meta', barrio: 'El Centro' }));

console.log(f ? `${f} FALLAS` : 'TODO OK');
process.exit(f ? 1 : 0);
