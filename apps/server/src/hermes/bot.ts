// Hermes · motor del bot. Lleva cada pedido desde la confirmación hasta la entrega o la devolución.
// Toda la conversación pasa por aquí: lo que envía el bot, lo que responde el cliente y cuándo debe intervenir una persona.
import { db } from '../db/db.ts';
import { decryptSecret } from '../core/secrets.ts';
import { checkAddress } from './address.ts';
import * as pancake from './pancake.ts';
import { guideImage } from './guide-image.ts';
import { randomBytes } from 'node:crypto';
import { publicUrl } from '../argos/extension.routes.ts';

export const FINAL_STATUSES = ['entregado', 'devuelto', 'cancelado'];
export const INCIDENT_LABEL: Record<string, string> = {
  direccion: 'Dirección errada o incompleta',
  ausente: 'Cliente ausente',
  rehusado: 'Pedido rehusado',
  telefono: 'Teléfono no contesta o errado',
  zona: 'Zona de difícil acceso',
  otro: 'Otra novedad',
};

export interface Order {
  id: string;
  company_id: string;
  code: string;
  customer_name: string;
  phone: string;
  address: string;
  city: string;
  notes: string;
  items: { name: string; qty: number; price: number; free?: boolean }[];
  total: number;
  payment: string;
  status: string;
  awaiting: string | null;
  carrier: string;
  tracking_number: string;
  tracking_url: string;
  reminders_sent: number;
  last_outbound_at: Date | null;
  created_at: Date;
  last_inbound_at?: Date | null;
  address_check?: { missing?: string[] } | null;
  /** Espera a una persona, y por qué. */
  attention?: boolean;
  attention_reason?: string;
}

interface Outgoing {
  template: string;
  body: string;
  /** Foto que manda una persona del equipo (hermes_chat_images). Solo sale con la conversación abierta. */
  photo?: string;
  buttons?: { label: string; payload: string }[];
  /** Variables de la plantilla de WhatsApp. Solo las tienen los avisos que pueden salir sin que el cliente haya escrito antes. */
  params?: Record<string, string>;
  /** Dirección pública de la imagen del encabezado, cuando la plantilla lleva una. */
  image?: string;
  /** Qué mandar si la plantilla con imagen no sale (la foto no se pudo sacar o WhatsApp no la recibió). */
  fallback?: Outgoing;
}

const money = (n: number) => `$${n.toLocaleString('es-CO')}`;
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';
// Un producto escrito como texto libre (p. ej. «2 fajas talla M y 1 crema») se muestra tal cual, sin cantidad delante.
const itemsText = (o: Order) => o.items.map((i) => (i.free ? i.name : `${i.qty} × ${i.name}`)).join(', ');
/** Si al validador le falta algo de la dirección, el bot se lo pide al cliente en el mismo mensaje. */
const missingLine = (o: Order) => {
  const m = o.address_check?.missing ?? [];
  return m.length ? `\nPara que llegue sin problemas nos falta ${m.join(' y ')}. Pulsa «Corregir datos» y envíanos la dirección completa.` : '';
};
const payLine = (o: Order) => (o.payment === 'pagado' ? 'Tu pedido ya está pago.' : `Total a pagar al recibir: ${money(o.total)}.`);

/** Una variable de plantilla no admite saltos de línea ni espacios repetidos. */
const v = (text: string, max = 300) => text.replace(/\s+/g, ' ').trim().slice(0, max) || '-';
const payVar = (o: Order) => (o.payment === 'pagado' ? 'Tu pedido ya está pago' : `Total a pagar al recibir: ${money(o.total)}`);
const deliveryVar = (o: Order) => (o.payment === 'pagado' ? 'Ya está pago, solo debes recibirlo' : `Ten listos ${money(o.total)} para recibirlo`);
const INCIDENT_REASON: Record<string, string> = {
  direccion: 'la transportadora no pudo ubicar la dirección',
  ausente: 'la transportadora pasó a entregarlo y no encontró a nadie',
  rehusado: 'la transportadora informa que el pedido no fue recibido',
  telefono: 'la transportadora no logró comunicarse contigo',
  zona: 'la transportadora tiene dificultades para llegar a la dirección',
  otro: 'la transportadora reportó un inconveniente',
};

/**
 * Plantillas que deben existir aprobadas en WhatsApp para poder escribirle a un cliente que no ha escrito en las últimas 24 horas.
 * El texto de aquí es el que se registra en Meta, con las variables por nombre. Las obligatorias son las que hacen avanzar el pedido.
 */
export const TEMPLATES: { key: string; title: string; required: boolean; when: string; text: string; buttons: string[]; sample: Record<string, string> }[] = [
  {
    key: 'hermes_confirmacion', title: 'Confirmación del pedido', required: true, when: 'Al crear el pedido, solo si el cliente debe confirmar.',
    text: 'Hola {{customer_name}} 👋 Soy {{agent_name}} de {{company}}.\n\n¡Gracias por tu compra! Estos son los datos de tu pedido {{order_code}}:\n\n🛍️ Productos: {{items}}\n📍 Dirección: {{address}}\n💵 {{payment}}\n\n¿Me confirmas que todo está bien para despacharlo?',
    buttons: ['Confirmar pedido', 'Corregir datos', 'Cancelar'],
    sample: { customer_name: 'Laura', agent_name: 'Valentina', order_code: 'H-000123', company: 'Mi Tienda', items: '2 fajas talla M', payment: 'Total a pagar al recibir: $120.000', address: 'Calle 10 # 5-20, barrio Centro, Cali' },
  },
  {
    key: 'hermes_pedido_recibido', title: 'Datos del pedido, sin exigir respuesta', required: false, when: 'Al crear el pedido. Sin esta plantilla, el cliente no recibe los datos de su pedido.',
    text: 'Hola {{customer_name}} 👋 Soy {{agent_name}} de {{company}}.\n\n¡Gracias por tu compra! Ya estamos preparando tu pedido {{order_code}}:\n\n🛍️ Productos: {{items}}\n📍 Dirección: {{address}}\n💵 {{payment}}\n\nSi todo está bien no tienes que hacer nada: te escribo apenas lo despachemos. Si hay algo por corregir, avísame aquí.',
    buttons: ['Corregir datos', 'Cancelar'],
    sample: { customer_name: 'Laura', agent_name: 'Valentina', order_code: 'H-000123', company: 'Mi Tienda', items: '2 fajas talla M', payment: 'Total a pagar al recibir: $120.000', address: 'Calle 10 # 5-20, barrio Centro, Cali' },
  },
  {
    key: 'hermes_recordatorio', title: 'Recordatorio de confirmación', required: true, when: 'Si el cliente no responde la confirmación.',
    text: 'Hola {{customer_name}}, soy {{agent_name}} otra vez 😊 Quiero asegurarme de que tu pedido {{order_code}} te llegue sin problema. Lo enviamos a: {{address}}. ¿Está todo bien para despacharlo?',
    buttons: ['Confirmar pedido', 'Corregir datos', 'Cancelar'],
    sample: { customer_name: 'Laura', agent_name: 'Valentina', order_code: 'H-000123', address: 'Calle 10 # 5-20, barrio Centro, Cali' },
  },
  {
    key: 'hermes_guia', title: 'Pedido despachado', required: true, when: 'Al despachar, con la guía.',
    text: '¡Buenas noticias! 📦 Tu pedido {{order_code}} ya va en camino.\n\n🚚 Transportadora: {{carrier}}\n🔢 Guía: {{tracking_number}}\n\nTe aviso apenas salga a reparto.',
    buttons: [],
    sample: { order_code: 'H-000123', carrier: 'Interrapidísimo', tracking_number: '240012345678' },
  },
  {
    key: 'hermes_guia_pdf', title: 'Pedido despachado, con el PDF de la guía', required: false, when: 'Al despachar, cuando el operador tiene su cuenta conectada. Si está aprobada, se usa en lugar de «Pedido despachado».',
    text: '¡Buenas noticias! 📦 Tu pedido {{order_code}} ya va en camino.\n\n🚚 Transportadora: {{carrier}}\n🔢 Guía: {{tracking_number}}\n📄 Ábrela aquí: {{guide_url}}\n\nTe aviso apenas salga a reparto.',
    buttons: [],
    sample: { order_code: 'H-000123', carrier: 'Interrapidísimo', tracking_number: '240012345678', guide_url: `${publicUrl()}/g/Ab3xK9pQ2mZt7LwD` },
  },
  {
    key: 'hermes_guia_foto', title: 'Pedido despachado, con la foto de la guía', required: false, when: 'Al despachar, cuando el operador tiene su cuenta conectada. El cliente recibe la foto de la guía arriba del mensaje. Al crearla en Meta ponle encabezado de tipo imagen (sube cualquier foto de una guía como muestra) y un texto corto sin variables. Si está aprobada, se usa en lugar de las otras dos de despacho.',
    text: 'Tu pedido ya va en camino 📦 Te adjunto la foto de tu guía.',
    buttons: [],
    sample: {},
  },
  {
    key: 'hermes_novedad', title: 'Novedad de entrega', required: true, when: 'Cuando la transportadora reporta un problema.',
    text: 'Hola {{customer_name}}, te escribo por tu pedido {{order_code}}: {{reason}}. No te preocupes, lo resolvemos juntos. ¿Cómo prefieres que sigamos?',
    buttons: ['Reprogramar entrega', 'Corregir dirección', 'Ya no lo quiero'],
    sample: { customer_name: 'Laura', order_code: 'H-000123', reason: 'la transportadora pasó a entregarlo y no encontró a nadie' },
  },
  {
    key: 'hermes_oficina', title: 'Reclamar en oficina', required: false, when: 'Cuando el paquete queda en una oficina de la transportadora para que el cliente lo recoja.',
    text: 'Hola {{customer_name}} 📦 Tu pedido {{order_code}} ya está listo para que lo recojas en la oficina de {{carrier}} en {{city}}.\n\n🔢 Guía: {{tracking_number}}\n🪪 Lleva tu documento de identidad\n💵 {{payment}}\n\n¡Te esperamos!',
    buttons: [],
    sample: { customer_name: 'Laura', order_code: 'H-000123', carrier: 'Interrapidísimo', city: 'Cali', tracking_number: '240012345678', payment: 'Ten listos $120.000 para recibirlo' },
  },
  {
    key: 'hermes_oficina_recordatorio', title: 'Sigue en oficina', required: false, when: 'Si pasan los días y el cliente no ha reclamado el paquete en la oficina.',
    text: 'Hola {{customer_name}}, tu pedido {{order_code}} te espera hace {{days}} días en la oficina de {{carrier}} en {{city}} 📦 Si no se reclama a tiempo, la transportadora lo devuelve. ¿Vas a pasar por él?',
    buttons: ['Sí, voy a pasar', 'Ya lo recogí', 'No puedo ir'],
    sample: { customer_name: 'Laura', order_code: 'H-000123', days: '2', carrier: 'Interrapidísimo', city: 'Cali' },
  },
  {
    key: 'hermes_en_reparto', title: 'Sale a reparto', required: false, when: 'El día que el pedido sale a reparto.',
    text: '¡Hoy llega! 🚚 {{customer_name}}, tu pedido {{order_code}} sale a reparto hoy. {{payment}}. Gracias por estar pendiente.',
    buttons: [],
    sample: { customer_name: 'Laura', order_code: 'H-000123', payment: 'Ten listos $120.000 para recibirlo' },
  },
  {
    key: 'hermes_entregado', title: 'Pedido entregado', required: false, when: 'Al marcar el pedido como entregado.',
    text: '¡Entregado! 🎉 {{customer_name}}, tu pedido {{order_code}} ya está en tus manos. Gracias por confiar en nosotros.',
    buttons: [],
    sample: { customer_name: 'Laura', order_code: 'H-000123' },
  },
  {
    key: 'hermes_confirmado', title: 'Pedido confirmado', required: false, when: 'Cuando una persona del equipo confirma el pedido a mano.',
    text: '¡Listo, {{customer_name}}! ✅ Tu pedido {{order_code}} quedó confirmado. Te escribo por aquí apenas lo despachemos.',
    buttons: [],
    sample: { customer_name: 'Laura', order_code: 'H-000123' },
  },
  {
    key: 'hermes_cancelado', title: 'Pedido cancelado', required: false, when: 'Cuando una persona del equipo cancela el pedido.',
    text: 'Hola {{customer_name}}, tu pedido {{order_code}} quedó cancelado. Si fue un error, respóndeme por aquí y lo revisamos.',
    buttons: [],
    sample: { customer_name: 'Laura', order_code: 'H-000123' },
  },
];

