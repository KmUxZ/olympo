const { isCourtesy, isGreeting, asksStatus } = await import('../../apps/server/src/hermes/bot.ts');
let f = 0;
const yes = ['Gracias', 'Ok perfecto! Gracias', 'Listo', 'muchas gracias 🙏', '👍', 'Vale, quedo atenta', 'Sii', 'Okeyy', 'ESPERARE', 'Ok porfa', 'Dele gracias', 'Ok gracias quedo pte,', 'Listo quedamos pendientes', 'Dios le bendiga', 'ok ok', 'Sí señor, gracias', 'Bueno'];
const no = ['Gracias, pero cuándo llega?', 'ok pero cambie la dirección', 'ya no lo quiero', 'Hola', '[Archivo adjunto]', '', 'a qué hora pasan', 'gracias mi número es 3001234567', 'no'];
for (const t of yes) if (!isCourtesy(t)) { console.log('FAIL debería ser cortesía:', t); f++; }
for (const t of no) if (isCourtesy(t)) { console.log('FAIL no es cortesía:', t); f++; }
for (const t of ['Hola', 'Buenos días', 'hola buenas tardes 👋', 'Holaa, cómo estás?', 'Buenas']) if (!isGreeting(t)) { console.log('FAIL debería ser saludo:', t); f++; }
for (const t of ['Hola, quiero cancelar', 'Hola me cambian la talla', 'Gracias', '', '[Archivo adjunto]']) if (isGreeting(t)) { console.log('FAIL no es solo un saludo:', t); f++; }
for (const t of ['Número de guía', 'Cuando llegaría el pedido?', 'Y cuando estária llegando', 'Hola, ya lo enviaron?', 'cómo va mi pedido', 'Dónde está mi pedido?']) if (!asksStatus(t)) { console.log('FAIL debería ser pregunta por el pedido:', t); f++; }
for (const t of ['Quiero cancelarlo', 'Pero las camisas son XL', 'Cuando llega? es que cambié de dirección', 'no me ha llegado la guia', 'Que sean talla M', 'Gracias']) if (asksStatus(t)) { console.log('FAIL no es pregunta por el pedido:', t); f++; }
console.log(f ? `${f} FALLARON` : 'TODO OK');
process.exit(0);
