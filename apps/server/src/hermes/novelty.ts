// Hermes · novedades de entrega: qué pedidos lo son y qué respondió el cliente. Lo usan el Excel y la conexión con Claude.
import { hokoStateLabel } from './hoko.ts';

/** Un pedido (alias «o») está en novedad si lo dice el pedido o lo dice la guía en Hoko. */
export const NOVELTY_SQL = `(o.status = 'novedad' OR (o.operator_ref <> '' AND o.operator_state = '6'))`;

/** La última novedad del pedido y lo último que escribió el cliente. */
export const NOVELTY_JOINS = `LEFT JOIN LATERAL (SELECT i.customer_choice AS choice, i.description AS incident, i.created_at AS incident_at FROM hermes_incidents i WHERE i.order_id = o.id ORDER BY i.created_at DESC LIMIT 1) n ON true
           LEFT JOIN LATERAL (SELECT m.body AS said, m.created_at AS said_at FROM hermes_messages m WHERE m.order_id = o.id AND m.direction = 'in' ORDER BY m.created_at DESC LIMIT 1) d ON true`;

export const ORDER_LABEL: Record<string, string> = { por_confirmar: 'Por confirmar', confirmado: 'Confirmado', despachado: 'Despachado', en_reparto: 'En reparto', novedad: 'En novedad', entregado: 'Entregado', devuelto: 'Devuelto', cancelado: 'Cancelado' };

export type Answer = 'reprogramar' | 'corrige_direccion' | 'rechaza' | 'escribio' | 'no_ha_respondido';
export const ANSWER_LABEL: Record<Answer, string> = {
  reprogramar: 'Pide reprogramar la entrega', corrige_direccion: 'Corrigió la dirección', rechaza: 'No lo quiere',
  escribio: 'Escribió, revisar el mensaje', no_ha_respondido: 'No ha respondido',
};

/** Qué respondió el cliente a la novedad. Lo que escribió antes de la novedad no cuenta como respuesta. */
export function answerOf(o: { choice: string | null; incident_at: Date | null; said_at: Date | null }): Answer {
  if (o.choice === 'reprogramar' || o.choice === 'corrige_direccion' || o.choice === 'rechaza') return o.choice;
  return o.said_at && o.incident_at && new Date(o.said_at) > new Date(o.incident_at) ? 'escribio' : 'no_ha_respondido';
}

/** Dónde va la guía ahora, según la transportadora. */
export const guideNow = (o: { guide_platform: string; operator_state: string; status: string }): string => o.guide_platform || hokoStateLabel(o.operator_state) || ORDER_LABEL[o.status] || o.status;
/** Desde cuándo está así. Hoko no lo guarda: ahí se usa la fecha de la novedad. */
export const guideSince = (o: { guide_platform: string; guide_platform_at: Date | null; incident_at: Date | null }): Date | null => (o.guide_platform ? o.guide_platform_at : o.incident_at);

/** ¿La guía todavía espera una solución? En bodega o centro de acopio también: ahí queda el paquete tras un intento fallido. */
const needsAnswer = (o: { guide_platform: string; operator_state: string }): boolean =>
  o.guide_platform ? /novedad|intento de entrega|telemercadeo|bodega|acopio/i.test(o.guide_platform) : ['', '6', '8'].includes(o.operator_state);

/** Las únicas solicitudes que existen en la hoja de novedades de la transportadora. Las dos últimas solo las pone una persona. */
export type Request = 'VOLVER A OFRECER' | 'DEVOLVER AL REMITENTE' | 'CIERRE LOGÍSTICO' | 'PQR';

/**
 * Qué se le pide a la transportadora según lo que respondió el cliente. Si no se puede saber, la solicitud queda vacía y
 * «pending» dice qué falta: devolver un pedido no se decide solo.
 */
export function requestOf(o: { choice: string | null; incident: string | null; incident_at: Date | null; said_at: Date | null; guide_platform: string; operator_state: string }): { request: Request | ''; pending: string } {
  if (!needsAnswer(o)) return { request: '', pending: 'Nada: la guía ya se movió' };
  const answer = answerOf(o);
  if (answer === 'reprogramar' || answer === 'corrige_direccion') return { request: 'VOLVER A OFRECER', pending: '' };
  if (answer === 'rechaza') return { request: 'DEVOLVER AL REMITENTE', pending: 'Confirmar con el cliente' };
  if (answer === 'escribio') return { request: '', pending: 'Leer el mensaje del cliente' };
  // El cliente no ha dicho nada: se insiste, salvo que la transportadora diga que no lo quiere o que no puede llegar.
  return /cancela|niega|rechaz|rehus|no desea|no lo quiere|cobertura|direcci[oó]n/i.test(o.incident ?? '') ? { request: '', pending: 'Llamar al cliente' } : { request: 'VOLVER A OFRECER', pending: '' };
}

/** Días que una novedad gestionada queda fuera de la lista si la guía sigue en novedad sin moverse. */
const HANDLED_DAYS = 3;
/**
 * ¿Ya se gestionó? «si» = no hay que volver a mirarla. «volvio» = se gestionó, pero la transportadora reportó algo nuevo,
 * o pasaron los días y sigue en novedad: hay que insistir.
 */
export function handledState(o: { novelty_handled_at: Date | null; incident_at: Date | null; guide_platform: string; guide_platform_at: Date | null; operator_state: string }, now = Date.now()): '' | 'si' | 'volvio' {
  if (!o.novelty_handled_at) return '';
  const at = new Date(o.novelty_handled_at).getTime();
  const after = (d: Date | null) => Boolean(d) && new Date(d!).getTime() > at;
  if (after(o.incident_at)) return 'volvio';
  const stillNovelty = o.guide_platform ? /novedad|intento de entrega|telemercadeo/i.test(o.guide_platform) : o.operator_state === '6';
  return stillNovelty && (after(o.guide_platform ? o.guide_platform_at : null) || now - at > HANDLED_DAYS * 86_400_000) ? 'volvio' : 'si';
}

/** El último mensaje en una sola línea, recortado. */
export const oneLine = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
