// Athena · la ciudad que dice el cliente se convierte en la opción exacta del Excel de ventas, o se pregunta.
const { resolveCity } = await import('../../apps/server/src/athena/cities.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 500)}`); if (!c) f++; };
const value = (city: string, dep = '') => { const r = resolveCity(city, dep); return r.ok ? `${r.saleType}|${r.value}` : `${r.reason}${r.reason === 'ambigua' ? `:${r.departments.length}` : ''}`; };

// Bogotá y Soacha: tipo de venta Bogotá y la forma de la lista de municipios.
check('Bogotá, con o sin tilde', value('Bogotá') === 'Bogotá|BOGOTÁ, D.C. - BOGOTA' && value('bogota') === 'Bogotá|BOGOTÁ, D.C. - BOGOTA' && value('Bogotá D.C.') === 'Bogotá|BOGOTÁ, D.C. - BOGOTA', [value('Bogotá'), value('Bogotá D.C.')]);
check('Soacha cuenta como Bogotá', value('Soacha') === 'Bogotá|SOACHA - CUNDINAMARCA' && value('soacha, cundinamarca') === 'Bogotá|SOACHA - CUNDINAMARCA', value('Soacha'));

// El resto del país: la forma de la lista de País.
check('los alrededores de Bogotá cuentan como País', value('Mosquera', 'Cundinamarca').startsWith('País|') && value('Chía').startsWith('País|'), [value('Mosquera', 'Cundinamarca'), value('Chía')]);
check('ciudad principal sin departamento', value('Medellín') === 'País|MEDELLIN/ANTIOQUIA' && value('cali') === 'País|CALI/VALLE DEL CAUCA' && value('Bucaramanga') === 'País|BUCARAMANGA/SANTANDER', [value('Medellín'), value('cali')]);
check('Cartagena sin departamento es la de Bolívar', value('Cartagena') === 'País|CARTAGENA/BOLIVAR', value('Cartagena'));
check('con departamento se elige esa', value('Cartagena', 'Caldas') === 'País|CARTAGENA/CALDAS' && value('Santa Marta', 'Huila') === 'País|SANTA MARTA/HUILA', [value('Cartagena', 'Caldas')]);
check('«Cali, Valle» y «Cali - Valle» traen el departamento', value('Cali, Valle') === 'País|CALI/VALLE DEL CAUCA' && value('Cali - Valle del Cauca') === 'País|CALI/VALLE DEL CAUCA', [value('Cali, Valle'), value('Cali - Valle del Cauca')]);
check('un corregimiento que solo existe una vez', value('Villa Gorgona') === 'País|VILLA GORGONA/VALLE DEL CAUCA', value('Villa Gorgona'));

// Nunca se adivina.
check('un nombre que existe en varios departamentos pide el departamento', value('Santa Teresa').startsWith('ambigua:') && value('Buenavista').startsWith('ambigua:'), [value('Santa Teresa'), value('Buenavista')]);
check('…y con el departamento queda resuelto', value('Buenavista', 'Magdalena') === 'País|BUENAVISTA/MAGDALENA', value('Buenavista', 'Magdalena'));
check('un departamento que no corresponde vuelve a preguntar', value('Medellín', 'Tolima').startsWith('ambigua:'), value('Medellín', 'Tolima'));
check('una ciudad escrita separada se encuentra aunque el Excel la tenga junta («Santa Fe» / «SANTAFE»)', value('Santa Fe de Antioquia', 'Antioquia') === 'País|SANTAFE DE ANTIOQUIA/ANTIOQUIA' && value('Santa Fe de Antioquia') === 'País|SANTAFE DE ANTIOQUIA/ANTIOQUIA', [value('Santa Fe de Antioquia', 'Antioquia'), value('Santa Fe de Antioquia')]);
check('sin el artículo también se encuentra («Copey» → EL COPEY, «Bagre» → EL BAGRE, también para oficina)', value('Copey', 'Cesar') === 'País|EL COPEY/CESAR' && value('Bagre', 'Antioquia') === 'País|EL BAGRE/ANTIOQUIA' && resolveCity('Bagre', 'Antioquia', { office: true }).ok, [value('Copey', 'Cesar'), value('Bagre', 'Antioquia'), resolveCity('Bagre', 'Antioquia', { office: true })]);
check('Puerto Boyacá se encuentra aunque el Excel la tenga recortada («PUERTO/BOYACA»)', value('Puerto Boyacá', 'Boyacá') === 'País|PUERTO/BOYACA' && value('Puerto Boyaca') === 'País|PUERTO/BOYACA', [value('Puerto Boyacá', 'Boyacá'), value('Puerto Boyaca')]);
check('una ciudad que no está en el Excel no se inventa', value('Ciudad Gótica') === 'no_encontrada' && value('') === 'vacia', [value('Ciudad Gótica'), value('')]);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
