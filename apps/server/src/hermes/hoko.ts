// Hermes · conector de Hoko. Hoko envía un aviso («Reporte de actualización de guía») cada vez que
// se crea o cambia una guía: trae el número de orden, la guía, el estado y el teléfono del cliente.
// Con eso Hermes encuentra el pedido (solo por teléfono), guarda la guía y mueve el estado.
// Referencia: https://hoko.com.co/api-documentation · modelos GuideWebhookPayload y GuideState.
import { db } from '../db/db.ts';
import * as bot from './bot.ts';
import * as hokoApi from './hoko-api.ts';

export interface HokoOperator { id: string; company_id: string; name: string; carrier: string }

/** Qué significa para Hermes cada estado de guía de Hoko. Un valor desconocido se trata como en tránsito. */
type Step = 'espera' | 'transito' | 'reparto' | 'oficina' | 'novedad' | 'entregado' | 'devuelto' | 'aviso';
/** Estados en los que el pedido todavía espera su guía. */
const WAITING = ['confirmado', 'por_confirmar'];
/** Cómo llama Hoko a un estado de guía («En Novedad», «En Reparto»…). Vacío si no se conoce. */
export const hokoStateLabel = (state: string | number): string => STATES[Number(state)]?.label ?? '';

const STATES: Record<number, { step: Step; label: string; note?: string }> = {
  0: { step: 'aviso', label: 'Cancelada', note: 'Hoko canceló la guía de este pedido' },
  1: { step: 'espera', label: 'Activa' },
  2: { step: 'transito', label: 'Despachada' },
  3: { step: 'entregado', label: 'Entregada' },
  4: { step: 'aviso', label: 'Siniestro', note: 'La transportadora reportó un siniestro con este envío' },
  5: { step: 'espera', label: 'Generada' },
  6: { step: 'novedad', label: 'En Novedad' },
  7: { step: 'reparto', label: 'En Reparto' },
  8: { step: 'transito', label: 'En Bodega' },
  9: { step: 'transito', label: 'Transito' },
  10: { step: 'oficina', label: 'Reclamar Oficina' },
  11: { step: 'devuelto', label: 'Devolución' },
  13: { step: 'espera', label: 'En Proceso' },
  15: { step: 'transito', label: 'En espera de ruta doméstica' },
  17: { step: 'entregado', label: 'Pagado' },
  18: { step: 'aviso', label: 'Error por Saldo', note: 'Hoko no pudo generar la guía por saldo insuficiente' },
  19: { step: 'aviso', label: 'Transito Devolución', note: 'El envío va de regreso en devolución' },
  20: { step: 'devuelto', label: 'Devolución Cobrado' },
};

/** Tipo de novedad de Hermes según el texto que da la transportadora. */
function incidentType(text: string): string {
  const t = text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
  if (/direcci|nomenclatura|no existe/.test(t)) return 'direccion';
  if (/rehus|rechaz|no quiere|no recibe/.test(t)) return 'rehusado';
  if (/ausente|no se encuentra|cerrado|nadie|no hay quien/.test(t)) return 'ausente';
  if (/telefono|no contesta|celular/.test(t)) return 'telefono';
  if (/zona|cobertura|dificil acceso/.test(t)) return 'zona';
  return 'otro';
}

const text = (v: unknown, max: number): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');

const cop = (n: number) => `$${n.toLocaleString('es-CO')}`;

/**
 * Compara el valor que Hermes le dice al cliente con el de la orden en Hoko. Se hace una sola vez por pedido,
 * cuando ya está enlazado. Si no coinciden no se corrige nada: queda en «Te toca» para que una persona decida.
 */
export async function checkOrderValue(op: { id: string; name: string }, orderId: string): Promise<void> {
  const o = (await db.query<bot.Order & { operator_ref: string; operator_total_at: Date | null }>(`SELECT * FROM hermes_orders WHERE id = $1`, [orderId])).rows[0];
  if (!o || !o.operator_ref || o.operator_total_at) return;
  let res: { value: number | null; credit: boolean };
  try {
    res = await hokoApi.orderValue(op.id, o.operator_ref);
  } catch (err) {
    // Sin cuenta conectada, sin conexión, sesión o límite: se reintenta con el siguiente aviso de esa guía.
    if (!(err instanceof hokoApi.HokoError) || [0, 401, 429].includes(err.status)) return;
    res = { value: null, credit: false };
  }
  // Solo el primero que llega avisa: dos avisos seguidos de la misma guía no deben repetir la alerta.
  const first = await db.query(`UPDATE hermes_orders SET operator_total = $2, operator_total_at = now() WHERE id = $1 AND operator_total_at IS NULL RETURNING id`, [o.id, res.value]);
  if (!first.rows.length || res.value === null || res.credit || o.payment === 'pagado' || res.value === Number(o.total)) return;
  const now = await bot.getOrder(o.company_id, o.id);
  if (!now || ['entregado', 'devuelto', 'cancelado'].includes(now.status)) return;
  await bot.setAttention(now, `El valor no coincide con ${op.name}: en Hermes el pedido vale ${cop(Number(o.total))} y la orden ${o.operator_ref} suma ${cop(res.value)}. Al cliente se le está diciendo el de Hermes: revisa cuál es el correcto`);
}

