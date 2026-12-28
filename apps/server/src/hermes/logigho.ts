// Hermes · conector de LogiGho. A diferencia de Hoko, aquí Hermes CREA la guía: arma el pedido con los datos
// del cliente, se lo pide a LogiGho y, cuando la guía existe, despacha y el bot se la envía al cliente.
// LogiGho no avisa los cambios: los pedidos en curso se consultan cada cierto tiempo (logighoTick).
import { createHash } from 'node:crypto';
import { db } from '../db/db.ts';
import { decryptSecret } from '../core/secrets.ts';
import * as bot from './bot.ts';
import { setReturnGuide } from './returns.ts';
import { daneCode, daneOptions } from './dane.ts';
import * as api from './logigho-api.ts';
import { LogighoError, type Credentials, type Shipment } from './logigho-api.ts';

export interface LogighoConfig {
  storeId: number;
  storeName: string;
  /** Las demás tiendas de la cuenta: al generar una guía se puede elegir otra que no sea la de siempre. */
  stores?: { id: number; name: string }[];
  carrier: api.Carrier;
  /** Producto del catálogo de LogiGho con el que sale cada guía (las tiendas de dropshipping lo exigen). */
  productId: number | null;
  weight: number;
  length: number;
  width: number;
  height: number;
  /** Documento que se usa cuando el pedido no trae el del cliente. Vacío = va el celular del cliente, que es lo que la empresa pone a mano en LogiGho. */
  document: string;
}

interface OperatorRow { id: string; company_id: string; name: string; carrier: string; driver: string; active: boolean; api_email: string | null; api_password: string | null; api_key: string | null; api_config: LogighoConfig | null }
type OrderRow = bot.Order & { store_name: string; wanted_carrier: string; department: string; operator_id: string | null; operator_ref: string; customer_document: string; guide_state: string; guide_error: string; guide_attempt: number; dispatched_at: Date | null };

/** Fallo que se le explica tal cual a quien pidió la guía. */
export class GuideError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// El plural no cuenta: la hoja dice «MEGA OFERTA 24-7» y la tienda de LogiGho «MEGA OFERTAS 24-7».
const storeKey = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, ' ').replace(/([a-z])s\b/g, '$1').trim();

/** Todas las tiendas de la cuenta: la de siempre y las demás. */
export function storesOf(cfg: Pick<LogighoConfig, 'storeId' | 'storeName' | 'stores'>): { id: number; name: string }[] {
  const all = [{ id: cfg.storeId, name: cfg.storeName }, ...(cfg.stores ?? [])];
  return all.filter((s, i) => s.id && all.findIndex((x) => x.id === s.id) === i);
}

/** La tienda de LogiGho que se llama como la línea del pedido (sin importar mayúsculas, tildes ni signos). */
export function storeByName(cfg: Pick<LogighoConfig, 'storeId' | 'storeName' | 'stores'>, name: string): { id: number; name: string } | null {
  const key = storeKey(name);
  return key ? storesOf(cfg).find((s) => storeKey(s.name) === key) ?? null : null;
}

function credentialsOf(op: OperatorRow): Credentials {
  if (op.driver !== 'logigho' || !op.api_email || !op.api_password || !op.api_key || !op.api_config) throw new GuideError('sin_cuenta', `Falta conectar la cuenta de LogiGho en ${op.name}.`);
  return { clientId: op.api_email, clientSecret: decryptSecret(op.api_password), apiKey: decryptSecret(op.api_key) };
}

async function operatorById(id: string): Promise<OperatorRow | null> {
  return (await db.query<OperatorRow>(`SELECT id, company_id, name, carrier, driver, active, api_email, api_password, api_key, api_config FROM hermes_operators WHERE id = $1`, [id])).rows[0] ?? null;
}

export const CARRIER_NAMES: Record<string, string> = { INTERRAPIDISIMO: 'Interrapidísimo', ENVIA: 'Envía', TCC: 'TCC', SERVIENTREGA: 'Servientrega' };
/** «Interrapidísimo», «INTER», «envia»… → código de LogiGho. '' si no es una de las suyas. */
export function carrierCode(name: string): api.Carrier | '' {
  const k = name.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z]/g, '');
  if (!k) return '';
  if (k.startsWith('inter')) return 'INTERRAPIDISIMO';
  if (k.startsWith('envia')) return 'ENVIA';
  if (k === 'tcc') return 'TCC';
  if (k.startsWith('servientrega')) return 'SERVIENTREGA';
  return '';
}
const carrierName = (op: OperatorRow) => op.carrier || CARRIER_NAMES[op.api_config?.carrier ?? ''] || op.name;
/** Máximos de texto por transportadora: LogiGho rechaza lo que se pase, no recorta. */
const LIMITS: Record<string, { address: number; content: number; notes: number; name: number }> = {
  INTERRAPIDISIMO: { address: 300, content: 500, notes: 1000, name: 200 },
  ENVIA: { address: 100, content: 50, notes: 50, name: 50 },
  TCC: { address: 50, content: 250, notes: 250, name: 60 },
  SERVIENTREGA: { address: 300, content: 50, notes: 60, name: 200 },
};
const clean = (s: string) => s.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
const digits = (s: string) => s.replace(/\D/g, '');
export const validDocument = (s: string) => /^[0-9]{5,15}$/.test(s) && !/^0+$/.test(s);
const isOffice = (address: string) => /^\s*oficina\b/i.test(address);

