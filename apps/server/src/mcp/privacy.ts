// Conexión con Claude y Codex · lo que nunca sale: nombres, celulares, direcciones y textos de chats.
// Los motivos que escriben Hermes y Athena a veces copian lo que dijo el cliente: aquí se cambian por una categoría fija
// y el texto se descarta. Un motivo que no se reconoce sale como «Otro motivo», nunca tal cual.

type Rule = [RegExp, string];
const pick = (rules: Rule[], text: string, other: string): string => rules.find(([re]) => re.test(text))?.[1] ?? other;

/** Por qué un pedido confirmado no tiene guía. El orden importa: primero lo que puede costar plata si se repite. */
const GUIDE: Rule[] = [
  [/no confirm[oó] si cre[oó]|no se sabe si cre[oó]/i, 'No se sabe si la guía se creó: buscarla en LogiGho antes de pedir otra'],
  [/destino no es v[aá]lido/i, 'El destino no acepta contraentrega con esa transportadora'],
  [/no llega a esa ciudad|no tiene cobertura|centro de servicios/i, 'La transportadora no llega a esa ciudad'],
  [/dif[ií]cil acceso|reclamo en oficina|algunos env[ií]os tienen como dest/i, 'Zona de difícil acceso: solo entrega en oficina'],
  [/sin presupuesto/i, 'La transportadora no tiene cupo asignado en LogiGho'],
  [/tienda no est[aá] asignada|no coincide con ninguna tienda|entre las de la cuenta|no es una de logigho/i, 'La tienda no está habilitada en LogiGho'],
  [/entrega en oficina solo/i, 'La entrega en oficina solo sale por Interrapidísimo'],
  [/no se reconoce la ciudad/i, 'No se reconoce la ciudad'],
  [/elige el operador|no genera gu|falta conectar la cuenta|desactivado/i, 'Falta elegir o conectar el operador'],
  [/no respondi[oó]|respondi[oó] con una falla|no se pudo conectar|respondiendo|respondi[oó] (5|429)/i, 'LogiGho o la transportadora no respondió: se puede reintentar'],
];
export function guideReason(state: string, error: string): string {
  if (state === 'incierta') return GUIDE[0][1];
  if (error.trim()) return pick(GUIDE, error, 'Hay un dato del pedido por corregir');
  if (state === 'anulada') return 'La guía se anuló y falta generar la nueva';
  if (state === 'fallida') return 'Falló antes y falta volver a generarla';
  return 'Aún no se ha generado la guía, o el operador no ha avisado';
}

/** Por qué un pedido de Hermes espera a una persona. */
const ORDER_ATTENTION: Rule[] = [
  [/^posible duplicado/i, 'Posible pedido repetido'],
  [/riesgo alto|^cliente de riesgo/i, 'Cliente con riesgo de devolución'],
  [/^no se pudo enviar un mensaje/i, 'No se le pudo enviar un mensaje al cliente'],
  [/no pudo crear la gu[ií]a/i, 'No se pudo crear la guía'],
  [/no se sabe si cre[oó] la gu[ií]a/i, 'No se sabe si la guía se creó'],
  [/^se anul[oó] la gu[ií]a|an[uú]lala o desp[aá]chalo/i, 'Guía anulada o por anular'],
  [/oficina de la transportadora|no puede ir a la oficina/i, 'El paquete espera en la oficina de la transportadora'],
  [/reprogramar la entrega/i, 'El cliente pide reprogramar la entrega'],
  [/ya no quiere el pedido|cancel/i, 'El cliente quiere cancelar'],
  [/corrigi[oó] la direcci[oó]n|corrigi[oó] los datos/i, 'Se corrigieron datos del pedido: revisar'],
  [/el valor no coincide/i, 'El valor no coincide con el del operador'],
  [/sin respuesta tras los recordatorios/i, 'El cliente no respondió la confirmación'],
  [/^el cliente escribi[oó]|^lleg[oó] un mensaje del cliente/i, 'El cliente escribió y falta responderle'],
];
export const orderReason = (text: string): string => pick(ORDER_ATTENTION, text, 'Otro motivo');

/** Por qué un chat de Athena espera a un asesor. */
const CHAT_HANDOFF: Rule[] = [
  [/^reclamo/i, 'Reclamo de un cliente que ya compró'],
  [/ya compr[oó]|pedido ya registrado|ya tiene un pedido/i, 'Cliente que ya compró pregunta por su pedido'],
  [/mand[oó] un audio/i, 'El cliente mandó un audio'],
  [/^pago por adelantado/i, 'Venta que pide pago por adelantado'],
  [/no se pudo registrar en el formulario|^pedido listo para crear|por debajo de los precios/i, 'Venta lista que falta registrar o revisar'],
  [/ya le confirmaba|modelo en particular/i, 'Athena quedó de confirmarle algo'],
  [/producto que athena no atiende|no tiene productos del cat[aá]logo/i, 'Producto que Athena no atiende'],
  [/^no se pudo enviar la respuesta/i, 'No se pudo enviar la respuesta por WhatsApp'],
  [/^athena no pudo responder/i, 'Athena no pudo responder'],
  [/l[ií]mite de gasto/i, 'Se alcanzó el límite de gasto de la IA'],
  [/bloqueados/i, 'Cliente en la lista de bloqueados'],
];
export const chatReason = (text: string): string => pick(CHAT_HANDOFF, text, 'Otro motivo');

/** Ciudad escrita a mano → solo la ciudad. «11001000/BOGOTÁ/CUNDINAMARCA» queda «BOGOTÁ». Si parece una dirección, no sale. */
export function cityName(raw: string): string {
  const parts = raw.split('/').map((p) => p.trim()).filter(Boolean);
  const city = (/^\d{5,8}$/.test(parts[0] ?? '') ? parts[1] : parts[0]) ?? '';
  return !city || /\d/.test(city) || /[#@]/.test(city) || city.length > 40 ? 'Sin reconocer' : city.toLocaleUpperCase('es');
}

/** Última barrera, para todo lo que sale: borra correos y cualquier número largo (celulares, cédulas, guías). */
export function scrub<T>(value: T): T {
  if (typeof value === 'string') {
    return value.replace(/\S+@\S+\.\S+/g, '…').replace(/\bH-\d+\b|\+?\d(?:[\s.()-]?\d){6,}/g, (m) => (/^(H-\d+|\d{4}-\d{2}-\d{2})$/.test(m) ? m : '…')) as T;
  }
  if (Array.isArray(value)) return value.map(scrub) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)])) as T;
  return value;
}
