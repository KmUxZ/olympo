// Athena · cómo se reconoce un lugar de la lista de cobertura en la ciudad que dio el cliente.
const { placesOf, placeIn } = await import('../../apps/server/src/athena/engine.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

const list = placesOf('Bahía Solano, Inírida\nBarrancominas;  Ciénaga ,, Bahía Solano');
check('la lista acepta comas, renglones y punto y coma, sin repetidos ni vacíos', JSON.stringify(list) === JSON.stringify(['Bahía Solano', 'Inírida', 'Barrancominas', 'Ciénaga']), list);
check('sin tildes ni mayúsculas', placeIn(list, 'BAHIA SOLANO') === 'Bahía Solano' && placeIn(list, 'inirida') === 'Inírida');
check('con el departamento pegado como en la hoja', placeIn(list, 'BAHIA SOLANO/CHOCO') === 'Bahía Solano' && placeIn(list, 'Inírida, Guainía') === 'Inírida' && placeIn(list, 'Barrancominas (Guainía)') === 'Barrancominas');
check('«Ciénaga» no atrapa a «Ciénaga de Oro»', placeIn(list, 'Ciénaga de Oro') === '' && placeIn(list, 'CIENAGA DE ORO/CORDOBA') === '' && placeIn(list, 'Ciénaga, Magdalena') === 'Ciénaga');
check('ni a una ciudad que solo empieza igual', placeIn(['Cali'], 'Calima') === '' && placeIn(['Cali'], 'Santiago de Cali') === '');
check('escrito pegado o separado da igual', placeIn(['Bahía Solano'], 'Bahiasolano') === 'Bahía Solano');
check('también por el departamento, si la lista lo nombra', placeIn(['Guainía'], 'Inírida', 'Guainía') === 'Guainía');
check('sin ciudad o sin lista no hay coincidencia', placeIn(list, '') === '' && placeIn([], 'Inírida') === '');

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