/** «Ana María Pérez Gómez» → nombres «Ana María», apellidos «Pérez Gómez». */
function splitName(full: string): { first: string; last: string } {
  const words = clean(full).split(' ').filter(Boolean);
  if (words.length < 2) return { first: words[0] ?? '', last: '' };
  const lastCount = words.length >= 4 ? 2 : words.length === 3 ? 2 : 1;
  return { first: words.slice(0, words.length - lastCount).join(' '), last: words.slice(-lastCount).join(' ') };
}

/** Arma el pedido para LogiGho. `issues` = lo que falta o no sirve, en palabras de quien despacha; con alguno no se envía nada. */
export function buildShipment(o: OrderRow, cfg: LogighoConfig, document: string): { body: Record<string, unknown>; issues: string[] } {
  const issues: string[] = [];
  const lim = LIMITS[cfg.carrier] ?? LIMITS.INTERRAPIDISIMO;
  const { first, last } = splitName(o.customer_name);
  if (!first || !last) issues.push('Falta el nombre completo del cliente (nombre y apellido).');
  else if (`${first} ${last}`.length > lim.name) issues.push(`El nombre del cliente pasa de ${lim.name} letras, que es lo que acepta ${CARRIER_NAMES[cfg.carrier]}.`);
  if (!validDocument(document)) issues.push('Falta la identificación del cliente: no trae cédula y su celular no sirve para ponerlo en su lugar.');
  const phone = digits(o.phone).slice(-10);
  if (!/^3\d{9}$/.test(phone)) issues.push('El celular del cliente no es un celular colombiano de 10 dígitos.');
  const address = clean(o.address);
  if (address.length < 5) issues.push('Falta la dirección.');
  else if (address.length > lim.address) issues.push(`La dirección pasa de ${lim.address} letras, que es lo que acepta ${CARRIER_NAMES[cfg.carrier]}. Acórtala.`);
  const city = daneCode(o.city, o.department);
  const options = city ? [] : daneOptions(o.city, o.department);
  // Un corregimiento que se llama igual en varios municipios: se dicen las opciones para que en Editar escriban la correcta.
  if (!city && options.length) issues.push(`«${o.city}» existe en varios municipios. En Editar escribe en Ciudad la correcta: ${options.join(' · ')}.`);
  else if (!city) issues.push(`No se reconoce la ciudad «${o.city}»${o.department ? '' : ' (o existe en varios departamentos: escribe el departamento en el pedido)'}.`);
  const office = isOffice(address);
  if (office && cfg.carrier !== 'INTERRAPIDISIMO') issues.push('La entrega en oficina solo se puede con Interrapidísimo.');
  const total = Math.round(Number(o.total));
  const cod = o.payment !== 'pagado';
  if (cod && total <= 0) issues.push('El pedido no tiene valor a cobrar.');
  if (cod && cfg.carrier === 'INTERRAPIDISIMO' && total > 0 && total < 45_000) issues.push('Interrapidísimo no acepta contraentregas de menos de $45.000.');
  if (cod && cfg.carrier === 'ENVIA' && total > 999_999) issues.push('Envía no acepta contraentregas de más de $999.999.');
  const content = clean(o.items.map((i) => `${i.qty} ${i.name}`).join(', ')).slice(0, lim.content) || 'Mercancía';
  const notes = clean(o.notes).slice(0, lim.notes);
  const body: Record<string, unknown> = {
    referencia: o.code,
    tiendaId: cfg.storeId,
    transportadora: cfg.carrier,
    destinatario: { nombres: first, apellidos: last, tipoDocumento: 'CC', numeroDocumento: document, telefono: phone, direccion: address, ciudad: city ?? '' },
    peso: cfg.weight, largo: cfg.length, ancho: cfg.width, alto: cfg.height,
    valorDeclarado: Math.max(45_000, total),
    aplicaRecaudo: cod,
    ...(cod ? { totalRecaudo: total } : {}),
    tipoEntrega: office ? 2 : 1,
    diceContener: content,
    ...(notes ? { observaciones: notes } : {}),
    ...(cfg.productId ? { productos: [{ idProducto: cfg.productId, cantidad: 1, precioUnitario: Math.max(0, total) }] } : {}),
    tipoEtiqueta: 'Sticker',
  };
  return { body, issues };
}