/** El texto que el cliente recibe cuando el aviso sale como plantilla. */
export function renderTemplate(key: string, params: Record<string, string>): string {
  const t = TEMPLATES.find((x) => x.key === key);
  return t ? t.text.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => params[name] ?? '') : '';
}

// Textos de los mensajes. Para envío real por WhatsApp, cada uno debe existir como plantilla aprobada por Meta
// con este mismo contenido (la clave `template` es el nombre de la plantilla).
const CONFIRM_BUTTONS = [
  { label: 'Confirmar pedido', payload: 'CONFIRMAR' },
  { label: 'Corregir datos', payload: 'CORREGIR' },
  { label: 'Cancelar', payload: 'CANCELAR' },
];
const OFFICE_BUTTONS = [
  { label: 'Sí, voy a pasar', payload: 'OFICINA_VOY' },
  { label: 'Ya lo recogí', payload: 'OFICINA_RECOGIDO' },
  { label: 'No puedo ir', payload: 'OFICINA_NO' },
];
export const MESSAGES = {
  confirmacion: (o: Order, company: string, agent: string): Outgoing => ({
    template: 'hermes_confirmacion',
    body: `Hola ${firstName(o.customer_name)} 👋 Soy ${agent} de ${company}.\n\n¡Gracias por tu compra! Estos son los datos de tu pedido ${o.code}:\n\n🛍️ Productos: ${itemsText(o)}\n📍 Dirección: ${o.address}, ${o.city}${o.notes ? ` (${o.notes})` : ''}\n💵 ${payVar(o)}${missingLine(o)}\n\n¿Me confirmas que todo está bien para despacharlo?`,
    buttons: CONFIRM_BUTTONS,
    params: { customer_name: v(firstName(o.customer_name), 60), agent_name: v(agent, 40), order_code: o.code, company: v(company, 80), items: v(itemsText(o)), payment: payVar(o), address: v(`${o.address}, ${o.city}`) },
  }),
  pedido_recibido: (o: Order, company: string, agent: string): Outgoing => ({
    template: 'hermes_pedido_recibido',
    body: `Hola ${firstName(o.customer_name)} 👋 Soy ${agent} de ${company}.\n\n¡Gracias por tu compra! Ya estamos preparando tu pedido ${o.code}:\n\n🛍️ Productos: ${itemsText(o)}\n📍 Dirección: ${o.address}, ${o.city}${o.notes ? ` (${o.notes})` : ''}\n💵 ${payVar(o)}${missingLine(o)}\n\nSi todo está bien no tienes que hacer nada: te escribo apenas lo despachemos. Si hay algo por corregir, avísame aquí.`,
    buttons: CONFIRM_BUTTONS.filter((b) => b.payload !== 'CONFIRMAR'),
    params: { customer_name: v(firstName(o.customer_name), 60), agent_name: v(agent, 40), order_code: o.code, company: v(company, 80), items: v(itemsText(o)), payment: payVar(o), address: v(`${o.address}, ${o.city}`) },
  }),
  recordatorio: (o: Order, agent: string): Outgoing => ({
    template: 'hermes_recordatorio',
    body: `Hola ${firstName(o.customer_name)}, soy ${agent} otra vez 😊 Quiero asegurarme de que tu pedido ${o.code} te llegue sin problema. Lo enviamos a: ${o.address}, ${o.city}. ¿Está todo bien para despacharlo?`,
    buttons: CONFIRM_BUTTONS,
    params: { customer_name: v(firstName(o.customer_name), 60), agent_name: v(agent, 40), order_code: o.code, address: v(`${o.address}, ${o.city}`) },
  }),
  datos_actualizados: (o: Order): Outgoing => ({
    template: 'hermes_datos_actualizados',
    body: `¡Perfecto! Ya actualicé la dirección de tu pedido ${o.code}: ${o.address}, ${o.city}. ${payLine(o)}${missingLine(o)} ¿Así sí lo despachamos?`,
    buttons: CONFIRM_BUTTONS,
  }),
  pedir_direccion: (): Outgoing => ({ template: 'hermes_pedir_direccion', body: 'Claro que sí. Escríbeme la dirección completa en un solo mensaje, así: Calle 10 # 5-20, barrio Centro, apto 201.' }),
  direccion_incompleta: (missing: string[]): Outgoing => ({
    template: 'hermes_direccion_incompleta',
    body: `¡Gracias! Para que tu pedido llegue sin problema todavía me falta ${missing.join(' y ') || 'completar la dirección'}. Escríbemela completa así: Calle 10 # 5-20, barrio Centro, apto 201.`,
  }),
  /** Respuesta a un saludo o a «¿cómo va mi pedido?»: dónde está el pedido ahora mismo. Solo se envía como respuesta, así que no necesita plantilla. */
  estado: (o: Order, link = ''): Outgoing => {
    const name = firstName(o.customer_name);
    const guide = `🚚 Transportadora: ${o.carrier || 'la transportadora'}\n🔢 Guía: ${o.tracking_number}${link ? `\n📄 Ábrela aquí: ${link}` : ''}`;
    const body =
      o.status === 'en_reparto' ? `Hola ${name} 👋 Tu pedido ${o.code} ya salió a reparto.\n\n${guide}\n\n${o.payment === 'pagado' ? 'Ten a alguien pendiente para recibirlo.' : `Ten listos ${money(o.total)} para recibirlo.`}`
      : o.status === 'despachado' ? `Hola ${name} 👋 Tu pedido ${o.code} ya va en camino.\n\n${guide}\n\nTe aviso apenas salga a reparto.`
      : `Hola ${name} 👋 Tu pedido ${o.code} está en preparación. Te escribo por aquí con el número de guía apenas lo despachemos.`;
    return { template: 'hermes_estado', body };
  },
  confirmado: (o: Order): Outgoing => ({ template: 'hermes_confirmado', body: `¡Listo, ${firstName(o.customer_name)}! ✅ Tu pedido ${o.code} quedó confirmado. Te escribo por aquí apenas lo despachemos.`, params: { customer_name: v(firstName(o.customer_name), 60), order_code: o.code } }),
  cancelado: (o: Order): Outgoing => ({ template: 'hermes_cancelado', body: `Entendido, ${firstName(o.customer_name)}. Tu pedido ${o.code} quedó cancelado. Si fue un error, respóndeme por aquí y lo revisamos.`, params: { customer_name: v(firstName(o.customer_name), 60), order_code: o.code } }),
  /** `link`: enlace al PDF de la guía. `withLink`: usar la plantilla que lleva el enlace (si la empresa la tiene aprobada). */
  guia: (o: Order, link = '', withLink = false): Outgoing => ({
    template: withLink ? 'hermes_guia_pdf' : 'hermes_guia',
    body: `¡Buenas noticias! 📦 Tu pedido ${o.code} ya va en camino.\n\n🚚 Transportadora: ${o.carrier || 'la transportadora'}\n🔢 Guía: ${o.tracking_number}${link ? `\n📄 Ábrela aquí: ${link}` : ''}\n\nTe aviso apenas salga a reparto.`,
    params: { order_code: o.code, carrier: v(o.carrier || 'la transportadora', 60), tracking_number: v(o.tracking_number, 60), ...(withLink ? { guide_url: link } : {}) },
  }),
  en_reparto: (o: Order): Outgoing => ({
    template: 'hermes_en_reparto',
    body: `¡Hoy llega! 🚚 ${firstName(o.customer_name)}, tu pedido ${o.code} sale a reparto hoy. ${o.payment === 'pagado' ? 'Ten a alguien pendiente para recibirlo.' : `Ten listos ${money(o.total)} para recibirlo.`}`,
    params: { customer_name: v(firstName(o.customer_name), 60), order_code: o.code, payment: deliveryVar(o) },
  }),
  oficina: (o: Order): Outgoing => ({
    template: 'hermes_oficina',
    body: `Hola ${firstName(o.customer_name)} 📦 Tu pedido ${o.code} ya está listo para que lo recojas en la oficina de ${o.carrier || 'la transportadora'} en ${o.city}.\n\n🔢 Guía: ${o.tracking_number}\n🪪 Lleva tu documento de identidad\n💵 ${deliveryVar(o)}\n\n¡Te esperamos!`,
    params: { customer_name: v(firstName(o.customer_name), 60), order_code: o.code, carrier: v(o.carrier || 'la transportadora', 60), city: v(o.city, 80), tracking_number: v(o.tracking_number, 60), payment: deliveryVar(o) },
  }),
  oficina_recordatorio: (o: Order, days: number): Outgoing => ({
    template: 'hermes_oficina_recordatorio',
    body: `Hola ${firstName(o.customer_name)}, tu pedido ${o.code} te espera hace ${days} días en la oficina de ${o.carrier || 'la transportadora'} en ${o.city} 📦 Si no se reclama a tiempo, la transportadora lo devuelve. ¿Vas a pasar por él?`,
    buttons: OFFICE_BUTTONS,
    params: { customer_name: v(firstName(o.customer_name), 60), order_code: o.code, days: String(days), carrier: v(o.carrier || 'la transportadora', 60), city: v(o.city, 80) },
  }),
  oficina_voy: (o: Order): Outgoing => ({ template: 'hermes_oficina_voy', body: `¡Perfecto! 😊 Te esperan en la oficina de ${o.carrier || 'la transportadora'} en ${o.city}. Lleva tu documento de identidad y el número de guía: ${o.tracking_number}.` }),
  oficina_recogido: (): Outgoing => ({ template: 'hermes_oficina_recogido', body: '¡Qué bueno! 🎉 Gracias por avisarme. Que lo disfrutes.' }),
  oficina_no: (): Outgoing => ({ template: 'hermes_oficina_no', body: 'Entendido, gracias por avisarme. Ya le paso tu caso al equipo para buscar una solución.' }),
  novedad: (o: Order, type: string): Outgoing => ({
    template: 'hermes_novedad',
    params: { customer_name: v(firstName(o.customer_name), 60), order_code: o.code, reason: INCIDENT_REASON[type] ?? INCIDENT_REASON.otro },
    body:
      {
        direccion: `La transportadora no pudo ubicar la dirección de tu pedido ${o.code} (${o.address}, ${o.city}).`,
        ausente: `La transportadora pasó a entregar tu pedido ${o.code} y no encontró a nadie.`,
        rehusado: `La transportadora nos informa que tu pedido ${o.code} no fue recibido.`,
        telefono: `La transportadora no logró comunicarse contigo para entregar tu pedido ${o.code}.`,
        zona: `La transportadora tiene dificultades para llegar a la dirección de tu pedido ${o.code}.`,
        otro: `Hubo una novedad con la entrega de tu pedido ${o.code}.`,
      }[type] + ' No te preocupes, lo resolvemos juntos. ¿Cómo prefieres que sigamos?',
    buttons: [
      { label: 'Reprogramar entrega', payload: 'REPROGRAMAR' },
      { label: 'Corregir dirección', payload: 'CORREGIR_DIR' },
      { label: 'Ya no lo quiero', payload: 'RECHAZAR' },
    ],
  }),
  novedad_recibida: (): Outgoing => ({ template: 'hermes_novedad_recibida', body: '¡Gracias! Ya le avisé a la transportadora y te escribo apenas salga de nuevo a reparto.' }),
  novedad_rechazo: (): Outgoing => ({ template: 'hermes_novedad_rechazo', body: 'Entendido, gracias por avisarme. Alguien de nuestro equipo te escribirá en breve.' }),
  entregado: (o: Order): Outgoing => ({ template: 'hermes_entregado', body: `¡Entregado! 🎉 ${firstName(o.customer_name)}, tu pedido ${o.code} ya está en tus manos. Gracias por confiar en nosotros.`, params: { customer_name: v(firstName(o.customer_name), 60), order_code: o.code } }),
  humano: (): Outgoing => ({ template: 'hermes_humano', body: 'Gracias por escribirme. Ya le paso tu mensaje al equipo para que te respondan en breve.' }),
};

