// Hermes · rutas: pedidos, acciones, conversación, novedades, panel y ajustes.
// Quién ve qué: administrador y supervisor gestionan todos los pedidos de la empresa;
// una vendedora puede crear pedidos y ver únicamente los que se le atribuyen.
import { localParts, localToUtc } from '../core/time.ts';
import { buildXlsx } from '../core/xlsx.ts';
import type { Cell } from '../core/xlsx.ts';
import { ANSWER_LABEL, answerOf, guideNow, guideSince, handledState, NOVELTY_JOINS, NOVELTY_SQL, oneLine, ORDER_LABEL, requestOf } from './novelty.ts';
import { hokoStateLabel } from './hoko.ts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { auditBy, badRequest, forbidden, guard, HttpError, notFound, parse } from '../core/http.ts';
import type { Ctx } from '../core/http.ts';
import * as bot from './bot.ts';
import { recoverMedia } from './inbound.ts';
import { rememberUnknown } from './returns.ts';
import { CARRIER_NAMES, QUIET_SQL, carrierCode, storeByName, storesOf, validDocument, type LogighoConfig } from './logigho.ts';
import { checkAddress, checkContact, composeAddress, summarizeHistory } from './address.ts';

/** Historial de pedidos de un teléfono en la empresa: sirve para estimar el riesgo de devolución. */
async function customerHistory(companyId: string, phone: string) {
  const { rows } = await db.query(
    `SELECT (count(*) FILTER (WHERE o.status = 'entregado'))::int AS delivered,
            (count(*) FILTER (WHERE o.status = 'devuelto'))::int AS returned,
            (count(*) FILTER (WHERE o.status = 'cancelado'))::int AS cancelled,
            (count(*) FILTER (WHERE o.status NOT IN ('entregado', 'devuelto', 'cancelado')))::int AS open,
            (count(*) FILTER (WHERE o.status <> 'devuelto' AND EXISTS (SELECT 1 FROM hermes_incidents i WHERE i.order_id = o.id AND i.type = 'rehusado')))::int AS refused
       FROM hermes_orders o WHERE o.company_id = $1 AND o.phone = $2`,
    [companyId, phone],
  );
  return summarizeHistory(rows[0]);
}

const idParam = z.object({ id: z.uuid() });
const STATUSES = ['por_confirmar', 'confirmado', 'despachado', 'en_reparto', 'novedad', 'entregado', 'devuelto', 'cancelado'] as const;
const INCIDENT_TYPES = ['direccion', 'ausente', 'rehusado', 'telefono', 'zona', 'otro'] as const;

const orderBody = z.object({
  customerName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(7).max(25),
  address: z.string().trim().min(5).max(300),
  neighborhood: z.string().trim().max(80).default(''),
  city: z.string().trim().min(2).max(80),
  department: z.string().trim().max(80).default(''),
  notes: z.string().trim().max(300).default(''),
  items: z.array(z.object({ free: z.boolean().optional(), name: z.string().trim().min(1).max(400), qty: z.number().int().min(1).max(999), price: z.number().int().min(0).max(100_000_000) })).min(1).max(30),
  payment: z.enum(['contraentrega', 'pagado']).default('contraentrega'),
  sellerUserId: z.uuid().nullable().optional(),
  externalRef: z.string().trim().max(120).default(''),
});

/** Bandejas de gestión: lo que se le va a pedir a la transportadora por un pedido ya revisado. */
const REVIEW_LABEL: Record<string, string> = { modificacion: 'Modificación', nuevo_intento: 'Nuevo intento de entrega' };

/**
 * La transportadora real de un pedido, para filtrar: la de la guía si ya salió y, si no, la que se pidió al importar.
 * «Interrapidísimo», «INTER RAPIDISIMO» o «inter» quedan todas como INTERRAPIDISIMO; lo que no se reconoce va tal cual, en mayúsculas.
 */
const CARRIER_RAW = `upper(replace(translate(coalesce(nullif(o.carrier, ''), o.wanted_carrier), 'áéíóúÁÉÍÓÚ', 'aeiouAEIOU'), ' ', ''))`;
export const CARRIER_SQL = `(CASE WHEN ${CARRIER_RAW} LIKE 'INTER%' THEN 'INTERRAPIDISIMO' WHEN ${CARRIER_RAW} LIKE 'ENVIA%' THEN 'ENVIA' WHEN ${CARRIER_RAW} = 'TCC' THEN 'TCC' WHEN ${CARRIER_RAW} LIKE 'SERVIENTREGA%' THEN 'SERVIENTREGA' ELSE upper(btrim(coalesce(nullif(o.carrier, ''), o.wanted_carrier))) END)`;
/** Grupo de la bandeja de chats: lo que despacha Hoko va aparte (aunque la guía sea de Interrapidísimo); lo demás, por transportadora. */
export const CHAT_CARRIER_SQL = `(CASE WHEN EXISTS (SELECT 1 FROM hermes_operators op WHERE op.id = o.operator_id AND lower(op.name) LIKE '%hoko%') THEN 'HOKO' ELSE coalesce(nullif(${CARRIER_SQL}, ''), 'SIN') END)`;

const ORDER_COLUMNS = `o.id, o.code, o.customer_name AS "customerName", o.phone, o.address, o.city, o.department, o.notes, o.items, o.total, o.payment,
  o.status, o.awaiting, o.attention, o.attention_reason AS "attentionReason", o.seller_user_id AS "sellerUserId", u.name AS "sellerName",
  o.source, o.external_ref AS "externalRef", o.operator_id AS "operatorId", o.operator_ref AS "operatorRef",
  (SELECT op.name FROM hermes_operators op WHERE op.id = o.operator_id) AS "operatorName", o.carrier, o.tracking_number AS "trackingNumber", o.tracking_url AS "trackingUrl",
  o.customer_document AS "customerDocument", o.store_name AS "storeName", o.wanted_carrier AS "wantedCarrier", o.guide_state AS "guideState", o.guide_error AS "guideError", (SELECT op.driver FROM hermes_operators op WHERE op.id = o.operator_id) AS "operatorDriver",
  o.address_check AS "addressCheck", o.customer_risk AS "customerRisk",
  o.bot_paused AS "botPaused", o.taken_by AS "takenBy", o.attention_at AS "attentionAt",
  o.review_tag AS "reviewTag", o.review_note AS "reviewNote", o.review_by AS "reviewBy", o.review_at AS "reviewAt",
  o.reminders_sent AS "remindersSent", o.created_at AS "createdAt", o.confirmed_at AS "confirmedAt", o.dispatched_at AS "dispatchedAt",
  o.out_for_delivery_at AS "outForDeliveryAt", o.delivered_at AS "deliveredAt", o.returned_at AS "returnedAt", o.cancelled_at AS "cancelledAt", o.cancel_reason AS "cancelReason",
  o.correction_note AS "correctionNote", o.correction_requested_at AS "correctionRequestedAt", o.correction_by AS "correctionBy", o.corrected_at AS "correctedAt"`;

/**
 * Lo que ve una vendedora de sus pedidos: los datos que ella misma subió y si le pidieron corregir algo.
 * Sin estado logístico, guía, entregas, devoluciones, conversación ni historial del cliente.
 */
const SELLER_COLUMNS = `o.id, o.code, o.customer_name AS "customerName", o.phone, o.address, o.city, o.notes, o.items, o.total, o.payment,
  o.created_at AS "createdAt", (o.correction_requested_at IS NOT NULL) AS "needsCorrection", o.correction_note AS "correctionNote",
  o.correction_requested_at AS "correctionRequestedAt", o.corrected_at AS "correctedAt"`;

/** Filtro de alcance: una vendedora solo ve sus pedidos. */
function sellerScope(ctx: Ctx, params: unknown[]): string {
  if (ctx.role !== 'seller') return '';
  params.push(ctx.userId);
  return ` AND o.seller_user_id = $${params.length}`;
}

async function loadOrder(ctx: Ctx, id: string): Promise<bot.Order> {
  const o = await bot.getOrder(ctx.companyId, id);
  if (!o) throw notFound('Pedido no encontrado.');
  if (ctx.role === 'seller' && (o as unknown as { seller_user_id: string | null }).seller_user_id !== ctx.userId) throw forbidden();
  return o;
}


export type OrderInput = z.input<typeof orderBody>;
type OrderData = z.infer<typeof orderBody>;
/** Quién crea el pedido: una persona con sesión o un sistema (Athena), que no tiene usuario. */
export interface OrderActor { companyId: string; role: string; userId: string | null; name: string }
/** Valida los datos de un pedido que llega de otro módulo. */
export const parseOrder = (raw: unknown) => orderBody.safeParse(raw);

async function blockedInfo(companyId: string, phone: string): Promise<{ reason: string } | null> {
  const { rows } = await db.query(`SELECT reason FROM hermes_blocked WHERE company_id = $1 AND phone = $2`, [companyId, phone]);
  return rows[0] ?? null;
}

/**
 * Revisa un pedido antes de crearlo: teléfono, dirección, cliente bloqueado, historial y duplicados.
 * `errors` impiden crearlo; `warnings` solo informan. Lo usan el formulario y la importación en lote.
 */
export async function inspectOrder(ctx: OrderActor, b: OrderData, opts: { lenientAddress?: boolean } = {}) {
  const phone = bot.normalizePhone(b.phone);
  const errors: string[] = [];
  const warnings: string[] = [];
  let errorCode = 'solicitud_invalida';
  const fail = (code: string, message: string) => {
    if (!errors.length) errorCode = code;
    errors.push(message);
  };
  const phoneOk = !bot.phoneProblem(phone);
  if (!phoneOk) fail('telefono_invalido', bot.phoneProblem(phone));

  const fullAddress = composeAddress(b.address, b.neighborhood);
  const addressCheck = checkAddress(fullAddress, b.city);
  // Una dirección incompleta es la primera causa de devolución: sin los datos obligatorios el pedido no se crea.
  const addressErrors = addressCheck.issues.filter((i) => i.severity === 'error');
  // Al importar en lote la dirección ya viene revisada por el equipo: lo que falte solo se avisa.
  if (addressErrors.length && opts.lenientAddress) warnings.push(`Revisa la dirección. ${addressErrors.map((i) => i.message).join(' ')}`);
  else if (addressErrors.length) fail('direccion_incompleta', `La dirección está incompleta. ${addressErrors.map((i) => i.message).join(' ')}`);
  for (const i of addressCheck.issues.filter((x) => x.severity === 'aviso')) warnings.push(i.message);

  const blocked = phoneOk ? await blockedInfo(ctx.companyId, phone) : null;
  if (blocked) fail('cliente_bloqueado', `Este cliente está bloqueado: ${blocked.reason}`);

  const history = phoneOk ? await customerHistory(ctx.companyId, phone) : summarizeHistory({ delivered: 0, returned: 0, cancelled: 0, refused: 0, open: 0 });
  if (history.risk === 'alto' || history.risk === 'medio') warnings.push(history.message);
  for (const i of checkContact(phone, b.customerName).filter((x) => x.severity === 'aviso')) warnings.push(i.message);

  // Mismo teléfono con un pedido abierto: suele ser un duplicado.
  const dup = phoneOk ? (await db.query(`SELECT code FROM hermes_orders WHERE company_id = $1 AND phone = $2 AND status NOT IN ('entregado', 'devuelto', 'cancelado') LIMIT 1`, [ctx.companyId, phone])).rows[0] : null;
  if (dup) warnings.push(`Posible duplicado: este teléfono ya tiene abierto el pedido ${dup.code}.`);

  return { phone, fullAddress, addressCheck, history, duplicateOf: (dup?.code as string | undefined) ?? null, errors, warnings, errorCode };
}

export async function createOrder(ctx: OrderActor, b: OrderData, pre: Awaited<ReturnType<typeof inspectOrder>>, source: string) {
  const sellerId = ctx.role === 'seller' ? ctx.userId : (b.sellerUserId ?? null);
  if (sellerId && sellerId !== ctx.userId) {
    const ok = await db.query(`SELECT 1 FROM core_users WHERE id = $1 AND company_id = $2`, [sellerId, ctx.companyId]);
    if (!ok.rows.length) throw badRequest('La persona indicada no existe.');
  }
  const total = b.items.reduce((n, i) => n + i.qty * i.price, 0);

  // Número de pedido consecutivo por empresa.
  const counter = await db.query(
    `INSERT INTO hermes_settings (company_id, next_number) VALUES ($1, 2)
     ON CONFLICT (company_id) DO UPDATE SET next_number = hermes_settings.next_number + 1 RETURNING next_number - 1 AS n`,
    [ctx.companyId],
  );
  const code = `H-${String(counter.rows[0].n).padStart(6, '0')}`;
  const { rows } = await db.query(
    `INSERT INTO hermes_orders (company_id, code, customer_name, phone, address, city, department, notes, items, total, payment, seller_user_id, external_ref, created_by, address_check, customer_risk, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15::jsonb, $16, $17) RETURNING *`,
    [
      ctx.companyId, code, b.customerName, pre.phone, pre.fullAddress, pre.addressCheck.city?.name ?? b.city, b.department || pre.addressCheck.city?.department || '', b.notes,
      JSON.stringify(b.items), total, b.payment, sellerId, b.externalRef, ctx.userId, JSON.stringify(pre.addressCheck), pre.history.risk, source,
    ],
  );
  const order: bot.Order = rows[0];
  await bot.logEvent(order, 'creado', source === 'importacion' ? `Pedido importado por ${ctx.name}` : `Pedido creado por ${ctx.name}`, ctx.name);
  if (pre.duplicateOf) await bot.setAttention(order, `Posible duplicado: este teléfono ya tiene abierto el pedido ${pre.duplicateOf}`);
  else if (pre.history.risk === 'alto') await bot.setAttention(order, `Cliente de riesgo: ${pre.history.message}`);
  if (pre.addressCheck.level !== 'completa') await bot.logEvent(order, 'direccion_por_revisar', pre.addressCheck.issues.map((i) => i.message).join(' '));
  await bot.startConfirmation(order);
  return { id: order.id, code, possibleDuplicateOf: pre.duplicateOf, addressLevel: pre.addressCheck.level, customerRisk: pre.history.risk };
}

