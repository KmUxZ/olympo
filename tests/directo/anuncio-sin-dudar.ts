// Athena · asignar un anuncio «sin dudar»: qué producto gana cuando dos venden lo mismo (manda el precio del anuncio) y
// cuándo el mensaje con el que llega el cliente dice de qué es el anuncio. Los textos son de anuncios reales, sin datos de clientes.
const { pricesIn, pickProduct, priceWarning, namesProduct, adMessage } = await import('../../apps/server/src/athena/ad-match.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };
const p = (name: string, price: number, offers = '', extra: { active?: boolean; inLine?: boolean; category?: string } = {}) => ({ id: name, name, price, offers, active: true, ...extra });

// ── Precios ──
check('lee precios con punto, con coma, sin separador y con cifras decoradas', pricesIn('1 x $39.900 · 3x$69,900 · 99900 COP · 𝟕𝟗.𝟗𝟎𝟎').join() === '39900,69900,99900,79900', pricesIn('1 x $39.900 · 3x$69,900 · 99900 COP · 𝟕𝟗.𝟗𝟎𝟎'));
check('no confunde medidas, celulares ni la referencia con precios', pricesIn('Power bank de 10.000 mAh, 1800W, LX-333, escríbenos al 3001234567').length === 0, pricesIn('Power bank de 10.000 mAh, 1800W, LX-333, escríbenos al 3001234567'));

// ── El precio desempata ──
const calefactor = p('Calefactor', 100000, '1 X 100.000'), promo2 = p('Calefactor promo 2', 110900, '1 x 110.900');
let r = pickProduct('Climatizador de Pared PTC LX-333 · 1800W · VALOR: $110.900', calefactor, [promo2]);
check('dos calefactores: gana el del precio del anuncio aunque la IA dijera el otro', r.product.id === 'Calefactor promo 2' && r.fit === 'igual' && r.clear, r);
r = pickProduct('Climatizador de Pared PTC LX-333, garantía de 1 año', promo2, [calefactor]);
check('si el anuncio no dice precio, se queda el que reconoció la IA', r.product.id === 'Calefactor promo 2' && r.fit === 'sin_precio' && !r.clear, r);
r = pickProduct('Climatizador de Pared · VALOR: $99.900', promo2, [calefactor]);
check('un redondeo no es otro precio: $99.900 es el calefactor de $100.000', r.product.id === 'Calefactor' && r.fit === 'igual', r);
const combo99 = p('Combo de 12 bóxers para hombre + 12 medias gratis', 99900, '12 bóxers por $99.900 COP + 12 medias gratis.'), combo79 = p('12 Boxer con medias promo 2', 79900, '12 boxer + 12 pares de medias por 79.900');
r = pickProduct('▫️ 12 Boxers + 12 Medias x $79.900 MIL', combo99, [combo79]);
check('12 bóxers + medias a $79.900 no se va al combo de $99.900', r.product.id === combo79.id && r.fit === 'igual', r);
const basicas = p('Camisetas Basicas', 39900, '1 x $39.900 3x$69.900 4x$89.900 5x$99.900'), lisas = p('Camisetas sin diseño', 99900, '5 por 99.900');
r = pickProduct('🔥 3 x $69.900 🚀 4 x $89.900 👕 5 x $99.900', lisas, [basicas]);
check('gana el que tiene más precios del anuncio, no uno solo', r.product.id === 'Camisetas Basicas' && r.clear, r);
r = pickProduct('5 camisetas con diseños por $99.900', basicas, [lisas]);
check('con el mismo precio en los dos, manda la IA', r.product.id === 'Camisetas Basicas' && !r.clear, r);
r = pickProduct('6 tangas por $59.900', p('Tangas viejas', 59900, '', { active: false }), [p('Tangas', 59900)]);
check('con el mismo precio, gana el que está encendido', r.product.id === 'Tangas', r);
r = pickProduct('Tenis, $79.900', p('Tenis A', 79900, '', { inLine: false }), [p('Tenis B', 79900, '', { inLine: true })]);
check('y luego el que se ofrece en la línea por la que llega', r.product.id === 'Tenis B' && r.clear, r);

// ── Ningún precio coincide ──
const bateria = p('Bateria', 89900, '1 por 89.900');
r = pickProduct('¡NO TE QUEDES SIN BATERÍA! HOY POR SOLO $79.900', bateria);
check('la batería se asigna aunque el catálogo tenga otro precio', r.product.id === 'Bateria' && r.fit === 'distinto', r);
check('y queda dicho cuál es la diferencia', priceWarning('HOY POR SOLO $79.900', bateria) === 'Ojo: el anuncio dice $79.900 y «Bateria» está en el catálogo a $89.900. Revisa cuál es el precio correcto.', priceWarning('HOY POR SOLO $79.900', bateria));

// ── El mensaje con el que llega el cliente (última opción) ──
const kroma = [p('Boxer', 79900, '12 BOXER + 12 MEDIAS DE REGALO POR 79.900', { category: 'Ropa Interior' }), p('Cachetero', 79900, '12 cacheteros + medias por 79.900', { category: 'Cacheteros' })];
const BOX = '¡Hola! Quiero la PROMO DE 12 BOXER Y 12 MEDIAS POR 79.900', CACH = 'Hola QUIERO LA PROMO 12 CACHETEROS CON LAS MEDIAS DE REGALO, MI TALLA ES';
check('«quiero más información» no dice qué se vende', !namesProduct('¡Hola! Quiero más información.', kroma) && !namesProduct('¿Cuál es el plazo de entrega?', kroma) && adMessage(['¡Hola! Quiero más información.', '¡Hola! Quiero más información.'], kroma) === '');
check('con producto y precio basta un chat', adMessage([BOX], kroma) === BOX, adMessage([BOX], kroma));
check('con producto pero sin precio hacen falta dos chats iguales', adMessage([CACH], kroma) === '' && adMessage([CACH, CACH], kroma) === CACH, adMessage([CACH, CACH], kroma));
check('cuenta como el mismo aunque el cliente complete la talla', adMessage([`${CACH} L`, CACH], kroma) === CACH, adMessage([`${CACH} L`, CACH], kroma));
check('lo que escribe un solo cliente por su cuenta no decide el anuncio', adMessage(['Buenos días, ¿tienen boxer?', '¡Hola! Quiero más información.'], kroma) === '');
check('un mensaje con un celular no se guarda como texto del anuncio', adMessage(['Boxer 79.900 mi número 300 123 4567', 'Boxer 79.900 mi número 3001234567'], kroma) === '');
const pantalones = [p('Pantalones Cargo', 89900, '2 por 89.900 3 por 119.800'), p('Pantalones camuflados Jogger', 89900, '2 por 89.900 - 3 por 119.800')];
const PANT = '¡Hola! 👋 Quiero la promo de 2 pantalones cargo por $89.900';
r = pickProduct(PANT, pantalones[0], pantalones.filter((x) => namesProduct(PANT, [x])));
check('dos pantalones con el mismo precio: el mensaje no alcanza para decidir', !r.clear, r);
check('un precio que no es del catálogo no cuenta como prueba', adMessage(['Quiero los boxer de 50.000'], kroma) === '');

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