type Row = bot.Order & { operator_id: string | null; operator_ref: string; operator_state: string };

/** Procesa un aviso de guía. Devuelve qué hizo, que es también lo que queda en el registro. */
export async function handleGuideEvent(op: HokoOperator, raw: unknown): Promise<string> {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const ref = text(p.order_id, 24);
  const number = text(p.number, 60);
  const stateNum = Number(p.last_state);
  const state = Number.isInteger(stateNum) && stateNum >= 0 ? stateNum : NaN;
  const phone = bot.normalizePhone(text(p.phone, 25));
  const meaning = STATES[state] ?? { step: 'transito' as Step, label: text(p.last_state_name, 60) || `Estado ${text(p.last_state, 10)}` };
  const histories = Array.isArray(p.guide_histories) ? p.guide_histories : [];
  const lastDescription = text((histories[0] as Record<string, unknown> | undefined)?.description, 300);

  let order: Row | null = null;
  const record = async (result: string) => {
    await db.query(
      `INSERT INTO hermes_operator_events (company_id, operator_id, external_ref, guide_number, state, state_name, phone, order_id, result) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [op.company_id, op.id, ref, number, Number.isNaN(state) ? '' : String(state), meaning.label, phone, order?.id ?? null, result],
    );
    await db.query(`UPDATE hermes_operators SET last_event_at = now() WHERE id = $1`, [op.id]);
    return result;
  };
  if (!ref || Number.isNaN(state)) return record('Aviso incompleto: sin número de orden o sin estado.');

  // 1. El pedido ya está enlazado con esa orden de Hoko.
  order = (await db.query<Row>(`SELECT * FROM hermes_orders WHERE company_id = $1 AND operator_id = $2 AND operator_ref = $3 LIMIT 1`, [op.company_id, op.id, ref])).rows[0] ?? null;
  // 2. Primera vez: se busca por el teléfono del cliente entre los pedidos confirmados sin orden enlazada.
  if (!order) {
    if (phone.length < 10) return record('El aviso no trae un teléfono válido para buscar el pedido.');
    const { rows } = await db.query<Row>(
      `SELECT * FROM hermes_orders WHERE company_id = $1 AND phone = $2 AND status IN ('confirmado', 'por_confirmar') AND operator_ref = '' AND (operator_id IS NULL OR operator_id = $3) ORDER BY created_at`,
      [op.company_id, phone, op.id],
    );
    if (rows.length > 1) return record(`Hay ${rows.length} pedidos abiertos con ese teléfono (${rows.map((r) => r.code).join(', ')}): enlázalo a mano.`);
    if (!rows.length) {
      const other = (await db.query<{ code: string; status: string }>(
        `SELECT code, status FROM hermes_orders WHERE company_id = $1 AND phone = $2 AND status NOT IN ('entregado', 'devuelto', 'cancelado') ORDER BY created_at DESC LIMIT 1`,
        [op.company_id, phone],
      )).rows[0];
      if (other) return record(`El pedido ${other.code} de ese teléfono ya tiene otra guía o es de otro operador.`);
      return record('No hay un pedido pendiente de guía con ese teléfono.');
    }
    order = rows[0];
    await db.query(`UPDATE hermes_orders SET operator_id = $2, operator_ref = $3, updated_at = now() WHERE id = $1`, [order.id, op.id, ref]);
    await bot.logEvent(order, 'operador_asignado', `Enlazado con la orden ${ref} de ${op.name}`, op.name);
  }

  void checkOrderValue(op, order.id).catch(() => undefined);
  // Hoko repite avisos con el mismo estado: solo se actúa cuando cambia.
  if (order.operator_state === String(state)) return record('Sin cambios: ese estado ya estaba registrado.');
  // Si el paquete ya salió de la oficina, se dejan de enviar los recordatorios de oficina.
  await db.query(`UPDATE hermes_orders SET operator_state = $2, office_at = CASE WHEN $2 = '10' THEN office_at ELSE NULL END WHERE id = $1`, [order.id, String(state)]);
  if (['entregado', 'devuelto', 'cancelado'].includes(order.status)) return record(`El pedido ya estaba cerrado (${order.status}); no se cambió.`);

  const fresh = async () => (await bot.getOrder(op.company_id, order!.id))!;
  const carrier = op.carrier || op.name;
  /** Si el pedido aún no figura despachado, se despacha con la guía (y el bot se la envía al cliente). */
  const ensureDispatched = async (): Promise<bot.Order | null> => {
    let o = await fresh();
    if (WAITING.includes(o.status)) {
      if (!number) return null;
      // La guía ya existe: se envía aunque el cliente no haya respondido la confirmación.
      if (o.status === 'por_confirmar') await bot.logEvent(o, 'confirmado', 'Se despacha sin esperar la confirmación: el operador ya generó la guía', op.name);
      await bot.dispatch(o, { carrier, trackingNumber: number, trackingUrl: '' }, op.name);
      o = await fresh();
    }
    return o;
  };

  switch (meaning.step) {
    case 'espera': {
      // Con la guía ya generada el cliente la recibe de una vez, sin esperar a que la transportadora la recoja.
      if (!number) return record(`Guía en preparación (${meaning.label}): se avisará al cliente cuando tenga número.`);
      const was = order.status;
      await ensureDispatched();
      return record(WAITING.includes(was) ? `Guía ${number} generada: se le envió al cliente.` : `${meaning.label}: sin cambio para el cliente.`);
    }
    case 'transito': {
      const was = order.status;
      const o = await ensureDispatched();
      if (!o) return record('El aviso no trae número de guía: no se pudo despachar.');
      return record(WAITING.includes(was) ? `Despachado con la guía ${number}.` : `${meaning.label}: sin cambio para el cliente.`);
    }
    case 'reparto': {
      const o = await ensureDispatched();
      if (!o) return record('El aviso no trae número de guía: no se pudo despachar.');
      if (o.status === 'despachado' || o.status === 'novedad') await bot.outForDelivery(o, op.name);
      return record('En reparto.');
    }
    case 'oficina': {
      const o = await ensureDispatched();
      if (!o) return record('El aviso no trae número de guía: no se pudo despachar.');
      if (await bot.readyForPickup(o, op.name)) return record('En oficina: se le avisó al cliente para que lo reclame.');
      // Sin plantilla aprobada el cliente no se entera: que lo vea una persona.
      await bot.setAttention(await fresh(), `${op.name}: el paquete está en la oficina de la transportadora y no se le pudo avisar al cliente`);
      return record('En oficina: no se pudo avisar al cliente; quedó para que una persona lo revise.');
    }
    case 'novedad': {
      const o = await ensureDispatched();
      if (!o) return record('El aviso no trae número de guía: no se pudo despachar.');
      if (o.status === 'despachado' || o.status === 'en_reparto') {
        await bot.reportIncident(o, incidentType(lastDescription), lastDescription, op.name);
        return record(`Novedad reportada${lastDescription ? `: ${lastDescription}` : ''}.`);
      }
      return record('Novedad: el pedido ya tenía una novedad abierta.');
    }
    case 'entregado': {
      const o = await ensureDispatched();
      if (!o) return record('El aviso no trae número de guía: no se pudo marcar.');
      await bot.delivered(o, op.name);
      return record('Entregado.');
    }
    case 'devuelto': {
      const o = await ensureDispatched();
      if (!o) return record('El aviso no trae número de guía: no se pudo marcar.');
      await bot.returned(o, op.name);
      return record('Devuelto.');
    }
    case 'aviso': {
      // Estados que una persona debe mirar: no se le escribe al cliente.
      const o = state === 0 || state === 18 ? await fresh() : (await ensureDispatched()) ?? (await fresh());
      await bot.setAttention(o, `${op.name}: ${meaning.note ?? meaning.label}`);
      return record(`${meaning.label}: se marcó para que una persona lo revise.`);
    }
  }
}

/**
 * Pedidos ya enlazados a una orden del operador cuya guía se conoce pero que siguen sin despachar
 * (el aviso llegó cuando la guía todavía no se enviaba al generarse, o el envío falló). Se ponen al día.
 */
export async function dispatchLinkedGuides(): Promise<void> {
  const { rows } = await db.query<{ id: string; company_id: string; guide: string; carrier: string; name: string }>(
    `SELECT o.id, o.company_id, op.carrier, op.name,
            (SELECT e.guide_number FROM hermes_operator_events e WHERE e.operator_id = o.operator_id AND e.external_ref = o.operator_ref AND e.guide_number <> '' ORDER BY e.at DESC LIMIT 1) AS guide
       FROM hermes_orders o JOIN hermes_operators op ON op.id = o.operator_id
      WHERE o.status IN ('confirmado', 'por_confirmar') AND o.operator_ref <> '' AND o.tracking_number = '' AND o.operator_state IN ('1', '5', '13')
      ORDER BY o.updated_at LIMIT 50`,
  );
  for (const r of rows) {
    if (!r.guide) continue;
    const o = await bot.getOrder(r.company_id, r.id);
    if (o && WAITING.includes(o.status)) await bot.dispatch(o, { carrier: r.carrier || r.name, trackingNumber: r.guide, trackingUrl: '' }, r.name);
  }
  await recoverUnmatchedGuides();
}

/**
 * Avisos de guía que no encontraron pedido cuando llegaron (por ejemplo, porque el pedido aún esperaba la
 * confirmación del cliente). El operador no los repite hasta que la guía cambia de estado, así que se reintentan aquí.
 * Solo se toma el último aviso de cada orden, de los últimos 3 días, con guía aún sin entregar ni devolver.
 */
async function recoverUnmatchedGuides(): Promise<void> {
  const { rows } = await db.query<{ id: string; company_id: string; operator_id: string; external_ref: string; guide_number: string; state: string; phone: string; at: Date; carrier: string; name: string }>(
    `SELECT DISTINCT ON (e.operator_id, e.external_ref) e.id, e.company_id, e.operator_id, e.external_ref, e.guide_number, e.state, e.phone, op.carrier, op.name,
            (SELECT min(f.at) FROM hermes_operator_events f WHERE f.operator_id = e.operator_id AND f.external_ref = e.external_ref) AS at
       FROM hermes_operator_events e JOIN hermes_operators op ON op.id = e.operator_id AND op.active
      WHERE e.at >= now() - interval '3 days' AND e.external_ref <> ''
        AND NOT EXISTS (SELECT 1 FROM hermes_orders o WHERE o.operator_id = e.operator_id AND o.operator_ref = e.external_ref)
      ORDER BY e.operator_id, e.external_ref, e.at DESC`,
  );
  let done = 0;
  for (const e of rows) {
    if (done >= 40) break;
    const step = STATES[Number(e.state)]?.step;
    if (!e.guide_number || e.phone.length < 10 || (step !== 'espera' && step !== 'transito')) continue;
    // El pedido debe ser de antes del primer aviso de esa orden o, como mucho, de las 24 horas siguientes (el equipo a veces genera
    // la guía en Hoko y sube el pedido después): así una guía vieja no se le pega a un pedido nuevo del mismo cliente.
    const found = await db.query<{ id: string }>(
      `SELECT id FROM hermes_orders WHERE company_id = $1 AND phone = $2 AND status IN ('confirmado', 'por_confirmar') AND operator_ref = '' AND tracking_number = ''
          AND (operator_id IS NULL OR operator_id = $3) AND created_at <= $4::timestamptz + interval '24 hours'`,
      [e.company_id, e.phone, e.operator_id, e.at],
    );
    if (found.rows.length !== 1) continue;
    const o = await bot.getOrder(e.company_id, found.rows[0].id);
    if (!o) continue;
    await db.query(`UPDATE hermes_orders SET operator_id = $2, operator_ref = $3, operator_state = $4, updated_at = now() WHERE id = $1`, [o.id, e.operator_id, e.external_ref, e.state]);
    await bot.logEvent(o, 'operador_asignado', `Enlazado con la orden ${e.external_ref} de ${e.name} (aviso recuperado)`, e.name);
    await bot.dispatch((await bot.getOrder(e.company_id, o.id))!, { carrier: e.carrier || e.name, trackingNumber: e.guide_number, trackingUrl: '' }, e.name);
    await db.query(`UPDATE hermes_operator_events SET order_id = $2, result = $3 WHERE id = $1`, [e.id, o.id, `Recuperado: despachado con la guía ${e.guide_number}.`]);
    void checkOrderValue({ id: e.operator_id, name: e.name }, o.id).catch(() => undefined);
    done++;
  }
}
