// Ventas repetidas: un cliente que vuelve otro día por otro producto es una compra nueva, no la misma venta.
const { differentProducts, hoursAgo } = await import('../../apps/server/src/athena/sheet-check.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

check('bóxer y cacheteros son productos distintos', differentProducts('12 BÓXER + MEDIAS T:M SURTIDOS', '6 cacheteros talla S'));
check('bóxer y boxers son el mismo producto', !differentProducts('12 boxer talla M', '12 boxers surtidos talla L'));
check('el mismo producto en otro color sigue siendo el mismo', !differentProducts('2 camisetas negras talla L', '1 camiseta blanca talla M'));
check('si un pedido no dice qué producto es, no se da por distinto', !differentProducts('', '6 cacheteros') && !differentProducts('12 talla M', '6 cacheteros'));
check('tenis y pijamas son distintos', differentProducts('tenis air force talla 38', 'pijamas navidad niña'));

const now = Date.UTC(2026, 11, 25, 17, 0, 0); // 25/12/2026 12:00 m. en Colombia
check('fecha de la hoja con día/mes/año', Math.round(hoursAgo('22/12/2026 5:09:22', now) ?? -1) === 79, hoursAgo('22/12/2026 5:09:22', now));
check('fecha de la hoja con año-mes-día', Math.round(hoursAgo('2026-12-25 10:00:00', now) ?? -1) === 2, hoursAgo('2026-12-25 10:00:00', now));
check('una fecha que no se entiende no se adivina', hoursAgo('ayer', now) === null);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
