// Athena no le pasa a una persona un pedido que ella misma puede registrar: qué motivos son solo «el pedido está listo»
// y cuáles traen una razón de verdad para pasarlo.
const { onlyOrderReady, realReason, dropFiller } = await import('../../apps/server/src/athena/engine.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

const listos = [
  'Cliente Kewin quiere 2 polos rojos (1 talla L y 1 talla S), 89.900 total, Bogotá, barrio San Fernando, Calle 74 # 65B - 54, celulares 3101234567 y 3201234567.',
  'Pedido completo de 5 camisetas básicas (3 Puma talla S roja, negra y blanca; 1 Lacoste azul talla S; 1 Lacoste azul talla M) por $99.900 más envío de $16.900 a Girón, Santander.',
  'Pedido de 5 camisetas básicas por $99.900 más envío $16.900, total $116.800.',
  'Pedido listo para crear: los datos están en la conversación',
  'Venta confirmada, el cliente ya dio todos los datos',
  // El pedido contado sin la palabra «pedido» (pasó con un cliente de Basicas Store el 9 dic).
  'El cliente Jhon Perdomo (CC 16187846) quiere 3 camisetas básicas talla L (1 Louis Vuitton vinotinto, 1 Gucci blanca, 1 Tommy Hilfiger negra) por $69.900, entrega en oficina de Inter Rapidísimo en Zuas',
];
for (const r of listos) check(`«${r.slice(0, 50)}…» no se pasa: lo registra Athena`, onlyOrderReady(r), r);

const deVerdad = [
  'El cliente quiere pagar por adelantado por Nequi; pedido completo',
  'Pedido programado: lo quiere para después de la quincena',
  'El cliente pide hablar con un asesor sobre su pedido',
  'Reclamo: el pedido anterior no le ha llegado',
  'Pedido completo pero pide un color que no está en el catálogo: hay que verificar',
  'El cliente pide una persona',
  'Mandó el comprobante de pago del pedido',
  // Con el pedido ya registrado, el cliente pide ver lo que le van a mandar: eso lo responde una persona.
  'Cliente con pedido registrado pide fotos de lo que le van a enviar: las 5 camisetas',
  'Pedido confirmado; el cliente quiere ver cómo lo empacan',
  'Pedido registrado: pide video de su pedido antes de que salga',
];
for (const r of deVerdad) check(`«${r.slice(0, 50)}…» sí se pasa`, !onlyOrderReady(r), r);

// Un motivo de relleno no saca el chat de Athena (pasó en Zaphora: 19 chats pasados con el motivo «placeholder»).
for (const r of ['placeholder', 'Placeholder.', '"placeholder"', 'test', 'n/a', 'motivo', 'pendiente', '', ' - ', 'cliente molesto']) check(`«${r}» no es un motivo`, !realReason(r), r);
for (const r of ['El cliente pide hablar con una persona', 'Reclamo: el pedido anterior no le ha llegado', 'Quiere pagar por adelantado con Nequi']) check(`«${r}» sí es un motivo`, realReason(r), r);

// La IA llamó a pasar_a_humano y en el motivo puso que no había que pasarlo: no se pasa.
for (const r of ['Error: no debía pasarse; se responde al cliente.', 'Llamada por error, no hay que pasar la conversación', 'NO USAR. Solo placeholder.', 'No aplica, es solo un relleno', 'Sin motivo real, no usar esta llamada']) check(`«${r}» no es un motivo`, !realReason(r), r);
// Un «n/a» suelto nunca se le manda al cliente.
check('se quita el «n/a» de la respuesta', dropFiller('n/a\n\nYa te confirmo por aquí 😊') === 'Ya te confirmo por aquí 😊' && dropFiller('n/a') === '' && dropFiller('Listo, talla L') === 'Listo, talla L');

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
