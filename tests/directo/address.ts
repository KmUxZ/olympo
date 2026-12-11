const { checkAddress, checkContact, composeAddress, findCity, summarizeHistory } = await import('../../apps/server/src/hermes/address.ts');
let f = 0;
const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code).sort().join();

let r = checkAddress('Calle 10 # 5-20 barrio Centro', 'Cali');
check('completa: calle con placa y barrio', r.level === 'completa' && r.issues.length === 0 && r.city?.department === 'Valle del Cauca', r);
r = checkAddress('cra 80 12 34 apto 501 barrio laureles', 'medellin');
check('abreviada y sin #: se entiende y se normaliza', r.level === 'completa' && r.normalizedAddress.startsWith('Carrera 80 # 12-34'), r);
r = checkAddress('Cl 45A No 23B - 10 Barrio La Soledad', 'Bogotá D.C.');
check('con letras y "No"', r.level === 'completa' && r.normalizedAddress.startsWith('Calle 45A # 23B-10') && r.city?.name === 'Bogotá', r);
r = checkAddress('Calle 10 # 5-20', 'Cali');
check('sin barrio → incompleta (bloquea)', r.level === 'incompleta' && codes(r) === 'sin_barrio' && r.issues[0].severity === 'error' && r.missing.join() === 'el barrio', r);
r = checkAddress('Calle 10 barrio Centro', 'Cali');
check('sin placa → incompleta', r.level === 'incompleta' && codes(r).includes('sin_placa'), r);
r = checkAddress('al lado de la tienda de don Pedro', 'Cali');
check('sin vía → incompleta', r.level === 'incompleta' && codes(r).includes('sin_via'), r);
r = checkAddress('Carrera 7 # 45-12 Edificio Torres del Parque barrio Centro', 'Bogota');
check('edificio sin apartamento → incompleta', codes(r) === 'sin_unidad' && r.level === 'incompleta', r);
r = checkAddress('Manzana 5 casa 12 barrio Villa del Sur', 'Neiva');
check('manzana y casa es válida', r.level === 'completa', r);
r = checkAddress('Vereda El Carmen, finca La Esperanza', 'Rionegro');
check('zona rural se avisa sin bloquear', r.rural && r.level === 'revisar' && codes(r) === 'rural' && r.issues[0].severity === 'aviso', r);
r = checkAddress('Calle 10 # 5-20 barrio Centro', 'Villa Inventada');
check('ciudad no reconocida → aviso sin bloquear', r.level === 'revisar' && codes(r) === 'ciudad_desconocida' && r.issues[0].severity === 'aviso', r);
check('ciudad con departamento pegado', findCity('Cali, Valle')?.name === 'Cali' && findCity('CARTAGENA DE INDIAS')?.name === 'Cartagena');
check('Diagonal y Transversal', checkAddress('Dg 40 sur # 12-08 barrio Kennedy', 'Bogotá').level === 'completa' && checkAddress('Transversal 5 # 30 15 barrio X', 'Cali').level === 'completa');
r = checkAddress('oficina interrapidísimo centro', 'GAITANIA/PLANADAS/TOLIMA');
check('reclamar en oficina: no pide vía ni barrio, y el corregimiento del DANE se reconoce', r.level === 'completa' && codes(r) === '', r);
// Direcciones de cruce y barrio sin la palabra «barrio»: así se dan en muchos municipios.
r = checkAddress('KR 33 # CALLE 21 ,LOS CRISTALES ,ESQUINA FERRETERIA ARJ', 'PUERTO ASIS/PUTUMAYO');
check('cruce de vías con el barrio entre comas y municipio con departamento: completa', r.level === 'completa' && codes(r) === '', r);
check('otros cruces: «con», «esquina», «entre»', ['Calle 5 con carrera 10, barrio Centro', 'Cra 4 esquina calle 8 barrio El Prado', 'Calle 12 entre carreras 5 y 6, barrio Obrero'].every((d) => checkAddress(d, 'Cali').level === 'completa'));
check('una vía sola sigue incompleta, y un apartamento entre comas no cuenta como barrio', codes(checkAddress('Carrera 15 barrio La Paz', 'Cali')) === 'sin_placa' && codes(checkAddress('Calle 10 # 5-20, apto 301', 'Cali')) === 'sin_barrio' && codes(checkAddress('Calle 10 # 5-20 barrio Centro', 'Ciudad Inventada')) === 'ciudad_desconocida', [codes(checkAddress('Carrera 15 barrio La Paz', 'Cali')), codes(checkAddress('Calle 10 # 5-20, apto 301', 'Cali'))]);
check('reclamar en oficina en ciudad conocida → completa', checkAddress('Oficina Interrapidisimo principal', 'Neiva').level === 'completa');
check('una oficina con dirección se revisa normal', codes(checkAddress('Oficina 301 Calle 10 # 5-20', 'Cali')) === 'sin_barrio');

