// Hermes · lectura de hojas pegadas desde Excel o Google Sheets, o subidas como CSV/xlsx.
// Sin React ni navegador: así se puede probar directo (tests/directo/import-hoja.ts).

export type Row = Record<string, string>;

// Nombres de columna aceptados (sin tildes ni mayúsculas) → campo del pedido.
// Los campos que empiezan por «_» son de apoyo: se usan para armar los demás y no se envían al servidor.
export const COLUMNS: Record<string, string[]> = {
  customerName: ['nombre', 'nombre completo', 'cliente', 'nombre cliente', 'nombre del cliente', 'destinatario'],
  phone: ['telefono', 'celular', 'whatsapp', 'tel', 'numero', 'movil', 'celular whatsapp', 'celular (whatsapp)', 'whatsapp celular', 'telefono whatsapp', 'numero whatsapp', 'numero de whatsapp', 'telefono celular', 'celular cliente', 'telefono cliente'],
  address: ['direccion', 'direccion completa', 'domicilio', 'direccion de entrega'],
  neighborhood: ['barrio'],
  city: ['ciudad', 'municipio', 'ciudad destino'],
  products: ['productos', 'producto', 'pedido', 'articulos', 'descripcion', 'dice contener'],
  total: ['valor', 'total', 'valor total', 'valor a cobrar', 'recaudo', 'total a cobrar'],
  payment: ['pago', 'forma de pago', 'metodo de pago'],
  notes: ['indicaciones', 'notas', 'informacion adicional', 'informacion adicional (opcional)'],
  seller: ['vendedora', 'vendedor', 'asesora', 'asesor'],
  externalRef: ['referencia', 'ref', 'id', 'numero de pedido'],
  document: ['cedula', 'documento', 'identificacion', 'identificacion (opcional)', 'numero de documento', 'cc', 'cedula del cliente'],
  operator: ['operador', 'operador logistico', 'plataforma', 'sale por'],
  // «ID TIENDA» (carga masiva de LogiGho) trae el número de la tienda: el servidor lo cambia por su nombre.
  store: ['linea', 'tienda', 'linea de venta', 'tienda logigho', 'id tienda'],
  carrier: ['transportadora mayor efectividad', 'transportadora', 'transportadora sugerida'],
  // Código Hermes de un pedido que ya existe: viene en el Excel de guías que fallaron, para corregirlo y reintentar la guía.
  orderCode: ['codigo hermes', 'pedido hermes', 'codigo del pedido', 'codigo pedido hermes'],
  _unitPrice: ['precio', 'precio unitario', 'precio por unidad', 'valor unitario'],
  _qty: ['cantidad', 'unidades'],
  _addressExtra: ['complementos', 'complemento', 'complemento direccion', 'complemento de direccion'],
  // «Observaciones» se suma a las indicaciones: en la carga masiva de LogiGho viene junto a «Información adicional».
  _moreNotes: ['observaciones'],
  // «Departamento» en su propia columna se pega a la ciudad como «CIUDAD/DEPARTAMENTO», la forma de las hojas de LogiGho.
  _department: ['departamento', 'departamento destino'],
  // Carga masiva de LogiGho: «APLICA CONTRA PAGO» NO = ya pagó; «TIPO ENTREGA» oficina = reclama en la oficina.
  _cod: ['aplica contra pago', 'aplica contrapago', 'aplica contra entrega', 'aplica contraentrega'],
  _deliveryType: ['tipo entrega', 'tipo de entrega', 'tipo de entrega (opcional)'],
  _altPhone: ['telefono llamadas', 'telefono para llamadas', 'otro telefono', 'telefono alterno', 'telefono 2', 'celular 2'],
};
const DEFAULT_ORDER = ['customerName', 'phone', 'address', 'neighborhood', 'city', 'products', 'total'];
const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/\s+/g, ' ').trim();
const amount = (s: string | undefined) => Number(String(s ?? '').replace(/[^\d.,]/g, '').replace(/[.,](?=\d{3}(\D|$))/g, '').replace(',', '.')) || 0;
const digits = (s: string | undefined) => String(s ?? '').replace(/\D/g, '');

/**
 * Parte el texto en filas y celdas. Excel encierra entre comillas las celdas que traen un salto de línea
 * (por ejemplo unas indicaciones de dos renglones): ese salto es parte de la celda, no una fila nueva.
 * Las comillas solo cuentan al empezar la celda, para que un «32"» dentro del texto no lo dañe.
 */