// ───────── Utilidades ─────────
/**
 * Por qué no sirve un teléfono para un pedido: Hermes le escribe al cliente por WhatsApp, así que solo vale un celular de Colombia
 * (10 dígitos que empiezan por 3, con o sin el 57). '' si sirve. Recibe el teléfono ya normalizado.
 */
export function phoneProblem(normalized: string): string {
  if (/^573\d{9}$/.test(normalized)) return '';
  if (normalized.length < 10) return 'El teléfono está incompleto: un celular tiene 10 dígitos.';
  if (/^(57)?60\d{8}$/.test(normalized) || /^(57)?[1-8]\d{6,7}$/.test(normalized)) return 'Ese número es un teléfono fijo. Solo se reciben celulares de Colombia (10 dígitos que empiezan por 3).';
  return 'Ese número no es un celular de Colombia. Solo se reciben celulares colombianos (10 dígitos que empiezan por 3).';
}

export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  return digits.length === 10 && digits.startsWith('3') ? `57${digits}` : digits; // celular colombiano sin indicativo
}

export async function settingsOf(companyId: string): Promise<{ driver: string; reminderMinutes: number[]; escalateMinutes: number; botName: string; noReplyAction: 'persona' | 'confirmar'; confirmationMode: 'obligatoria' | 'informativa' | 'ninguna' }> {
  const { rows } = await db.query(`SELECT driver, reminder_minutes, escalate_minutes, bot_name, no_reply_action, confirmation_mode FROM hermes_settings WHERE company_id = $1`, [companyId]);
  const r = rows[0];
  return { driver: r?.driver ?? 'simulado', reminderMinutes: r?.reminder_minutes ?? [30, 180], escalateMinutes: r?.escalate_minutes ?? 360, botName: r?.bot_name ?? '', noReplyAction: r?.no_reply_action === 'confirmar' ? 'confirmar' : 'persona', confirmationMode: r?.confirmation_mode === 'obligatoria' || r?.confirmation_mode === 'ninguna' ? r.confirmation_mode : 'informativa' };
}

export async function getOrder(companyId: string, id: string): Promise<Order | null> {
  const { rows } = await db.query(`SELECT * FROM hermes_orders WHERE id = $1 AND company_id = $2`, [id, companyId]);
  return rows[0] ?? null;
}

export async function logEvent(o: { id: string; company_id: string }, type: string, detail = '', actor = 'Hermes'): Promise<void> {
  await db.query(`INSERT INTO hermes_events (company_id, order_id, type, detail, actor) VALUES ($1, $2, $3, $4, $5)`, [o.company_id, o.id, type, detail, actor]);
}

