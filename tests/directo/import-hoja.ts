// Lectura de hojas en la importación de pedidos (apps/web/src/pages/hermes/sheet.ts). Datos ficticios.
const { parseSheet, storeForLine } = await import('../../apps/web/src/pages/hermes/sheet.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };
const T = '\t';

// Hoja con las columnas de otra plataforma: «Celular WhatsApp», «Precio» y «Cantidad», «Complementos», «Teléfono llamadas».
const head = ['Línea', 'Celular WhatsApp', 'Teléfono llamadas', 'Nombre', 'Documento', 'Ciudad', 'Tipo envío', 'Dirección', 'Barrio', 'Complementos', 'Vivienda', 'Dirección oficina', 'Fecha entrega', 'Producto', 'Cantidad', 'Precio', 'Observaciones', 'TRANSPORTADORA MAYOR EFECTIVIDAD'].join(T);
const r1 = ['TIENDA UNO', '3001112233', '', 'Ana Prueba Uno', '', 'MEDELLIN/ANTIOQUIA', 'DIRECCIÓN', 'KR 10 # 20 - 30', 'Centro', 'apto 201', 'Apartamento', '', '2026-12-10', '2 CJN blanca XS', '1', '97800', 'Llamar antes', 'Interrapidísimo'].join(T);
const r2 = ['TIENDA DOS', '573004445566', '3207778899', 'Beto Prueba Dos', '', 'CALI/VALLE', 'DIRECCIÓN', 'Calle 5 # 6 - 7', 'San Fernando', '', '', '', '2026-12-10', 'Bóxer gris', '3', '25.000', '"Portería azul\nsegundo piso"', 'Envía'].join(T);
const r3 = ['TIENDA UNO', '3015556677', '', 'Carla Prueba Tres', '', 'BOGOTA/BOGOTA D.C.', 'DIRECCIÓN', 'Cra 7 # 45 - 10', 'Chapinero', '', '', '', '2026-12-11', 'TV 32" negro', '1', '450000', '', 'Coordinadora'].join(T);
let p = parseSheet([head, r1, r2, r3, `${T}${T}${T}`].join('\r\n'));
check('reconoce los títulos de la hoja', p.usedHeader, p);
check('una celda con salto de línea no parte la fila, y las filas vacías no cuentan', p.rows.length === 3, p.rows.length);
const [a, b, c] = p.rows;
check('«Celular WhatsApp» es el teléfono', a.phone === '3001112233' && b.phone === '573004445566', [a.phone, b.phone]);
check('nombre, ciudad, barrio y producto', a.customerName === 'Ana Prueba Uno' && a.city === 'MEDELLIN/ANTIOQUIA' && a.neighborhood === 'Centro' && a.products === '2 CJN blanca XS', a);
check('«Precio» con cantidad 1 es el valor a cobrar', a.total === '97800', a.total);
check('precio × cantidad, y la cantidad va con el producto', b.total === '75000' && b.products === '3 × Bóxer gris', [b.total, b.products]);
check('los complementos se pegan a la dirección', a.address === 'KR 10 # 20 - 30 apto 201', a.address);
check('el otro teléfono queda en las indicaciones', b.notes.includes('Portería azul segundo piso') && b.notes.includes('3207778899'), b.notes);
check('si no hay otro teléfono, las indicaciones quedan igual', a.notes === 'Llamar antes', a.notes);
check('unas comillas dentro del texto (32") no dañan la fila', c.products === 'TV 32" negro' && c.total === '450000' && c.phone === '3015556677', c);
check('la hoja se reconoce como de LogiGho: cada fila sale por LogiGho con su línea', p.platform === 'logigho' && a.platform === 'logigho' && a.store === 'TIENDA UNO' && b.store === 'TIENDA DOS', [p.platform, a.platform, a.store, b.store]);
check('la transportadora de cada fila se lee', a.carrier === 'Interrapidísimo' && b.carrier === 'Envía', [a.carrier, b.carrier]);
check('no se envían los campos de apoyo', !Object.keys(a).some((k) => k.startsWith('_')), Object.keys(a));

// Si la fila ya dice por cuál operador sale, eso manda.
p = parseSheet([head + `${T}Operador`, r1 + `${T}Hoko`].join('\n'));
check('si la fila dice su operador, no se cambia por la plataforma', p.rows[0].operator === 'Hoko' && !p.rows[0].platform, p.rows[0]);
// La tienda de LogiGho de una línea, sin importar mayúsculas, tildes ni signos.
const cfg = { storeId: 1, storeName: 'TU COMPRA SEGURA', stores: [{ id: 1, name: 'TU COMPRA SEGURA' }, { id: 2, name: 'MEGA OFERTAS 24-7' }] };
check('la línea encuentra su tienda', storeForLine(cfg, 'mega ofertas 24 7') === 2 && storeForLine(cfg, 'Tu Compra Segura') === 1 && storeForLine(cfg, 'OTRA') === null && storeForLine(cfg, '') === null);
// La plantilla de Hermes sigue igual.
p = parseSheet(['Nombre\tTeléfono\tDirección\tBarrio\tCiudad\tProductos\tValor', 'Laura Gómez\t3001234567\tCalle 10 # 5-20\tCentro\tCali\t2 fajas talla M\t120000'].join('\n'));
check('la plantilla de Hermes se lee igual', p.rows.length === 1 && !p.platform && p.rows[0].total === '120000' && p.rows[0].phone === '3001234567', p.rows);
// Sin títulos, en el orden de siempre.
p = parseSheet('Laura Gómez\t3001234567\tCalle 10 # 5-20\tCentro\tCali\t2 fajas talla M\t120000');
check('sin títulos se lee en el orden de siempre', !p.usedHeader && p.rows[0].customerName === 'Laura Gómez' && p.rows[0].total === '120000', p);
// CSV con punto y coma.
p = parseSheet('Nombre;Celular;Dirección;Barrio;Ciudad;Producto;Valor\nLuis;3009990000;"Calle 1 # 2-3; casa";Centro;Pasto;Faja;80000');
check('CSV con punto y coma y comillas', p.rows[0].address === 'Calle 1 # 2-3; casa' && p.rows[0].total === '80000', p.rows);
// Hoko: cantidad × precio por unidad.
p = parseSheet(['NOMBRE\tTELEFONO\tDIRECCION\tCIUDAD\tID STOCK 1\tCANTIDAD STOCK 1\tPRECIO POR UNIDAD STOCK 1', 'Ana\t3001112233\tCalle 1 # 2-3\tCali\t55\t2\t40000'].join('\n'));
check('la plantilla de Hoko sigue sumando cantidad × precio, y sus pedidos salen por Hoko', p.rows[0].total === '80000' && p.platform === 'hoko' && p.rows[0].platform === 'hoko', p.rows);

{
  // El Excel de guías con error, tal como lo descarga Hermes y se vuelve a subir.
  const head = ['Código Hermes', 'Nombre', 'Teléfono', 'Dirección', 'Barrio', 'Ciudad', 'Productos', 'Valor', 'Pago', 'Indicaciones', 'Vendedora', 'Referencia', 'Cédula', 'Operador', 'Línea', 'Transportadora', 'Error de la guía'].join(T);
  const row = ['H-000031', 'Ana Prueba', '3005552031', 'Carrera 7 # 12-34', '', 'Pereira', '1 camiseta', '60000', 'Contraentrega', '', '', '', '', 'LogiGho', 'TIENDA DOS', 'Envía', 'La transportadora no aceptó la dirección'].join(T);
  const g = parseSheet(`${head}\n${row}`);
  check('el Excel de guías con error se lee con su código Hermes, y la columna del error no estorba', g.rows.length === 1 && g.rows[0].orderCode === 'H-000031' && g.rows[0].products === '1 camiseta' && g.rows[0].store === 'TIENDA DOS' && g.rows[0].carrier === 'Envía' && !JSON.stringify(g.rows[0]).includes('no aceptó'), g.rows);
}

{
  // Carga masiva nueva de LogiGho (61 columnas): trae «ID STOCK n» como la de Hoko, pero es de LogiGho.
  const H = ['NOMBRE COMPLETO', 'IDENTIFICACION (OPCIONAL)', 'CORREO (OPCIONAL)', 'TELEFONO', 'CIUDAD', 'DEPARTAMENTO', 'DIRECCION', 'INFORMACION ADICIONAL (OPCIONAL)', 'TRANSPORTADORA', 'FECHA DE ENTREGA ESTIMADA', 'FORMA DE PAGO', 'FECHA RECOGIDA', 'ALTO', 'ANCHO', 'LARGO', 'PESO', 'APLICA CONTRA PAGO', 'TIPO ENTREGA', 'ASESOR', 'DICE CONTENER', 'SEGURO', 'VALOR DECLARADO', 'COSTO TRANSPORTE', 'ID TIENDA'];
  for (let i = 1; i <= 12; i++) H.push(`ID STOCK ${i}`, `CANTIDAD STOCK ${i}`, `PRECIO POR UNIDAD STOCK ${i}`);
  H.push('OBSERVACIONES');
  const fila = (v: Record<string, string>) => H.map((h) => v[h] ?? '').join(T);
  const g = parseSheet([H.join(T),
    fila({ 'NOMBRE COMPLETO': 'Ana Prueba Uno', 'IDENTIFICACION (OPCIONAL)': '1020304050', TELEFONO: '3001112233', CIUDAD: 'MEDELLIN', DEPARTAMENTO: 'ANTIOQUIA', DIRECCION: 'KR 10 # 20 - 30', 'INFORMACION ADICIONAL (OPCIONAL)': 'apto 201', TRANSPORTADORA: 'INTERRAPIDISIMO', 'APLICA CONTRA PAGO': 'SI', 'TIPO ENTREGA': 'DIRECCION', ASESOR: 'Karol', 'DICE CONTENER': 'Calefactor', 'VALOR DECLARADO': '100000', 'ID TIENDA': '156859', 'ID STOCK 1': '10097', 'CANTIDAD STOCK 1': '2', 'PRECIO POR UNIDAD STOCK 1': '50000', OBSERVACIONES: 'Llamar antes' }),
    fila({ 'NOMBRE COMPLETO': 'Beto Prueba Dos', TELEFONO: '3004445566', CIUDAD: 'Cali', DEPARTAMENTO: 'Valle del Cauca', DIRECCION: 'Calle 5 # 6 - 7', TRANSPORTADORA: 'Envía', 'APLICA CONTRA PAGO': 'NO', 'TIPO ENTREGA': 'OFICINA', 'DICE CONTENER': 'Bóxer gris', 'ID TIENDA': '156859', 'ID STOCK 1': '10097', 'CANTIDAD STOCK 1': '1', 'PRECIO POR UNIDAD STOCK 1': '0', 'ID STOCK 2': '10098', 'CANTIDAD STOCK 2': '3', 'PRECIO POR UNIDAD STOCK 2': '25000' }),
  ].join('\n'));
  const [x, y] = g.rows;
  check('la carga masiva nueva se reconoce como de LogiGho, no de Hoko', g.platform === 'logigho' && x.platform === 'logigho', [g.platform, x.platform]);
  check('«NOMBRE COMPLETO» es el nombre', x.customerName === 'Ana Prueba Uno' && y.customerName === 'Beto Prueba Dos', [x.customerName, y.customerName]);
  check('cédula, teléfono, asesor, transportadora y producto', x.document === '1020304050' && x.phone === '3001112233' && x.seller === 'Karol' && x.carrier === 'INTERRAPIDISIMO' && x.products === 'Calefactor', x);
  check('el departamento se pega a la ciudad', x.city === 'MEDELLIN/ANTIOQUIA' && y.city === 'Cali/Valle del Cauca', [x.city, y.city]);
  check('valor a cobrar = cantidad × precio de cada producto', x.total === '100000' && y.total === '75000', [x.total, y.total]);
  check('«ID TIENDA» va como la tienda (el servidor la cambia por su nombre)', x.store === '156859', x.store);
  check('información adicional y observaciones quedan juntas en las indicaciones', x.notes === 'apto 201 · Llamar antes', x.notes);
  check('«APLICA CONTRA PAGO» SI = contraentrega; NO = pagado', x.payment === 'Contraentrega' && y.payment === 'Pagado', [x.payment, y.payment]);
  check('«TIPO ENTREGA» oficina: la dirección empieza por «Oficina»', y.address === 'Oficina Calle 5 # 6 - 7' && x.address === 'KR 10 # 20 - 30', [x.address, y.address]);
  check('no se envían los campos de apoyo', !Object.keys(x).some((k) => k.startsWith('_')), Object.keys(x));
}

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
