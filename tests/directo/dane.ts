const { daneCode } = await import('../../apps/server/src/hermes/dane.ts');
let f = 0;
const check = (n: string, got: unknown, want: unknown) => { const c = got === want; console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : `→ ${JSON.stringify(got)}, se esperaba ${JSON.stringify(want)}`}`); if (!c) f++; };

check('municipio', daneCode('Espinal', 'Tolima'), '73268000');
check('municipio con el departamento pegado', daneCode('ESPINAL/TOLIMA'), '73268000');
check('nombre de uso común', daneCode('Cali'), '76001000');
check('nombre corto del oficial', daneCode('Cúcuta'), '54001000');
check('Bogotá como la escribe la lista del equipo', daneCode('BOGOTA/CUNDINAMARCA'), '11001000');
check('municipio repetido sin departamento: no se adivina', daneCode('Buenavista'), null);
check('municipio repetido con el departamento pegado', daneCode('BUENAVISTA/CORDOBA'), '23079000');
check('corregimiento con el departamento pegado', daneCode('CHICORAL/TOLIMA'), '73268001');
check('corregimiento con el departamento aparte', daneCode('Chicoral', 'Tolima'), '73268001');
check('corregimiento / municipio / departamento', daneCode('GAITANIA/PLANADAS/TOLIMA'), '73555002');
check('corregimiento repetido en el departamento: no se adivina', daneCode('BUENAVISTA/MAGDALENA'), null);
check('lugar que no existe', daneCode('Villa Inventada/Tolima'), null);
console.log(f ? `\n${f} FALLOS` : '\nTODO OK');
process.exit(f ? 1 : 0);
