// Athena · con qué producto del catálogo se registra la venta: una palabra suelta («polo») no se vuelve el único polo
// de la línea («Polo Millonarios») si el cliente pidió el de otro equipo; el nombre completo sí se reconoce.
const { matchProduct, onlyOrderReady } = await import('../../apps/server/src/athena/engine.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

const veluna = [{ name: 'Camisetas Basicas' }, { name: 'Polo Millonarios' }, { name: 'Pantalones Cargo' }];
check('«Polo» a secas no se vuelve «Polo Millonarios»', matchProduct(veluna, 'Polo') === undefined, matchProduct(veluna, 'Polo'));
check('«Polo DIM» tampoco', matchProduct(veluna, 'Polo DIM') === undefined, matchProduct(veluna, 'Polo DIM'));
check('el nombre exacto sí', matchProduct(veluna, 'polo millonarios')?.name === 'Polo Millonarios');
check('el nombre con detalles de más también («Polo Millonarios blanco»)', matchProduct(veluna, 'Polo Millonarios blanco')?.name === 'Polo Millonarios');
check('dos palabras que son parte del nombre sí («camisetas basicas» → «Camisetas Basicas»)', matchProduct([{ name: 'Camisetas Basicas Premium' }], 'camisetas basicas')?.name === 'Camisetas Basicas Premium');
check('sin tildes ni mayúsculas', matchProduct([{ name: 'POLO MEDELLÍN' }, { name: 'Polo Millonarios' }], 'polo medellin')?.name === 'POLO MEDELLÍN');
check('si el producto no está en la línea, sí se pasa a una persona', !onlyOrderReady('El producto que pide no está en el catálogo de esta línea: polo del DIM'));

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
