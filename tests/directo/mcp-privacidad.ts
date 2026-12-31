// Conexión con Claude y Codex: los motivos salen por categoría y ningún dato de un cliente pasa el último filtro.
const { chatReason, cityName, guideReason, orderReason, scrub } = await import('../../apps/server/src/mcp/privacy.ts');
let failures = 0;
const is = (n: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(`${ok ? 'OK  ' : 'FAIL'} ${n} ${ok ? '' : `salió ${JSON.stringify(got)}`}`); if (!ok) failures++; };

is('guía incierta va primero', guideReason('incierta', 'No llega a esa ciudad').startsWith('No se sabe si la guía'), true);
is('destino sin contraentrega', guideReason('fallida', 'La transportadora no aceptó el envío. (El destino no es válido para envíos con recaudo)').startsWith('El destino no acepta'), true);
is('sin cupo', guideReason('fallida', 'La transportadora no aceptó el envío. (Sin presupuesto asignado. favor…)').includes('no tiene cupo'), true);
is('tienda sin permiso', guideReason('fallida', 'Esa tienda no está asignada a la aplicación de LogiGho. (La tienda 12 n').startsWith('La tienda no está'), true);
is('transportadora caída', guideReason('fallida', 'Cerrada por LogiGho: Envía respondió con una falla (HTTP 500).').startsWith('LogiGho o la transportadora'), true);
is('error desconocido no se copia', guideReason('fallida', 'El señor Pérez vive lejos'), 'Hay un dato del pedido por corregir');
is('sin error', guideReason('', '').startsWith('Aún no se ha generado'), true);
is('pedido: texto del cliente no se copia', orderReason('Que la llamen en la tarde'), 'Otro motivo');
is('pedido: no se pudo enviar', orderReason('No se pudo enviar un mensaje por WhatsApp: 573001112233'), 'No se le pudo enviar un mensaje al cliente');
is('chat: reclamo', chatReason('Reclamo de un cliente que ya compró: Ana dice…'), 'Reclamo de un cliente que ya compró');
is('chat: ya compró', chatReason('Cliente que ya compró escribe por su pedido: dice Ana'), 'Cliente que ya compró pregunta por su pedido');
is('chat: texto libre no se copia', chatReason('Ana quiere hablar con alguien'), 'Otro motivo');
is('ciudad con código DANE', cityName('11001000/BOGOTÁ/CUNDINAMARCA'), 'BOGOTÁ');
is('ciudad simple', cityName(' Cali '), 'CALI');
is('dirección en la casilla de ciudad', cityName('Calle 10 # 4-20'), 'Sin reconocer');
is('ciudad vacía', cityName(''), 'Sin reconocer');
is('celular escrito de varias formas', scrub(['3001234567', '+57 300 123 4567', '300-123-4567', 'llama al 300.123.4567 ya']), ['…', '…', '…', 'llama al … ya']);
is('correo', scrub('escribe a ana@correo.com hoy'), 'escribe a … hoy');
is('códigos, fechas y cantidades se conservan', scrub({ a: 'H-000123', b: 'H-123456789', c: '2026-12-30', n: 12345678, x: null, t: true }), { a: 'H-000123', b: 'H-123456789', c: '2026-12-30', n: 12345678, x: null, t: true });

// Novedad gestionada: cuándo deja de salir y cuándo vuelve.
const { handledState } = await import('../../apps/server/src/hermes/novelty.ts');
const now = Date.UTC(2026, 11, 31, 15), ago = (h: number) => new Date(now - h * 3_600_000);
const nov = (o: object) => handledState({ novelty_handled_at: ago(10), incident_at: ago(48), guide_platform: 'Intento de entrega', guide_platform_at: ago(48), operator_state: '', ...o }, now);
is('novedad sin gestionar', nov({ novelty_handled_at: null }), '');
is('gestionada y sin cambios: no sale', nov({}), 'si');
is('gestionada y la transportadora reporta otra novedad: vuelve', nov({ incident_at: ago(2) }), 'volvio');
is('gestionada y vuelve a fallar la entrega: vuelve', nov({ guide_platform_at: ago(2) }), 'volvio');
is('gestionada y la guía avanzó: no sale', nov({ guide_platform: 'Reparto', guide_platform_at: ago(2) }), 'si');
is('gestionada hace más de 3 días y sigue igual: vuelve', nov({ novelty_handled_at: ago(80), incident_at: ago(100), guide_platform_at: ago(100) }), 'volvio');
is('gestionada hace más de 3 días pero ya avanzó: no sale', nov({ novelty_handled_at: ago(80), incident_at: ago(100), guide_platform: 'Centro acopio', guide_platform_at: ago(20) }), 'si');
is('en Hoko también vuelve a los 3 días', nov({ novelty_handled_at: ago(80), incident_at: ago(100), guide_platform: '', guide_platform_at: null, operator_state: '6' }), 'volvio');

const { mcpOn } = await import('../../apps/server/src/mcp/keys.ts');
is('encendida si no se dice nada', mcpOn(), true);
process.env.OLYMPO_MCP = 'off';
is('OLYMPO_MCP=off la apaga para todos', mcpOn(), false);
console.log(failures ? `${failures} FALLAS` : 'TODO OK');
process.exit(failures ? 1 : 0);
