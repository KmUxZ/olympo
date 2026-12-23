// Athena · filtro contra mañas: lo que nunca se aprende de un vendedor, aunque se repita y aunque haya vendido.
// Precios, descuentos, tiempos de entrega, pagos y garantías salen solo del catálogo y de los ajustes.
const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');

const WHEN = String.raw`(hoy|manana|pasado manana|mismo dia|(\d+|un|una|dos|tres|cuatro|cinco)( ?(a|o|-) ?(\d+|dos|tres|cuatro|cinco))? (dias?|horas?))`;
const SHIP = String.raw`(lleg\w+|entreg\w+|envi\w+|despach\w+|recib\w+)`;
const RULES: { test: RegExp; why: string }[] = [
  { test: /\$ ?\d|\b\d{1,3}([.,]\d{3})+\b|\b\d{4,}\b|\b\d+ ?(mil|k|lucas|pesos|cop)\b/, why: 'habla de un precio: los precios salen del catálogo' },
  { test: /\b(descuent\w*|rebaj\w*|obsequi\w*|gratis|2 ?x ?1|dos por uno|por ciento)\b|\d ?%/, why: 'habla de descuentos o regalos: las ofertas salen del catálogo' },
  { test: new RegExp(`\\b${SHIP}\\b.{0,40}\\b${WHEN}\\b|\\b${WHEN}\\b.{0,25}\\b${SHIP}\\b`), why: 'promete un tiempo de entrega: eso sale de los ajustes de envíos' },
  { test: /\b(garanti\w*|devoluci\w*|devolv\w*|reembols\w*|anticip(o|ado|ada)\w*|por adelantado|consign\w*|transferencia|nequi|daviplata)\b/, why: 'habla de pagos, garantías o devoluciones: eso sale de los ajustes' },
  { test: /\bultim[oa]s? (unidad\w*|dias?|oportunidad\w*|tallas?)\b|\bsolo (por )?hoy\b|\bse (esta\w* |van? a |le va a )?(acab|agot)\w*|\bquedan? (muy )?poc\w*/, why: 'mete presión o urgencia al cliente' },
];

/** Por qué esta lección no se puede aprender, o vacío si está limpia. */
// Solo se mira lo que Athena haría: la situación («cuando pide descuento») dice cuándo aplica, no es la maña.
export function badHabit(lesson: string): string {
  const text = plain(lesson);
  return RULES.find((r) => r.test.test(text))?.why ?? '';
}
