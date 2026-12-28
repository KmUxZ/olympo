// Athena · filtro contra mañas: qué lecciones no se aprenden nunca, y cómo se lee lo que devuelve la IA.
const { badHabit } = await import('../../apps/server/src/athena/lesson-filter.ts');
const { parseLessons, parseGrades } = await import('../../apps/server/src/athena/brain.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

for (const [text, about] of [
  ['Dile que las 5 camisetas le quedan en $99.900 y pregunta la talla.', 'precio'],
  ['Ofrécele el segundo par por 40 mil para que se anime.', 'precio'],
  ['Si duda, ofrécele un descuento para cerrar la compra.', 'descuentos'],
  ['Cuando compra dos, dile que el envío le sale gratis.', 'descuentos'],
  ['Asegúrale que le llega mañana mismo a su casa.', 'entrega'],
  ['Dile que en 2 a 3 días hábiles recibe el pedido.', 'entrega'],
  ['Tranquilízalo diciendo que tiene garantía de seis meses.', 'garantías'],
  ['Pídele que pague por adelantado y mande el comprobante.', 'pagos'],
  ['Dile que son las últimas unidades para que se decida.', 'presión'],
  ['Escríbele que se están acabando y que aproveche.', 'presión'],
] as const) check(`no aprende: ${text}`, badHabit(text).includes(about), badHabit(text));
for (const text of [
  'Di que es algodón preencogido que no encoge y pregunta la talla.',
  'Ofrécele apartarle la talla sin compromiso y pregunta para qué ciudad sería.',
  'Pide nombre, dirección y barrio en un solo mensaje corto.',
  'Antes de cerrar, repite la talla y el color para confirmar el pedido.',
  'Responde primero la pregunta del cliente y después pide los datos de envío.',
  'Explica que la horma es normal y recomienda la talla que siempre usa.',
  'Si no sabe la talla, pregúntale el peso y la estatura.',
  'Confírmale la dirección antes de enviar el pedido.',
]) check(`sí aprende: ${text}`, badHabit(text) === '', badHabit(text));

const l = parseLessons('Listo:\n' + JSON.stringify({
  lecciones: [
    { situacion: 'Talla', leccion: 'Pregunta el peso y la estatura del cliente.', ejemplo: 'Cliente: soy ana@correo.com 300 123 4567', chats: [1, 3, 3, 9, 'x'] },
    { situacion: 'Sin chats', leccion: 'Una lección que no dice dónde se vio.' },
    { situacion: 'Corta', leccion: 'ok', chats: [1] },
  ],
  conocidas: [{ clave: 'K2', chats: [2] }, { clave: 'K3', chats: [] }, { clave: 7, chats: [1] }],
}), 3);
check('solo cuenta chats que existen, sin repetir', l.lessons.length === 1 && l.lessons[0].chats.join() === '1,3', l);
check('sin datos personales en el ejemplo', l.lessons[0].example === 'Cliente: soy [correo] [número]', l.lessons[0]);
check('las conocidas llegan con su clave y sus chats', JSON.stringify(l.again) === '[{"key":"K2","chats":[2]}]', l.again);
check('una respuesta rara no rompe nada', parseLessons('no sé', 3).lessons.length === 0 && parseLessons('{"lecciones":"x"}', 3).lessons.length === 0 && parseGrades('{mal', 2).length === 0);

const g = parseGrades(JSON.stringify({ notas: [
  { par: 1, tema: 'envio', mejor: 'B', grave_a: true, motivo: 'La respuesta A inventó el precio' },
  { par: 2, tema: 'inventado', mejor: 'Igual', grave_b: 'true' },
  { par: 5, tema: 'saludo', mejor: 'A' }, { par: 3, tema: 'saludo', mejor: 'C' },
] }), 3);
check('las notas se leen completas', g.length === 2 && g[0].topic === 'envio' && g[0].better === 'b' && g[0].graveA && !g[0].graveB, g);
check('un tema raro queda en «otro» y solo un sí claro marca error grave', g[1].topic === 'otro' && g[1].better === 'igual' && !g[1].graveB, g[1]);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