export function splitRecords(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = firstLine.includes('\t') ? '\t' : (firstLine.split(';').length > firstLine.split(',').length ? ';' : ',');
  const records: string[][] = [];
  let row: string[] = [], cur = '', quoted = false, start = true;
  const endRow = () => { row.push(cur.trim()); if (row.some((c) => c)) records.push(row); row = []; cur = ''; start = true; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else if (ch === '\r' || ch === '\n') { if (!(ch === '\n' && src[i - 1] === '\r')) cur += ' '; }
      else cur += ch;
    } else if (ch === '"' && start && !cur.trim()) { quoted = true; start = false; cur = ''; }
    else if (ch === sep) { row.push(cur.trim()); cur = ''; start = true; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i++; endRow(); }
    else { cur += ch; if (ch !== ' ') start = false; }
  }
  endRow();
  return records.map((r) => r.map((c) => c.replace(/\s+/g, ' ').trim()));
}

/** Lo mismo para cualquier hoja: `columns` dice qué títulos corresponden a cada campo. */
export function parseColumns(text: string, columns: Record<string, string[]>, defaultOrder: string[], minHeaders: number): { rows: Row[]; usedHeader: boolean; records: string[][] } {
  const records = splitRecords(text);
  if (!records.length) return { rows: [], usedHeader: false, records };
  const mapped = records[0].map((h) => Object.keys(columns).find((k) => columns[k].includes(plain(h))) ?? null);
  const usedHeader = mapped.filter(Boolean).length >= minHeaders;
  const fields = usedHeader ? mapped : defaultOrder;
  const rows = records.slice(usedHeader ? 1 : 0).map((cells) => {
    const row: Row = {};
    // Si dos columnas van al mismo campo, gana la primera que tenga algo.
    fields.forEach((f, i) => { if (f && cells[i] !== undefined && !row[f]) row[f] = cells[i]; });
    return row;
  });
  return { rows, usedHeader, records };
}

/**
 * La plantilla de carga masiva de Hoko no trae una columna de valor a cobrar: trae «CANTIDAD STOCK n» y
 * «PRECIO POR UNIDAD STOCK n» por cada producto. El valor del pedido es la suma de cantidad × precio;
 * si no hay precios, se usa «VALOR DECLARADO». Solo se llena cuando la hoja no trae su propia columna de valor.
 */
function withHokoTotals(records: string[][], rows: Row[]): Row[] {
  const header = records[0].map(plain);
  const qty = new Map<string, number>(), price = new Map<string, number>();
  header.forEach((h, i) => {
    const q = /^cantidad stock (\d+)$/.exec(h), p = /^precio por unidad stock (\d+)$/.exec(h);
    if (q) qty.set(q[1], i);
    if (p) price.set(p[1], i);
  });
  // Si alguien dañó el título de una cantidad (pasa al editar la plantilla), es la columna que va justo antes de su precio.
  for (const [n, i] of price) if (!qty.has(n) && i > 0 && /^id stock \d+$/.test(header[i - 2] ?? '')) qty.set(n, i - 1);
  const declared = header.findIndex((h) => h === 'valor declarado' || h === 'valor declarado (opcional)');
  if (!price.size && declared < 0) return rows;
  return rows.map((row, r) => {
    if (row.total) return row;
    const cells = records[r + 1] ?? [];
    let sum = 0;
    for (const [n, i] of price) sum += amount(cells[i]) * (qty.has(n) ? amount(cells[qty.get(n)!]) || 1 : 1);
    if (!sum && declared >= 0) sum = amount(cells[declared]);
    return sum ? { ...row, total: String(Math.round(sum)) } : row;
  });
}

/**
 * Arma los campos del pedido con las columnas de apoyo:
 * - «Precio» y «Cantidad»: el valor a cobrar es precio × cantidad, y la cantidad se antepone al producto.
 * - «Complementos» (apto, torre, interior) se pega al final de la dirección.
 * - «Teléfono llamadas», si es otro número, queda en las indicaciones para el mensajero.
 */