const PDF_HOSTS = ['logigho.com', 'd1ylnfq2ssk5jp.cloudfront.net', ...(process.env.LOGIGHO_PDF_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)];
/** El PDF de la etiqueta solo se abre si está en el sitio de LogiGho (LOGIGHO_PDF_HOSTS añade otros dominios). */
export function isLogighoPdf(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && !u.username && !u.password && PDF_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/** ¿El operador crea las guías por LogiGho? Lo usan las rutas del PDF para saber a quién pedírselo. */
export async function isLogighoOperator(operatorId: string | null): Promise<boolean> {
  if (!operatorId) return false;
  return (await db.query(`SELECT 1 FROM hermes_operators WHERE id = $1 AND driver = 'logigho'`, [operatorId])).rows.length > 0;
}

/** Dirección vigente del PDF de la etiqueta del pedido, o null si aún no está lista. */
export async function guidePdf(operatorId: string, orderId: string): Promise<string | null> {
  const op = await operatorById(operatorId);
  const o = (await db.query<{ tracking_number: string }>(`SELECT tracking_number FROM hermes_orders WHERE id = $1`, [orderId])).rows[0];
  if (!op || !o?.tracking_number) return null;
  return api.labelUrl(credentialsOf(op), o.tracking_number);
}

/** Lleva al pedido lo que respondió LogiGho. Devuelve el estado en que quedó la guía. */
async function apply(op: OperatorRow, orderId: string, s: Shipment, actor: string): Promise<string> {
  const o = (await db.query<OrderRow>(`SELECT * FROM hermes_orders WHERE id = $1`, [orderId])).rows[0];
  if (!o) return '';
  const mark = (state: string, error = '') => db.query(`UPDATE hermes_orders SET guide_state = $2, guide_error = $3, guide_checked_at = now(), updated_at = now() WHERE id = $1`, [o.id, state, error.slice(0, 400)]);
  if (s.state === 'CREADA' && s.guide) {
    // Solo el primero que la ve despacha: la consulta automática y el botón pueden coincidir.
    const first = await db.query(`UPDATE hermes_orders SET guide_state = 'creada', guide_error = '', guide_checked_at = now(), guide_pdf_url = $2, guide_pdf_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END WHERE id = $1 AND guide_state <> 'creada' RETURNING id`, [o.id, s.labelReady && isLogighoPdf(s.labelUrl) ? s.labelUrl : null]);
    if (!first.rows.length) return 'creada';
    const now = await bot.getOrder(o.company_id, o.id);
    if (now && ['confirmado', 'por_confirmar'].includes(now.status)) {
      await bot.dispatch(now, { carrier: CARRIER_NAMES[s.carrier] || CARRIER_NAMES[o.wanted_carrier] || carrierName(op), trackingNumber: s.guide, trackingUrl: '' }, actor);
    } else if (now && !now.tracking_number) {
      // El pedido cambió mientras se creaba la guía (por ejemplo, lo cancelaron): la guía existe y alguien debe decidir.
      await bot.setAttention(now, `${op.name} creó la guía ${s.guide} pero el pedido ya estaba en «${now.status}»: anúlala o despáchalo a mano`);
    }
    return 'creada';
  }
  if (s.state === 'FALLIDA' || s.state === 'ANULADA') {
    await db.query(`UPDATE hermes_orders SET guide_attempt = guide_attempt + 1, operator_ref = '' WHERE id = $1`, [o.id]);
    await mark(s.state === 'FALLIDA' ? 'fallida' : 'anulada', s.reason || (s.state === 'FALLIDA' ? 'La transportadora no creó la guía.' : ''));
    if (s.state === 'FALLIDA' && o.guide_state !== 'fallida') {
      await bot.logEvent(o, 'guia_fallida', `${op.name} no pudo crear la guía${s.reason ? `: ${s.reason}` : ''}`, actor);
      await bot.setAttention(o, `${op.name} no pudo crear la guía${s.reason ? `: ${s.reason}` : ''}. Corrige el pedido y vuelve a generarla`);
    }
    return s.state === 'FALLIDA' ? 'fallida' : 'anulada';
  }
  if (s.state === 'INCIERTA') {
    if (o.guide_state !== 'incierta') {
      await bot.logEvent(o, 'guia_incierta', `${op.name} no sabe si la transportadora creó la guía`, actor);
      await bot.setAttention(o, `${op.name}: la transportadora no respondió y no se sabe si creó la guía. LogiGho lo revisa; no la generes de nuevo`);
    }
    await mark('incierta');
    return 'incierta';
  }
  await mark('creando');
  return 'creando';
}

export interface GuideResult { state: string; guide: string; message: string }

/**
 * Crea en LogiGho la guía de un pedido confirmado. Si la guía queda lista, el pedido se despacha y el cliente la recibe.
 * `document`: cédula del cliente, si quien pide la guía la escribió en ese momento.
 */
export async function createGuide(companyId: string, orderId: string, actor: string, opts: { operatorId?: string; document?: string; storeId?: number; carrier?: api.Carrier } = {}): Promise<GuideResult> {
  let o = (await db.query<OrderRow>(`SELECT * FROM hermes_orders WHERE id = $1 AND company_id = $2`, [orderId, companyId])).rows[0];
  if (!o) throw new GuideError('no_existe', 'Pedido no encontrado.');
  if (o.status !== 'confirmado') throw new GuideError('estado', o.tracking_number ? `El pedido ya tiene la guía ${o.tracking_number}.` : 'Solo se genera la guía de un pedido confirmado.');
  if (o.tracking_number) throw new GuideError('ya_tiene', `El pedido ya tiene la guía ${o.tracking_number}.`);
  if (o.guide_state === 'creando') throw new GuideError('en_curso', 'La guía de este pedido ya se está creando. Espera un momento.');
  if (o.guide_state === 'incierta') throw new GuideError('incierta', 'LogiGho está revisando si la transportadora creó la guía anterior. No se puede pedir otra hasta que lo aclare.');

  let op: OperatorRow | null = null;
  if (opts.operatorId) {
    op = await operatorById(opts.operatorId);
    if (!op || op.company_id !== companyId || op.driver !== 'logigho') throw new GuideError('sin_operador', 'Ese operador no genera guías por LogiGho.');
  } else if (o.operator_id) {
    op = await operatorById(o.operator_id);
    if (!op || op.driver !== 'logigho') throw new GuideError('sin_operador', `Este pedido sale por ${op?.name ?? 'otro operador'}, que no genera guías por LogiGho. Cámbiale el operador primero.`);
  } else {
    op = await onlyOperator(companyId);
    if (!op) throw new GuideError('sin_operador', 'Elige el operador de LogiGho por el que sale este pedido.');
  }
  if (!op.active) throw new GuideError('sin_operador', `${op.name} está desactivado.`);
  const creds = credentialsOf(op);
  let cfg = op.api_config!;
  let storeName = cfg.storeName;
  if (opts.storeId) {
    // Quien genera la guía eligió la tienda a mano: esa manda.
    if (opts.storeId !== cfg.storeId) {
      const other = (cfg.stores ?? []).find((s) => s.id === opts.storeId);
      if (!other) throw new GuideError('datos', 'Esa tienda no está entre las de la cuenta de LogiGho de este operador.');
      cfg = { ...cfg, storeId: other.id };
      storeName = other.name;
    }
  } else if (o.store_name) {
    // El pedido trae su línea: sale por la tienda que se llama igual. Si no hay ninguna, no se adivina.
    const own = storeByName(cfg, o.store_name);
    if (!own) {
      const names = storesOf(cfg).map((s) => s.name).filter(Boolean);
      throw new GuideError('datos', `La línea del pedido («${o.store_name}») no coincide con ninguna tienda de LogiGho${names.length ? ` (${names.join(', ')})` : ''}. Elige la tienda a mano al generar la guía.`);
    }
    cfg = { ...cfg, storeId: own.id };
    storeName = own.name;
  }
  if (opts.carrier) {
    cfg = { ...cfg, carrier: opts.carrier };
    // La que se escogió al generar queda anotada en el pedido: así se puede filtrar por ella aunque la guía todavía no haya salido.
    if (!o.wanted_carrier) await db.query(`UPDATE hermes_orders SET wanted_carrier = $2 WHERE id = $1 AND wanted_carrier = ''`, [o.id, opts.carrier]);
  } else if (o.wanted_carrier) {
    // El pedido dice por cuál transportadora sale (Inter, Envía…): esa manda sobre la del operador.
    const code = carrierCode(o.wanted_carrier);
    if (!code) throw new GuideError('datos', `La transportadora del pedido («${o.wanted_carrier}») no es una de LogiGho (Interrapidísimo, Envía, TCC o Servientrega). Elígela a mano al generar la guía.`);
    cfg = { ...cfg, carrier: code };
  }

  const typed = digits(opts.document ?? '');
  if (typed && !validDocument(typed)) throw new GuideError('datos', 'La cédula no es válida: solo números, entre 5 y 15 dígitos.');
  if (typed && typed !== o.customer_document) {
    await db.query(`UPDATE hermes_orders SET customer_document = $2 WHERE id = $1`, [o.id, typed]);
    o = { ...o, customer_document: typed };
  }
  // Sin cédula ni documento por defecto, la identificación es el celular del cliente (10 dígitos).
  const { body, issues } = buildShipment(o, cfg, o.customer_document || cfg.document || digits(o.phone).slice(-10));
  if (issues.length) throw new GuideError('datos', issues.join(' '));

  // La clave del intento: el mismo pedido con los mismos datos nunca crea dos guías, aunque se pida dos veces.
  const key = `olympo-${o.id}-${o.guide_attempt}-${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 12)}`;
  // Queda «creando» antes de llamar: si dos personas le dan al botón a la vez, solo una llega a LogiGho.
  const lock = await db.query(`UPDATE hermes_orders SET guide_state = 'creando', guide_error = '', guide_checked_at = now(), operator_id = $2 WHERE id = $1 AND guide_state NOT IN ('creando', 'incierta', 'creada') AND status = 'confirmado' RETURNING id`, [o.id, op.id]);
  if (!lock.rows.length) throw new GuideError('en_curso', 'La guía de este pedido ya se está creando. Espera un momento.');
  const release = (state: string, error: string) => db.query(`UPDATE hermes_orders SET guide_state = $2, guide_error = $3, guide_checked_at = now() WHERE id = $1`, [o.id, state, error.slice(0, 400)]);

  let s: Shipment;
  try {
    s = await api.createShipment(creds, key, body);
  } catch (err) {
    if (!(err instanceof LogighoError)) {
      await release('', '');
      throw err;
    }
    const trace = err.traceId ? ` (código para soporte de LogiGho: ${err.traceId})` : '';
    if (err.code === 'SOLICITUD_EN_CURSO' && err.requestId) {
      await db.query(`UPDATE hermes_orders SET operator_ref = $2 WHERE id = $1`, [o.id, err.requestId]);
      return { state: 'creando', guide: '', message: 'LogiGho ya estaba creando esta guía. En un momento queda lista.' };
    }
    // Sin respuesta o fallo de LogiGho: no se sabe si llegó. Al repetir con los mismos datos se usa la misma clave, así que no se duplica.
    const unknown = err.status === 0 || err.status >= 500 || err.status === 429;
    await release(unknown ? '' : 'fallida', err.message + trace);
    // Un rechazo cierra ese intento en LogiGho: el siguiente (ya corregido) debe ir como un pedido nuevo.
    if (!unknown) await db.query(`UPDATE hermes_orders SET guide_attempt = guide_attempt + 1 WHERE id = $1`, [o.id]);
    if (!unknown) await bot.logEvent(o, 'guia_fallida', `${op.name} no creó la guía: ${err.message}${trace}`, actor);
    throw new GuideError(unknown ? 'operador_no_responde' : 'rechazada', err.message + trace);
  }
  if (!s.requestId) {
    await release('', '');
    throw new GuideError('operador_no_responde', 'LogiGho respondió sin el número del pedido. Intenta de nuevo: no se duplica.');
  }
  await db.query(`UPDATE hermes_orders SET operator_ref = $2 WHERE id = $1`, [o.id, s.requestId]);
  await bot.logEvent(o, 'operador_asignado', `Guía pedida a ${op.name} (${CARRIER_NAMES[cfg.carrier]} · tienda ${storeName || `n.º ${cfg.storeId}`})`, actor);
  // `apply` solo despacha si el estado aún no es «creada»: se suelta el «creando» que se puso arriba.
  const state = await apply(op, o.id, s, actor);
  if (state === 'creada') return { state, guide: s.guide, message: `Guía ${s.guide} creada. El cliente ya la recibe.` };
  if (state === 'fallida') throw new GuideError('rechazada', `La transportadora no creó la guía${s.reason ? `: ${s.reason}` : '.'}`);
  if (state === 'incierta') return { state, guide: '', message: 'La transportadora no respondió a tiempo: LogiGho revisa si la guía quedó creada. No la pidas de nuevo.' };
  return { state: 'creando', guide: '', message: 'LogiGho está creando la guía. En un momento queda lista y el cliente la recibe.' };
}

/** El operador de LogiGho de la empresa, cuando solo hay uno activo y conectado. */
async function onlyOperator(companyId: string): Promise<OperatorRow | null> {
  const { rows } = await db.query<OperatorRow>(`SELECT id, company_id, name, carrier, driver, active, api_email, api_password, api_key, api_config FROM hermes_operators WHERE company_id = $1 AND driver = 'logigho' AND active AND api_key IS NOT NULL`, [companyId]);
  return rows.length === 1 ? rows[0] : null;
}

/** Anula en LogiGho la guía del pedido y lo devuelve a «confirmado», sin guía, para generar otra o despacharlo por otro lado. */
export async function cancelGuide(companyId: string, orderId: string, actor: string, comment: string): Promise<{ message: string }> {
  const o = (await db.query<OrderRow>(`SELECT * FROM hermes_orders WHERE id = $1 AND company_id = $2`, [orderId, companyId])).rows[0];
  if (!o) throw new GuideError('no_existe', 'Pedido no encontrado.');
  const op = o.operator_id ? await operatorById(o.operator_id) : null;
  if (!op || op.driver !== 'logigho' || !o.operator_ref || o.guide_state !== 'creada') throw new GuideError('sin_guia', 'Este pedido no tiene una guía creada por LogiGho.');
  if (o.status !== 'despachado') throw new GuideError('estado', 'Solo se anula la guía de un pedido que aún no ha salido a reparto.');
  let res: { atCarrier: boolean };
  // Si ya la anularon por fuera (el soporte de LogiGho o la transportadora), no se pide otra vez: solo se libera el pedido.
  const annulled = async () => (await api.getShipment(credentialsOf(op), o.operator_ref).catch(() => null))?.state === 'ANULADA';
  let outside = false;
  if (await annulled()) { res = { atCarrier: true }; outside = true; }
  else {
    try {
      res = await api.cancelShipment(credentialsOf(op), o.operator_ref, comment);
    } catch (err) {
      // LogiGho dice que no se puede, pero puede que la anularan por fuera mientras tanto: se mira una vez más.
      if (err instanceof LogighoError && (await annulled())) { res = { atCarrier: true }; outside = true; }
      else if (err instanceof LogighoError) throw new GuideError('no_anulable', err.message);
      else throw err;
    }
  }
  if (outside) comment = comment ? `${comment} (ya estaba anulada en LogiGho)` : 'ya estaba anulada en LogiGho';
  const guide = o.tracking_number;
  await db.query(
    `UPDATE hermes_orders SET status = 'confirmado', carrier = '', tracking_number = '', tracking_url = '', dispatched_at = NULL, guide_pdf_url = NULL, guide_pdf_at = NULL,
            operator_ref = '', guide_state = 'anulada', guide_error = '', guide_attempt = guide_attempt + 1, guide_platform = '', updated_at = now() WHERE id = $1`,
    [o.id],
  );
  await bot.logEvent(o, 'guia_anulada', `Guía ${guide} anulada en ${op.name}${comment ? `: ${comment}` : ''}${res.atCarrier ? '' : ' (solo en LogiGho: falta anularla en la transportadora)'}`, actor);
  const fresh = await bot.getOrder(companyId, o.id);
  if (fresh) await bot.setAttention(fresh, `Se anuló la guía ${guide}: el cliente ya la había recibido. Genera la nueva o avísale${res.atCarrier ? '' : '. Ojo: quedó anulada solo en LogiGho, anúlala también en la transportadora'}`);
  return { message: res.atCarrier ? `Guía ${guide} anulada. El pedido volvió a «confirmado».` : `Guía ${guide} anulada en LogiGho, pero la transportadora no la anuló: hazlo por su canal. El pedido volvió a «confirmado».` };
}

const plainText = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');

/**
 * Consulta periódica: (1) guías que se están creando o quedaron inciertas, hasta saber en qué terminaron;
 * (2) pedidos despachados por LogiGho, para marcar la entrega o la devolución cuando su plataforma la muestre.
 * LogiGho no informa reparto, oficina ni novedades: eso no se puede traer de aquí.
 */
/** Horario en que se les escribe a los clientes: de 7 de la mañana a 9 de la noche, hora de Colombia. */
export function clientHours(now = new Date()): boolean {
  const h = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', hour: 'numeric', hourCycle: 'h23' }).format(now));
  const [from, to] = (process.env.HERMES_CLIENT_HOURS || '7-21').split('-').map(Number);
  return h >= from && h < to;
}

/** Qué novedad es un estado de LogiGho, o '' si no es una novedad. */
export function incidentOf(state: string): string {
  const s = plainText(state);
  if (/telemercadeo/.test(s)) return 'telefono';
  if (/intento de entrega/.test(s)) return 'ausente';
  if (/novedad/.test(s)) return 'otro';
  return '';
}

/** Días que una guía puede quedarse en el mismo estado antes de avisarle al equipo. */
const STUCK_DAYS = Math.max(0.0001, Number(process.env.HERMES_GUIA_QUIETA_DIAS) || 3);

/**
 * Condición de la bandeja «Guías quietas» (sobre hermes_orders o): lleva días en el mismo estado y no está en oficina, con
 * novedad ni cerrada, que tienen sus propias bandejas. Se calcula al mirar: cuando la guía se mueve, el pedido sale solo.
 */
export const QUIET_SQL = `(o.status IN ('despachado', 'en_reparto') AND o.guide_platform <> '' AND o.office_at IS NULL
  AND o.guide_platform !~* 'oficina|devoluci|entregad|pagad|novedad|intento de entrega|telemercadeo'
  AND o.guide_platform_at < now() - interval '1 day' * ${STUCK_DAYS})`;

/**
 * La guía lleva días en el mismo estado (en tránsito, en centro de acopio, sin recoger…): queda en el historial del pedido,
 * una sola vez por estado. El equipo la ve en la bandeja «Guías quietas» para reclamarle a la transportadora.
 */
async function stuckGuide(o: bot.Order, state: string): Promise<void> {
  if (!state) return;
  const r = await db.query<{ since: Date | null }>(`SELECT guide_platform_at AS since FROM hermes_orders WHERE id = $1`, [o.id]);
  const since = r.rows[0]?.since;
  if (!since) return;
  const days = (Date.now() - new Date(since).getTime()) / 86_400_000;
  if (days < STUCK_DAYS) return;
  const label = state.slice(0, 60);
  const seen = await db.query(`SELECT 1 FROM hermes_events WHERE order_id = $1 AND type = 'guia_quieta' AND detail LIKE $2`, [o.id, `%«${label}»%`]);
  if (seen.rows.length) return;
  const n = Math.floor(days);
  await bot.logEvent(o, 'guia_quieta', `La guía lleva ${n} días en «${label}» sin moverse`);
}

/**
 * Guía de regreso de los pedidos devueltos: LogiGho solo la entrega preguntando por la guía de ida, y aparece días después.
 * Se pregunta cada 6 horas mientras el paquete no llegue, hasta 60 días. No le escribe nada al cliente.
 */
async function fetchReturnGuides(): Promise<void> {
  const { rows } = await db.query<{ id: string; operator_id: string; tracking_number: string; since: Date }>(
    `SELECT o.id, op.id AS operator_id, o.tracking_number, coalesce(o.dispatched_at, o.created_at) AS since FROM hermes_orders o
      JOIN LATERAL (SELECT x.id FROM hermes_operators x WHERE x.company_id = o.company_id AND x.driver = 'logigho' AND x.api_key IS NOT NULL ORDER BY (x.id = o.operator_id) DESC, x.created_at LIMIT 1) op ON true
      WHERE o.status = 'devuelto' AND o.return_guide = '' AND o.return_received_at IS NULL AND o.tracking_number <> ''
        AND (o.guide_state = 'creada' OR o.carrier ILIKE 'inter%' OR o.carrier ILIKE 'env%')
        AND coalesce(o.returned_at, o.updated_at) > now() - interval '60 days'
        AND coalesce(o.return_guide_checked_at, 'epoch') < now() - make_interval(secs => $1::float8)
      ORDER BY o.return_guide_checked_at NULLS FIRST LIMIT 10`,
    [Math.max(0.001, Number(process.env.LOGIGHO_TRACK_HOURS) || 6) * 3600],
  );
  for (const row of rows) {
    const op = await operatorById(row.operator_id);
    if (!op) continue;
    await db.query(`UPDATE hermes_orders SET return_guide_checked_at = now() WHERE id = $1`, [row.id]);
    try {
      const p = await api.platformRow(credentialsOf(op), row.tracking_number, row.since);
      if (p?.returnGuide) await setReturnGuide(row.id, p.returnGuide);
    } catch (err) {
      if (!(err instanceof LogighoError) && !(err instanceof GuideError)) throw err;
    }
  }
}

export async function logighoTick(): Promise<void> {
  const pending = await db.query<{ id: string; operator_id: string; operator_ref: string }>(
    `SELECT o.id, o.operator_id, o.operator_ref FROM hermes_orders o JOIN hermes_operators op ON op.id = o.operator_id AND op.driver = 'logigho'
      WHERE o.guide_state IN ('creando', 'incierta') AND o.operator_ref <> ''
        AND (o.guide_checked_at IS NULL OR o.guide_checked_at < now() - CASE WHEN o.guide_state = 'creando' THEN interval '15 seconds' ELSE interval '10 minutes' END)
      ORDER BY o.guide_checked_at NULLS FIRST LIMIT 20`,
  );
  for (const row of pending.rows) {
    const op = await operatorById(row.operator_id);
    if (!op) continue;
    await db.query(`UPDATE hermes_orders SET guide_checked_at = now() WHERE id = $1`, [row.id]);
    try {
      await apply(op, row.id, await api.getShipment(credentialsOf(op), row.operator_ref), op.name);
    } catch (err) {
      if (!(err instanceof LogighoError) && !(err instanceof GuideError)) throw err;
    }
  }
  // Un «creando» sin número de pedido es una llamada que se quedó a medias (el servidor se reinició): se suelta para poder repetirla.
  await db.query(`UPDATE hermes_orders SET guide_state = '' WHERE guide_state = 'creando' AND operator_ref = '' AND guide_checked_at < now() - interval '3 minutes'`);

  await fetchReturnGuides();

  // A los clientes solo se les escribe de día (hora de Colombia): de noche no se revisa, y lo que cambió se avisa en la mañana.
  if (!clientHours()) return;
  const hours = Math.max(0.001, Number(process.env.LOGIGHO_TRACK_HOURS) || 6);
  // Se siguen las guías que creó Hermes y también las de Interrapidísimo o Envía que se subieron a mano (PDF o Excel):
  // todas salen por LogiGho, y se consultan con la conexión de LogiGho de la empresa.
  const moving = await db.query<{ id: string; company_id: string; operator_id: string; tracking_number: string; dispatched_at: Date | null; guide_platform: string }>(
    `SELECT o.id, o.company_id, op.id AS operator_id, o.tracking_number, o.dispatched_at, o.guide_platform FROM hermes_orders o
      JOIN LATERAL (SELECT x.id FROM hermes_operators x WHERE x.company_id = o.company_id AND x.driver = 'logigho' AND x.api_key IS NOT NULL ORDER BY (x.id = o.operator_id) DESC, x.created_at LIMIT 1) op ON true
      WHERE o.tracking_number <> '' AND o.status IN ('despachado', 'en_reparto', 'novedad')
        AND (o.guide_state = 'creada' OR o.carrier ILIKE 'inter%' OR o.carrier ILIKE 'env%')
        AND coalesce(o.guide_checked_at, 'epoch') < now() - make_interval(secs => CASE WHEN o.office_at IS NULL AND (o.address ILIKE 'oficina%' OR o.address ILIKE 'reclama%') THEN $2::float8 ELSE $1::float8 END)
      ORDER BY o.guide_checked_at NULLS FIRST LIMIT 20`,
    // Los que van a recoger en oficina se miran cada hora: el aviso de «ya llegó» tiene que salir pronto.
    [hours * 3600, Math.min(hours, Math.max(0.001, Number(process.env.LOGIGHO_OFFICE_TRACK_HOURS) || 1)) * 3600],
  );
  for (const row of moving.rows) {
    const op = await operatorById(row.operator_id);
    if (!op) continue;
    await db.query(`UPDATE hermes_orders SET guide_checked_at = now() WHERE id = $1`, [row.id]);
    let p: api.PlatformRow | null;
    try {
      p = await api.platformRow(credentialsOf(op), row.tracking_number, row.dispatched_at ?? new Date());
    } catch (err) {
      if (!(err instanceof LogighoError) && !(err instanceof GuideError)) throw err;
      continue;
    }
    if (!p) continue;
    if (p.state !== row.guide_platform) await db.query(`UPDATE hermes_orders SET guide_platform = $2, guide_platform_at = now() WHERE id = $1`, [row.id, p.state.slice(0, 80)]);
    const o = await bot.getOrder(row.company_id, row.id);
    if (!o || !['despachado', 'en_reparto', 'novedad'].includes(o.status)) continue;
    const state = plainText(p.state);
    if (p.returnedAt || /devoluci/.test(state)) await bot.returned(o, op.name);
    else if (p.deliveredAt || /entregad|pagad/.test(state)) await bot.delivered(o, op.name);
    // La transportadora dejó el paquete en su oficina («Reclame en oficina»): se le avisa al cliente una sola vez; los
    // recordatorios siguen solos si no pasa por él.
    else if (/reclam\w* en oficina|en oficina/.test(state) && !(await db.query(`SELECT 1 FROM hermes_events WHERE order_id = $1 AND type = 'en_oficina'`, [o.id])).rows.length) await bot.readyForPickup(o, op.name);
    // Salió a reparto: se le avisa una vez para que tenga listo el pago.
    else if (/reparto/.test(state) && o.status === 'despachado' && !(o as { office_at?: unknown }).office_at) await bot.outForDelivery(o, op.name);
    // La transportadora no pudo entregar: queda como novedad para el equipo y se le avisa al cliente.
    else if (o.status !== 'novedad' && !(o as { office_at?: unknown }).office_at) {
      const type = incidentOf(state);
      if (type) await bot.reportIncident(o, type, p.state.slice(0, 120), op.name);
      else await stuckGuide(o, p.state);
    }
  }
}