async function patch(o: Order, fields: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  await db.query(`UPDATE hermes_orders SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [o.id, ...keys.map((k) => fields[k])]);
  Object.assign(o, fields);
}

export async function setAttention(o: Order, reason: string): Promise<void> {
  // Se conserva el momento en que empezó a esperar: así la bandeja ordena por quién lleva más tiempo.
  await db.query(`UPDATE hermes_orders SET attention_at = now() WHERE id = $1 AND NOT attention`, [o.id]);
  await patch(o, { attention: true, attention_reason: reason });
  await logEvent(o, 'atencion', reason);
  void flagUnread(o.company_id, o.phone);
}

/**
 * El pedido necesita a una persona: además de la bandeja de Hermes, la conversación queda como no leída en Pancake.
 * No bloquea ni falla nada si Pancake no responde: es solo una ayuda visual para el equipo.
 */
async function flagUnread(companyId: string, phone: string): Promise<void> {
  try {
    const ch = await channelOf(companyId);
    if (ch.driver === 'pancake' && ch.channel && phone) await pancake.markUnread(ch.channel, phone);
  } catch {
    // sin canal o sin red: la bandeja de Hermes ya lo muestra
  }
}

/** Una persona toma la conversación (el bot deja de responder en ese pedido) o se la devuelve al bot. */
export async function setBotPaused(o: Order, paused: boolean, actor: string): Promise<void> {
  await patch(o, { bot_paused: paused, taken_by: paused ? actor : '' });
  await logEvent(o, paused ? 'bot_pausado' : 'bot_reanudado', paused ? `${actor} tomó la conversación` : 'La conversación volvió al bot', actor);
}

/** Canal de WhatsApp de la empresa: modo, página de Pancake con su token y las plantillas aprobadas. */
export async function channelOf(companyId: string): Promise<{ driver: string; channel: pancake.Channel | null; templates: Record<string, string> }> {
  const { rows } = await db.query(`SELECT driver, pancake_page_id, pancake_token, templates FROM hermes_settings WHERE company_id = $1`, [companyId]);
  const r = rows[0];
  let token = '';
  try {
    token = r?.pancake_token ? decryptSecret(r.pancake_token) : '';
  } catch {
    token = ''; // la clave de cifrado cambió: hay que volver a pegar el token
  }
  return { driver: r?.driver ?? 'simulado', channel: r?.pancake_page_id && token ? { pageId: r.pancake_page_id, token } : null, templates: r?.templates ?? {} };
}

/** Botones que el bot ofrece. En WhatsApp, pulsar uno llega como un mensaje con su texto. */
const BUTTON_PAYLOADS: Record<string, string> = {};
const plainLabel = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
/** Si el texto recibido es exactamente el de un botón, devuelve su código. */
for (const b of [...CONFIRM_BUTTONS, ...OFFICE_BUTTONS, ...(MESSAGES.novedad({ code: '', customer_name: '' } as Order, 'otro').buttons ?? [])]) BUTTON_PAYLOADS[plainLabel(b.label)] = b.payload;
export const payloadOfLabel = (text: string): string | undefined => BUTTON_PAYLOADS[plainLabel(text)];

// WhatsApp deja escribir texto libre solo durante 24 horas desde el último mensaje del cliente. Se deja una hora de margen.
const WINDOW_MS = 23 * 3600_000;
const withOptions = (msg: Outgoing) => (msg.buttons?.length ? `${msg.body}\n\nResponde con una de estas opciones: ${msg.buttons.map((b) => b.label).join(' · ')}` : msg.body);

/**
 * Envía un mensaje al cliente con el canal configurado.
 * En modo simulado solo queda registrado: sirve para probar todo el recorrido sin costo ni mensajes reales.
 * Por WhatsApp: dentro de las 24 horas desde el último mensaje del cliente va como texto; fuera de ellas, como plantilla aprobada.
 */
/** WhatsApp solo deja escribir libremente (texto o fotos) si el cliente escribió hace menos de 24 horas. */
const isWindowOpen = (o: Order) => Boolean(o.last_inbound_at) && Date.now() - new Date(o.last_inbound_at!).getTime() < WINDOW_MS;

export async function send(o: Order, msg: Outgoing, sender = 'Hermes'): Promise<{ ok: boolean; error: string }> {
  const ch = await channelOf(o.company_id);
  let status = 'simulado';
  let kind = msg.template ? 'plantilla' : 'texto';
  let body = msg.body;
  let delivery: { mode: 'texto' | 'plantilla' | 'imagen'; photo?: string; templateId?: string; params?: Record<string, string>; image?: string; fallback?: { template: string; templateId: string; params: Record<string, string> } } | null = null;
  let error = '';
  if (ch.driver !== 'simulado') {
    const windowOpen = isWindowOpen(o);
    const templateId = msg.params ? ch.templates[msg.template] : undefined;
    if (!ch.channel) {
      status = 'fallido';
      error = 'El canal de WhatsApp no está conectado';
    } else if (windowOpen) {
      kind = msg.photo ? 'imagen' : 'texto';
      body = withOptions(msg);
      status = 'en_cola';
      delivery = msg.photo ? { mode: 'imagen', photo: msg.photo } : { mode: 'texto' };
    } else if (templateId && msg.params) {
      kind = 'plantilla';
      body = `${msg.image ? '🖼️ Foto de la guía\n\n' : ''}${renderTemplate(msg.template, msg.params)}`;
      status = 'en_cola';
      delivery = { mode: 'plantilla', templateId, params: msg.params };
      if (msg.image) {
        delivery.image = msg.image;
        const fb = msg.fallback;
        if (fb?.params && ch.templates[fb.template]) delivery.fallback = { template: fb.template, templateId: ch.templates[fb.template], params: fb.params };
      }
    } else if (msg.params && !TEMPLATES.find((t) => t.key === msg.template)?.required) {
      // Aviso de cortesía sin plantilla: no se envía y no es motivo para molestar a nadie.
      status = 'omitido';
      error = 'No se envió: el cliente no ha escrito en las últimas 24 horas y este aviso no tiene plantilla configurada';
    } else {
      status = 'fallido';
      error = 'el cliente no ha escrito en las últimas 24 horas y no hay una plantilla aprobada para este mensaje';
    }
  }
  await db.query(
    `INSERT INTO hermes_messages (company_id, order_id, phone, direction, kind, template, body, buttons, status, sender, error, delivery, media)
     VALUES ($1, $2, $3, 'out', $4, $5, $6, $7::jsonb, $8, $9, $10, $11::jsonb, $12::jsonb)`,
    [o.company_id, o.id, o.phone, kind, msg.template, body, JSON.stringify(msg.buttons ?? []), status, sender, error, delivery ? JSON.stringify(delivery) : null, msg.photo ? JSON.stringify([{ type: 'image', id: msg.photo }]) : null],
  );
  await patch(o, { last_outbound_at: new Date().toISOString() });
  if (status === 'fallido') await setAttention(o, `No se pudo enviar un mensaje por WhatsApp: ${error}`);
  // El envío real lo hace la cola, a un ritmo que Pancake acepta. Se la despierta enseguida para no esperar a la tarea periódica.
  if (status === 'en_cola') setImmediate(() => void deliverQueued().catch(() => {}));
  return { ok: status !== 'fallido', error };
}

// ───────── Cola de envíos ─────────
const MAX_ATTEMPTS = 5;
let delivering = false;

/**
 * Entrega los mensajes en cola, uno tras otro y en el orden en que se crearon.
 * Un fallo pasajero (límite de uso, red) se reintenta más tarde con esperas cada vez mayores; uno definitivo queda como fallido y pide atención.
 */
export async function deliverQueued(): Promise<void> {
  if (delivering) return;
  delivering = true;
  try {
    // Un recordatorio de oficina repetido (mismo pedido, ya hay otro enviado o en cola en las últimas 10 horas) no sale.
    await db.query(
      `UPDATE hermes_messages m SET status = 'fallido', error = 'Repetido: ya había otro recordatorio igual para este pedido'
        WHERE m.status = 'en_cola' AND m.template = 'hermes_oficina_recordatorio' AND m.order_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM hermes_messages x WHERE x.order_id = m.order_id AND x.template = m.template AND x.id <> m.id
                        AND x.status IN ('enviado', 'en_cola') AND x.created_at > m.created_at - interval '10 hours'
                        AND (x.created_at, x.id) < (m.created_at, m.id))`,
    );
    for (;;) {
      const { rows } = await db.query(
        `SELECT id, company_id, order_id, phone, body, delivery, attempts FROM hermes_messages
          WHERE status = 'en_cola' AND (next_attempt_at IS NULL OR next_attempt_at <= now()) ORDER BY created_at, id LIMIT 25`,
      );
      if (!rows.length) return;
      for (const m of rows) await deliverOne(m);
    }
  } finally {
    delivering = false;
  }
}

type Queued = { id: string; company_id: string; order_id: string | null; phone: string; body: string; delivery: { mode: string; photo?: string; templateId?: string; params?: Record<string, string>; link?: string; image?: string; direct?: boolean; guide?: string; fallback?: { template: string; templateId: string; params: Record<string, string> } } | null; attempts: number };

/**
 * La foto de la guía: se saca del PDF del operador y se manda como imagen.
 * Si no se puede (el PDF no abre, la conversión falla, Pancake no la recibe), el cliente recibe el enlace, como antes.
 */
async function deliverGuidePhoto(ch: pancake.Channel, m: Queued): Promise<pancake.SendResult> {
  const again = m.attempts + 1 < MAX_ATTEMPTS;
  const img = m.order_id ? await guideImage(m.order_id) : { ok: false as const, retry: false, error: 'sin pedido' };
  let why = img.ok ? '' : img.error;
  if (img.ok) {
    const res = await pancake.replyPhoto(ch, pancake.conversationId(ch.pageId, m.phone), img.mime, img.data);
    if (res.ok || (res.retry && again)) return res;
    why = res.error ?? 'Pancake no recibió la foto';
  } else if (img.retry && again) return { ok: false, retry: true, error: img.error };
  const link = m.delivery?.link ?? '';
  if (!link) return { ok: false, error: why };
  const text = `📄 Abre tu guía aquí: ${link}`;
  const res = await pancake.sendText(ch, m.phone, text);
  if (res.ok) await db.query(`UPDATE hermes_messages SET kind = 'texto', body = $2 WHERE id = $1`, [m.id, text]);
  return res;
}

/**
 * La plantilla de despacho con la foto de la guía arriba. Primero se saca la foto (WhatsApp la pide enseguida por su dirección);
 * si no se puede o WhatsApp no la recibe, sale la plantilla de despacho de siempre.
 */
async function deliverPhotoTemplate(ch: pancake.Channel, m: Queued): Promise<pancake.SendResult> {
  const d = m.delivery!;
  const again = m.attempts + 1 < MAX_ATTEMPTS;
  // Las guías desde el PDF de la carga ya traen su foto guardada: no hay que pedírsela al operador.
  const img = d.direct ? { ok: true as const } : m.order_id ? await guideImage(m.order_id) : { ok: false as const, retry: false, error: 'sin pedido' };
  let why = img.ok ? '' : img.error;
  if (img.ok) {
    const res = await pancake.sendTemplate(ch, m.phone, d.templateId!, d.params ?? {}, d.image);
    if (res.ok || (res.retry && again)) return res;
    why = res.error ?? 'WhatsApp no recibió la plantilla con foto';
  } else if (img.retry && again) return { ok: false, retry: true, error: img.error };
  if (!d.fallback) return { ok: false, error: why };
  const res = await pancake.sendTemplate(ch, m.phone, d.fallback.templateId, d.fallback.params);
  if (res.ok) await db.query(`UPDATE hermes_messages SET template = $2, body = $3 WHERE id = $1`, [m.id, d.fallback.template, renderTemplate(d.fallback.template, d.fallback.params)]);
  return res;
}

async function deliverOne(m: Queued): Promise<void> {
  // Se aparta el mensaje antes de enviarlo: si hay dos servidores a la vez (pasa unos minutos en cada despliegue), solo uno lo envía.
  const claim = await db.query(
    `UPDATE hermes_messages SET next_attempt_at = now() + interval '3 minutes' WHERE id = $1 AND status = 'en_cola' AND (next_attempt_at IS NULL OR next_attempt_at <= now()) RETURNING id`,
    [m.id],
  );
  if (!claim.rows.length) return;
  const ch = await channelOf(m.company_id);
  let res: pancake.SendResult;
  // `direct`: lo pidió una persona (guías desde el PDF de la carga). Sale aunque Hermes esté en modo simulado.
  if (m.delivery?.direct && m.delivery.guide && ch.channel) {
    // Alguien pudo mandársela a mano: se mira el chat justo antes. Si no se puede leer, se intenta un par de veces más.
    const chat = await pancake.listMessages(ch.channel, pancake.conversationId(ch.channel.pageId, m.phone));
    if (chat?.some((x) => x.sender === 'equipo' && x.text.includes(m.delivery!.guide!))) {
      await db.query(`UPDATE hermes_messages SET status = 'omitido', error = 'No se envió: el cliente ya tenía esta guía en el chat' WHERE id = $1`, [m.id]);
      return;
    }
    if (!chat && m.attempts < 2) {
      await db.query(`UPDATE hermes_messages SET attempts = attempts + 1, next_attempt_at = now() + interval '20 seconds', error = 'Reintentando: no se pudo leer el chat' WHERE id = $1`, [m.id]);
      return;
    }
  }
  if ((ch.driver !== 'pancake' && !m.delivery?.direct) || !ch.channel) res = { ok: false, error: 'El canal de WhatsApp se desactivó antes de enviar este mensaje' };
  else if (m.delivery?.mode === 'imagen') {
    const img = (await db.query<{ mime: string; data: string }>(`SELECT mime, data FROM hermes_chat_images WHERE company_id = $1 AND id = $2`, [m.company_id, m.delivery.photo ?? null])).rows[0];
    res = img ? await pancake.replyPhoto(ch.channel, pancake.conversationId(ch.channel.pageId, m.phone), img.mime, img.data) : { ok: false, error: 'la foto ya no está guardada' };
  } else if (m.delivery?.mode === 'guia_foto') res = await deliverGuidePhoto(ch.channel, m);
  else if (m.delivery?.mode === 'plantilla' && m.delivery.templateId && m.delivery.image) res = await deliverPhotoTemplate(ch.channel, m);
  else if (m.delivery?.mode === 'plantilla' && m.delivery.templateId) res = await pancake.sendTemplate(ch.channel, m.phone, m.delivery.templateId, m.delivery.params ?? {});
  else res = await pancake.sendText(ch.channel, m.phone, m.body);

  if (res.ok) {
    // Si Pancake repite un identificador, el mensaje igual salió: se guarda sin él.
    await db.query(`UPDATE hermes_messages SET status = 'enviado', external_id = $2, error = '' WHERE id = $1`, [m.id, res.id ?? null]).catch(() =>
      db.query(`UPDATE hermes_messages SET status = 'enviado', error = '' WHERE id = $1`, [m.id]),
    );
    // Enviar un mensaje deja la conversación como leída en Pancake: si el pedido espera a una persona, se vuelve a marcar.
    if (m.order_id && (await db.query(`SELECT 1 FROM hermes_orders WHERE id = $1 AND attention`, [m.order_id])).rows.length) void flagUnread(m.company_id, m.phone);
    return;
  }
  if (res.retry && m.attempts + 1 < MAX_ATTEMPTS) {
    const waitSeconds = 30 * 2 ** m.attempts; // 30 s, 1 min, 2 min, 4 min
    await db.query(`UPDATE hermes_messages SET attempts = attempts + 1, next_attempt_at = now() + ($2 || ' seconds')::interval, error = $3 WHERE id = $1`, [m.id, String(waitSeconds), `Reintentando: ${res.error ?? ''}`]);
    return;
  }
  await db.query(`UPDATE hermes_messages SET status = 'fallido', attempts = attempts + 1, error = $2 WHERE id = $1`, [m.id, res.error ?? 'No se pudo enviar']);
  const o = m.order_id ? await getOrder(m.company_id, m.order_id) : null;
  if (o) await setAttention(o, `No se pudo enviar un mensaje por WhatsApp: ${res.error ?? 'error desconocido'}`);
}

/** Alguien del equipo le escribió al cliente desde Pancake: queda en la conversación del pedido. */
export async function recordStaffMessage(companyId: string, rawPhone: string, body: string, name: string, externalId: string, media: pancake.Media[] = []): Promise<void> {
  const phone = normalizePhone(rawPhone);
  const { rows } = await db.query(`SELECT id FROM hermes_orders WHERE company_id = $1 AND phone = $2 ORDER BY (status IN ('entregado', 'devuelto', 'cancelado')), created_at DESC LIMIT 1`, [companyId, phone]);
  if (!rows[0]) return;
  await db.query(
    `INSERT INTO hermes_messages (company_id, order_id, phone, direction, kind, body, status, sender, external_id, media) VALUES ($1, $2, $3, 'out', 'texto', $4, 'enviado', $5, $6, $7::jsonb)
     ON CONFLICT (company_id, external_id) WHERE external_id IS NOT NULL DO NOTHING`,
    [companyId, rows[0].id, phone, body, `${name} (desde Pancake)`, externalId, media.length ? JSON.stringify(media) : null],
  );
}

async function companyName(companyId: string): Promise<string> {
  return (await db.query(`SELECT name FROM core_companies WHERE id = $1`, [companyId])).rows[0]?.name ?? '';
}
/** Nombre con el que el bot se presenta. Si la empresa no eligió uno, usa uno neutro. */
const DEFAULT_AGENT = 'Hermes';
async function agentName(companyId: string): Promise<string> {
  return (await settingsOf(companyId)).botName || DEFAULT_AGENT;
}

// ───────── Acciones sobre un pedido ─────────
export async function startConfirmation(o: Order): Promise<void> {
  const { confirmationMode } = await settingsOf(o.company_id);
  if (confirmationMode !== 'obligatoria') {
    // El pedido no depende de la respuesta del cliente: nace confirmado y listo para su guía.
    const informs = confirmationMode === 'informativa';
    await patch(o, { status: 'confirmado', awaiting: informs ? 'confirmacion' : null, confirmed_at: new Date().toISOString() });
    await logEvent(o, 'confirmado', informs ? 'Confirmado al crearlo: se le informa al cliente, sin esperar su respuesta' : 'Confirmado al crearlo: no se pide confirmación al cliente');
    if (!informs) return;
    // Nunca sale el mensaje que pide confirmar: sin la plantilla de los datos, el aviso queda anotado como no enviado.
    const res = await send(o, MESSAGES.pedido_recibido(o, await companyName(o.company_id), await agentName(o.company_id)));
    if (res.ok && !res.error) await logEvent(o, 'confirmacion_enviada', 'Se le enviaron los datos del pedido al cliente');
    return;
  }
  await patch(o, { awaiting: 'confirmacion' });
  await send(o, MESSAGES.confirmacion(o, await companyName(o.company_id), await agentName(o.company_id)));
  await logEvent(o, 'confirmacion_enviada', 'Se pidió confirmación al cliente');
}

/** Le manda al cliente los datos de su pedido (sin pedirle que confirme), si no los recibió ya. Devuelve si quedó en cola. */
export async function sendOrderDetails(o: Order): Promise<boolean> {
  const sent = await db.query(`SELECT 1 FROM hermes_messages WHERE order_id = $1 AND direction = 'out' AND template IN ('hermes_pedido_recibido', 'hermes_confirmacion') AND status <> 'fallido' LIMIT 1`, [o.id]);
  if (sent.rows.length) return false;
  const { templates } = await channelOf(o.company_id);
  if (!templates.hermes_pedido_recibido && !isWindowOpen(o)) return false;
  const res = await send(o, MESSAGES.pedido_recibido(o, await companyName(o.company_id), await agentName(o.company_id)));
  if (res.ok) await logEvent(o, 'confirmacion_enviada', 'Se le enviaron los datos del pedido al cliente');
  return res.ok;
}

export async function confirm(o: Order, actor = 'Cliente'): Promise<void> {
  if (o.status !== 'por_confirmar') return;
  await patch(o, { status: 'confirmado', awaiting: null, attention: false, attention_reason: '', confirmed_at: new Date().toISOString() });
  await logEvent(o, 'confirmado', actor === 'Cliente' ? 'El cliente confirmó por WhatsApp' : 'Confirmado manualmente', actor);
  await send(o, MESSAGES.confirmado(o));
}

/** El cliente no respondió y la empresa eligió seguir: se confirma sin escribirle (no confirmó nada, no hay qué agradecerle). */
async function confirmBySilence(o: Order, detail = 'Confirmado automáticamente: el cliente no respondió a los avisos'): Promise<void> {
  await patch(o, { status: 'confirmado', awaiting: null, confirmed_at: new Date().toISOString() });
  await logEvent(o, 'confirmado', detail);
}

const CANCELLED_BY_CUSTOMER = 'El cliente canceló el pedido: no lo despaches y, si ya tiene guía, anúlala';

export async function cancel(o: Order, reason: string, actor = 'Cliente'): Promise<void> {
  if (FINAL_STATUSES.includes(o.status)) return;
  await patch(o, { status: 'cancelado', awaiting: null, attention: false, attention_reason: '', cancelled_at: new Date().toISOString(), cancel_reason: reason });
  await logEvent(o, 'cancelado', reason, actor);
  await send(o, MESSAGES.cancelado(o));
  // Si lo canceló el cliente, el equipo tiene que enterarse: puede que la guía ya esté generada en el operador.
  if (actor === 'Cliente') await setAttention(o, CANCELLED_BY_CUSTOMER);
}

/** Clave pública del pedido para su enlace al PDF de la guía. Se crea la primera vez y no cambia. */
async function publicToken(o: Order): Promise<string> {
  let token = (o as Order & { track_token?: string | null }).track_token;
  if (!token) {
    token = randomBytes(12).toString('base64url');
    await patch(o, { track_token: token });
  }
  return token;
}
/**
 * Enlace que abre el PDF de la guía. Solo existe cuando el pedido salió por un operador con su cuenta conectada
 * y ya tiene número de orden allá; si no, devuelve cadena vacía y el mensaje sale sin enlace.
 */
export async function guideLink(o: Order): Promise<string> {
  const { rows } = await db.query(
    `SELECT 1 FROM hermes_orders o JOIN hermes_operators op ON op.id = o.operator_id WHERE o.id = $1 AND o.operator_ref <> '' AND op.api_password IS NOT NULL`,
    [o.id],
  );
  return rows.length ? `${publicUrl()}/g/${await publicToken(o)}` : '';
}

export async function dispatch(o: Order, data: { carrier: string; trackingNumber: string; trackingUrl: string }, actor: string): Promise<void> {
  await patch(o, { status: 'despachado', awaiting: null, carrier: data.carrier, tracking_number: data.trackingNumber, tracking_url: data.trackingUrl, dispatched_at: new Date().toISOString() });
  await logEvent(o, 'despachado', `${data.carrier} · guía ${data.trackingNumber}`, actor);
  await sendGuide(o);
}

/**
 * Cambia el número de guía de un pedido ya despachado (Hoko solo entrega su referencia «HK…»; la guía real de la
 * transportadora llega después en el PDF de etiquetas) y le manda al cliente la guía nueva para que pueda rastrear.
 * No cambia el estado del pedido.
 */
export async function replaceGuide(o: Order, data: { carrier: string; trackingNumber: string }, actor: string): Promise<void> {
  const before = o.tracking_number;
  await patch(o, { carrier: data.carrier, tracking_number: data.trackingNumber, tracking_url: '' });
  await logEvent(o, 'guia_cambiada', `${data.carrier} · guía ${data.trackingNumber}${before ? ` (antes ${before})` : ''}`, actor);
  await sendGuide(o);
}

/** Pedidos despachados a los que nunca les llegó la foto de la guía (ni en el chat ni en la plantilla con foto). */
export const MISSING_GUIDE_PHOTO = `o.status = 'despachado' AND o.tracking_number <> ''
  AND NOT EXISTS (SELECT 1 FROM hermes_messages f WHERE f.order_id = o.id AND f.direction = 'out' AND (f.kind = 'foto' OR f.template = 'hermes_guia_foto') AND f.status <> 'fallido')`;

/**
 * Le manda solo la foto de la guía a un pedido que ya recibió su número: en el chat si el cliente escribió hace poco,
 * si no con la plantilla que la lleva arriba. Sin respaldo de texto: el número ya lo tiene. Devuelve si quedó en cola.
 */
export async function sendGuidePhoto(o: Order): Promise<boolean> {
  const link = await guideLink(o);
  const ch = await channelOf(o.company_id);
  if (!link || ch.driver !== 'pancake' || !ch.channel) return false;
  if (!isWindowOpen(o)) {
    if (!ch.templates.hermes_guia_foto) return false;
    return (await send(o, { ...MESSAGES.guia(o), template: 'hermes_guia_foto', params: {}, image: `${link}/foto.jpg` })).ok;
  }
  await db.query(
    `INSERT INTO hermes_messages (company_id, order_id, phone, direction, kind, template, body, buttons, status, sender, delivery)
     VALUES ($1, $2, $3, 'out', 'foto', '', '📄 Foto de la guía', '[]'::jsonb, 'en_cola', 'Hermes', $4::jsonb)`,
    [o.company_id, o.id, o.phone, JSON.stringify({ mode: 'guia_foto', link })],
  );
  setImmediate(() => void deliverQueued().catch(() => {}));
  return true;
}

/** Le manda al cliente su número de guía: como foto si escribió hace poco, si no con la plantilla de la guía. */
async function sendGuide(o: Order): Promise<void> {
  const link = await guideLink(o);
  const ch = await channelOf(o.company_id);
  // Si el cliente escribió hace poco, la guía le llega como foto en el chat en vez del enlace. HERMES_GUIDE_PHOTO=0 lo apaga.
  const photo = Boolean(link) && ch.driver === 'pancake' && Boolean(ch.channel) && isWindowOpen(o) && process.env.HERMES_GUIDE_PHOTO !== '0';
  const usual = MESSAGES.guia(o, photo ? '' : link, Boolean(!photo && link && ch.templates.hermes_guia_pdf));
  // Si el cliente no ha escrito, WhatsApp solo deja mandar plantillas: la foto va arriba de la plantilla que la lleva, si la empresa la tiene aprobada.
  const withPhoto = !photo && Boolean(link) && ch.driver === 'pancake' && Boolean(ch.channel) && !isWindowOpen(o) && Boolean(ch.templates.hermes_guia_foto) && process.env.HERMES_GUIDE_PHOTO !== '0';
  await send(o, withPhoto ? { ...MESSAGES.guia(o), template: 'hermes_guia_foto', params: {}, image: `${link}/foto.jpg`, fallback: usual } : usual);
  if (!photo) return;
  await db.query(
    `INSERT INTO hermes_messages (company_id, order_id, phone, direction, kind, template, body, buttons, status, sender, delivery)
     VALUES ($1, $2, $3, 'out', 'foto', '', '📄 Foto de la guía', '[]'::jsonb, 'en_cola', 'Hermes', $4::jsonb)`,
    [o.company_id, o.id, o.phone, JSON.stringify({ mode: 'guia_foto', link })],
  );
  setImmediate(() => void deliverQueued().catch(() => {}));
}

export async function outForDelivery(o: Order, actor: string): Promise<void> {
  await patch(o, { status: 'en_reparto', awaiting: null, out_for_delivery_at: new Date().toISOString() });
  await logEvent(o, 'en_reparto', 'Sale a reparto', actor);
  await send(o, MESSAGES.en_reparto(o));
}

/** El paquete quedó en una oficina de la transportadora: se le avisa al cliente para que pase por él. Devuelve si el aviso salió. */
export async function readyForPickup(o: Order, actor: string): Promise<boolean> {
  await patch(o, { office_at: new Date().toISOString(), office_reminders: 0 });
  await logEvent(o, 'en_oficina', `Disponible para reclamar en la oficina de ${o.carrier || 'la transportadora'}`, actor);
  return (await send(o, MESSAGES.oficina(o))).ok;
}

export async function reportIncident(o: Order, type: string, description: string, actor: string): Promise<string> {
  const { rows } = await db.query(`INSERT INTO hermes_incidents (company_id, order_id, type, description) VALUES ($1, $2, $3, $4) RETURNING id`, [o.company_id, o.id, type, description]);
  await patch(o, { status: 'novedad', awaiting: 'novedad' });
  await logEvent(o, 'novedad', `${INCIDENT_LABEL[type]}${description ? `: ${description}` : ''}`, actor);
  await send(o, MESSAGES.novedad(o, type));
  return rows[0].id;
}

export async function delivered(o: Order, actor: string): Promise<void> {
  await db.query(`UPDATE hermes_incidents SET status = 'resuelta', resolved_at = now(), resolution = 'Entregado' WHERE order_id = $1 AND status IN ('esperando_cliente', 'por_gestionar')`, [o.id]);
  await patch(o, { status: 'entregado', awaiting: null, attention: false, attention_reason: '', delivered_at: new Date().toISOString() });
  await logEvent(o, 'entregado', 'Pedido entregado', actor);
  await send(o, MESSAGES.entregado(o));
}

export async function returned(o: Order, actor: string): Promise<void> {
  await db.query(`UPDATE hermes_incidents SET status = 'devolucion', resolved_at = now() WHERE order_id = $1 AND status IN ('esperando_cliente', 'por_gestionar')`, [o.id]);
  await patch(o, { status: 'devuelto', awaiting: null, attention: false, attention_reason: '', returned_at: new Date().toISOString() });
  await logEvent(o, 'devuelto', 'El pedido volvió a origen', actor);
}

async function openIncident(o: Order): Promise<{ id: string } | null> {
  const { rows } = await db.query(`SELECT id FROM hermes_incidents WHERE order_id = $1 AND status IN ('esperando_cliente', 'por_gestionar') ORDER BY created_at DESC LIMIT 1`, [o.id]);
  return rows[0] ?? null;
}

// ───────── Respuestas del cliente ─────────
// El límite de palabra de JavaScript (\b) no reconoce las tildes: «Sí» no terminaba en límite y el bot no lo entendía.
const END = '(?![a-záéíóúüñ0-9])';
const YES = new RegExp(`^(s[ií]|si confirmo|confirmo|confirmar|confirmado|ok|okay|dale|listo|de una|correcto|claro)${END}`, 'i');
const NO = new RegExp(`^(no|cancelar|cancela|cancelo|ya no|no lo quiero)${END}`, 'i');
/** «No, todo está bien», «no hay nada que corregir»: empieza por «no» pero confirma. */
const ALL_GOOD = /\b(todo (esta |ok|bien|bn|en orden|correcto|perfecto)|esta (todo )?(bien|bn|ok|perfecto|correcto|en orden)|nada (esta )?(que|q|para) corregir|no hay (nada )?(que|q) corregir|en orden|perfecto|correcto|todo bien|bien gracias|bn gracias)/;
/** Cancelar sin dudas: el botón, «no», «cancelar», «no lo quiero»… Un «No …» con más texto lo ve una persona. */
const CANCEL_ONLY = /^(no|cancelar|cancela|cancelo|cancelado|cancelarlo|ya no|no lo quiero|no la quiero|ya no lo quiero|no gracias|no lo necesito|cancelar pedido|cancelen|cancelenlo)$/;
/** Lo que quiso decir el cliente al responder la confirmación escribiendo (sin botón). */
export function confirmationIntent(typed: string): '' | 'CONFIRMAR' | 'CANCELAR' {
  if (!typed) return '';
  const p = typed.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (YES.test(typed)) return 'CONFIRMAR';
  if (/^no\b/.test(p) && ALL_GOOD.test(p) && !/\bcancel/.test(p)) return 'CONFIRMAR';
  if (CANCEL_ONLY.test(p) || /^(por favor |porfa )?cancel/.test(p)) return 'CANCELAR';
  // «No, ya no lo quiero», «no gracias, no lo necesito»: un «no» delante de una cancelación clara sigue siendo cancelar.
  const rest = p.replace(/^no (gracias )?/, '');
  if (rest !== p && CANCEL_ONLY.test(rest)) return 'CANCELAR';
  return '';
}

// Mensajes de cortesía: no piden nada, así que no se contestan ni se pasan a una persona.
const COURTESY = /\b(muchisimas gracias|muchas gracias|mil gracias|gracias|muy amable|o+k+(a+y+|e+y+|i+s?)?|vale|listo|perfecto|bueno|bien|dale|dele|hagale|de una|entendido|super|genial|excelente|claro|s+i+|porfa|porfis|por favor|esperare|espero|esperando|aqui espero|senorita|senora|senor|dios (te|le|los|lo|la) (bendiga|pague)|bendiciones|amen|(quedo|quedamos|estare|estoy|estamos) (atento|atenta|atentos|pendiente|pendientes|pte|pdte|al pendiente|a la espera)|igualmente|a ti|a usted|feliz (dia|tarde|noche)|que (estes|este|esten) (muy )?bien)\b/g;
export function isCourtesy(typed: string): boolean {
  if (!typed || typed.startsWith('[')) return false;
  const plainText = typed.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ');
  return plainText.replace(COURTESY, ' ').trim() === '';
}

const plain = (typed: string) => typed.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ');
const GREETING = /\b(hola+|holi+s?|ola|buen dia|buenos dias|buenas tardes|buenas noches|buenas|saludos|como (esta|estas|estan|vas|va todo)|que tal)\b/g;
/** Solo un saludo («Hola», «Buenos días»), sin ninguna petición. */
export function isGreeting(typed: string): boolean {
  if (!typed || typed.startsWith('[')) return false;
  const p = plain(typed);
  if (!p.match(GREETING)) return false;
  return p.replace(GREETING, ' ').replace(COURTESY, ' ').trim() === '';
}
const STATUS_QUESTION = /\b(guia|rastreo|rastrear|seguimiento|cuando (me |lo |la |les )?(llega|llegan|llegaria|llegara|estaria llegando|envian|despachan|sale|viene)|que dia (me )?(llega|llegaria)|donde (esta|va|viene)|ya (lo |la |me lo )?(enviaron|despacharon|mandaron|salio)|como va (mi|el) pedido|estado de(l| mi) pedido|cuanto (se )?(demora|tarda))\b/;
/** Pregunta corta por la guía o por cómo va el pedido. Los mensajes largos traen algo más y los ve una persona. */
export function asksStatus(typed: string): boolean {
  if (!typed || typed.startsWith('[') || typed.length > 70) return false;
  const p = plain(typed);
  return STATUS_QUESTION.test(p) && !/\b(cancel|cambi|direccion|talla|color|devol|no ha llegado|no me ha llegado|no llego)/.test(p);
}

/**
 * Procesa un mensaje entrante. `payload` es el botón pulsado (si lo hubo); `text`, lo que escribió.
 * Regla general: el bot solo resuelve lo que entiende sin ambigüedad; lo demás pasa a una persona.
 */
export async function handleInbound(
  companyId: string,
  rawPhone: string,
  input: { text?: string; payload?: string },
  /** `observeOnly`: el mensaje no se pudo comprobar con el canal; se guarda y se avisa a una persona, pero el bot no actúa. */
  opts: { externalId?: string; observeOnly?: boolean; media?: pancake.Media[] } = {},
): Promise<{ orderId: string | null }> {
  const phone = normalizePhone(rawPhone);
  const text = (input.text ?? '').trim();
  // Lo que el cliente escribió a mano. Si pulsó un botón, `text` es solo la etiqueta del botón y no cuenta como texto libre.
  const typed = input.payload ? '' : text;
  const { rows } = await db.query(
    `SELECT * FROM hermes_orders WHERE company_id = $1 AND phone = $2 ORDER BY (status IN ('entregado', 'devuelto', 'cancelado')), created_at DESC LIMIT 1`,
    [companyId, phone],
  );
  const o: Order | undefined = rows[0];
  await db.query(
    `INSERT INTO hermes_messages (company_id, order_id, phone, direction, kind, body, status, sender, external_id, media) VALUES ($1, $2, $3, 'in', $4, $5, 'recibido', 'Cliente', $6, $7::jsonb)`,
    [companyId, o?.id ?? null, phone, input.payload ? 'boton' : 'texto', text || input.payload || '', opts.externalId ?? null, opts.media?.length ? JSON.stringify(opts.media) : null],
  );
  if (!o) return { orderId: null };
  if (opts.observeOnly) {
    await setAttention(o, 'Llegó un mensaje del cliente que no se pudo comprobar con Pancake: revísalo y respóndele');
    return { orderId: o.id };
  }
  await db.query(`UPDATE hermes_orders SET last_inbound_at = now() WHERE id = $1`, [o.id]);
  o.last_inbound_at = new Date();
  // Si una persona tomó la conversación, el bot no interviene: solo avisa de que hay un mensaje nuevo.
  if ((o as Order & { bot_paused?: boolean }).bot_paused) {
    await setAttention(o, 'El cliente escribió (conversación a cargo de una persona)');
    return { orderId: o.id };
  }

  let intent = input.payload ?? '';
  if (!intent && (o.awaiting === 'confirmacion')) intent = confirmationIntent(typed);

  if (o.awaiting === 'confirmacion' && o.status === 'confirmado') {
    // Pedido que nació confirmado: el cliente aún puede responder al mensaje de datos mientras no tenga guía.
    if (intent === 'CONFIRMAR') {
      await patch(o, { awaiting: null });
      await logEvent(o, 'confirmado', 'El cliente confirmó por WhatsApp', 'Cliente');
      await send(o, MESSAGES.confirmado(o));
    } else if (intent === 'CANCELAR') await cancel(o, 'Cancelado por el cliente');
    else if (intent === 'CORREGIR') {
      await patch(o, { awaiting: 'direccion' });
      await send(o, MESSAGES.pedir_direccion());
    } else if (!o.attention && (isGreeting(typed) || asksStatus(typed))) await send(o, MESSAGES.estado(o));
    else if (!isCourtesy(typed)) await toHuman(o, 'El cliente respondió algo que el bot no entiende');
  } else if (o.awaiting === 'confirmacion' && o.status === 'por_confirmar') {
    if (intent === 'CONFIRMAR') await confirm(o);
    else if (intent === 'CANCELAR') await cancel(o, 'Cancelado por el cliente');
    else if (intent === 'CORREGIR') {
      await patch(o, { awaiting: 'direccion' });
      await send(o, MESSAGES.pedir_direccion());
    } else if (!isCourtesy(typed)) await toHuman(o, 'El cliente respondió algo que el bot no entiende');
  } else if (o.awaiting === 'direccion' && typed) {
    const check = checkAddress(typed, o.city);
    if (await stillIncomplete(o, typed, check)) return { orderId: o.id };
    await logEvent(o, 'direccion_corregida', `Antes: ${o.address}, ${o.city}`, 'Cliente');
    await db.query(`UPDATE hermes_orders SET address_check = $2::jsonb WHERE id = $1`, [o.id, JSON.stringify(check)]);
    o.address_check = check;
    await patch(o, { address: typed, awaiting: 'confirmacion' });
    await send(o, MESSAGES.datos_actualizados(o));
  } else if (o.awaiting === 'novedad') {
    const incident = await openIncident(o);
    if (intent === 'REPROGRAMAR') {
      if (incident) await db.query(`UPDATE hermes_incidents SET customer_choice = 'reprogramar', status = 'por_gestionar' WHERE id = $1`, [incident.id]);
      await patch(o, { awaiting: null });
      await setAttention(o, 'El cliente pide reprogramar la entrega: avisar a la transportadora');
      await send(o, MESSAGES.novedad_recibida());
    } else if (intent === 'CORREGIR_DIR') {
      await patch(o, { awaiting: 'direccion_novedad' });
      await send(o, MESSAGES.pedir_direccion());
    } else if (intent === 'RECHAZAR') {
      if (incident) await db.query(`UPDATE hermes_incidents SET customer_choice = 'rechaza', status = 'por_gestionar' WHERE id = $1`, [incident.id]);
      await patch(o, { awaiting: null });
      await setAttention(o, 'El cliente dice que ya no quiere el pedido');
      await send(o, MESSAGES.novedad_rechazo());
    } else await toHuman(o, 'El cliente respondió a la novedad con un mensaje libre');
  } else if (o.awaiting === 'oficina' && ['OFICINA_VOY', 'OFICINA_RECOGIDO', 'OFICINA_NO'].includes(intent)) {
    await patch(o, { awaiting: null });
    if (intent === 'OFICINA_VOY') {
      await logEvent(o, 'oficina_respuesta', 'El cliente dice que va a pasar por el paquete', 'Cliente');
      await send(o, MESSAGES.oficina_voy(o));
    } else if (intent === 'OFICINA_RECOGIDO') {
      // No se marca entregado: eso lo confirma la transportadora. Se dejan de enviar recordatorios.
      await patch(o, { office_at: null });
      await logEvent(o, 'oficina_respuesta', 'El cliente dice que ya recogió el paquete', 'Cliente');
      await send(o, MESSAGES.oficina_recogido());
    } else {
      await patch(o, { office_at: null });
      await logEvent(o, 'oficina_respuesta', 'El cliente dice que no puede ir a la oficina', 'Cliente');
      await setAttention(o, 'El cliente no puede ir a la oficina por el paquete: coordinar otra entrega o la devolución');
      await send(o, MESSAGES.oficina_no());
    }
  } else if (o.awaiting === 'direccion_novedad' && typed) {
    const check = checkAddress(typed, o.city);
    if (await stillIncomplete(o, typed, check)) return { orderId: o.id };
    const incident = await openIncident(o);
    await logEvent(o, 'direccion_corregida', `Antes: ${o.address}, ${o.city}`, 'Cliente');
    await db.query(`UPDATE hermes_orders SET address_check = $2::jsonb WHERE id = $1`, [o.id, JSON.stringify(check)]);
    await patch(o, { address: typed, awaiting: null });
    if (incident) await db.query(`UPDATE hermes_incidents SET customer_choice = 'corrige_direccion', status = 'por_gestionar' WHERE id = $1`, [incident.id]);
    await setAttention(o, 'El cliente corrigió la dirección: avisar a la transportadora');
    await send(o, MESSAGES.novedad_recibida());
  } else if (o.status === 'confirmado' && (intent === 'CONFIRMAR' || (!intent && YES.test(typed)))) {
    // Respondió tarde a un pedido que ya se había confirmado (a mano o por falta de respuesta).
    // Si ya se le agradeció la confirmación, un «listo» o «gracias» posterior no se contesta otra vez.
    const thanked = await db.query(`SELECT 1 FROM hermes_events WHERE order_id = $1 AND type = 'confirmado' AND actor = 'Cliente' LIMIT 1`, [o.id]);
    if (!thanked.rows.length) {
      await logEvent(o, 'confirmado', 'El cliente confirmó por WhatsApp un pedido que ya estaba confirmado', 'Cliente');
      await send(o, MESSAGES.confirmado(o));
    }
  } else if (o.status === 'confirmado' && (intent === 'CANCELAR' || intent === 'CORREGIR')) {
    // El pedido ya pudo salir hacia el operador: lo decide una persona, que puede ver si ya tiene guía.
    await toHuman(o, intent === 'CANCELAR' ? 'El cliente pide cancelar un pedido ya confirmado: revisar si ya tiene guía antes de cancelarlo' : 'El cliente quiere corregir los datos de un pedido ya confirmado: revisar si ya tiene guía');
  } else if (isCourtesy(typed)) {
    // «Gracias», «ok», «listo» o solo emojis: no hay nada que resolver ni que contestar.
  } else if (intent === 'CONFIRMAR' && !FINAL_STATUSES.includes(o.status)) {
    // Pulsó «Confirmar pedido» cuando el pedido ya iba adelante: no cambia nada ni hace falta que lo vea nadie.
  } else if (!o.attention && ['confirmado', 'despachado', 'en_reparto'].includes(o.status) && (isGreeting(typed) || asksStatus(typed))) {
    // Un saludo o «¿cómo va mi pedido?»: el bot responde con el estado. Si después pide algo más, ya pasa a una persona.
    await send(o, MESSAGES.estado(o, o.tracking_number ? await guideLink(o) : ''));
  } else if (!FINAL_STATUSES.includes(o.status)) {
    await toHuman(o, 'El cliente escribió y espera respuesta');
  } else {
    // Si el aviso de que canceló sigue sin atender, no se tapa con este.
    if (!(o.attention && o.attention_reason === CANCELLED_BY_CUSTOMER)) await setAttention(o, 'El cliente escribió sobre un pedido ya cerrado');
  }
  return { orderId: o.id };
}

/**
 * El cliente envió una dirección a la que aún le faltan datos obligatorios.
 * No se acepta: la primera vez el bot le dice qué falta y cómo escribirla; si vuelve a llegar incompleta, pasa a una persona.
 * Devuelve true si la dirección NO se aceptó.
 */
async function stillIncomplete(o: Order, typed: string, check: ReturnType<typeof checkAddress>): Promise<boolean> {
  if (!check.issues.some((i) => i.severity === 'error')) return false;
  const before = await db.query(`SELECT count(*)::int AS n FROM hermes_events WHERE order_id = $1 AND type = 'direccion_incompleta'`, [o.id]);
  await logEvent(o, 'direccion_incompleta', `El cliente escribió: ${typed}`, 'Cliente');
  if (before.rows[0].n >= 1) await toHuman(o, 'El cliente no logra dar la dirección completa: llamarlo para completarla');
  else await send(o, MESSAGES.direccion_incompleta(check.missing));
  return true;
}

/** Pasa la conversación a una persona. Solo avisa al cliente la primera vez, para no repetirle el mismo mensaje. */
async function toHuman(o: Order, reason: string): Promise<void> {
  const first = !(await db.query(`SELECT attention FROM hermes_orders WHERE id = $1`, [o.id])).rows[0]?.attention;
  await setAttention(o, reason);
  if (first) await send(o, MESSAGES.humano());
}

/** Recordatorios de oficina: uno en la mañana y otro en la noche (hora de Colombia), cada OFFICE_STEP_HOURS desde que llegó,
 *  hasta OFFICE_REMINDERS; medio día después del último, lo ve una persona. */
const OFFICE_REMINDERS = 4;
const OFFICE_STEP_HOURS = 12;
/** Franjas en que salen (hora de Colombia), p. ej. "8-10,18-20". HERMES_OFFICE_WINDOWS las cambia (las pruebas usan "0-24"). */
function officeWindows(): [number, number][] {
  const raw = process.env.HERMES_OFFICE_WINDOWS || '8-10,18-20';
  return raw.split(',').map((p) => p.split('-').map(Number) as [number, number]).filter(([a, b]) => b > a);
}

export function officeWindow(now = new Date()): boolean {
  const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', hour: 'numeric', hourCycle: 'h23' }).format(now));
  return officeWindows().some(([from, to]) => h >= from && h < to);
}

/** Paquetes que siguen esperando en una oficina: se le insiste al cliente mañana y noche y, si no reacciona, lo ve una persona. */
async function officeReminders(): Promise<void> {
  if (!officeWindow()) return;
  const { rows } = await db.query(`SELECT * FROM hermes_orders WHERE status IN ('despachado', 'en_reparto') AND office_at IS NOT NULL AND NOT attention AND NOT bot_paused`);
  for (const o of rows as (Order & { office_at: Date; office_reminders: number })[]) {
    const hours = (Date.now() - new Date(o.office_at).getTime()) / 3_600_000;
    const days = Math.max(1, Math.floor(hours / 24));
    const sent = o.office_reminders;
    if (hours < (sent + 1) * OFFICE_STEP_HOURS) continue;
    // Se reclama el turno en la base: si otro proceso ya lo tomó (el contador cambió), no se repite.
    const claimed = await db.query(`UPDATE hermes_orders SET office_reminders = $2 WHERE id = $1 AND office_reminders = $3 RETURNING id`, [o.id, sent + 1, sent]);
    if (!claimed.rows.length) continue;
    if (sent < OFFICE_REMINDERS) {
      await patch(o, { office_reminders: sent + 1, awaiting: 'oficina' });
      await logEvent(o, 'oficina_recordatorio', `Sigue en la oficina: recordatorio ${sent + 1} de ${OFFICE_REMINDERS}`);
      const res = await send(o, MESSAGES.oficina_recordatorio(o, days));
      // Sin plantilla aprobada el recordatorio no sale: que lo llame una persona.
      if (!res.ok) await setAttention(o, `El paquete lleva ${days} días en la oficina de la transportadora y no se le pudo recordar al cliente`);
    } else if (sent === OFFICE_REMINDERS) {
      await patch(o, { office_reminders: sent + 1 });
      await setAttention(o, `El paquete lleva ${days} días en la oficina de la transportadora y el cliente no responde: llamarlo antes de que lo devuelvan`);
    }
  }
}

// ───────── Tarea periódica: recordatorios y casos sin respuesta ─────────
let reminding = false;
export async function runReminders(): Promise<void> {
  // Si la pasada anterior sigue (muchos envíos o la base lenta), esta no arranca: dos a la vez mandaban el mismo recordatorio.
  if (reminding) return;
  reminding = true;
  try {
    await remindersPass();
  } finally {
    reminding = false;
  }
}

async function remindersPass(): Promise<void> {
  await officeReminders();
  const { rows } = await db.query(`SELECT * FROM hermes_orders WHERE status = 'por_confirmar' AND awaiting = 'confirmacion' AND NOT attention AND NOT bot_paused`);
  for (const o of rows as Order[]) {
    const { reminderMinutes, escalateMinutes, botName, noReplyAction, confirmationMode } = await settingsOf(o.company_id);
    if (confirmationMode !== 'obligatoria') {
      // Se creó cuando había que confirmar y la empresa ya no lo pide: sigue su camino, sin recordatorios.
      if ((o as unknown as { customer_risk?: string }).customer_risk === 'alto') await setAttention(o, 'Cliente con riesgo alto de devolución: llamar antes de despachar');
      else await confirmBySilence(o, 'Confirmado automáticamente: ya no se le pide confirmación al cliente');
      continue;
    }
    const since = (Date.now() - (o.last_outbound_at ?? o.created_at).getTime()) / 60_000;
    if (o.reminders_sent < reminderMinutes.length) {
      if (since >= reminderMinutes[o.reminders_sent]) {
        await send(o, MESSAGES.recordatorio(o, botName || DEFAULT_AGENT));
        await patch(o, { reminders_sent: o.reminders_sent + 1 });
        await logEvent(o, 'recordatorio', `Recordatorio ${o.reminders_sent} de ${reminderMinutes.length}`);
      }
    } else if (since >= escalateMinutes) {
      // Un cliente con historial de devoluciones no se despacha sin que alguien lo revise.
      const risky = (o as unknown as { customer_risk?: string }).customer_risk === 'alto';
      if (noReplyAction === 'confirmar' && !risky) await confirmBySilence(o);
      else await setAttention(o, risky ? 'Sin respuesta y con riesgo alto de devolución: llamar antes de despachar' : 'Sin respuesta tras los recordatorios: llamar o cancelar');
    }
  }
}
