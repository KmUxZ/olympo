// Athena · frenos que no dependen de la IA: no pasar un chat solo por un color y repasar las tallas de un pedido.
const { onlyColorDoubt, sizesIn, sizesNotSaid, SELLER_CLOSED, promisesAnswer, isCaseReason } = await import('../../apps/server/src/athena/engine.ts');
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

// Frases reales con las que Athena dejó a un cliente esperando sin pasar el chat.
check('«dame un momentico y ya te confirmo» es dejar al cliente esperando a una persona', promisesAnswer('Dame un momentico y ya te confirmo 😊') && promisesAnswer('Ya le confirmo tu consulta, dame un momento 😊') && promisesAnswer('Disculpa la demora, ya te escribe una persona del equipo para revisar tu caso 🙏') && promisesAnswer('Lamento la molestia 🙏 Ya le confirmo a alguien del equipo para que te ayude'));
check('una respuesta de venta normal no lo es', !promisesAnswer('Hola 😊 ¿En qué te puedo ayudar?') && !promisesAnswer('Claro, el envío a Medellín vale $12.000 y te llega en 2 a 4 días. ¿Qué talla usas?') && !promisesAnswer('¡Listo! Tu pedido quedó registrado: 5 camisetas talla M. Total a pagar al recibir: $99.900'));
check('ni el resumen largo de un pedido, aunque traiga la frase', !promisesAnswer(`Ya te confirmo tu pedido ✨ ${'5 camisetas básicas talla M, colores surtidos. '.repeat(6)}`));
check('una queja o una novedad de un pedido ya hecho es un caso para una persona', isCaseReason('El cliente dice que le mandaron la talla equivocada. Es un reclamo por un pedido anterior') && isCaseReason('Cliente que ya compró escribe por su pedido: dice que aún no le ha llegado') && isCaseReason('El cliente está molesto y pide un reembolso de su dinero'));
check('una venta por cerrar no', !isCaseReason('El cliente quiere pagar por transferencia') && !isCaseReason('El cliente pide una persona') && !isCaseReason('Pedido listo para crear: los datos están en la conversación'));

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