/** Una fila de la importación en lote, tal como llega de la hoja de cálculo. */
const importRow = z.object({
  customerName: z.string().max(2000).default(''),
  phone: z.string().max(2000).default(''),
  address: z.string().max(2000).default(''),
  neighborhood: z.string().max(2000).default(''),
  city: z.string().max(2000).default(''),
  products: z.string().max(2000).default(''),
  total: z.union([z.number(), z.string()]).default(0),
  payment: z.string().max(2000).default(''),
  notes: z.string().max(2000).default(''),
  seller: z.string().max(2000).default(''),
  externalRef: z.string().max(2000).default(''),
  document: z.union([z.number(), z.string()]).default(''),
  operator: z.string().max(2000).default(''),
  /** Línea o tienda del pedido, como viene en la hoja. */
  store: z.string().max(2000).default(''),
  /** Transportadora con que debe salir (Interrapidísimo, Envía…), como viene en la hoja. */
  carrier: z.string().max(200).default(''),
  /** De qué plataforma es la hoja, si se reconoce por sus columnas: el pedido sale por el operador de esa plataforma. */
  platform: z.enum(['', 'hoko', 'logigho']).default(''),
  /** Código Hermes de un pedido que ya existe (viene en el Excel de guías que fallaron): se corrige ese pedido en vez de crear otro. */
  orderCode: z.string().max(40).default(''),
});
const importBody = z.object({ rows: z.array(importRow).min(1).max(300) });

/** Convierte una fila de la hoja en un pedido, resolviendo la vendedora por nombre o correo. */
type ImportOperator = { id: string; name: string; driver?: string; api_config?: LogighoConfig | null };
/** Pedido al que apunta una fila reimportada, si todavía se puede corregir y pedirle la guía. */
type RetryTarget = { id: string; code: string; status: string; operator_id: string | null; wanted_carrier: string; needsReview?: boolean };
/**
 * La misma hoja subida otra vez: pedido abierto, reciente y sin guía, con el mismo teléfono, valor y productos que la fila.
 * Se sigue con ese pedido en vez de crear una copia. `used` evita que dos filas del archivo apunten al mismo.
 */
async function sameOrder(companyId: string, phone: string, items: OrderData['items'], used: Set<string>): Promise<RetryTarget | null> {
  const total = items.reduce((n, i) => n + i.qty * i.price, 0);
  const { rows } = await db.query<RetryTarget & { attention: boolean }>(
    `SELECT id, code, status, operator_id, wanted_carrier, attention FROM hermes_orders
      WHERE company_id = $1 AND phone = $2 AND total = $3 AND items = $4::jsonb AND status IN ('por_confirmar', 'confirmado')
        AND tracking_number = '' AND coalesce(guide_state, '') NOT IN ('creando', 'incierta', 'creada') AND created_at > now() - interval '48 hours'
      ORDER BY created_at, code`,
    [companyId, phone, total, JSON.stringify(items)],
  );
  const o = rows.find((x) => !used.has(x.id));
  return o ? { id: o.id, code: o.code, status: o.status, operator_id: o.operator_id, wanted_carrier: o.wanted_carrier ?? '', needsReview: o.attention } : null;
}
async function retryTarget(companyId: string, code: string): Promise<{ target?: RetryTarget; error?: string }> {
  const o = (await db.query<RetryTarget & { tracking_number: string; guide_state: string }>(
    `SELECT id, code, status, operator_id, wanted_carrier, tracking_number, guide_state FROM hermes_orders WHERE company_id = $1 AND upper(code) = upper($2)`,
    [companyId, code],
  )).rows[0];
  if (!o) return { error: `No existe el pedido ${code} en esta empresa.` };
  if (o.tracking_number) return { error: `El pedido ${o.code} ya tiene la guía ${o.tracking_number}: no se toca.` };
  if (['creando', 'incierta', 'creada'].includes(o.guide_state)) return { error: `La guía del pedido ${o.code} se está generando o LogiGho la está revisando: no se toca.` };
  if (!['por_confirmar', 'confirmado'].includes(o.status)) return { error: `El pedido ${o.code} ya no se puede corregir: está ${o.status.replace('_', ' ')}.` };
  return { target: { id: o.id, code: o.code, status: o.status, operator_id: o.operator_id, wanted_carrier: o.wanted_carrier ?? '' } };
}

async function rowToOrder(ctx: Ctx, row: z.infer<typeof importRow>, sellers: { id: string; name: string; email: string }[], operators: ImportOperator[] = []) {
  const errors: string[] = [];
  const warnings: string[] = [];
  // Cédula y operador son opcionales: si no sirven, el pedido se crea igual y se avisa.
  let document = String(row.document ?? '').replace(/\D/g, '');
  if (document && !validDocument(document)) {
    warnings.push('La cédula no parece válida: el pedido se crea sin ella.');
    document = '';
  }
  let operatorId: string | null = null;
  const wanted = row.operator.trim().toLowerCase();
  if (wanted) {
    const found = operators.find((op) => op.name.toLowerCase() === wanted) ?? operators.find((op) => op.name.toLowerCase().includes(wanted) || wanted.includes(op.name.toLowerCase()));
    if (found) operatorId = found.id;
    else warnings.push(`No hay un operador activo llamado «${row.operator.trim().slice(0, 60)}»: el pedido quedará sin operador.`);
  } else if (row.platform) {
    // La hoja es de Hoko o de LogiGho: sale por el operador conectado a esa plataforma.
    const label = row.platform === 'hoko' ? 'Hoko' : 'LogiGho';
    const matches = operators.filter((op) => op.driver === row.platform);
    if (matches.length === 1) operatorId = matches[0].id;
    else warnings.push(matches.length ? `Hay varios operadores de ${label}: elige a mano por cuál sale.` : `La hoja es de ${label}, pero no hay un operador de ${label} conectado: el pedido quedará sin operador.`);
  }
  let store = row.store.replace(/\s+/g, ' ').trim().slice(0, 80);
  const storeOp = operators.find((op) => op.id === operatorId);
  // «ID TIENDA» de la carga masiva de LogiGho: el número se cambia por el nombre de esa tienda en la cuenta.
  if (/^\d+$/.test(store) && storeOp?.driver === 'logigho' && storeOp.api_config) {
    const byId = storesOf(storeOp.api_config).find((s) => String(s.id) === store);
    if (byId) store = byId.name;
    else {
      warnings.push(`La tienda con ID ${store} no está en la cuenta de LogiGho: al generar la guía tendrás que elegirla a mano.`);
      store = '';
    }
  } else if (store && storeOp?.driver === 'logigho' && storeOp.api_config && !storeByName(storeOp.api_config, store)) {
    warnings.push(`La línea «${store}» no coincide con ninguna tienda de LogiGho: al generar la guía tendrás que elegirla a mano.`);
  }
  // Se guarda el código de LogiGho; si la hoja trae otra cosa, el texto tal cual, para que la guía pida elegirla.
  const carrierText = row.carrier.replace(/\s+/g, ' ').trim().slice(0, 40);
  const carrier = carrierCode(carrierText) || carrierText;
  if (carrierText && !carrierCode(carrierText)) warnings.push(`No se reconoce la transportadora «${carrierText}»: al generar la guía tendrás que elegirla a mano.`);
  // Una celda más larga de lo que cabe no tumba el lote: se recorta y se avisa en esa fila.
  const LIMITS: [keyof typeof row, number, string][] = [['customerName', 120, 'El nombre'], ['address', 300, 'La dirección'], ['neighborhood', 80, 'El barrio'], ['city', 80, 'La ciudad'], ['products', 400, 'El texto de productos'], ['notes', 300, 'Las indicaciones'], ['externalRef', 120, 'La referencia']];
  row = { ...row };
  for (const [key, max, label] of LIMITS) {
    const value = String(row[key]).trim();
    if (value.length > max) warnings.push(`${label} es muy largo: se recortó a ${max} letras.`);
    (row as Record<string, unknown>)[key] = value.slice(0, max).trim();
  }
  const total = Math.round(Number(String(row.total).replace(/[^\d]/g, '')) || 0);
  // Valor $0 escrito en la hoja (no vacío): el cliente ya pagó o es un cambio, así que sale como pagado y sin cobro al entregar.
  // Si la fila dice expresamente «contraentrega», no se adivina: sigue pidiendo el valor a cobrar.
  const totalDigits = String(row.total).replace(/[^\d]/g, '');
  const zero = /^0+$/.test(totalDigits) && !/contra/i.test(row.payment);
  const paid = (/pag/i.test(row.payment) && !/contra/i.test(row.payment)) || zero;
  if (zero) warnings.push('Valor $0: sale como pagado, sin cobro al cliente.');
  if (!row.customerName.trim()) errors.push('Falta el nombre del cliente.');
  if (!row.products.trim()) errors.push('Faltan los productos.');
  if (!total && !paid) errors.push('Falta el valor a cobrar.');
  let sellerUserId: string | null = null;
  if (row.seller.trim()) {
    const key = row.seller.trim().toLowerCase();
    const found = sellers.find((s) => s.email.toLowerCase() === key || s.name.toLowerCase() === key) ?? sellers.find((s) => s.name.toLowerCase().includes(key));
    if (found) sellerUserId = found.id;
    // «Athena» es el bot, no una persona del equipo: no hay a quién atribuirle el pedido ni nada que corregir en la hoja.
    else if (key !== 'athena') warnings.push(`No se encontró la vendedora «${row.seller.trim()}»: el pedido quedará sin atribuir.`);
  }
  const parsed = orderBody.safeParse({
    customerName: row.customerName, phone: row.phone, address: row.address, neighborhood: row.neighborhood, city: row.city, notes: row.notes,
    payment: paid ? 'pagado' : 'contraentrega', sellerUserId, externalRef: row.externalRef,
    items: [{ free: true, name: row.products.trim() || 'x', qty: 1, price: total }],
  });
  if (!parsed.success) {
    const field: Record<string, string> = { customerName: 'el nombre', phone: 'el teléfono', address: 'la dirección', city: 'la ciudad' };
    for (const issue of parsed.error.issues) {
      const f = field[String(issue.path[0])];
      if (f && !errors.some((e) => e.includes(f.split(' ')[1]))) errors.push(`Revisa ${f}.`);
    }
    return { order: null, pre: null, errors: errors.length ? errors : ['Datos no válidos.'], warnings, document, operatorId, store, carrier, free: zero };
  }
  const pre = await inspectOrder(ctx, parsed.data, { lenientAddress: true });
  return { order: parsed.data, pre, errors: [...errors, ...pre.errors], warnings: [...warnings, ...pre.warnings], document, operatorId, store, carrier, free: zero };
}

