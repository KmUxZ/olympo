// Lo que la IA piensa para sí (entre corchetes) nunca le llega al cliente.
import { cleanReply } from '../../apps/server/src/athena/brain.ts';

let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { console.log(`${ok ? '✓' : '✗ FAIL'} ${name}`); if (!ok) { failures++; console.log('   ', detail); } };

const real = '[El cliente envió una foto. Según las reglas, un comprobante de pago o la foto de un pedido con problema va a una persona. Como no sé qué es y el pedido ya está registrado, la foto podría ser un comprobante o una prueba de algo; por seguridad y reglas, la paso.]\n\nGracias, Oswaldo. Ya le confirmo a una persona del equipo sobre la foto 😊';
check('se quita el razonamiento entre corchetes y queda solo el mensaje', cleanReply(real) === 'Gracias, Oswaldo. Ya le confirmo a una persona del equipo sobre la foto 😊', cleanReply(real));
check('también si va en medio del mensaje', cleanReply('Hola 😊 [aquí debería revisar el pedido antes] ¿En qué talla lo quieres?') === 'Hola 😊  ¿En qué talla lo quieres?', cleanReply('Hola 😊 [aquí debería revisar el pedido antes] ¿En qué talla lo quieres?'));
check('un corchete que abre y no cierra al inicio también se quita', cleanReply('[Pienso que es un comprobante de pago, lo paso\n\nDame un momentico 😊') === 'Dame un momentico 😊', cleanReply('[Pienso que es un comprobante de pago, lo paso\n\nDame un momentico 😊'));
check('los corchetes cortos se dejan', cleanReply('Te mando la [Foto] del modelo') === 'Te mando la [Foto] del modelo');
check('un mensaje normal no cambia', cleanReply('Claro 😊 Tenemos talla M, L y XL. ¿Cuál te sirve?') === 'Claro 😊 Tenemos talla M, L y XL. ¿Cuál te sirve?');

console.log(failures ? `\n${failures} FALLOS` : '\nTODO OK');
process.exit(failures ? 1 : 0);
