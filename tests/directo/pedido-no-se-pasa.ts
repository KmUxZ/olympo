// Athena no le pasa a una persona un pedido que ella misma puede registrar: qué motivos son solo «el pedido está listo»
// y cuáles traen una razón de verdad para pasarlo.
const { onlyOrderReady, realReason } = await import('../../apps/server/src/athena/engine.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

const listos = [
  'Pedido completo de 5 camisetas básicas (3 Puma talla S roja, negra y blanca; 1 Lacoste azul talla S; 1 Lacoste azul talla M) por $99.900 más envío de $16.900 a Girón, Santander.',
  'Pedido de 5 camisetas básicas por $99.900 más envío $16.900, total $116.800.',
  'Pedido listo para crear: los datos están en la conversación',
  'Venta confirmada, el cliente ya dio todos los datos',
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

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