const editBody = z.object({ customerName: z.string().trim().min(2).max(120), phone: z.string().trim().min(7).max(25), address: z.string().trim().min(5).max(300), city: z.string().trim().min(2).max(80), notes: z.string().trim().max(300).default(''), items: orderBody.shape.items, carrier: z.enum(['', 'INTERRAPIDISIMO', 'ENVIA', 'TCC', 'SERVIENTREGA']).optional() });
/** Edita un pedido sin guía (por confirmar o confirmado): lo usan el botón «Editar» y la reimportación de guías que fallaron. */
async function editOrder(ctx: Ctx, id: string, b: z.infer<typeof editBody>): Promise<{ changes: string[]; addressNotes: string[] }> {
  const o = await loadOrder(ctx, id);
  const g = (await db.query<{ guide_state: string; items: { name: string; qty: number; price: number }[]; total: number }>(`SELECT guide_state, items, total FROM hermes_orders WHERE id = $1`, [id])).rows[0];
  if (!['por_confirmar', 'confirmado'].includes(o.status)) throw badRequest('Este pedido ya no se puede editar: solo los que están por confirmar o confirmados.', 'estado_no_valido');
  if (o.tracking_number || ['creando', 'incierta', 'creada'].includes(g.guide_state)) throw badRequest('Este pedido ya tiene guía o se le está generando: no se puede editar. Si hay que cambiarlo, anula la guía primero.', 'con_guia');
  const phone = bot.normalizePhone(b.phone);
  if (bot.phoneProblem(phone)) throw badRequest(bot.phoneProblem(phone), 'telefono_invalido');
  const check = checkAddress(composeAddress(b.address, ''), b.city);
  // Quien edita es del equipo y ya revisó la dirección (hay sitios donde no tienen número ni barrio): lo que falte solo se avisa, como al importar.
  const addressNotes = check.issues.filter((i) => i.severity === 'error').map((i) => i.message);
  if (phone !== o.phone) {
    const blocked = await blockedInfo(ctx.companyId, phone);
    if (blocked) throw new HttpError(409, 'cliente_bloqueado', `Este cliente está bloqueado: ${blocked.reason}`);
  }
  const newAddress = composeAddress(b.address, '');
  const newCity = check.city?.name ?? b.city;
  const total = b.items.reduce((n, i) => n + i.qty * i.price, 0);
  const itemsText = (list: { name: string; qty: number; price: number }[]) => list.map((i) => `${i.qty}×${i.name}@${i.price}`).join('|');
  const changes: string[] = [];
  if (b.customerName !== o.customer_name) changes.push('nombre');
  if (phone !== o.phone) changes.push('teléfono');
  if (newAddress !== o.address || newCity !== o.city) changes.push('dirección');
  if (b.notes !== o.notes) changes.push('indicaciones');
  if (itemsText(b.items) !== itemsText(g.items ?? [])) changes.push('productos');
  if (total !== Number(g.total)) changes.push(`valor ($${Number(g.total).toLocaleString('es-CO')} → $${total.toLocaleString('es-CO')})`);
  // Transportadora por la que debe salir: '' deja la de siempre del operador. Solo cuenta como cambio si de verdad es otra.
  const wanted = (await db.query<{ wanted_carrier: string }>(`SELECT wanted_carrier FROM hermes_orders WHERE id = $1`, [id])).rows[0].wanted_carrier ?? '';
  const newCarrier = b.carrier === undefined || b.carrier === (carrierCode(wanted) || wanted) ? null : b.carrier;
  if (newCarrier !== null) changes.push(`transportadora (${CARRIER_NAMES[carrierCode(wanted)] ?? (wanted || 'la del operador')} → ${CARRIER_NAMES[newCarrier] ?? 'la del operador'})`);
  if (!changes.length) return { changes, addressNotes };
  if (newCarrier !== null) await db.query(`UPDATE hermes_orders SET wanted_carrier = $2 WHERE id = $1`, [id, newCarrier]);
  await db.query(
    `UPDATE hermes_orders SET customer_name = $2, phone = $3, address = $4, city = $5, notes = $6, address_check = $7::jsonb, items = $8::jsonb, total = $9,
            department = coalesce(nullif($10, ''), department), guide_error = '', updated_at = now() WHERE id = $1`,
    [id, b.customerName, phone, newAddress, newCity, b.notes, JSON.stringify(check), JSON.stringify(b.items), total, check.city?.department ?? ''],
  );
  const fresh = (await bot.getOrder(ctx.companyId, id))!;
  await bot.logEvent(fresh, 'editado', `Cambió: ${changes.join(', ')}`, ctx.name);
  await auditBy(ctx, { action: 'hermes.pedido_editado', entityType: 'pedido', entityId: id, summary: `Editó el pedido ${o.code}: ${changes.join(', ')}` });
  // Si el cliente aún no había confirmado, se le vuelve a pedir con los datos corregidos.
  if (fresh.status === 'por_confirmar') await bot.startConfirmation(fresh);
  return { changes, addressNotes };
}