check('barrio en campo aparte se une a la dirección', composeAddress('Calle 10 # 5-20', 'Centro') === 'Calle 10 # 5-20, barrio Centro' && composeAddress('Calle 10 # 5-20 barrio Centro', 'centro') === 'Calle 10 # 5-20 barrio Centro' && checkAddress(composeAddress('Calle 10 # 5-20', 'Barrio Centro'), 'Cali').level === 'completa');
check('celular válido sin avisos', checkContact('573001234567', 'Laura Gómez').length === 0);
check('teléfono corto es error', checkContact('30012345', 'Laura Gómez')[0]?.severity === 'error');
check('fijo o extranjero no se recibe', checkContact('5716012345678', 'Laura Gómez')[0]?.code === 'telefono_no_celular' && checkContact('5716012345678', 'Laura Gómez')[0]?.severity === 'error');
check('solo nombre → aviso', checkContact('573001234567', 'Laura')[0]?.code === 'nombre_incompleto');

check('riesgo alto: devolvió y nunca recibió', summarizeHistory({ delivered: 0, returned: 2, cancelled: 0, refused: 0, open: 0 }).risk === 'alto');
check('riesgo medio: historial mixto', summarizeHistory({ delivered: 3, returned: 1, cancelled: 0, refused: 0, open: 0 }).risk === 'medio');
check('bueno: solo entregas', summarizeHistory({ delivered: 2, returned: 0, cancelled: 0, refused: 0, open: 0 }).risk === 'bueno');
check('nuevo', summarizeHistory({ delivered: 0, returned: 0, cancelled: 0, refused: 0, open: 0 }).risk === 'nuevo');
{
  const o = checkAddress('oficina de interrapidísimo CLL 50 49 B 26 parque', 'SAN PEDRO DE LOS MIL/ANTIOQUIA');
  check('reclamo en oficina con la dirección de la oficina: no pide barrio y reconoce el municipio recortado', !codes(o).includes('sin_barrio') && !codes(o).includes('ciudad_desconocida'), o.issues);
  const a = checkAddress('oficina interrapidísimo Plaza Principal', 'ARMENIA MANTEQUILLA/ANTIOQUIA');
  check('el apodo del municipio ya no sale como ciudad desconocida', !codes(a).includes('ciudad_desconocida'), a.issues);
  check('una casa sin barrio lo sigue pidiendo', codes(checkAddress('Calle 50 # 49B-26', 'Medellín')).includes('sin_barrio'));
}
check('«reclama en Oficina Carrera 3 # 5-56» en Bolívar, Cauca: ni barrio ni ciudad desconocida', !codes(checkAddress('reclama en Oficina CARRERA 3 # 5-56 CENTRO', 'BOLIVAR/CAUCA')).match(/sin_barrio|ciudad_desconocida/), checkAddress('reclama en Oficina CARRERA 3 # 5-56 CENTRO', 'BOLIVAR/CAUCA').issues);
console.log(f ? `\n${f} FALLOS` : '\nTODO OK');
process.exit(f ? 1 : 0);
