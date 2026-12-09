// Athena · frenos que no dependen de la IA: no pasar un chat solo por un color y repasar las tallas de un pedido.
const { onlyColorDoubt, sizesIn, sizesNotSaid, SELLER_CLOSED } = await import('../../apps/server/src/athena/engine.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

// Motivos reales con los que Athena pasaba chats justo después de la bienvenida.
check('un color que no está escrito en el catálogo no es motivo para pasar el chat', onlyColorDoubt('El cliente pregunta si los tenis air force vienen en rojo. El color rojo no está escrito en el catálogo, así que hay que confirmarlo'));
check('tampoco dos pares en blanco y negro', onlyColorDoubt('Cliente quiere 2 pares de Tenis air force talla 36, uno en blanco y uno en negro. Los colores no están escritos en el catálogo'));
check('ni «hay que verificar» el color', onlyColorDoubt('Cliente quiere 2 pares, tallas 40 y 42, color blanco (no está en el catálogo, hay que verificar)'));
check('ni cuando el catálogo no indica los colores', onlyColorDoubt('Cliente quiere 2 pares talla 42, uno blanco y otro negro. El catálogo no indica los colores disponibles'));
check('un reclamo sí se pasa aunque nombre un color', !onlyColorDoubt('Reclamo por pedido ya recibido: pidió tenis blancos y le llegaron negros, el color no está en el catálogo'));
check('pedir una persona sí se pasa', !onlyColorDoubt('El cliente pide hablar con un asesor'));
check('un producto de otro catálogo sí se pasa', !onlyColorDoubt('El producto que pide no está en el catálogo de esta línea: 12 boxers'));
check('un cambio de un pedido ya despachado sí se pasa', !onlyColorDoubt('El cliente quiere cambiar el color del pedido que ya recibió; el color lila no aparece en el catálogo'));
check('pagar por adelantado sí se pasa', !onlyColorDoubt('El cliente quiere pagar por transferencia los tenis blancos'));

check('saca las tallas del pedido', JSON.stringify(sizesIn('1 camiseta negra talla M, 1 camiseta blanca talla L y 1 gris talla XL')) === JSON.stringify(['m', 'l', 'xl']), sizesIn('1 camiseta negra talla M, 1 camiseta blanca talla L y 1 gris talla XL'));
check('también las de número y las que van juntas', JSON.stringify(sizesIn('2 pares de tenis tallas 40 y 42')) === JSON.stringify(['40', '42']), sizesIn('2 pares de tenis tallas 40 y 42'));
check('un pedido de una sola talla tiene una', sizesIn('5 camisetas talla M').length === 1 && sizesIn('2 fajas y 1 crema').length === 0);
check('2XL y XXL son la misma', JSON.stringify(sizesIn('1 buzo talla 2XL y 1 buzo talla XXL')) === JSON.stringify(['xxl']), sizesIn('1 buzo talla 2XL y 1 buzo talla XXL'));
check('avisa la talla que el cliente nunca escribió', JSON.stringify(sizesNotSaid(['m', 'xl'], 'quiero una M y una L')) === JSON.stringify(['xl']));
check('entiende las tallas dichas con palabras', sizesNotSaid(['m', 'l', '40'], 'una mediana, otra grande y los tenis en 40').length === 0, sizesNotSaid(['m', 'l', '40'], 'una mediana, otra grande y los tenis en 40'));
check('y no confunde la L de otra palabra', JSON.stringify(sizesNotSaid(['l'], 'la quiero lila')) === JSON.stringify(['l']));

check('reconoce la confirmación del vendedor', SELLER_CLOSED.test('✨ Confirmación de tu pedido ✨') && SELLER_CLOSED.test('¡Gracias por tu compra!') && !SELLER_CLOSED.test('Hola, ¿qué talla usas?'));

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