export function hermesRoutes(app: FastifyInstance): void {
  // ───────── Pedidos ─────────
  app.get('/api/hermes/orders', guard(), async (req) => {
    const q = parse(
      z.object({ status: z.enum(STATUSES).optional(), attention: z.enum(['1']).optional(), operator: z.uuid().or(z.literal('ninguno')).optional(), store: z.string().trim().max(80).optional(), carrier: z.string().trim().max(40).optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), q: z.string().trim().max(80).optional(), limit: z.coerce.number().int().min(1).max(300).default(150) }),
      req.query,
    );
    if (req.ctx.role === 'seller') {
      const p: unknown[] = [req.ctx.companyId, req.ctx.userId];
      let w = '';
      if (q.attention) w += ' AND o.correction_requested_at IS NOT NULL';
      if (q.q) {
        p.push(`%${q.q.toLowerCase()}%`);
        w += ` AND (lower(o.customer_name) LIKE $3 OR o.phone LIKE $3 OR lower(o.code) LIKE $3)`;
      }
      p.push(q.limit);
      const [list, totals] = await Promise.all([
        db.query(`SELECT ${SELLER_COLUMNS} FROM hermes_orders o WHERE o.company_id = $1 AND o.seller_user_id = $2 ${w} ORDER BY (o.correction_requested_at IS NOT NULL) DESC, o.created_at DESC LIMIT $${p.length}`, p),
        db.query(`SELECT count(*)::int AS total, (count(*) FILTER (WHERE correction_requested_at IS NOT NULL))::int AS "toFix" FROM hermes_orders WHERE company_id = $1 AND seller_user_id = $2`, [req.ctx.companyId, req.ctx.userId]),
      ]);
      return { orders: list.rows, mine: totals.rows[0] };
    }
    const params: unknown[] = [req.ctx.companyId];
    let where = sellerScope(req.ctx, params);
    // Fechas (hora local de la empresa): filtran la lista y los contadores de las pestañas.
    const dayStartAt = (d: string, plus = 0) => { const [y, m, dd] = d.split('-').map(Number); return localToUtc(req.ctx.company.timezone, y, m, dd + plus).toISOString(); };
    const dateSql = (ps: unknown[]) => { let w = ''; if (q.from) { ps.push(dayStartAt(q.from)); w += ` AND o.created_at >= $${ps.length}::timestamptz`; } if (q.to) { ps.push(dayStartAt(q.to, 1)); w += ` AND o.created_at < $${ps.length}::timestamptz`; } return w; };
    where += dateSql(params);
    if (q.status) {
      params.push(q.status);
      where += ` AND o.status = $${params.length}`;
    }
    if (q.attention) where += ` AND o.attention`;
    if (q.operator === 'ninguno') where += ` AND o.operator_id IS NULL`;
    else if (q.operator) {
      params.push(q.operator);
      where += ` AND o.operator_id = $${params.length}`;
    }
    // Línea y transportadora de la hoja importada: para ver y elegir cada grupo por aparte.
    if (q.store) {
      params.push(q.store);
      where += ` AND o.store_name = $${params.length}`;
    }
    if (q.carrier) {
      params.push(q.carrier);
      where += ` AND ${CARRIER_SQL} = $${params.length}`;
    }
    if (q.q) {
      params.push(`%${q.q.toLowerCase()}%`);
      where += ` AND (lower(o.customer_name) LIKE $${params.length} OR o.phone LIKE $${params.length} OR lower(o.code) LIKE $${params.length} OR o.tracking_number LIKE $${params.length})`;
    }
    params.push(q.limit);
    const { rows } = await db.query(
      `SELECT ${ORDER_COLUMNS} FROM hermes_orders o LEFT JOIN core_users u ON u.id = o.seller_user_id
        WHERE o.company_id = $1 ${where} ORDER BY o.attention DESC, o.created_at DESC LIMIT $${params.length}`,
      params,
    );
    const countParams: unknown[] = [req.ctx.companyId];
    const scope = sellerScope(req.ctx, countParams);
    const datedParams = [...countParams];
    const scopeDated = scope + dateSql(datedParams);
    const counts = await db.query(
      `SELECT o.status, count(*)::int AS n, (count(*) FILTER (WHERE o.attention))::int AS attention FROM hermes_orders o WHERE o.company_id = $1 ${scopeDated} GROUP BY o.status`,
      datedParams,
    );
    // Líneas y transportadoras que hay en los pedidos sin despachar: son las opciones de los filtros.
    // Las transportadoras salen de los pedidos de los últimos dos meses, despachados o no: la de la guía si ya salió y, si no, la que se pidió.
    const [groups, used] = await Promise.all([
      db.query<{ store_name: string }>(
        `SELECT DISTINCT o.store_name FROM hermes_orders o WHERE o.company_id = $1 ${scope} AND o.status IN ('por_confirmar', 'confirmado') AND o.store_name <> '' LIMIT 200`,
        countParams,
      ),
      db.query<{ carrier: string }>(
        `SELECT DISTINCT ${CARRIER_SQL} AS carrier FROM hermes_orders o WHERE o.company_id = $1 ${scope} AND o.created_at > now() - interval '60 days' AND (o.carrier <> '' OR o.wanted_carrier <> '') LIMIT 60`,
        countParams,
      ),
    ]);
    const stores = [...new Set(groups.rows.map((g) => g.store_name).filter(Boolean))].sort();
    const carriers = [...new Set(used.rows.map((g) => g.carrier).filter(Boolean))].sort().map((c) => ({ value: c, label: CARRIER_NAMES[c] ?? c }));
    return { orders: rows, counts: counts.rows, filters: { stores, carriers } };
  });

  /**
   * Validación previa de los datos de entrega. Los formularios la llaman mientras se escribe.
   * Revisa estructura de la dirección, ciudad, teléfono, nombre e historial del cliente.
   */
  app.post('/api/hermes/validate', guard(), async (req) => {
    const b = parse(z.object({ address: z.string().max(300).default(''), city: z.string().max(80).default(''), phone: z.string().max(25).default(''), customerName: z.string().max(120).default(''), neighborhood: z.string().max(80).default('') }), req.body);
    const phone = bot.normalizePhone(b.phone);
    const address = b.address.trim() ? checkAddress(composeAddress(b.address, b.neighborhood), b.city) : null;
    // Solo se opina de lo que ya se escribió.
    const contact = checkContact(phone, b.customerName).filter((i) => (i.code.startsWith('telefono') ? Boolean(b.phone.trim()) : Boolean(b.customerName.trim())));
    // El historial de entregas y devoluciones del cliente es información de la empresa: la vendedora no lo ve.
    const history = phone.length >= 10 && req.ctx.role !== 'seller' ? await customerHistory(req.ctx.companyId, phone) : null;
    const blocked = phone.length >= 10 ? await blockedInfo(req.ctx.companyId, phone) : null;
    return { address, contact, history, blocked };
  });

  app.post('/api/hermes/orders', guard(), async (req) => {
    const b = parse(orderBody, req.body);
    const pre = await inspectOrder(req.ctx, b);
    if (pre.errors.length) throw new HttpError(pre.errorCode === 'cliente_bloqueado' ? 409 : 400, pre.errorCode, pre.errors.join(' '));
    const res = await createOrder(req.ctx, b, pre, 'manual');
    return req.ctx.role === 'seller' ? { id: res.id, code: res.code } : res;
  });

  app.get('/api/hermes/orders/:id', guard(), async (req) => {
    const { id } = parse(idParam, req.params);
    await loadOrder(req.ctx, id);
    if (req.ctx.role === 'seller') {
      const { rows } = await db.query(`SELECT ${SELLER_COLUMNS} FROM hermes_orders o WHERE o.id = $1`, [id]);
      return { order: rows[0] };
    }
    const [order, events, messages, incidents, settings] = await Promise.all([
      db.query(`SELECT ${ORDER_COLUMNS} FROM hermes_orders o LEFT JOIN core_users u ON u.id = o.seller_user_id WHERE o.id = $1`, [id]),
      db.query(`SELECT id, at, type, detail, actor FROM hermes_events WHERE order_id = $1 ORDER BY at`, [id]),
      db.query(`SELECT id, direction, kind, template, body, buttons, status, sender, error, media, created_at AS "createdAt" FROM hermes_messages WHERE order_id = $1 ORDER BY created_at`, [id]),
      db.query(`SELECT id, type, description, status, customer_choice AS "customerChoice", resolution, created_at AS "createdAt", resolved_at AS "resolvedAt" FROM hermes_incidents WHERE order_id = $1 ORDER BY created_at`, [id]),
      bot.settingsOf(req.ctx.companyId),
    ]);
    // La revisión de la dirección se guardó al crear el pedido. En los que siguen abiertos se vuelve a hacer con las reglas de hoy,
    // para que un aviso viejo («dirección incompleta») no se quede pegado cuando la dirección ya se acepta.
    const shown = order.rows[0];
    if (shown && ['por_confirmar', 'confirmado'].includes(shown.status) && shown.address) {
      const fresh = checkAddress(shown.address, shown.city ?? '');
      if (JSON.stringify(fresh) !== JSON.stringify(shown.addressCheck ?? null)) {
        await db.query(`UPDATE hermes_orders SET address_check = $2::jsonb WHERE id = $1`, [id, JSON.stringify(fresh)]);
        shown.addressCheck = fresh;
      }
    }
    return { order: shown, events: events.rows, messages: messages.rows, incidents: incidents.rows, driver: settings.driver };
  });

  /** Acciones de gestión sobre un pedido. Cada una mueve el estado, deja historial y, si aplica, avisa al cliente. */
  app.post('/api/hermes/orders/:id/action', guard('admin', 'supervisor'), async (req) => {
    const ctx = req.ctx;
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.discriminatedUnion('action', [
        z.object({ action: z.literal('confirmar') }),
        z.object({ action: z.literal('cancelar'), reason: z.string().trim().min(2).max(200) }),
        z.object({ action: z.literal('repetido') }),
        z.object({ action: z.literal('despachar'), carrier: z.string().trim().min(2).max(60), trackingNumber: z.string().trim().min(3).max(60), trackingUrl: z.url().max(300).regex(/^https?:\/\//i, 'el enlace debe empezar por http:// o https://').or(z.literal('')).default(''), operatorId: z.uuid().nullable().optional(), operatorRef: z.string().trim().max(120).default('') }),
        z.object({ action: z.literal('en_reparto') }),
        z.object({ action: z.literal('novedad'), type: z.enum(INCIDENT_TYPES), description: z.string().trim().max(300).default('') }),
        z.object({ action: z.literal('entregado') }),
        z.object({ action: z.literal('devuelto') }),
        z.object({ action: z.literal('atendido') }),
        z.object({ action: z.literal('reabrir') }),
      ]),
      req.body,
    );
    const o = await loadOrder(ctx, id);
    const need = (allowed: string[]) => {
      if (!allowed.includes(o.status)) throw badRequest(`Esa acción no aplica a un pedido en estado «${o.status.replace('_', ' ')}».`, 'estado_no_valido');
    };
    switch (b.action) {
      case 'confirmar': need(['por_confirmar']); await bot.confirm(o, ctx.name); break;
      case 'cancelar':
        need(['por_confirmar', 'confirmado', 'novedad']);
        await bot.cancel(o, b.reason, ctx.name);
        await auditBy(ctx, { action: 'hermes.pedido_cancelado', entityType: 'pedido', entityId: id, summary: `Canceló el pedido ${o.code}: ${b.reason}` });
        break;
      case 'repetido': {
        // Copia de un pedido que sigue en pie: se cancela sin escribirle al cliente.
        need(['por_confirmar', 'confirmado', 'novedad']);
        if (o.tracking_number || (await db.query(`SELECT 1 FROM hermes_orders WHERE id = $1 AND coalesce(guide_state, '') IN ('creando', 'incierta', 'creada')`, [id])).rows.length) throw badRequest('Este pedido ya tiene guía: anúlala primero.', 'tiene_guia');
        const reason = 'Pedido repetido: la misma venta se subió más de una vez';
        await db.query(`UPDATE hermes_orders SET status = 'cancelado', awaiting = NULL, attention = false, attention_reason = '', cancelled_at = now(), cancel_reason = $2, updated_at = now() WHERE id = $1`, [id, reason]);
        await bot.logEvent(o, 'cancelado', `${reason} (sin aviso al cliente)`, ctx.name);
        await auditBy(ctx, { action: 'hermes.pedido_repetido', entityType: 'pedido', entityId: id, summary: `Canceló ${o.code} como repetido sin avisar al cliente` });
        break;
      }
      case 'despachar':
        need(['confirmado']);
        if (b.operatorId) {
          const op = await db.query(`SELECT 1 FROM hermes_operators WHERE id = $1 AND company_id = $2`, [b.operatorId, ctx.companyId]);
          if (!op.rows.length) throw badRequest('El operador indicado no existe.', 'operador_no_valido');
        }
        // Si no se indica operador, se conserva el que ya tenía asignado el pedido.
        if (b.operatorId !== undefined || b.operatorRef) {
          await db.query(`UPDATE hermes_orders SET operator_id = COALESCE($2, operator_id), operator_ref = $3 WHERE id = $1`, [id, b.operatorId ?? null, b.operatorRef]);
        }
        await bot.dispatch(o, b, ctx.name);
        break;
      case 'en_reparto': need(['despachado', 'novedad']); await bot.outForDelivery(o, ctx.name); break;
      case 'novedad': need(['despachado', 'en_reparto']); await bot.reportIncident(o, b.type, b.description, ctx.name); break;
      case 'entregado': need(['despachado', 'en_reparto', 'novedad']); await bot.delivered(o, ctx.name); break;
      case 'devuelto': need(['despachado', 'en_reparto', 'novedad']); await bot.returned(o, ctx.name); break;
      case 'reabrir':
        // Un pedido cancelado por error vuelve a confirmado, sin escribirle al cliente. Solo si nunca tuvo guía.
        need(['cancelado']);
        if (o.tracking_number) throw badRequest(`El pedido ya tuvo la guía ${o.tracking_number}: créalo de nuevo en vez de reabrirlo.`, 'con_guia');
        await db.query(`UPDATE hermes_orders SET status = 'confirmado', awaiting = NULL, cancelled_at = NULL, cancel_reason = '', attention = false, attention_reason = '', guide_state = '', guide_error = '', updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'cancelado'`, [id, ctx.companyId]);
        await bot.logEvent(o, 'reabierto', 'Pedido reabierto: vuelve a confirmado (sin aviso al cliente)', ctx.name);
        await auditBy(ctx, { action: 'hermes.pedido_reabierto', entityType: 'pedido', entityId: id, summary: `Reabrió el pedido ${o.code}` });
        break;
      case 'atendido':
        await db.query(`UPDATE hermes_orders SET attention = false, attention_reason = '', updated_at = now() WHERE id = $1`, [id]);
        await bot.logEvent(o, 'atendido', 'Marcado como atendido', ctx.name);
        break;
    }
    return { ok: true };
  });

  /** Logística le pide a la vendedora que corrija un dato del pedido. */
  app.post('/api/hermes/orders/:id/request-correction', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ note: z.string().trim().min(3).max(300) }), req.body);
    const o = await loadOrder(req.ctx, id);
    if (['entregado', 'devuelto', 'cancelado'].includes(o.status)) throw badRequest('El pedido ya está cerrado.', 'estado_no_valido');
    if (!(o as unknown as { seller_user_id: string | null }).seller_user_id) throw badRequest('El pedido no tiene vendedora asignada: no hay a quién pedirle la corrección.', 'sin_vendedora');
    await db.query(`UPDATE hermes_orders SET correction_note = $2, correction_requested_at = now(), correction_by = $3, corrected_at = NULL, updated_at = now() WHERE id = $1`, [id, b.note, req.ctx.name]);
    await bot.logEvent(o, 'correccion_pedida', b.note, req.ctx.name);
    return { ok: true };
  });

  /** Retira una corrección pedida (ya no hace falta). */
  app.post('/api/hermes/orders/:id/cancel-correction', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const o = await loadOrder(req.ctx, id);
    await db.query(`UPDATE hermes_orders SET correction_note = '', correction_requested_at = NULL, correction_by = '', updated_at = now() WHERE id = $1`, [id]);
    await bot.logEvent(o, 'correccion_retirada', '', req.ctx.name);
    return { ok: true };
  });

  /** La vendedora corrige los datos de un pedido suyo cuando se lo pidieron. Pasa por el mismo validador que al crearlo. */
  app.put('/api/hermes/orders/:id/correction', guard(), async (req) => {
    const ctx = req.ctx;
    const { id } = parse(idParam, req.params);
    const b = parse(
      z.object({ customerName: z.string().trim().min(2).max(120), phone: z.string().trim().min(7).max(25), address: z.string().trim().min(5).max(300), city: z.string().trim().min(2).max(80), notes: z.string().trim().max(300).default('') }),
      req.body,
    );
    const o = await loadOrder(ctx, id);
    const pending = (await db.query(`SELECT correction_requested_at FROM hermes_orders WHERE id = $1`, [id])).rows[0]?.correction_requested_at;
    if (!pending) throw badRequest('Este pedido no tiene una corrección pendiente.', 'sin_correccion');
    if (['entregado', 'devuelto', 'cancelado'].includes(o.status)) throw badRequest('El pedido ya está cerrado.', 'estado_no_valido');

    const phone = bot.normalizePhone(b.phone);
    if (bot.phoneProblem(phone)) throw badRequest(bot.phoneProblem(phone), 'telefono_invalido');
    const check = checkAddress(composeAddress(b.address, ''), b.city);
    const addressErrors = check.issues.filter((i) => i.severity === 'error');
    if (addressErrors.length) throw badRequest(`La dirección está incompleta. ${addressErrors.map((i) => i.message).join(' ')}`, 'direccion_incompleta');
    if (phone !== o.phone) {
      const blocked = await blockedInfo(ctx.companyId, phone);
      if (blocked) throw new HttpError(409, 'cliente_bloqueado', `Este cliente está bloqueado: ${blocked.reason}`);
    }

    const newAddress = composeAddress(b.address, '');
    const newCity = check.city?.name ?? b.city;
    const changes: string[] = [];
    if (b.customerName !== o.customer_name) changes.push('nombre');
    if (phone !== o.phone) changes.push('teléfono');
    if (newAddress !== o.address || newCity !== o.city) changes.push('dirección');
    if (b.notes !== o.notes) changes.push('indicaciones');
    await db.query(
      `UPDATE hermes_orders SET customer_name = $2, phone = $3, address = $4, city = $5, notes = $6, address_check = $7::jsonb,
              correction_requested_at = NULL, corrected_at = now(), updated_at = now() WHERE id = $1`,
      [id, b.customerName, phone, newAddress, newCity, b.notes, JSON.stringify(check)],
    );
    if (check.city?.department) await db.query(`UPDATE hermes_orders SET department = $2 WHERE id = $1`, [id, check.city.department]);
    const fresh = (await bot.getOrder(ctx.companyId, id))!;
    await bot.logEvent(fresh, 'corregido', changes.length ? `Cambió: ${changes.join(', ')}` : 'Revisó los datos sin cambios', ctx.name);
    // La pelota vuelve a logística: que revise la corrección antes de seguir.
    await bot.setAttention(fresh, `${ctx.name} corrigió los datos del pedido: revisar`);
    // Si el cliente aún no había confirmado, se le vuelve a pedir con los datos corregidos.
    if (fresh.status === 'por_confirmar' && changes.length) await bot.startConfirmation(fresh);
    return { ok: true };
  });

  /**
   * Edita un pedido que todavía no tiene guía: datos del cliente, dirección, productos y valor. Es para corregir lo que impidió
   * generar la guía (dirección, ciudad, teléfono, valor) sin cancelar el pedido y volverlo a crear.
   */
  app.put('/api/hermes/orders/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    return { ok: true, ...(await editOrder(req.ctx, id, parse(editBody, req.body))) };
  });

  /** Respuesta escrita por una persona, dentro de la conversación del pedido. */
  app.post('/api/hermes/orders/:id/message', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ body: z.string().trim().min(1).max(1000) }), req.body);
    const o = await loadOrder(req.ctx, id);
    const sent = await bot.send(o, { template: '', body: b.body }, req.ctx.name);
    if (!sent.ok) throw badRequest(`No se pudo enviar: ${sent.error}. Puedes llamarlo o esperar a que escriba.`, 'no_enviado');
    // Al responder una persona, el caso deja de estar pendiente: ahora se espera al cliente.
    await db.query(`UPDATE hermes_orders SET attention = false, attention_reason = '', seen_at = now(), updated_at = now() WHERE id = $1`, [id]);
    return { ok: true };
  });

  /** Foto que manda una persona del equipo. Llega ya reducida desde el navegador (Pancake recibe hasta 500 KB). */
  app.post('/api/hermes/orders/:id/image', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ mime: z.enum(['image/jpeg', 'image/png', 'image/webp']), data: z.string().min(100).max(680_000).regex(/^[A-Za-z0-9+/]+=*$/, 'la imagen no es válida') }), req.body);
    const o = await loadOrder(req.ctx, id);
    const photo = (await db.query<{ id: string }>(`INSERT INTO hermes_chat_images (company_id, order_id, mime, data) VALUES ($1, $2, $3, $4) RETURNING id`, [req.ctx.companyId, id, b.mime, b.data])).rows[0].id;
    const sent = await bot.send(o, { template: '', body: '[Foto]', photo }, req.ctx.name);
    if (!sent.ok) throw badRequest(`No se pudo enviar la foto: ${sent.error}. Puedes llamarlo o esperar a que escriba.`, 'no_enviado');
    await db.query(`UPDATE hermes_orders SET attention = false, attention_reason = '', seen_at = now(), updated_at = now() WHERE id = $1`, [id]);
    return { ok: true };
  });
  app.get('/api/hermes/chat-images/:id', guard('admin', 'supervisor'), async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const img = (await db.query<{ mime: string; data: string }>(`SELECT mime, data FROM hermes_chat_images WHERE id = $1 AND company_id = $2`, [id, req.ctx.companyId])).rows[0];
    if (!img) throw notFound('Foto no encontrada.');
    return reply.header('content-type', img.mime).header('cache-control', 'private, max-age=86400').send(Buffer.from(img.data, 'base64'));
  });
  /** Busca en Pancake los audios y fotos que quedaron como «[Archivo adjunto]» antes de que se guardaran. */
  app.post('/api/hermes/orders/:id/media', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const o = await loadOrder(req.ctx, id);
    return { found: await recoverMedia(req.ctx.companyId, o.phone) };
  });

  /** Marca una novedad como gestionada con la transportadora. */
  app.post('/api/hermes/incidents/:id/resolve', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ resolution: z.string().trim().min(2).max(300) }), req.body);
    const inc = (await db.query(`SELECT order_id FROM hermes_incidents WHERE id = $1 AND company_id = $2`, [id, req.ctx.companyId])).rows[0];
    if (!inc) throw notFound('Novedad no encontrada.');
    await db.query(`UPDATE hermes_incidents SET status = 'resuelta', resolution = $2, resolved_at = now(), resolved_by = $3 WHERE id = $1`, [id, b.resolution, req.ctx.userId]);
    const o = await loadOrder(req.ctx, inc.order_id);
    await db.query(`UPDATE hermes_orders SET attention = false, attention_reason = '', awaiting = NULL, updated_at = now() WHERE id = $1`, [o.id]);
    await bot.logEvent(o, 'novedad_gestionada', b.resolution, req.ctx.name);
    return { ok: true };
  });

  // ───────── Importación en lote ─────────
  /**
   * Vista previa: revisa cada fila con las mismas reglas que el formulario (dirección, teléfono, bloqueados,
   * historial, duplicados) y dice cuáles se pueden crear. No crea nada.
   */
  async function inspectRows(ctx: Ctx, rows: z.infer<typeof importRow>[]) {
    const sellers = (await db.query(`SELECT id, name, email FROM core_users WHERE company_id = $1 AND status = 'active'`, [ctx.companyId])).rows;
    const operators = (await db.query<ImportOperator>(`SELECT id, name, driver, api_config FROM hermes_operators WHERE company_id = $1 AND active`, [ctx.companyId])).rows;
    // La guía de LogiGho se puede pedir apenas se crea el pedido solo si nace confirmado (no espera la respuesta del cliente).
    const bornConfirmed = (await bot.settingsOf(ctx.companyId)).confirmationMode !== 'obligatoria';
    const seen = new Map<string, number>();
    const used = new Set<string>();
    const out = [];
    for (const [index, row] of rows.entries()) {
      const r = await rowToOrder(ctx, row, sellers, operators);
      // Fila con el código de un pedido que ya existe: se corrige ese pedido y se le reintenta la guía, no se crea otro.
      const code = row.orderCode.trim();
      const found = code ? await retryTarget(ctx.companyId, code) : null;
      // Sin código, pero es el mismo pedido que ya se subió y sigue sin guía: también se sigue con ese.
      const retry = found?.target ?? (!code && r.order && r.pre?.duplicateOf ? await sameOrder(ctx.companyId, r.pre.phone, r.order.items, used) : null);
      if (retry) used.add(retry.id);
      if (found?.error) r.errors.unshift(found.error);
      if (retry) r.warnings = r.warnings.filter((w) => !w.includes(`pedido ${retry.code}`) && (code || !w.startsWith('Posible duplicado')));
      if (retry?.needsReview) r.warnings.push(`El pedido ${retry.code} está esperando revisión: míralo antes de generar su guía.`);
      if (retry && !r.operatorId) r.operatorId = retry.operator_id;
      if (retry && !r.carrier) r.carrier = retry.wanted_carrier;
      const phone = r.pre?.phone ?? bot.normalizePhone(row.phone);
      // El mismo teléfono dos veces en el archivo.
      if (phone.length >= 10) {
        if (seen.has(phone)) r.warnings.push(`El teléfono se repite en la fila ${seen.get(phone)! + 1} de este archivo.`);
        else seen.set(phone, index);
      }
      out.push({ index, ok: r.errors.length === 0, errors: r.errors, warnings: r.warnings, order: r.order, pre: r.pre, document: r.document, operatorId: r.operatorId, store: r.store, carrier: r.carrier, free: r.free, retry, guide: (retry ? retry.status === 'confirmado' && !retry.needsReview : bornConfirmed) && r.errors.length === 0 && operators.some((op) => op.id === r.operatorId && op.driver === 'logigho' && op.api_config), carrierName: CARRIER_NAMES[r.carrier] ?? r.carrier, operatorName: operators.find((op) => op.id === r.operatorId)?.name ?? '', storeName: r.store, customerName: row.customerName, phone, city: r.pre?.addressCheck.city?.name ?? row.city, address: r.pre?.fullAddress ?? row.address });
    }
    return out;
  }

  /** Plantilla de la carga de pedidos, como libro de Excel: se llena y se sube tal cual. */
  app.get('/api/hermes/import/template', guard('admin', 'supervisor'), async (_req, reply) =>
    reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', 'attachment; filename="plantilla-pedidos-hermes.xlsx"')
      .send(buildXlsx('Pedidos', [
        ['Nombre', 'Teléfono', 'Dirección', 'Barrio', 'Ciudad', 'Productos', 'Valor', 'Pago', 'Indicaciones', 'Vendedora', 'Referencia', 'Cédula', 'Operador'],
        ['Laura Gómez', '3001234567', 'Calle 10 # 5-20 apto 201', 'Centro', 'Cali', '2 fajas talla M y 1 crema', 120000, 'Contraentrega', 'Portería', '', '', '', ''],
      ])));

  /**
   * Pedidos que quedaron sin guía por un error (de LogiGho o de la dirección), en un Excel con la misma forma de la plantilla
   * más el código Hermes y el error. Se corrige en Excel y se vuelve a importar: Hermes corrige esos pedidos y reintenta la guía.
   * Con `codes` trae solo esos pedidos (los que fallaron en una carga); sin él, todos los que siguen abiertos.
   */
  /** Pedidos despachados hoy o antes que no recibieron la foto de la guía: cuántos, y reenviársela solo a esos. */
  app.get('/api/hermes/guides/missing-photo', guard('admin', 'supervisor'), async (req) => {
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM hermes_orders o WHERE o.company_id = $1 AND o.dispatched_at >= now() - interval '7 days' AND ${bot.MISSING_GUIDE_PHOTO}`, [req.ctx.companyId]);
    return { orders: rows[0]?.n ?? 0 };
  });
  // ───────── Pedidos repetidos por subir la misma hoja varias veces ─────────
  // Copias idénticas (mismo celular, mismo valor y mismos productos) creadas en las últimas horas, sin guía ni guía en curso.
  // Se deja la más antigua de cada cliente y las demás se cancelan sin escribirle al cliente.
  const DUP_SQL = `
    WITH t AS (
      SELECT o.id, o.code, o.phone, o.total, o.items::text AS it, o.created_at, o.tracking_number, coalesce(o.guide_state, '') AS gs
        FROM hermes_orders o
       WHERE o.company_id = $1 AND o.created_at > now() - ($2::int * interval '1 hour') AND o.status NOT IN ('cancelado', 'devuelto', 'entregado')
    ), g AS (
      SELECT phone FROM t GROUP BY phone
      HAVING count(*) > 1 AND count(DISTINCT (total, it)) = 1 AND bool_and(tracking_number = '' AND gs NOT IN ('creando', 'incierta', 'creada'))
    )
    SELECT t.id, t.code, row_number() OVER (PARTITION BY t.phone ORDER BY t.created_at, t.id) AS n FROM t JOIN g USING (phone)`;
  const dupHours = z.object({ hours: z.coerce.number().int().min(1).max(48).default(24) });
  app.get('/api/hermes/duplicates', guard('admin', 'supervisor'), async (req) => {
    const { hours } = parse(dupHours, req.query);
    const { rows } = await db.query<{ id: string; code: string; n: string }>(DUP_SQL, [req.ctx.companyId, hours]);
    return { customers: rows.filter((r) => Number(r.n) === 1).length, extra: rows.filter((r) => Number(r.n) > 1).length };
  });
  app.post('/api/hermes/duplicates/cancel', guard('admin'), async (req) => {
    const { hours } = parse(dupHours, req.body ?? {});
    const { rows } = await db.query<{ id: string; code: string; n: string }>(DUP_SQL, [req.ctx.companyId, hours]);
    const extra = rows.filter((r) => Number(r.n) > 1);
    let cancelled = 0;
    for (const r of extra) {
      const u = await db.query(
        `UPDATE hermes_orders SET status = 'cancelado', awaiting = NULL, attention = false, attention_reason = '', cancelled_at = now(), cancel_reason = 'Pedido repetido: la misma hoja se subió más de una vez', updated_at = now()
          WHERE id = $1 AND company_id = $2 AND status NOT IN ('cancelado', 'devuelto', 'entregado') AND tracking_number = '' AND coalesce(guide_state, '') NOT IN ('creando', 'incierta', 'creada') RETURNING *`,
        [r.id, req.ctx.companyId],
      );
      if (!u.rows[0]) continue;
      // Sin mensaje al cliente: es una copia del mismo pedido, que sigue en pie.
      await bot.logEvent(u.rows[0], 'cancelado', 'Pedido repetido: la misma hoja se subió más de una vez (sin aviso al cliente)', req.ctx.name);
      cancelled++;
    }
    await auditBy(req.ctx, { action: 'hermes.repetidos_cancelados', entityType: 'empresa', entityId: req.ctx.companyId, summary: `Canceló ${cancelled} pedidos repetidos sin avisar al cliente`, metadata: { cancelled } });
    return { cancelled, customers: rows.filter((r) => Number(r.n) === 1).length };
  });
  /** Envía «Datos del pedido» a los pedidos indicados que no los recibieron (por ejemplo, subidos antes de tener la plantilla). */
  app.post('/api/hermes/orders/send-details', guard('admin'), async (req) => {
    const { ids } = parse(z.object({ ids: z.array(z.uuid()).min(1).max(500) }), req.body);
    let queued = 0, skipped = 0;
    for (const id of ids) {
      const o = await bot.getOrder(req.ctx.companyId, id);
      if (o && !['cancelado', 'devuelto', 'entregado'].includes(o.status) && (await bot.sendOrderDetails(o))) queued++; else skipped++;
    }
    await auditBy(req.ctx, { action: 'hermes.datos_pedido_enviados', entityType: 'empresa', entityId: req.ctx.companyId, summary: `Envió los datos del pedido a ${queued} cliente(s)`, metadata: { queued, skipped } });
    return { queued, skipped };
  });
  app.post('/api/hermes/guides/resend-photo', guard('admin', 'supervisor'), async (req) => {
    const { rows } = await db.query<{ id: string }>(`SELECT o.id FROM hermes_orders o WHERE o.company_id = $1 AND o.dispatched_at >= now() - interval '7 days' AND ${bot.MISSING_GUIDE_PHOTO} ORDER BY o.dispatched_at LIMIT 2000`, [req.ctx.companyId]);
    let queued = 0, skipped = 0;
    for (const r of rows) {
      const o = await bot.getOrder(req.ctx.companyId, r.id);
      if (o && (await bot.sendGuidePhoto(o))) queued++; else skipped++;
    }
    await auditBy(req.ctx, { action: 'hermes.reenviar_foto_guia', entityType: 'pedido', summary: `Reenvió la foto de la guía a ${queued} pedido(s) que no la habían recibido`, metadata: { queued, skipped } });
    return { queued, skipped };
  });

  app.get('/api/hermes/guides/failed', guard('admin', 'supervisor'), async (req, reply) => {
    const q = parse(z.object({ codes: z.string().max(20_000).optional() }), req.query);
    const codes = (q.codes ?? '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean).slice(0, 1000);
    const addressError = `EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(o.address_check->'issues', '[]'::jsonb)) i WHERE i->>'severity' = 'error')`;
    const { rows } = await db.query<{ code: string; customer_name: string; phone: string; address: string; city: string; items: { name: string; qty: number; price: number; free?: boolean }[]; total: number; payment: string; notes: string; external_ref: string; customer_document: string | null; store_name: string | null; wanted_carrier: string | null; guide_error: string | null; address_check: { issues?: { severity: string; message: string }[] } | null; seller: string | null; operator: string | null }>(
      `SELECT o.code, o.customer_name, o.phone, o.address, o.city, o.items, o.total, o.payment, o.notes, o.external_ref, o.customer_document, o.store_name, o.wanted_carrier, o.guide_error, o.address_check, u.name AS seller, op.name AS operator
         FROM hermes_orders o LEFT JOIN core_users u ON u.id = o.seller_user_id LEFT JOIN hermes_operators op ON op.id = o.operator_id
        WHERE o.company_id = $1 AND o.status IN ('por_confirmar', 'confirmado') AND o.tracking_number = '' AND coalesce(o.guide_state, '') NOT IN ('creando', 'incierta', 'creada')
          AND (CASE WHEN cardinality($2::text[]) > 0 THEN upper(o.code) = ANY($2::text[])
               ELSE (coalesce(o.guide_error, '') <> '' AND (op.driver = 'logigho' OR o.operator_id IS NULL)) OR (op.driver = 'logigho' AND ${addressError}) END)
        ORDER BY o.created_at LIMIT 2000`,
      [req.ctx.companyId, codes],
    );
    if (!rows.length) throw notFound(codes.length ? 'Esos pedidos ya tienen guía o ya no se pueden corregir.' : 'No hay pedidos con la guía fallida.');
    const product = (items: typeof rows[number]['items']) => {
      const list = (items ?? []).filter((i) => !/^env[ií]o$/i.test(i.name.trim()));
      return list.map((i) => (i.free || i.qty === 1 ? i.name : `${i.qty} ${i.name}`)).join(', ');
    };
    const why = (r: typeof rows[number]) => r.guide_error || (r.address_check?.issues ?? []).filter((i) => i.severity === 'error').map((i) => i.message).join(' ') || 'Sin guía.';
    const sheet: Cell[][] = [['Código Hermes', 'Nombre', 'Teléfono', 'Dirección', 'Barrio', 'Ciudad', 'Productos', 'Valor', 'Pago', 'Indicaciones', 'Vendedora', 'Referencia', 'Cédula', 'Operador', 'Línea', 'Transportadora', 'Error de la guía']];
    for (const r of rows) {
      const carrier = r.wanted_carrier ?? '';
      sheet.push([r.code, r.customer_name, r.phone.replace(/^57(?=3\d{9}$)/, ''), r.address, '', r.city, product(r.items), Number(r.total), r.payment === 'pagado' ? 'Pagado' : 'Contraentrega', r.notes, r.seller ?? '', r.external_ref, r.customer_document ?? '', r.operator ?? '', r.store_name ?? '', CARRIER_NAMES[carrierCode(carrier)] ?? carrier, why(r)]);
    }
    const stamp = new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 16).replace(/[T:]/g, '-');
    return reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="guias-con-error-${stamp}.xlsx"`)
      .header('x-hermes-count', String(rows.length))
      .send(buildXlsx('Guías con error', sheet));
  });

  app.post('/api/hermes/import/preview', guard('admin', 'supervisor'), async (req) => {
    const b = parse(importBody, req.body);
    const rows = await inspectRows(req.ctx, b.rows);
    return { total: rows.length, valid: rows.filter((r) => r.ok).length, rows: rows.map(({ order: _o, pre: _p, document: _d, operatorId: _op, store: _s, carrier: _c, retry, ...r }) => ({ ...r, retryCode: retry?.code ?? '' })) };
  });

  /** Crea los pedidos válidos del lote. Las filas con errores se omiten y se devuelven para corregirlas. */
  app.post('/api/hermes/import', guard('admin', 'supervisor'), async (req) => {
    const b = parse(importBody, req.body);
    const rows = await inspectRows(req.ctx, b.rows);
    // `guide`: el pedido nació confirmado y sale por LogiGho, así que su guía se puede pedir ya. '' si sí; si no, el porqué.
    const created: { index: number; code: string; id: string; guide: boolean; guideNote: string; retried?: boolean }[] = [];
    const skipped: { index: number; customerName: string; errors: string[] }[] = [];
    for (const r of rows) {
      if (!r.ok || !r.order) {
        skipped.push({ index: r.index, customerName: r.customerName, errors: r.errors });
        continue;
      }
      // Pedido que ya existe (Excel de guías que fallaron): se corrige con lo que trae la fila y se le reintenta la guía.
      if (r.retry) {
        const edit = editBody.safeParse({ customerName: r.order.customerName, phone: r.order.phone, address: composeAddress(r.order.address, r.order.neighborhood), city: r.order.city, notes: r.order.notes, items: r.order.items, carrier: ['INTERRAPIDISIMO', 'ENVIA', 'TCC', 'SERVIENTREGA'].includes(r.carrier) ? r.carrier : undefined });
        if (!edit.success) {
          skipped.push({ index: r.index, customerName: r.customerName, errors: [`Revisa ${edit.error.issues.map((i) => ({ customerName: 'el nombre', phone: 'el teléfono', address: 'la dirección', city: 'la ciudad' })[String(i.path[0])] ?? String(i.path[0])).join(', ')}.`] });
          continue;
        }
        try {
          await editOrder(req.ctx, r.retry.id, edit.data);
        } catch (err) {
          skipped.push({ index: r.index, customerName: r.customerName, errors: [(err as Error).message] });
          continue;
        }
        if (r.document) await db.query(`UPDATE hermes_orders SET customer_document = $2 WHERE id = $1`, [r.retry.id, r.document]);
        if (r.store) await db.query(`UPDATE hermes_orders SET store_name = $2 WHERE id = $1`, [r.retry.id, r.store]);
        if (r.operatorId && r.operatorId !== r.retry.operator_id) await db.query(`UPDATE hermes_orders SET operator_id = $2 WHERE id = $1`, [r.retry.id, r.operatorId]);
        created.push({ index: r.index, code: r.retry.code, id: r.retry.id, guide: r.guide, guideNote: r.retry.needsReview ? 'Está esperando revisión: míralo antes de generar la guía.' : '', retried: true });
        continue;
      }
      // Se vuelve a revisar justo antes de crear: una fila anterior del mismo lote puede haber abierto un pedido para ese teléfono.
      const pre = await inspectOrder(req.ctx, r.order, { lenientAddress: true });
      if (pre.errors.length) {
        skipped.push({ index: r.index, customerName: r.customerName, errors: pre.errors });
        continue;
      }
      const res = await createOrder(req.ctx, r.order, pre, 'importacion');
      if (r.document || r.operatorId || r.store || r.carrier) await db.query(`UPDATE hermes_orders SET customer_document = $2, operator_id = $3, store_name = $4, wanted_carrier = $5 WHERE id = $1`, [res.id, r.document, r.operatorId, r.store, r.carrier]);
      // Un posible repetido o un cliente de riesgo los revisa una persona antes de gastar una guía.
      const guideNote = !r.guide ? '' : res.possibleDuplicateOf ? `Posible repetido del pedido ${res.possibleDuplicateOf}: revísalo antes de generar la guía.` : res.customerRisk === 'alto' ? 'Cliente de riesgo: revísalo antes de generar la guía.' : '';
      created.push({ index: r.index, code: res.code, id: res.id, guide: r.guide && !guideNote, guideNote });
    }
    await auditBy(req.ctx, { action: 'hermes.importacion', entityType: 'empresa', entityId: req.ctx.companyId, summary: `Importó ${created.filter((c) => !c.retried).length} pedidos${created.some((c) => c.retried) ? ` y corrigió ${created.filter((c) => c.retried).length} para reintentar su guía` : ''} (${skipped.length} omitidos)`, metadata: { creados: created.filter((c) => !c.retried).length, corregidos: created.filter((c) => c.retried).length, omitidos: skipped.length } });
    return { created, skipped };
  });

  // ───────── Clientes bloqueados ─────────
  app.get('/api/hermes/blocked', guard('admin', 'supervisor'), async (req) => {
    const { rows } = await db.query(
      `SELECT b.phone, b.name, b.reason, b.created_at AS "createdAt", u.name AS "createdByName",
              (SELECT count(*)::int FROM hermes_orders o WHERE o.company_id = b.company_id AND o.phone = b.phone) AS orders,
              (SELECT count(*)::int FROM hermes_orders o WHERE o.company_id = b.company_id AND o.phone = b.phone AND o.status = 'entregado') AS delivered,
              (SELECT count(*)::int FROM hermes_orders o WHERE o.company_id = b.company_id AND o.phone = b.phone AND o.status = 'devuelto') AS returned
         FROM hermes_blocked b LEFT JOIN core_users u ON u.id = b.created_by
        WHERE b.company_id = $1 ORDER BY b.created_at DESC`,
      [req.ctx.companyId],
    );
    return { blocked: rows };
  });

  app.post('/api/hermes/blocked', guard('admin', 'supervisor'), async (req) => {
    const b = parse(z.object({ phone: z.string().trim().min(7).max(25), reason: z.string().trim().min(3).max(200), name: z.string().trim().max(120).default('') }), req.body);
    const phone = bot.normalizePhone(b.phone);
    if (phone.length < 10) throw badRequest('El teléfono no parece válido.');
    // Si no se indicó nombre, se toma del último pedido de ese número.
    const known = b.name || (await db.query(`SELECT customer_name FROM hermes_orders WHERE company_id = $1 AND phone = $2 ORDER BY created_at DESC LIMIT 1`, [req.ctx.companyId, phone])).rows[0]?.customer_name || '';
    await db.query(
      `INSERT INTO hermes_blocked (company_id, phone, name, reason, created_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (company_id, phone) DO UPDATE SET reason = EXCLUDED.reason, name = EXCLUDED.name`,
      [req.ctx.companyId, phone, known, b.reason, req.ctx.userId],
    );
    await auditBy(req.ctx, { action: 'hermes.cliente_bloqueado', entityType: 'cliente', entityId: phone, summary: `Bloqueó al cliente ${known || phone}: ${b.reason}` });
    return { ok: true, phone };
  });

  app.delete('/api/hermes/blocked/:phone', guard('admin', 'supervisor'), async (req) => {
    const { phone } = parse(z.object({ phone: z.string().regex(/^\d{10,15}$/) }), req.params);
    const { count } = await db.query(`DELETE FROM hermes_blocked WHERE company_id = $1 AND phone = $2`, [req.ctx.companyId, phone]);
    if (!count) throw notFound('Ese número no está bloqueado.');
    await auditBy(req.ctx, { action: 'hermes.cliente_desbloqueado', entityType: 'cliente', entityId: phone, summary: `Desbloqueó al cliente ${phone}` });
    return { ok: true };
  });

  // ───────── Bandeja de chats ─────────
  /**
   * Una conversación por pedido, con "quién tiene la pelota":
   *   persona  → necesita que alguien del equipo responda o gestione
   *   cliente  → el bot (o una persona) preguntó y se espera la respuesta del cliente
   *   proceso  → no se espera a nadie: el pedido sigue su curso logístico
   *   cerrado  → entregado, devuelto o cancelado
   * Se ordena por quién lleva más tiempo esperando.
   */
  /**
   * Devoluciones rectificadas: se pistolea (o se escribe) la guía del paquete que volvió y queda confirmado que llegó.
   * Acepta el número de guía, el código del pedido o un texto de QR que los contenga, y varios de una vez.
   */
  app.post('/api/hermes/returns/scan', guard('admin', 'supervisor'), async (req) => {
    const b = parse(z.object({ code: z.string().trim().min(3).max(4000) }), req.body);
    const results: { code: string; result: 'ok' | 'ya' | 'no_encontrada'; order?: { id: string; code: string; customerName: string; trackingNumber: string; isReturn: boolean } }[] = [];
    for (const raw of [...new Set(b.code.split(/[\s,;]+/).map((x) => x.trim()).filter((x) => x.length >= 3))].slice(0, 100)) {
      // Un QR puede traer una dirección web o texto alrededor: se prueban el texto tal cual y cada tramo de letras y números.
      const guides = [...new Set([raw, ...(raw.match(/[A-Za-z0-9]{5,}/g) ?? [])])];
      const found = (await db.query<{ id: string; company_id: string; code: string; customer_name: string; tracking_number: string; return_received_at: Date | null; is_return: boolean }>(
        `SELECT o.id, o.company_id, o.code, o.customer_name, o.tracking_number, o.return_received_at,
                (o.status = 'devuelto' OR (o.operator_ref <> '' AND o.operator_state IN ('11', '19', '20'))) AS is_return
           FROM hermes_orders o WHERE o.company_id = $1 AND ((o.tracking_number <> '' AND o.tracking_number = ANY($2::text[])) OR (o.return_guide <> '' AND o.return_guide = ANY($2::text[])) OR upper(o.code) = upper($3))
          ORDER BY o.created_at DESC LIMIT 1`,
        [req.ctx.companyId, guides, raw],
      )).rows[0];
      if (!found) { await rememberUnknown(req.ctx.companyId, raw, req.ctx.name); results.push({ code: raw, result: 'no_encontrada' }); continue; }
      await db.query(`DELETE FROM hermes_return_unknown WHERE company_id = $1 AND code = ANY($2::text[])`, [req.ctx.companyId, guides]);
      const order = { id: found.id, code: found.code, customerName: found.customer_name, trackingNumber: found.tracking_number, isReturn: found.is_return };
      if (found.return_received_at) { results.push({ code: raw, result: 'ya', order }); continue; }
      await db.query(`UPDATE hermes_orders SET return_received_at = now(), return_received_by = $2 WHERE id = $1`, [found.id, req.ctx.name]);
      await bot.logEvent(found, 'devolucion_recibida', `Devolución rectificada: el paquete llegó y se confirmó su guía${found.is_return ? '' : ' (la transportadora aún no la reporta como devolución)'}`, req.ctx.name);
      results.push({ code: raw, result: 'ok', order });
    }
    return { results };
  });
  /** Deshacer una rectificación hecha por error. */
  app.post('/api/hermes/returns/:id/undo', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const r = await db.query<{ id: string; company_id: string }>(`UPDATE hermes_orders SET return_received_at = NULL, return_received_by = '' WHERE id = $1 AND company_id = $2 AND return_received_at IS NOT NULL RETURNING id, company_id`, [id, req.ctx.companyId]);
    if (!r.rows.length) throw notFound('Ese pedido no está rectificado.');
    await bot.logEvent(r.rows[0], 'devolucion_recibida', 'Se deshizo la rectificación de la devolución', req.ctx.name);
    return { ok: true };
  });

  app.get('/api/hermes/chats', guard('admin', 'supervisor'), async (req, reply) => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
    const q = parse(z.object({ format: z.enum(['xlsx']).optional(), from: day, to: day, ball: z.enum(['persona', 'cliente', 'proceso', 'cerrado', 'cancelado', 'devolucion', 'rectificada', 'novedad', 'quieta', 'modificacion', 'nuevo_intento']).optional(), carrier: z.string().max(40).optional(), stage: z.enum(['activa', 'transito', 'bodega', 'reparto', 'finalizada', 'novedad', 'oficina', 'devolucion']).optional(), q: z.string().trim().max(80).optional() }), req.query);
    const FINAL = `('entregado', 'devuelto', 'cancelado')`;
    const BALL = `CASE WHEN o.attention THEN 'persona' WHEN o.status IN ${FINAL} THEN 'cerrado' WHEN o.awaiting IS NOT NULL THEN 'cliente' ELSE 'proceso' END`;
    // Etapa de la guía según el último estado que informó el operador (Hoko). Solo aplica a pedidos enlazados a una orden suya.
    const STAGE = `CASE WHEN o.operator_ref = '' THEN NULL
                        WHEN o.operator_state IN ('1', '5', '13') THEN 'activa'
                        WHEN o.operator_state IN ('2', '9', '15') THEN 'transito'
                        WHEN o.operator_state = '8' THEN 'bodega'
                        WHEN o.operator_state = '7' THEN 'reparto'
                        WHEN o.operator_state IN ('3', '17') THEN 'finalizada'
                        WHEN o.operator_state = '6' THEN 'novedad'
                        WHEN o.operator_state = '10' THEN 'oficina'
                        WHEN o.operator_state IN ('11', '19', '20') THEN 'devolucion' END`;
    // En devolución: lo dice el pedido o lo dice la guía en Hoko. «Rectificada» = el paquete ya llegó y se pistoleó su guía.
    const RETURN = `(o.status = 'devuelto' OR (o.operator_ref <> '' AND o.operator_state IN ('11', '19', '20')))`;
    const NOVELTY = NOVELTY_SQL;
    // Rango de días por fecha del pedido, en la hora local de la empresa. Aplica a la lista y a todos los contadores.
    const dayStart = (d: string, plus = 0) => { const [y, m, dd] = d.split('-').map(Number); return localToUtc(req.ctx.company.timezone, y, m, dd + plus).toISOString(); };
    const base: unknown[] = [req.ctx.companyId];
    let dates = '';
    if (q.from) { base.push(dayStart(q.from)); dates += ` AND o.created_at >= $${base.length}::timestamptz`; }
    if (q.to) { base.push(dayStart(q.to, 1)); dates += ` AND o.created_at < $${base.length}::timestamptz`; }
    // Los contadores por transportadora se cuentan con las fechas, sin la transportadora elegida.
    const datesOnly = dates, baseOnly = [...base];
    if (q.carrier) { base.push(q.carrier.toUpperCase()); dates += ` AND ${CHAT_CARRIER_SQL} = $${base.length}`; }
    let params: unknown[] = [...base];
    let where = dates;
    if (q.stage) {
      params.push(q.stage);
      where += ` AND ${STAGE} = $${params.length}`;
    }
    // «cancelado» es una bandeja aparte: todos los cancelados, tengan o no un aviso pendiente.
    if (q.ball === 'cancelado') where += ` AND o.status = 'cancelado'`;
    else if (q.ball === 'devolucion') where += ` AND ${RETURN} AND o.return_received_at IS NULL`;
    else if (q.ball === 'rectificada') where += ` AND o.return_received_at IS NOT NULL`;
    // Novedades: lo dice el pedido o lo dice la guía en Hoko. Es lo que baja el botón «Descargar novedades».
    else if (q.ball === 'novedad') where += ` AND ${NOVELTY}`;
    else if (q.ball === 'quieta') where += ` AND ${QUIET_SQL}`;
    // Bandejas de gestión: lo que el equipo apartó al revisar. Un pedido que ya se cerró sale solo de la lista.
    else if (q.ball === 'modificacion' || q.ball === 'nuevo_intento') where += ` AND o.review_tag = '${q.ball}' AND o.status NOT IN ${FINAL}`;
    else if (q.ball) {
      params.push(q.ball);
      where += ` AND ${BALL} = $${params.length}`;
    }
    if (q.q) {
      // Buscar es para encontrar un pedido, esté donde esté: se mira en todos, sin la bandeja, el estado ni las fechas elegidas.
      // El celular y la guía se comparan solo por sus números, así da igual escribirlos con +57, espacios o guiones.
      params = [req.ctx.companyId, `%${q.q.toLowerCase()}%`];
      let match = `lower(o.customer_name) LIKE $2 OR o.phone LIKE $2 OR lower(o.code) LIKE $2 OR lower(o.tracking_number) LIKE $2`;
      const digits = q.q.replace(/\D/g, '').replace(/^57(?=\d{10}$)/, '');
      if (digits.length >= 4) {
        params.push(`%${digits}%`);
        match += ` OR regexp_replace(o.phone, '\\D', '', 'g') LIKE $3 OR regexp_replace(o.tracking_number, '\\D', '', 'g') LIKE $3 OR o.operator_ref LIKE $3`;
      }
      where = ` AND (${match})`;
    }
    // Descarga en Excel de los pedidos que cumplen el filtro actual (bandeja, estado de la guía, fechas y búsqueda).
    if (q.format === 'xlsx') {
      const { rows: list } = await db.query<{
        code: string; customer_name: string; phone: string; address: string; city: string; carrier: string; tracking_number: string; operator_ref: string; operator_state: string;
        status: string; items: { name?: string; qty?: number }[]; total: number; created_at: Date; confirmed_at: Date | null; incident: string | null;
        review_tag: string; review_note: string; review_by: string; guide_platform: string; guide_platform_at: Date | null;
        novelty_handled_at: Date | null; novelty_solution: string;
        choice: string | null; incident_at: Date | null; said: string | null; said_at: Date | null;
      }>(
        `SELECT o.code, o.customer_name, o.phone, o.address, o.city, o.carrier, o.tracking_number, o.operator_ref, o.operator_state, o.status, o.items, o.total, o.created_at, o.confirmed_at, o.review_tag, o.review_note, o.review_by, o.guide_platform, o.guide_platform_at, o.novelty_handled_at, o.novelty_solution,
                nullif(n.incident, '') AS incident, n.choice, n.incident_at, d.said, d.said_at
           FROM hermes_orders o
           ${NOVELTY_JOINS}
          WHERE o.company_id = $1 ${where} ORDER BY ${q.ball === 'quieta' ? 'o.guide_platform_at' : 'o.created_at DESC'} LIMIT 5000`,
        params,
      );
      const tz = req.ctx.company.timezone;
      // Fecha y hora local como las guarda Excel (días desde 1899-12-30, con la hora en la fracción).
      const when = (d: Date | null): Cell => { if (!d) return null; const p = localParts(tz, new Date(d)); return { datetime: Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 86_400_000 + 25569) * 1e5) / 1e5 }; };
      // En las bandejas de gestión el Excel dice además qué se pide, la nota de quien revisó y quién fue.
      const managing = !q.q && (q.ball === 'modificacion' || q.ball === 'nuevo_intento');
      // En «Guías quietas», para reclamarle a la transportadora: desde cuándo no se mueve y cuántos días lleva.
      const quiet = !q.q && q.ball === 'quieta';
      // En «Descargar novedades»: qué respondió el cliente y dónde va la guía ahora, para no abrir los pedidos de a uno.
      const novelty = !q.q && (q.ball === 'novedad' || q.stage === 'novedad');
      const sheet: Cell[][] = [['Número de guía', 'ID del pedido', 'Qué contiene', 'Cantidad', 'Nombre del comprador', 'Teléfono', 'Dirección', 'Ciudad', 'Transportadora', 'Estado de la guía', 'Fecha de creación', 'Fecha de confirmación', 'Total', ...(managing ? ['Qué se pide', 'Nota', 'Revisó'] : []), ...(quiet ? ['Días sin moverse', 'Sin moverse desde'] : []), ...(novelty ? ['Respuesta del cliente', 'Último mensaje del cliente', 'Fecha de ese mensaje', 'Estado actual en la transportadora', 'En ese estado desde', 'Gestionada', 'Solución', 'Fecha de gestión', 'Solicitud', 'Falta por hacer'] : [])]];
      for (const o of list) {
        const items = Array.isArray(o.items) ? o.items : [];
        // Con una novedad, lo que dijo la transportadora es más útil que el estado genérico.
        const guide = hokoStateLabel(o.operator_state) || ORDER_LABEL[o.status] || o.status;
        const state = quiet ? o.guide_platform : (o.status === 'novedad' || o.operator_state === '6') && o.incident ? o.incident : guide;
        const digits = o.phone.replace(/\D/g, '');
        sheet.push([
          o.tracking_number, o.operator_ref || o.code,
          items.map((i) => `${i.qty ?? 1} ${i.name ?? ''}`.trim()).join(' + '),
          items.reduce((n, i) => n + (Number(i.qty) || 1), 0) || null,
          o.customer_name, digits ? `+${digits}` : '',
          o.address,
          o.city, o.carrier.toUpperCase(), state, when(o.created_at), when(o.confirmed_at), Number(o.total) || 0,
          ...(managing ? [REVIEW_LABEL[o.review_tag] ?? '', o.review_note, o.review_by] : []),
          ...(quiet ? [o.guide_platform_at ? Math.floor((Date.now() - new Date(o.guide_platform_at).getTime()) / 86_400_000) : null, when(o.guide_platform_at)] : []),
          ...(novelty ? [ANSWER_LABEL[answerOf(o)], oneLine(o.said), when(o.said_at), guideNow(o), when(guideSince(o)), { '': 'No', si: 'Sí', volvio: 'Sí, pero volvió a salir' }[handledState(o)], o.novelty_solution, when(o.novelty_handled_at), requestOf(o).request, requestOf(o).pending] : []),
        ]);
      }
      const NAME: Record<string, string> = { quieta: 'guias-quietas', novedad: 'novedad-logistica', devolucion: 'devolucion', rectificada: 'devoluciones-rectificadas', modificacion: 'para-modificacion', nuevo_intento: 'nuevo-intento', persona: 'te-toca', cliente: 'esperando-al-cliente', proceso: 'en-curso', cancelado: 'cancelados', cerrado: 'cerrados' };
      const what = NAME[q.stage ?? ''] ?? (q.stage || NAME[q.ball ?? ''] || q.ball || 'todos');
      const byCarrier = q.carrier && !q.q ? `-${q.carrier.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : '';
      const today = localParts(tz, new Date());
      const stamp = `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`;
      return reply
        .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('content-disposition', `attachment; filename="pedidos-${what}${byCarrier}-${stamp}.xlsx"`)
        .header('x-hermes-count', String(list.length))
        .send(buildXlsx('Pedidos', sheet));
    }
    const [rows, counts, stages, carriers] = await Promise.all([
      db.query(
        `SELECT o.id, o.code, o.customer_name AS "customerName", o.phone, o.city, o.status, o.awaiting, o.attention, o.attention_reason AS "attentionReason",
                o.bot_paused AS "botPaused", o.taken_by AS "takenBy", o.total, o.tracking_number AS "trackingNumber", ${BALL} AS ball, ${STAGE} AS stage, o.created_at AS "createdAt", ${RETURN} AS "isReturn", o.return_received_at AS "returnReceivedAt", o.return_received_by AS "returnReceivedBy", o.review_tag AS "reviewTag", o.review_note AS "reviewNote", CASE WHEN ${QUIET_SQL} THEN o.guide_platform_at END AS "quietSince", o.guide_platform AS "guidePlatform",
                CASE WHEN o.attention THEN o.attention_at WHEN o.awaiting IS NOT NULL THEN o.last_outbound_at END AS "waitingSince",
                (o.last_inbound_at IS NOT NULL AND (o.seen_at IS NULL OR o.last_inbound_at > o.seen_at)) AS unread,
                m.body AS "lastBody", m.direction AS "lastDirection", m.sender AS "lastSender", coalesce(m.created_at, o.created_at) AS "lastAt"
           FROM hermes_orders o
           LEFT JOIN LATERAL (SELECT body, direction, sender, created_at FROM hermes_messages WHERE order_id = o.id ORDER BY created_at DESC LIMIT 1) m ON true
          WHERE o.company_id = $1 ${where}
          ORDER BY ${q.ball === 'rectificada' ? 'o.return_received_at DESC' : q.ball === 'quieta' ? 'o.guide_platform_at' : 'o.attention DESC, CASE WHEN o.attention THEN o.attention_at END ASC NULLS LAST, coalesce(m.created_at, o.created_at) DESC'}
          LIMIT ${q.ball === 'devolucion' || q.ball === 'rectificada' || q.ball === 'quieta' ? 500 : 200}`,
        params,
      ),
      db.query(`SELECT ${BALL} AS ball, count(*)::int AS n FROM hermes_orders o WHERE o.company_id = $1 ${dates} GROUP BY 1
                UNION ALL SELECT 'cancelado', count(*)::int FROM hermes_orders o WHERE o.company_id = $1 ${dates} AND o.status = 'cancelado'
                UNION ALL SELECT 'devolucion', count(*)::int FROM hermes_orders o WHERE o.company_id = $1 ${dates} AND ${RETURN} AND o.return_received_at IS NULL
                UNION ALL SELECT 'rectificada', count(*)::int FROM hermes_orders o WHERE o.company_id = $1 ${dates} AND o.return_received_at IS NOT NULL
                UNION ALL SELECT 'novedad', count(*)::int FROM hermes_orders o WHERE o.company_id = $1 ${dates} AND ${NOVELTY}
                UNION ALL SELECT 'quieta', count(*)::int FROM hermes_orders o WHERE o.company_id = $1 ${dates} AND ${QUIET_SQL}
                UNION ALL SELECT o.review_tag, count(*)::int FROM hermes_orders o WHERE o.company_id = $1 ${dates} AND o.review_tag <> '' AND o.status NOT IN ${FINAL} GROUP BY 1`, base),
      db.query(`SELECT ${STAGE} AS stage, count(*)::int AS n FROM hermes_orders o WHERE o.company_id = $1 ${dates} AND o.operator_ref <> '' GROUP BY 1`, base),
      db.query<{ carrier: string; n: number }>(`SELECT ${CHAT_CARRIER_SQL} AS carrier, count(*)::int AS n FROM hermes_orders o WHERE o.company_id = $1 ${datesOnly} AND o.status <> 'cancelado' GROUP BY 1`, baseOnly),
    ]);
    const carrierLabel = (c: string) => (c === 'HOKO' ? 'Hoko' : c === 'SIN' ? 'Sin transportadora' : CARRIER_NAMES[c] ?? c.charAt(0) + c.slice(1).toLowerCase());
    return {
      serverTime: new Date(), chats: rows.rows, counts: Object.fromEntries(counts.rows.map((c) => [c.ball, c.n])), stages: Object.fromEntries(stages.rows.filter((c) => c.stage).map((c) => [c.stage, c.n])),
      carriers: carriers.rows.sort((a, b) => (a.carrier === 'SIN' ? 1 : b.carrier === 'SIN' ? -1 : b.n - a.n)).map((c) => ({ value: c.carrier, label: carrierLabel(c.carrier), n: c.n })),
    };
  });

  /**
   * Al revisar un chat, se aparta el pedido en una bandeja de gestión (para modificación o para pedir nuevo intento)
   * o se saca de ella. Apartarlo cuenta como atendido: sale de «Te toca».
   */
  app.post('/api/hermes/orders/:id/review', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ tag: z.enum(['modificacion', 'nuevo_intento', '']), note: z.string().trim().max(300).default('') }), req.body);
    const o = await loadOrder(req.ctx, id);
    if (!b.tag) {
      await db.query(`UPDATE hermes_orders SET review_tag = '', review_note = '', review_by = '', review_at = NULL, updated_at = now() WHERE id = $1`, [id]);
      await bot.logEvent(o, 'gestion_retirada', '', req.ctx.name);
      return { ok: true };
    }
    await db.query(`UPDATE hermes_orders SET review_tag = $2, review_note = $3, review_by = $4, review_at = now(), attention = false, attention_reason = '', updated_at = now() WHERE id = $1`, [id, b.tag, b.note, req.ctx.name]);
    await bot.logEvent(o, 'gestion', `${REVIEW_LABEL[b.tag]}${b.note ? `: ${b.note}` : ''}`, req.ctx.name);
    return { ok: true };
  });

  /** Vacía una bandeja de gestión cuando ya se le pasó la lista a la transportadora. */
  app.post('/api/hermes/review/clear', guard('admin', 'supervisor'), async (req) => {
    const b = parse(z.object({ tag: z.enum(['modificacion', 'nuevo_intento']) }), req.body);
    const r = await db.query(`UPDATE hermes_orders SET review_tag = '', review_note = '', review_by = '', review_at = NULL, updated_at = now() WHERE company_id = $1 AND review_tag = $2 RETURNING id`, [req.ctx.companyId, b.tag]);
    await auditBy(req.ctx, { action: 'hermes.gestion_vaciada', entityType: 'empresa', entityId: req.ctx.companyId, summary: `Vació la bandeja «${REVIEW_LABEL[b.tag]}» (${r.rows.length} pedidos)` });
    return { ok: true, cleared: r.rows.length };
  });

  /** Marca la conversación como vista por el equipo. */
  app.post('/api/hermes/orders/:id/seen', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    await loadOrder(req.ctx, id);
    await db.query(`UPDATE hermes_orders SET seen_at = now() WHERE id = $1`, [id]);
    return { ok: true };
  });

  /** Tomar la conversación (pausa el bot en ese pedido) o devolverla al bot. */
  app.post('/api/hermes/orders/:id/takeover', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ paused: z.boolean() }), req.body);
    const o = await loadOrder(req.ctx, id);
    await bot.setBotPaused(o, b.paused, req.ctx.name);
    return { ok: true };
  });

  /** Vuelve a enviar la solicitud de confirmación (p. ej. tras hablar con el cliente). */
  app.post('/api/hermes/orders/:id/resend-confirmation', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const o = await loadOrder(req.ctx, id);
    if (o.status !== 'por_confirmar') throw badRequest('Solo se puede reenviar mientras el pedido está por confirmar.');
    await bot.startConfirmation(o);
    await db.query(`UPDATE hermes_orders SET attention = false, attention_reason = '', updated_at = now() WHERE id = $1`, [id]);
    return { ok: true };
  });

  // ───────── Bandeja de novedades ─────────
  app.get('/api/hermes/incidents', guard('admin', 'supervisor'), async (req) => {
    const { rows } = await db.query(
      `SELECT i.id, i.type, i.description, i.status, i.customer_choice AS "customerChoice", i.resolution, i.created_at AS "createdAt", i.resolved_at AS "resolvedAt",
              o.id AS "orderId", o.code, o.customer_name AS "customerName", o.city, o.carrier, o.tracking_number AS "trackingNumber", o.address
         FROM hermes_incidents i JOIN hermes_orders o ON o.id = i.order_id
        WHERE i.company_id = $1 ORDER BY (i.status IN ('resuelta', 'devolucion')), i.created_at DESC LIMIT 200`,
      [req.ctx.companyId],
    );
    return { incidents: rows, labels: bot.INCIDENT_LABEL };
  });

  // ───────── Panel ─────────
  app.get('/api/hermes/panel', guard('admin', 'supervisor'), async (req) => {
    const q = parse(z.object({ days: z.coerce.number().int().min(1).max(180).default(30) }), req.query);
    const args = [req.ctx.companyId, String(q.days)];
    const since = `o.company_id = $1 AND o.created_at >= now() - ($2 || ' days')::interval`;
    const agg = `count(*)::int AS total,
      (count(*) FILTER (WHERE o.confirmed_at IS NOT NULL))::int AS confirmed,
      (count(*) FILTER (WHERE o.dispatched_at IS NOT NULL))::int AS dispatched,
      (count(*) FILTER (WHERE o.status = 'entregado'))::int AS delivered,
      (count(*) FILTER (WHERE o.status = 'devuelto'))::int AS returned,
      (count(*) FILTER (WHERE o.status = 'cancelado'))::int AS cancelled,
      coalesce(sum(o.total) FILTER (WHERE o.status = 'entregado'), 0)::bigint AS "deliveredValue"`;
    const [totals, bySeller, byCity, byCarrier, byIncident, messages, timing, byOperator] = await Promise.all([
      db.query(`SELECT ${agg}, (count(*) FILTER (WHERE o.status = 'por_confirmar'))::int AS pending, (count(*) FILTER (WHERE o.attention))::int AS attention FROM hermes_orders o WHERE ${since}`, args),
      db.query(`SELECT coalesce(u.name, 'Sin atribuir') AS name, ${agg} FROM hermes_orders o LEFT JOIN core_users u ON u.id = o.seller_user_id WHERE ${since} GROUP BY 1 ORDER BY count(*) DESC LIMIT 30`, args),
      db.query(`SELECT o.city AS name, ${agg} FROM hermes_orders o WHERE ${since} GROUP BY 1 ORDER BY count(*) DESC LIMIT 12`, args),
      db.query(`SELECT o.carrier AS name, ${agg} FROM hermes_orders o WHERE ${since} AND o.carrier <> '' GROUP BY 1 ORDER BY count(*) DESC LIMIT 12`, args),
      db.query(
        `SELECT i.type, count(*)::int AS total, (count(*) FILTER (WHERE i.status = 'resuelta'))::int AS resolved, (count(*) FILTER (WHERE i.status = 'devolucion'))::int AS returned
           FROM hermes_incidents i JOIN hermes_orders o ON o.id = i.order_id WHERE ${since} GROUP BY i.type ORDER BY count(*) DESC`,
        args,
      ),
      db.query(`SELECT (count(*) FILTER (WHERE m.direction = 'out'))::int AS sent, (count(*) FILTER (WHERE m.direction = 'in'))::int AS received FROM hermes_messages m WHERE m.company_id = $1 AND m.created_at >= now() - ($2 || ' days')::interval`, args),
      db.query(`SELECT round(avg(extract(epoch FROM (o.confirmed_at - o.created_at)) / 60))::int AS "minutesToConfirm" FROM hermes_orders o WHERE ${since} AND o.confirmed_at IS NOT NULL`, args),
      db.query(`SELECT op.name AS name, ${agg} FROM hermes_orders o JOIN hermes_operators op ON op.id = o.operator_id WHERE ${since} GROUP BY 1 ORDER BY count(*) DESC LIMIT 12`, args),
    ]);
    const num = (r: Record<string, unknown>) => ({ ...r, deliveredValue: Number(r.deliveredValue ?? 0) });
    return {
      days: q.days,
      totals: num(totals.rows[0]),
      bySeller: bySeller.rows.map(num),
      byCity: byCity.rows.map(num),
      byCarrier: byCarrier.rows.map(num),
      byOperator: byOperator.rows.map(num),
      byIncident: byIncident.rows.map((r) => ({ ...r, label: bot.INCIDENT_LABEL[r.type] ?? r.type })),
      messages: messages.rows[0],
      minutesToConfirm: timing.rows[0]?.minutesToConfirm ?? null,
    };
  });

  // ───────── Ajustes ─────────
  app.get('/api/hermes/settings', guard('admin', 'supervisor'), async (req) => ({ settings: await bot.settingsOf(req.ctx.companyId) }));

  app.put('/api/hermes/settings', guard('admin'), async (req) => {
    const b = parse(z.object({ reminderMinutes: z.array(z.number().int().min(5).max(2880)).max(4), escalateMinutes: z.number().int().min(15).max(4320), noReplyAction: z.enum(['persona', 'confirmar']).default('persona'), confirmationMode: z.enum(['obligatoria', 'informativa', 'ninguna']).optional(), botName: z.string().trim().max(30).regex(/^[\p{L} .'-]*$/u, 'el nombre solo puede llevar letras').default('') }), req.body);
    const before = await bot.settingsOf(req.ctx.companyId);
    // Pedirle confirmación al cliente frena las guías: solo lo activa quien opera OLYMPO.
    if (b.confirmationMode === 'obligatoria' && before.confirmationMode !== 'obligatoria' && !req.ctx.isPlatformAdmin) throw forbidden('Pedirle confirmación al cliente no está disponible por ahora.');
    await db.query(
      `INSERT INTO hermes_settings (company_id, reminder_minutes, escalate_minutes, bot_name, no_reply_action, confirmation_mode) VALUES ($1, $2::jsonb, $3, $4, $5, $6)
       ON CONFLICT (company_id) DO UPDATE SET reminder_minutes = EXCLUDED.reminder_minutes, escalate_minutes = EXCLUDED.escalate_minutes, bot_name = EXCLUDED.bot_name, no_reply_action = EXCLUDED.no_reply_action, confirmation_mode = EXCLUDED.confirmation_mode`,
      [req.ctx.companyId, JSON.stringify(b.reminderMinutes), b.escalateMinutes, b.botName, b.noReplyAction, b.confirmationMode ?? before.confirmationMode],
    );
    await auditBy(req.ctx, { action: 'hermes.ajustes', entityType: 'empresa', entityId: req.ctx.companyId, summary: 'Cambió los ajustes de Hermes', metadata: { antes: before, despues: b } });
    return { ok: true };
  });

  /**
   * Simulador: hace de cliente respondiendo al bot. Solo disponible en modo simulado.
   * Cuando haya un número real conectado, estas respuestas llegarán por el webhook del canal.
   */
  app.post('/api/hermes/orders/:id/simulate-reply', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ text: z.string().trim().max(500).optional(), payload: z.string().max(30).optional() }), req.body);
    if (!b.text && !b.payload) throw badRequest('Escribe un texto o elige un botón.');
    const settings = await bot.settingsOf(req.ctx.companyId);
    if (settings.driver !== 'simulado') throw forbidden('El simulador solo está disponible en modo simulado.');
    const o = await loadOrder(req.ctx, id);
    // Al pulsar un botón, en la conversación se muestra su texto (como lo vería el cliente), no el código interno.
    let text = b.text;
    if (b.payload && !text) {
      const last = await db.query(`SELECT buttons FROM hermes_messages WHERE order_id = $1 AND direction = 'out' AND jsonb_array_length(buttons) > 0 ORDER BY created_at DESC LIMIT 1`, [id]);
      text = (last.rows[0]?.buttons as { label: string; payload: string }[] | undefined)?.find((x) => x.payload === b.payload)?.label;
    }
    await bot.handleInbound(req.ctx.companyId, o.phone, { text, payload: b.payload });
    return { ok: true };
  });

  /** Fuerza la revisión de recordatorios (la tarea corre sola cada minuto). */
  app.post('/api/hermes/run-reminders', guard('admin'), async () => {
    await bot.runReminders();
    return { ok: true };
  });
}