function withHelpers(row: Row): Row {
  const { _unitPrice, _qty, _addressExtra, _altPhone, _moreNotes, _department, _cod, _deliveryType, ...out } = row;
  const qty = Math.round(amount(_qty));
  if (!out.total && _unitPrice) out.total = String(Math.round(amount(_unitPrice) * (qty > 1 ? qty : 1)));
  if (qty > 1 && out.products) out.products = `${qty} × ${out.products}`;
  if (_addressExtra && !plain(out.address ?? '').includes(plain(_addressExtra))) out.address = [out.address, _addressExtra].filter(Boolean).join(' ');
  if (_moreNotes && !plain(out.notes ?? '').includes(plain(_moreNotes))) out.notes = [out.notes, _moreNotes].filter(Boolean).join(' · ');
  if (_department && out.city && !out.city.includes('/') && !plain(out.city).includes(plain(_department))) out.city = `${out.city}/${_department}`;
  const cod = plain(_cod ?? '');
  if (/^(no|n|false|falso|0)$/.test(cod)) out.payment = 'Pagado';
  else if (/^(si|s|true|verdadero|1)$/.test(cod) && !out.payment) out.payment = 'Contraentrega';
  // LogiGho manda a oficina cuando la dirección empieza por «oficina» (la misma regla del servidor).
  if (/oficina/.test(plain(_deliveryType ?? '')) && out.address && !/^\s*oficina\b/i.test(out.address)) out.address = `Oficina ${out.address}`;
  if (_altPhone && digits(_altPhone).slice(-10) !== digits(out.phone).slice(-10) && digits(_altPhone).length >= 7) {
    out.notes = [out.notes, `Otro teléfono para llamar: ${_altPhone}`].filter(Boolean).join(' · ');
  }
  return out;
}

/**
 * De qué plataforma es la hoja, por sus columnas. La de LogiGho trae «Línea» (la tienda) y «Tipo envío»;
 * la carga masiva de Hoko trae «ID STOCK n» y «CANTIDAD STOCK n». Así cada pedido sale por su operador.
 * La carga masiva nueva de LogiGho también trae «ID STOCK n», pero además «ID TIENDA» y «APLICA CONTRA PAGO»: esa es de LogiGho.
 */
export function sheetPlatform(header: string[]): 'hoko' | 'logigho' | '' {
  const h = header.map(plain);
  if (h.includes('id tienda') || h.includes('aplica contra pago')) return 'logigho';
  if (h.some((c) => /^(id|cantidad) stock \d+$/.test(c))) return 'hoko';
  if (h.includes('linea') && h.some((c) => ['tipo envio', 'tipo de envio', 'transportadora mayor efectividad', 'direccion oficina'].includes(c))) return 'logigho';
  return '';
}

/** Convierte lo pegado (Excel usa tabulaciones; un CSV, comas o punto y coma) en filas con campos del pedido. */
export function parseSheet(text: string): { rows: Row[]; usedHeader: boolean; platform: 'hoko' | 'logigho' | '' } {
  const { rows, usedHeader, records } = parseColumns(text, COLUMNS, DEFAULT_ORDER, 3);
  if (!usedHeader) return { rows, usedHeader, platform: '' };
  const platform = sheetPlatform(records[0]);
  const out = withHokoTotals(records, rows).map(withHelpers).map((r) => (platform && !r.operator ? { ...r, platform } : r));
  return { rows: out, usedHeader, platform };
}

/** Nombre para mostrar de la transportadora guardada en el pedido (código de LogiGho o el texto de la hoja). */
export const CARRIER_LABEL: Record<string, string> = { INTERRAPIDISIMO: 'Interrapidísimo', ENVIA: 'Envía', TCC: 'TCC', SERVIENTREGA: 'Servientrega' };
export const carrierLabel = (c: string | null | undefined) => (c ? CARRIER_LABEL[c] ?? c : '');

// El plural no cuenta: «MEGA OFERTA 24-7» es la tienda «MEGA OFERTAS 24-7».
const storeKey = (s: string) => plain(s).replace(/[^a-z0-9]+/g, ' ').replace(/([a-z])s\b/g, '$1').trim();
/** La tienda de LogiGho que se llama como la línea del pedido (la misma regla del servidor). */
export function storeForLine(cfg: { storeId?: number; storeName?: string; stores?: { id: number; name: string }[] } | null | undefined, line: string | null | undefined): number | null {
  const key = storeKey(line ?? '');
  if (!cfg || !key) return null;
  const all = [{ id: cfg.storeId ?? 0, name: cfg.storeName ?? '' }, ...(cfg.stores ?? [])];
  return all.find((s) => s.id && storeKey(s.name) === key)?.id ?? null;
}
