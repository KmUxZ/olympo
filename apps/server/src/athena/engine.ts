// Athena · motor de conversación: recibe el mensaje del cliente, consulta al cerebro y ejecuta lo que pida
// (guardar datos, crear el pedido en Hermes, pasar a una persona). Todo queda escrito en la conversación.
import { aiFor, noteKeyStatus } from '../core/ai-keys.ts';
import { db } from '../db/db.ts';
import { decryptSecret } from '../core/secrets.ts';
import * as pancake from '../hermes/pancake.ts';
import { normalizePhone, phoneProblem } from '../hermes/bot.ts';
import { checkAddress, composeAddress } from '../hermes/address.ts';
import { createOrder, inspectOrder, parseOrder } from '../hermes/routes.ts';
import { aiReady, complaintByWords, looksLikeComplaint, replyWithAI, replyWithScript } from './brain.ts';
import { MAX_SEEN_PHOTOS } from './brain.ts';
import { lightPhotos } from './light-photos.ts';
import type { CatalogPhoto, Knowledge, Tools, Turn } from './brain.ts';
import { categoriesOf, isMobile, missingForForm, nameProblem, contactPhoneProblem, sendSale } from './form-orders.ts';
import type { FormConfig } from './form-orders.ts';
import { FormError } from './gforms.ts';
import { differentProducts, hoursAgo, priorSale } from './sheet-check.ts';
/** Desde cuántas horas después de la venta anterior, otro producto cuenta como compra nueva. */
const NEW_PURCHASE_HOURS = Number(process.env.ATHENA_NEW_PURCHASE_HOURS ?? 12);
import { noteAI, recordSpend, spendOf, usageMeta } from './health.ts';
import { BASE_MODEL, pickModel } from './model-select.ts';
import { notify } from './alerts.ts';

export interface Conversation {
  id: string;
  company_id: string;
  phone: string;
  customer_name: string;
  is_test: boolean;
  /** Conversación real leída de Pancake en modo sombra: Athena prepara respuestas pero no se envía nada. */
  is_shadow: boolean;
  status: 'bot' | 'humano' | 'cerrada';
  closed_at?: Date | null;
  attention: boolean;
  /** Desde cuándo se vio en este chat la etiqueta de Pancake con la que Athena no responde. */
  quiet_at?: Date | null;
  draft: Draft;
  order_id: string | null;
  order_code: string;
  /** Enlace del anuncio desde el que escribió el cliente («fb.me/abc»), si llegó por uno. */
  ad_link: string;
  /** Conversación real que Athena atiende por WhatsApp: lo que responde se le envía al cliente. */
  is_live: boolean;
  /** Identificador de la conversación en Pancake. */
  external_id: string | null;
  /** Línea de WhatsApp por la que llegó. Las pruebas no tienen. */
  line_id: string | null;
  /** En vivo: desde cuándo cuenta la conversación. Lo anterior es de otra ocasión y Athena no lo toma como contexto. */
  live_from: Date | null;
  /** Cuándo se le confirmó su último pedido antes de esta conversación (un vendedor o Athena). Vacío = cliente nuevo. */
  prior_sale_at?: Date | null;
}
interface Draft { nombre?: string; direccion?: string; barrio?: string; ciudad?: string; departamento?: string; productos?: string; total?: number; indicaciones?: string; entrega?: 'domicilio' | 'oficina'; oficina?: string; categoria?: string; celular?: string; celular2?: string; /** Producto del catálogo que compra, por su nombre. */ producto_catalogo?: string }

export async function settingsOf(companyId: string) {
  const { rows } = await db.query(`SELECT * FROM athena_settings WHERE company_id = $1`, [companyId]);
  const r = rows[0] ?? {};
  return {
    enabled: (r.enabled as boolean) ?? false,
    driver: (r.driver as string) ?? 'simulado',
    assistantName: (r.assistant_name as string) ?? 'Athena',
    businessAbout: (r.business_about as string) ?? '',
    tone: (r.tone as string) ?? '',
    shippingPolicy: (r.shipping_policy as string) ?? '',
    paymentPolicy: (r.payment_policy as string) ?? '',
    extraRules: (r.extra_rules as string) ?? '',
    // Sin modelo escogido se usa el económico: el más caro nunca entra por descuido.
    model: (r.model as string) ?? BASE_MODEL,
    createOrders: (r.create_orders as boolean) ?? true,
    dataRequest: (r.data_request as string) ?? '',
    welcomeMessage: (r.welcome_message as string) ?? '',
    dailyBudgetUsd: Number(r.daily_budget_usd ?? 0) || 0,
    /** Segundos que espera tras un mensaje antes de responder. null = el valor por defecto del servidor. */
    replyWaitSeconds: r.reply_wait_seconds == null ? null : Number(r.reply_wait_seconds),
    shippingCost: Number(r.shipping_cost ?? 0) || 0,
    /** Envío para Bogotá cuando es distinto. null = el mismo de arriba para todas las ciudades. */
    shippingCostBogota: r.shipping_cost_bogota == null ? null : Number(r.shipping_cost_bogota),
    /** Lugares a los que no se envía, uno por renglón o separados por comas. */
    noCoverage: (r.no_coverage as string) ?? '',
    /** Lugares donde solo se entrega a domicilio: no se recoge en oficina. */
    homeOnly: (r.home_only as string) ?? '',
    /** Mensajes exactos para esos dos casos; {ciudad} se cambia por el lugar. Vacío = Athena lo dice con sus palabras. */
    noCoverageMessage: (r.no_coverage_message as string) ?? '',
    homeOnlyMessage: (r.home_only_message as string) ?? '',
    /** Desde qué total (productos + envío) el pedido se paga por adelantado. null = nunca. */
    prepayFrom: r.prepay_from == null ? null : Number(r.prepay_from),
    /** Modelo dinámico: en los turnos difíciles responde un modelo más capaz. Tope de turnos al día. */
    boostEnabled: (r.boost_enabled as boolean) ?? false,
    /** Un cliente que manda un audio pasa de una a una persona, sin pedirle que lo escriba. */
    audioToHuman: (r.audio_to_human as boolean) ?? false,
    boostDailyLimit: Number(r.boost_daily_limit ?? 50) || 50,
    orderDestination: ((r.order_destination as string) === 'formulario' ? 'formulario' : 'hermes') as 'hermes' | 'formulario',
    formHomeUrl: (r.form_home_url as string) ?? '',
    formOfficeUrl: (r.form_office_url as string) ?? '',
    formHomeId: (r.form_home_id as string) ?? '',
    formOfficeId: (r.form_office_id as string) ?? '',
    formSeller: (r.form_seller as string) ?? 'Athena',
    formPage: (r.form_page as string) ?? '',
    formHomeSheetUrl: (r.form_home_sheet_url as string) ?? '',
    formOfficeSheetUrl: (r.form_office_sheet_url as string) ?? '',
  };
}

async function companyInfo(companyId: string): Promise<{ name: string; products: string[] }> {
  const { rows } = await db.query(`SELECT name, products FROM core_companies WHERE id = $1`, [companyId]);
  return { name: rows[0]?.name ?? '', products: rows[0]?.products ?? [] };
}

/**
 * Lo que una línea puede ofrecer: los productos que tienen alguna de sus páginas (la principal o las demás) entre las que atiende la línea.
 * Una línea sin páginas marcadas ofrece todo el catálogo; sin línea (pruebas), también.
 */
const IN_LINE = `($2::text IS NULL OR EXISTS (
  SELECT 1 FROM athena_lines l WHERE l.id = $2::uuid AND (l.form_pages = '[]'::jsonb OR l.form_pages ? p.form_page
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(p.extra_pages) x WHERE l.form_pages ? (x->>'page')))))`;

/** ¿La ciudad que dio el cliente es Bogotá? («Bogotá D.C.», «Suba, Bogotá»…) */
export const isBogota = (city: string) => /\bbogota\b/.test(city.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''));

/** Veces seguidas que guardar_datos devolvió que algo falta o está mal, por conversación. Se olvida al reiniciar. */
const dataTrouble = new Map<string, number>();
/**
 * Frases con las que un vendedor le cierra la venta al cliente («Confirmación de tu pedido», «Gracias por tu compra»…).
 * Un chat donde una persona ya escribió eso tiene su venta hecha: Athena no la registra otra vez ni lo retoma en el barrido.
 */
export const SELLER_CLOSED = /confirmaci[oó]n de (tu|su|el) pedido|gracias por (tu|su) compra|(tu|su|el) pedido (ya )?(qued[oó]|queda|fue|est[aá]) (registrado|agendado|confirmado|montado|despachado)/i;

/** Veces que Athena quiso pasar a una persona un pedido que ella misma puede registrar, por conversación. */
const orderHandoffs = new Map<string, number>();
/** Veces que Athena quiso pasar el chat solo por un color, modelo o diseño que no está escrito en el catálogo, por conversación. */
const colorHandoffs = new Map<string, number>();
/** Conversaciones en las que ya se le pidió a Athena repasar las tallas antes de registrar. */
const sizesChecked = new Set<string>();

/**
 * El motivo de pasar_a_humano es solo que el color, el modelo o el diseño que pide el cliente «no está escrito en el catálogo»
 * o que hay que «verificar» si lo hay. Eso no se pasa: los colores y los diseños se aceptan y se anotan en el pedido.
 */
export function onlyColorDoubt(reason: string): boolean {
  const t = reason.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const about = /\b(color|colores|modelo|modelos|diseno|disenos|estampado|referencia|referencias|blanc[oa]s?|negr[oa]s?|roj[oa]s?|azul(es)?|verdes?|gris(es)?|beige|rosad[oa]s?|lila|morad[oa]s?|amarill[oa]s?|cafe)\b/.test(t);
  const doubt = /(no (esta|estan|aparece|aparecen|figura|indica|dice|especifica|menciona)\w*( \w+){0,4} (en )?(el )?catalogo|catalogo no (indica|dice|especifica|menciona|trae|tiene)|hay que (verificar|confirmar)|verificar (si|el|los|la|dispon)|confirmar (si|el|los|la|dispon)\w*( \w+){0,3} (color|colores|modelo|disponib))/.test(t);
  const real = /(reclam|queja|molest|garantia|devoluc|cambi|despach|recibi|llego|no le ha llegado|guia|cancel|adelant|anticip|transfer|nequi|daviplata|comprobante|program|quincena|fecha|(pide|quiere|solicita|exige)\w* (hablar|una persona|un asesor|asesor|humano)|ya (compro|tiene|habia)|pedido (anterior|ya)|no se pudo|error|fallo|cobertura|lista de envios|otro producto|no (es|son) (del|de este) catalogo)/.test(t);
  return about && doubt && !real;
}

const SIZE_WORDS: Record<string, RegExp> = { xs: /\b(xs|extra ?pequen\w*)\b/, s: /\b(s|small|pequen\w*|chica)\b/, m: /\b(m|medium|median\w*)\b/, l: /\b(l|large|grande)\b/, xl: /\b(xl|extra ?grande|extra ?large)\b/, xxl: /\b(xxl|2xl|doble ?xl)\b/, xxxl: /\b(xxxl|3xl|triple ?xl)\b/ };
/** Las tallas que aparecen en el texto del pedido («2 camisetas talla M y 1 talla 40» → m, 40). */
export function sizesIn(products: string): string[] {
  const out = new Set<string>();
  const t = products.toLowerCase();
  for (const m of t.matchAll(/tallas?\s*:?\s*((?:(?:\d{2}|x{0,3}[sl]|m|\dxl)\b(?:\s*(?:,|y|e|-|\/)\s*)?)+)/g)) {
    for (const size of m[1].split(/\s*(?:,|\by\b|\be\b|-|\/)\s*|\s+/).filter(Boolean)) out.add(size === '2xl' ? 'xxl' : size === '3xl' ? 'xxxl' : size);
  }
  return [...out];
}
/** De esas tallas, las que el cliente nunca escribió. */
export function sizesNotSaid(sizes: string[], customerText: string): string[] {
  const t = customerText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return sizes.filter((size) => !(SIZE_WORDS[size] ?? new RegExp(`\\b${size}\\b`)).test(t));
}

// Palabras de relleno que a veces pone la IA cuando no tiene un motivo: «placeholder», «test», «n/a»…
const FILLER = /^(placeholder|place holder|test|testing|prueba|motivo|reason|ninguno|ninguna|nada|none|n\/?a|null|undefined|todo|tbd|pendiente|x+)$/i;
// La IA a veces llama a pasar_a_humano y en el motivo escribe que no había que pasarlo («Error: no debía pasarse; se responde al cliente»).
const NOT_A_REASON = /\bno (debia|debe|deberia|habia que|hay que|era necesario|es necesario|se debe|se debia|necesita) pasar|\bse responde al cliente\b|\b(llamada|pase|pasada|llamado) (accidental|por error|equivocad)|\bno (era|es) (un )?motivo\b|\bignorar (esta|este)\b|\bno usar\b|\bplaceholder\b|\bdummy\b|\bno aplica\b|\b(solo|es) (un |una )?(relleno|ejemplo|prueba)\b|\bsin motivo\b/;
const plain = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** Quita de una respuesta las líneas que son solo relleno de la IA («n/a», «null»): eso nunca se le manda a un cliente. */
export function dropFiller(reply: string): string {
  return reply.split('\n').filter((l) => !/^\s*["'«(]*(n\/a|null|undefined|none|placeholder)["'»).]*\s*$/i.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
/** Un motivo de verdad para pasar el chat: una frase con al menos tres palabras, no una palabra de relleno. */
export function realReason(reason: string): boolean {
  const text = reason.trim().replace(/^[\s"'«(\[]+|[\s"'»)\].!]+$/g, '');
  const words = text.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w));
  return !FILLER.test(text) && !NOT_A_REASON.test(plain(text)) && text.replace(/[^\p{L}]/gu, '').length >= 8 && words.length >= 3;
}

/**
 * El motivo de pasar_a_humano es solo «el pedido está listo»: eso no es razón para pasarla si Athena puede registrarlo.
 * Si trae una razón de verdad (pago por adelantado, pedido programado, reclamo, pide una persona, algo que verificar,
 * fotos de lo que le van a enviar o de cómo lo empacan…), sí se pasa.
 */
export function onlyOrderReady(reason: string): boolean {
  const t = reason.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const ready = (/\b(pedido|venta|compra|orden)\b/.test(t) && /(complet|listo|lista|confirm|registr|crear|cread|subir|cerrad|datos|\btotal\b|\$\s?\d)/.test(t))
    // También cuando el motivo es el pedido contado sin la palabra «pedido»: «quiere 3 camisetas talla L por $69.900, entrega en oficina de…».
    || (/\b(quiere|pide|pidio|lleva|compra|ordena)\b/.test(t) && /\$\s?\d|\b\d{2,3}[.,]\d{3}\b/.test(t) && /\b(entrega|envio|enviar|domicilio|oficina|direccion|recoge|contra ?entrega|calle|carrera|cra|kr|cl|diagonal|transversal|avenida|barrio|celular(es)?)\b/.test(t));
  const real = /(adelant|anticip|transfer|nequi|daviplata|bancolombia|consign|tarjeta|\bpse\b|link de pago|enlace de pago|program|quincena|cuando le paguen|fecha|reclam|queja|molest|garantia|devoluc|cambi|ya registrad|comprobante|bloquead|mayor|(pide|quiere|solicita|exige)\w* (hablar|una persona|un asesor|asesor|humano)|verific|disponib|no (esta|aparece|existe) en (el )?catalogo|no se pudo|error|fallo|precio distinto|descuento|lista de envios|no llega|cobertura|(pide|quiere|solicita)\w* (ver\b|(las |unas? )?(fotos?|videos?))|(fotos?|videos?) de (lo que|como|su pedido|su paquete|el paquete)|empa[cq])/.test(t);
  return ready && !real;
}

/** El modelo con el que se responde este turno. Sube al más capaz solo si la empresa lo encendió, el turno es difícil y no se pasó el tope del día. */
async function modelFor(c: Conversation, base: string, boost: { enabled: boolean; limit: number }, history: Turn[]): Promise<{ model: string; meta: Record<string, unknown> }> {
  let last = history.length;
  while (last > 0 && history[last - 1].role === 'cliente') last--;
  const picked = pickModel(base, boost.enabled, { customerText: history.slice(last).map((t) => t.body).join(' '), dataTrouble: dataTrouble.get(c.id) ?? 0 });
  if (!picked.boost) return { model: base, meta: {} };
  const used = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM athena_messages WHERE company_id = $1 AND created_at >= now() - interval '24 hours' AND meta ? 'boost'`, [c.company_id])).rows[0]?.n ?? 0;
  if (used >= boost.limit) return { model: base, meta: {} };
  return { model: picked.model, meta: { boost: picked.boost, model: picked.model } };
}

/** Todo lo que Athena sabe en una línea: ajustes, catálogo, preguntas y lecciones aprobadas. */
export async function knowledgeOf(companyId: string, lineId: string | null = null): Promise<{ k: Knowledge; model: string; boost: { enabled: boolean; limit: number }; hermes: boolean; form: FormConfig | null }> {
  const [s, company, products, faqs, lessons] = await Promise.all([
    settingsOf(companyId),
    companyInfo(companyId),
    db.query(`SELECT p.name, p.description, p.price, p.offers, p.category, p.welcome_message AS welcome, ((SELECT count(*) FROM athena_images i WHERE i.product_id = p.id) + (SELECT count(*) FROM athena_videos v WHERE v.product_id = p.id))::int AS photos FROM athena_products p WHERE p.company_id = $1 AND p.active AND ${IN_LINE} ORDER BY p.created_at`, [companyId, lineId]),
    db.query(`SELECT question, answer FROM athena_knowledge WHERE company_id = $1 AND active ORDER BY created_at`, [companyId]),
    // Lo aprendido de los vendedores y aprobado por un administrador: lo de esta línea y lo general. Entran todas:
    // el tope se cuida al aprobar (MAX_APPROVED), para que ninguna aprobada quede ignorada sin que nadie lo sepa.
    db.query<{ situation: string; lesson: string }>(`SELECT situation, lesson FROM athena_lessons WHERE company_id = $1 AND status = 'aprobada' AND (line_id IS NULL OR line_id = $2) ORDER BY decided_at, created_at`, [companyId, lineId]),
  ]);
  const hermes = company.products.includes('hermes');
  // Con destino «formulario» las ventas se registran en el formulario del equipo y no dependen de Hermes.
  const form: FormConfig | null = s.orderDestination === 'formulario' && s.formHomeId ? { homeId: s.formHomeId, officeId: s.formOfficeId, seller: s.formSeller, page: s.formPage, homeSheet: s.formHomeSheetUrl, officeSheet: s.formOfficeSheetUrl } : null;
  // Si el formulario no se puede leer ahora, se sigue sin la lista: el envío volverá a comprobarlo.
  const categories = form ? await categoriesOf(form).catch(() => [] as string[]) : [];
  return {
    model: s.model,
    boost: { enabled: s.boostEnabled, limit: s.boostDailyLimit },
    hermes,
    form,
    k: {
      assistantName: s.assistantName, companyName: company.name, about: s.businessAbout, tone: s.tone, shipping: s.shippingPolicy, payment: s.paymentPolicy, rules: s.extraRules, lessons: lessons.rows.map((l) => (l.situation ? `${l.situation.replace(/[.:]+$/, '')}: ${l.lesson}` : l.lesson)), dataRequest: s.dataRequest, welcome: s.welcomeMessage,
      canCreateOrders: s.createOrders && (s.orderDestination === 'formulario' ? Boolean(form) : hermes), products: products.rows, faqs: faqs.rows,
      orderMode: s.orderDestination, categories, officePickup: Boolean(form?.officeId), shippingCost: s.shippingCost, shippingCostBogota: s.shippingCostBogota,
      noCoverage: placesOf(s.noCoverage), homeOnly: placesOf(s.homeOnly), prepayFrom: s.prepayFrom, noCoverageMessage: s.noCoverageMessage, homeOnlyMessage: s.homeOnlyMessage, audioToHuman: s.audioToHuman,
    },
  };
}

/**
 * El producto del anuncio: el que lo tiene asignado o, si nadie lo ha asignado todavía, el que sugirió la IA al leer el texto
 * del anuncio (confianza alta o media). Así un anuncio nuevo no deja a Athena preguntando «¿qué producto te interesa?»
 * mientras alguien confirma la sugerencia en Anuncios. Solo cuenta si la línea del chat ofrece ese producto.
 */
export async function adProductInfo(companyId: string, adLink: string, lineId: string | null = null): Promise<{ name: string; suggested: boolean }> {
  if (!adLink) return { name: '', suggested: false };
  const { rows } = await db.query<{ name: string }>(`SELECT p.name FROM athena_products p WHERE p.company_id = $1 AND p.active AND ${IN_LINE} AND p.ad_links ? $3 ORDER BY p.created_at LIMIT 1`, [companyId, lineId, adLink]);
  if (rows[0]) return { name: rows[0].name, suggested: false };
  const guess = await db.query<{ name: string }>(
    `SELECT p.name FROM athena_ad_info i JOIN athena_products p ON p.id = i.product_id
      WHERE i.company_id = $1 AND i.link = $3 AND i.status = 'leido' AND i.decision = 'sugerido' AND i.confidence IN ('alta', 'media')
        AND p.company_id = $1 AND p.active AND ${IN_LINE}
        AND NOT EXISTS (SELECT 1 FROM athena_products o WHERE o.company_id = $1 AND o.ad_links ? $3)
      LIMIT 1`,
    [companyId, lineId, adLink],
  );
  return guess.rows[0] ? { name: guess.rows[0].name, suggested: true } : { name: '', suggested: false };
}
/** El nombre del producto del anuncio (asignado o sugerido por la IA), o vacío. */
export async function adProductOf(companyId: string, adLink: string, lineId: string | null = null): Promise<string> {
  return (await adProductInfo(companyId, adLink, lineId)).name;
}
/** Línea del estado que le dice al cerebro por qué producto llegó el cliente. */
async function adState(c: Conversation): Promise<string> {
  const product = await adProductOf(c.company_id, c.ad_link, c.line_id);
  return product ? `\nProducto del anuncio por el que llegó el cliente: ${product}` : '';
}

/**
 * Fotos del catálogo para comparar, solo cuando el último mensaje del cliente trae una foto: hasta dos por producto y seis en total,
 * para que el costo y la demora no se disparen.
 */
/**
 * La consulta a la IA de un turno. Lo que cuesta queda en el mensaje de Athena cuando hay respuesta; cuando no la hay
 * (Athena no escribió nada, o la consulta falló a medias) se anota aparte, para que el gasto del día esté completo.
 */
type AfterClient<T extends unknown[]> = T extends [unknown, ...infer R] ? R : never;
async function askAI(companyId: string, ...args: AfterClient<Parameters<typeof replyWithAI>>): Promise<Awaited<ReturnType<typeof replyWithAI>>> {
  try {
    const out = await replyWithAI(await aiFor(companyId), ...args);
    void noteKeyStatus(companyId, 'ok');
    if (!out.reply) await recordSpend(companyId, 'sin_respuesta', args[1], out.usage);
    noteAI(true);
    return out;
  } catch (err) {
    noteAI(false, err);
    const status = (err as { status?: number } | null)?.status;
    if (status === 401 || status === 403) void noteKeyStatus(companyId, 'Anthropic rechazó la llave de esta empresa.');
    else if (/credit|saldo|billing/i.test(String((err as Error | null)?.message ?? ''))) void noteKeyStatus(companyId, 'La cuenta de Anthropic de esta empresa se quedó sin créditos.');
    await recordSpend(companyId, 'fallida', args[1], (err as { usage?: { input: number; output: number; cached: number; write: number } } | null)?.usage);
    throw err;
  }
}

async function catalogRefs(companyId: string, history: Turn[], lineId: string | null = null): Promise<CatalogPhoto[]> {
  const last = history.at(-1);
  if (!last || last.role !== 'cliente' || !last.photos?.length) return [];
  const { rows } = await db.query<{ id: string; name: string }>(
    `SELECT id, name FROM (
       SELECT p.name, p.created_at AS product_at, i.id, row_number() OVER (PARTITION BY p.id ORDER BY i.created_at) AS n
         FROM athena_products p JOIN athena_images i ON i.product_id = p.id WHERE p.company_id = $1 AND p.active AND ${IN_LINE}) x
      WHERE n <= 2 ORDER BY product_at, n LIMIT 6`,
    [companyId, lineId],
  );
  return lightPhotos(companyId, rows);
}

export async function addMessage(c: { id: string; company_id: string }, role: 'cliente' | 'athena' | 'persona' | 'sistema', body: string, sender = '', meta: Record<string, unknown> = {}): Promise<void> {
  // En sombra, lo que Athena habría dicho se guarda con la hora del turno del cliente, para que quede en su lugar de la conversación.
  const clock = (c as { shadowClock?: { t: number } }).shadowClock;
  if (clock) {
    await db.query(`INSERT INTO athena_messages (company_id, conversation_id, role, body, sender, meta, created_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`, [c.company_id, c.id, role, body, sender, JSON.stringify(meta), new Date(clock.t++)]);
    return;
  }
  await db.query(`INSERT INTO athena_messages (company_id, conversation_id, role, body, sender, meta) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`, [c.company_id, c.id, role, body, sender, JSON.stringify(meta)]);
  await db.query(`UPDATE athena_conversations SET last_message_at = now() WHERE id = $1`, [c.id]);
}

export async function getConversation(companyId: string, id: string): Promise<Conversation | null> {
  const { rows } = await db.query(`SELECT * FROM athena_conversations WHERE id = $1 AND company_id = $2`, [id, companyId]);
  return rows[0] ?? null;
}

/** La conversación abierta de un teléfono, o una nueva. */
export async function openConversation(companyId: string, rawPhone: string, name: string, isTest: boolean): Promise<Conversation> {
  const phone = normalizePhone(rawPhone);
  const found = await db.query(`SELECT * FROM athena_conversations WHERE company_id = $1 AND phone = $2 AND status <> 'cerrada' AND is_test = $3 ORDER BY created_at DESC LIMIT 1`, [companyId, phone, isTest]);
  if (found.rows[0]) return found.rows[0];
  const { rows } = await db.query(`INSERT INTO athena_conversations (company_id, phone, customer_name, is_test) VALUES ($1, $2, $3, $4) RETURNING *`, [companyId, phone, name, isTest]);
  return rows[0];
}

export async function handoff(c: Conversation, reason: string, by = 'Athena'): Promise<void> {
  if (c.is_shadow) {
    // La conversación real ya la lleva una persona: solo se anota qué habría hecho Athena.
    await addMessage(c, 'sistema', `En sombra: ${by} habría pasado la conversación a una persona. Motivo: ${reason}`);
    return;
  }
  if (c.status !== 'bot') return;
  await db.query(`UPDATE athena_conversations SET status = 'humano', attention = true, handoff_reason = $2 WHERE id = $1`, [c.id, reason]);
  c.status = 'humano';
  c.attention = true;
  await addMessage(c, 'sistema', `${by} pasó la conversación a una persona: ${reason}`);
  // En vivo, además queda como no leída en Pancake para que el equipo la vea resaltada.
  if (c.is_live) void flagUnread(c);
}

/**
 * ¿Lo último que escribió el cliente es un reclamo? Se usa en los chats a los que Athena no responde (los que ya tienen
 * la etiqueta de venta): lee, no contesta. Con la IA apagada, sin saldo del día o si falla, decide por palabras.
 */
export async function complaintCheck(companyId: string, turns: { who: 'cliente' | 'equipo'; text: string }[]): Promise<{ complaint: boolean; reason: string; meta: Record<string, unknown> }> {
  let i = turns.length;
  while (i > 0 && turns[i - 1].who === 'cliente') i--;
  const byWords = () => ({ ...complaintByWords(turns.slice(i).map((t) => t.text).join(' ')), meta: {} });
  if (!aiReady() || (await spendOf(companyId)).overBudget) return byWords();
  try {
    const { model } = await settingsOf(companyId);
    const r = await looksLikeComplaint(await aiFor(companyId), model, turns);
    return { complaint: r.complaint, reason: r.reason, meta: usageMeta(r.usage, model) };
  } catch {
    return byWords();
  }
}

/** Deja para una persona un chat al que Athena no le respondió (un reclamo en un chat con la etiqueta de venta). */
export async function quietHandoff(c: Conversation, reason: string, meta: Record<string, unknown> = {}): Promise<void> {
  await db.query(`UPDATE athena_conversations SET status = 'humano', attention = true, handoff_reason = $2 WHERE id = $1 AND status <> 'cerrada'`, [c.id, reason]);
  c.status = 'humano';
  c.attention = true;
  await addMessage(c, 'sistema', `Athena no le respondió (el chat tiene la etiqueta de venta) y lo deja para una persona: ${reason}`, '', meta);
  if (c.is_live) void flagUnread(c);
}

/** La página de Pancake conectada a Athena, o nada si no hay. */
export async function athenaChannel(c: { company_id: string; line_id: string | null }): Promise<pancake.Channel | null> {
  const r = (await db.query<{ pancake_page_id: string; pancake_token: string | null }>(`SELECT pancake_page_id, pancake_token FROM athena_lines WHERE company_id = $1 AND ($2::uuid IS NULL OR id = $2) ORDER BY created_at LIMIT 1`, [c.company_id, c.line_id])).rows[0];
  if (!r?.pancake_page_id || !r.pancake_token) return null;
  try {
    return { pageId: r.pancake_page_id, token: decryptSecret(r.pancake_token) };
  } catch {
    return null; // la clave de cifrado cambió: hay que volver a pegar el token
  }
}

async function flagUnread(c: Conversation): Promise<void> {
  try {
    const ch = await athenaChannel(c);
    if (!ch || !c.external_id) return;
    await pancake.markUnreadId(ch, c.external_id);
    // Con la etiqueta de la línea, el equipo encuentra en Pancake los chats que le tocan filtrando por ella.
    const tag = (await db.query<{ handoff_tag: string }>(`SELECT handoff_tag FROM athena_lines WHERE company_id = $1 AND ($2::uuid IS NULL OR id = $2) ORDER BY created_at LIMIT 1`, [c.company_id, c.line_id])).rows[0]?.handoff_tag?.trim();
    if (tag) await pancake.addTagByName(ch, c.external_id, tag);
  } catch {
    // sin red: la bandeja de Athena ya la muestra
  }
}

/** Qué falta para poder crear el pedido, en palabras que entienda el cerebro. */
function missing(d: Draft): string[] {
  const out: string[] = [];
  if (!d.nombre?.trim()) out.push('nombre y apellido');
  else if (nameProblem(d.nombre)) out.push(nameProblem(d.nombre));
  for (const f of ['celular', 'celular2'] as const) if (contactPhoneProblem(f, d[f])) out.push(contactPhoneProblem(f, d[f]));
  if (!d.direccion?.trim()) out.push('dirección');
  if (!d.ciudad?.trim()) out.push('ciudad');
  if (!d.productos?.trim()) out.push('productos');
  if (!d.total) out.push('valor total');
  return out;
}

/**
 * Detalles que faltan pero no frenan la venta (el barrio, algo puntual de la dirección): el cliente ya dio sus datos,
 * así que no se le pregunta más. El pedido se crea y queda un aviso para que el equipo lo revise.
 */
function toReview(d: Draft): string[] {
  if (!d.direccion?.trim() || !d.ciudad?.trim()) return [];
  return checkAddress(composeAddress(d.direccion, d.barrio), d.ciudad).issues.filter((x) => x.severity === 'error').map((i) => i.message);
}

/**
 * Valor más bajo que el catálogo permite cobrar: el producto activo más barato o la cifra más baja escrita en una oferta.
 * Protege de que un cliente convenza a la IA de anotar un precio inventado.
 */
function priceFloor(products: { price: number; offers?: string }[]): number {
  const values: number[] = [];
  for (const p of products) {
    if (p.price > 0) values.push(Number(p.price));
    for (const m of (p.offers ?? '').match(/\d{1,3}(?:[.,]\d{3})+|\d{4,}/g) ?? []) {
      const n = Number(m.replace(/[.,]/g, ''));
      if (n >= 1000) values.push(n);
    }
  }
  return values.length ? Math.min(...values) : 0;
}

interface LineProduct { name: string; form_page: string; ad_links: string[]; extra_pages: { page: string; links: string[] }[] }
/** Los productos activos que ofrece la línea de esta conversación. */
async function lineProducts(c: Conversation): Promise<LineProduct[]> {
  const { rows } = await db.query<LineProduct>(
    `SELECT p.name, p.form_page, p.ad_links, p.extra_pages FROM athena_products p WHERE p.company_id = $1 AND p.active AND ${IN_LINE} ORDER BY p.created_at`,
    [c.company_id, c.line_id],
  );
  return rows;
}
/** El producto que corresponde a un nombre: el que se llama igual; por parecido solo si no hay duda (uno solo se parece). */
export function matchProduct<T extends { name: string }>(rows: T[], text: string): T | undefined {
  const wanted = plainName(text);
  if (!wanted) return undefined;
  const exact = rows.find((p) => plainName(p.name) === wanted);
  if (exact) return exact;
  // Una palabra suelta («polo», «camiseta») no dice cuál es: «polo» no puede volverse «Polo Millonarios» solo porque
  // es el único polo de la línea, si el cliente pidió el de otro equipo. Así, la herramienta le pide el nombre exacto.
  const generic = !wanted.includes(' ');
  const near = rows.filter((p) => (!generic && plainName(p.name).includes(wanted)) || wanted.includes(plainName(p.name)));
  return near.length === 1 ? near[0] : undefined;
}

/**
 * La página de un producto que se vende desde varias: la del anuncio por el que llegó el cliente. Sin anuncio conocido,
 * la principal; salvo que esta línea no atienda la principal y sí otra de las del producto (un WhatsApp de una sola página).
 */
export function productPage(p: { form_page: string; extra_pages?: { page: string; links: string[] }[] }, adLink: string, linePages: string[]): string {
  const extras = p.extra_pages ?? [];
  const byAd = adLink ? extras.find((x) => (x.links ?? []).includes(adLink)) : undefined;
  if (byAd) return byAd.page;
  if (linePages.length && !linePages.includes(p.form_page)) {
    const here = extras.find((x) => linePages.includes(x.page));
    if (here) return here.page;
  }
  return p.form_page;
}

/**
 * La «Página» del formulario con la que se registra la venta: la del producto que compró el cliente. El producto se sabe
 * por el nombre que anotó Athena; si no lo anotó, porque la línea solo ofrece uno o por el anuncio del que llegó.
 * Si no se sabe cuál fue y hay páginas distintas en juego, no se adivina: se devuelve la lista para que Athena lo diga.
 */
async function salePage(c: Conversation, d: Draft, general: string): Promise<{ page: string } | { ask: string[] }> {
  const rows = await lineProducts(c);
  const sold = matchProduct(rows, d.producto_catalogo ?? '')
    ?? (rows.length === 1 ? rows[0] : undefined)
    ?? (c.ad_link ? rows.find((p) => (p.ad_links ?? []).includes(c.ad_link)) : undefined);
  // La página general solo vale para los productos que no tienen una propia (líneas sin páginas marcadas).
  if (sold) {
    const linePages = c.line_id ? ((await db.query<{ form_pages: string[] }>(`SELECT form_pages FROM athena_lines WHERE id = $1`, [c.line_id])).rows[0]?.form_pages ?? []) : [];
    return { page: productPage(sold, c.ad_link ?? '', linePages) || general };
  }
  if (rows.some((p) => p.form_page || p.extra_pages?.length)) return { ask: rows.map((p) => p.name) };
  return { page: general };
}

/** El celular de contacto: el que dio el cliente si es un número válido; si no, el del chat. */
function contactPhone(c: Conversation, d: Draft): string {
  // Solo un celular de Colombia: una cédula o un fijo que el cliente haya escrito no reemplaza su número de WhatsApp.
  const given = (d.celular ?? '').replace(/\D/g, '');
  return isMobile(given) ? given : c.phone;
}

const cop = (n: number) => `$${n.toLocaleString('es-CO')}`;
const plainName = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Reglas fijas de la empresa al registrar una venta (Ajustes → Pedidos y envíos). */
export interface SaleRules { noCoverage: string[]; homeOnly: string[]; prepayFrom: number | null; noCoverageMessage: string; homeOnlyMessage: string }
const saleRules = (k: Knowledge): SaleRules => ({ noCoverage: k.noCoverage ?? [], homeOnly: k.homeOnly ?? [], prepayFrom: k.prepayFrom ?? null, noCoverageMessage: k.noCoverageMessage ?? '', homeOnlyMessage: k.homeOnlyMessage ?? '' });
/** El mensaje de la empresa con el lugar puesto donde dice {ciudad}. */
export const withPlace = (message: string, place: string) => message.replace(/\{\s*ciudad\s*\}/gi, place);
/** Una lista de lugares escrita a mano: uno por renglón o separados por comas o punto y coma. */
export const placesOf = (text: string): string[] => [...new Set((text ?? '').split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean))].slice(0, 300);
const placeKey = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^puerto /, '');
/**
 * El lugar de la lista que es la ciudad (o el departamento) del pedido, o vacío. Compara el nombre entero, sin tildes ni
 * mayúsculas: «Ciénaga» no atrapa a «Ciénaga de Oro». La ciudad puede venir con su departamento («Quibdó, Chocó», «QUIBDO/CHOCO»).
 */
export function placeIn(list: string[], city: string, dept = ''): string {
  const parts = [...(city ?? '').split(/[/,(]| - /), dept ?? ''].map(placeKey).filter(Boolean);
  if (!parts.length) return '';
  return list.find((p) => { const k = placeKey(p); return Boolean(k) && parts.some((x) => x === k || x.replace(/ /g, '') === k.replace(/ /g, '')); }) ?? '';
}

function toolsFor(c: Conversation, hermes: boolean, canCreate: boolean, floor: number, form: FormConfig | null, categories: string[], shipping: number, assistantName: string, shippingBogota: number | null = null, rules: SaleRules = { noCoverage: [], homeOnly: [], prepayFrom: null, noCoverageMessage: '', homeOnlyMessage: '' }): Tools {
  // El envío de este pedido: el de Bogotá si la empresa lo tiene aparte y la ciudad guardada es Bogotá; si no, el general.
  const ship = () => (shippingBogota != null && isBogota(c.draft.ciudad ?? '') ? shippingBogota : shipping);
  // Qué falta depende de a dónde va la venta: el formulario pide otros datos que Hermes.
  const pending = (d: Draft) => {
    const left = form ? missingForForm(d, categories) : missing(d);
    // Hay conversaciones de WhatsApp que llegan sin número visible: ahí el celular hay que pedirlo sí o sí.
    if (!c.phone && contactPhone(c, d) === '') left.push('celular de contacto');
    return left;
  };
  // Reglas fijas de la empresa: no se registran ventas a donde no hay cobertura, ni a oficina donde solo se entrega a domicilio.
  const noCoverage = (d: Draft) => placeIn(rules.noCoverage, d.ciudad ?? '', d.departamento ?? '');
  const atOffice = (d: Draft) => d.entrega === 'oficina' || (!d.direccion?.trim() && Boolean(d.oficina?.trim()));
  const homeOnly = (d: Draft) => (atOffice(d) ? placeIn(rules.homeOnly, d.ciudad ?? '', d.departamento ?? '') : '');
  const NO_COVERAGE = (place: string) => rules.noCoverageMessage.trim()
    ? `No hay cobertura en ${place}: es uno de los lugares a donde la empresa no hace envíos. Mándale al cliente exactamente este mensaje, sin cambiarle ni agregarle nada: «${withPlace(rules.noCoverageMessage.trim(), place)}». No le pidas más datos ni registres el pedido.`
    : `No hay cobertura en ${place}: es uno de los lugares a donde la empresa no hace envíos. Díselo al cliente con amabilidad, en un mensaje corto: por ahora no enviamos a ${place}; si tiene una dirección en otra ciudad, con gusto se lo mandamos allá. No le pidas más datos, no registres el pedido y no lo pases a una persona.`;
  const HOME_ONLY = (place: string) => rules.homeOnlyMessage.trim()
    ? `En ${place} los envíos llegan solo a domicilio: no se puede recoger en oficina. Mándale al cliente exactamente este mensaje, sin cambiarle ni agregarle nada: «${withPlace(rules.homeOnlyMessage.trim(), place)}». Cuando te dé la dirección de su casa con nomenclatura completa y el barrio, guárdala con entrega «domicilio». No registres el pedido para oficina.`
    : `En ${place} los envíos llegan solo a domicilio: no se puede recoger en oficina. Pídele al cliente la dirección completa de su casa con el barrio y guárdala con entrega «domicilio». No registres el pedido para oficina.`;
  return {
    async guardar_datos(input) {
      const d: Draft = { ...c.draft };
      for (const key of ['nombre', 'direccion', 'barrio', 'ciudad', 'departamento', 'productos', 'indicaciones', 'oficina', 'categoria', 'celular', 'celular2'] as const) {
        if (typeof input[key] === 'string') d[key] = (input[key] as string).trim().slice(0, 300);
      }
      if (input.total !== undefined) d.total = Math.max(0, Math.round(Number(input.total) || 0));
      if (input.entrega === 'domicilio' || input.entrega === 'oficina') d.entrega = input.entrega;
      // Con la dirección de su casa ya se sabe cómo lo recibe: a domicilio, sin tener que preguntárselo.
      if (!d.entrega && d.direccion?.trim() && !d.oficina?.trim()) d.entrega = 'domicilio';
      // El producto se guarda con el nombre exacto del catálogo: de ahí sale la página con la que se registra la venta.
      let unknown = '';
      if (typeof input.producto_catalogo === 'string' && input.producto_catalogo.trim()) {
        const rows = await lineProducts(c);
        const hit = matchProduct(rows, input.producto_catalogo);
        if (hit) d.producto_catalogo = hit.name;
        else if (rows.length > 1) unknown = ` Ojo: «${input.producto_catalogo.trim().slice(0, 80)}» no es el nombre de un producto del catálogo. Guarda producto_catalogo otra vez con exactamente uno de estos nombres: ${rows.map((p) => p.name).join(' | ')}.`;
      }
      c.draft = d;
      // Apenas se sabe la ciudad, Athena sabe si hay cobertura: no tiene sentido seguir pidiéndole datos.
      const earlyNowhere = typeof input.ciudad === 'string' ? noCoverage(d) : '';
      if (earlyNowhere) unknown += ` ${NO_COVERAGE(earlyNowhere)}`;
      await db.query(`UPDATE athena_conversations SET draft = $2::jsonb, customer_name = CASE WHEN $3 <> '' THEN $3 ELSE customer_name END WHERE id = $1`, [c.id, JSON.stringify(d), d.nombre ?? '']);
      const left = pending(d);
      if (left.length) {
        if (dataTrouble.size > 5000) dataTrouble.clear();
        dataTrouble.set(c.id, (dataTrouble.get(c.id) ?? 0) + 1);
        return `Guardado. Falta o hay que corregir: ${left.join('; ')}.${unknown}`;
      }
      dataTrouble.delete(c.id);
      const nowhere = noCoverage(d);
      if (nowhere) return `Guardado, pero no se puede registrar. ${NO_COVERAGE(nowhere)}`;
      const onlyHome = homeOnly(d);
      if (onlyHome) return `Guardado, pero no se puede registrar así. ${HOME_ONLY(onlyHome)}`;
      // Con lo indispensable ya se registra: lo menor no se le pregunta al cliente, lo revisa el equipo.
      const review = form ? [] : toReview(d);
      if (review.length) unknown += ` Queda por revisar: ${review.join(' ')} No se lo preguntes al cliente ni se lo menciones: registra el pedido igual, el equipo lo revisa.`;
      const toPay = ship() > 0 && d.total ? ` Total a pagar: ${cop(d.total + ship())} (productos ${cop(d.total)} + envío ${cop(ship())}).` : '';
      return `Guardado. Los datos están completos: registra el pedido ya y mándale al cliente el resumen como confirmación.${toPay}${unknown}`;
    },
    async crear_pedido() {
      // El total que quedó registrado se le repite a Athena al crear: es la cifra que debe ir en el resumen al cliente.
      const registered = () => {
        const products = c.draft.total ?? 0;
        if (!products) return '';
        return ship() > 0
          ? ` El total que quedó registrado y que el cliente paga al recibir es ${cop(products + ship())} (productos ${cop(products)} + envío ${cop(ship())}): en el resumen pon esas tres cifras tal cual, nunca solo el valor de los productos.`
          : ` El total que quedó registrado es ${cop(products)}: en el resumen pon exactamente esa cifra como total a pagar.`;
      };
      if (c.order_id || c.order_code) return `Esta conversación ya tiene su pedido registrado (${c.order_code}). No se crea otro.`;
      // Si en este chat ya se registró una venta hace poco, no se registra otra: una venta repetida en la hoja es un envío doble.
      if (!c.is_test && !c.is_shadow) {
        const recent = (await db.query<{ body: string }>(
          `SELECT body FROM athena_messages WHERE conversation_id = $1 AND role = 'sistema' AND (body LIKE 'Athena registró la venta%' OR body LIKE 'Athena creó el pedido%') AND created_at > now() - interval '12 hours' ORDER BY created_at DESC LIMIT 1`,
          [c.id],
        )).rows[0];
        if (recent) {
          c.order_code = /^Athena creó el pedido (\S+) en Hermes/.exec(recent.body)?.[1] ?? 'FORMULARIO';
          await db.query(`UPDATE athena_conversations SET order_code = $2 WHERE id = $1 AND order_code = ''`, [c.id, c.order_code]);
          return 'Esta venta ya quedó registrada hace un rato en esta conversación: no se registra otra vez. No le vuelvas a confirmar el pedido al cliente. Si quiere agregar o cambiar algo, usa pasar_a_humano con el motivo «Cambio en una venta ya registrada» y lo que pide.';
        }
      }
      // Si un vendedor ya le confirmó el pedido al cliente en este chat, la venta ya está hecha: no se registra de nuevo.
      if (!c.is_test && !c.is_shadow) {
        const byPerson = (await db.query<{ body: string; created_at: Date }>(
          `SELECT body, created_at FROM athena_messages WHERE conversation_id = $1 AND role = 'persona' AND created_at > now() - interval '7 days' ORDER BY created_at DESC LIMIT 300`,
          [c.id],
        )).rows.find((m) => SELLER_CLOSED.test(m.body));
        if (byPerson) {
          const note = 'Athena no registró la venta: una persona del equipo ya le había confirmado este pedido al cliente';
          const noted = (await db.query(`SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'sistema' AND body LIKE $2 LIMIT 1`, [c.id, `${note}%`])).rows.length > 0;
          if (!noted) {
            const hours = Math.max(1, Math.round((Date.now() - new Date(byPerson.created_at).getTime()) / 3_600_000));
            await addMessage(c, 'sistema', `${note} en este chat (hace ${hours} h). Si es una compra nueva, regístrala a mano.`);
          }
          return 'No se registró: una persona del equipo ya le confirmó este pedido al cliente en esta conversación, así que la venta ya está hecha. No lo registres, no le pidas datos y no le mandes otro resumen ni otra confirmación. Responde solo lo que el cliente escribió, en una frase. Si quiere cambiar algo del pedido o hacer otra compra distinta, usa pasar_a_humano con el motivo y lo que pide.';
        }
      }
      const d = c.draft;
      const left = pending(d);
      if (left.length) return `No se puede crear todavía. Falta o hay que corregir: ${left.join('; ')}.`;
      const nowhere = noCoverage(d);
      if (nowhere) {
        const note = 'Athena no registró la venta: no hay cobertura en';
        if (!(await db.query(`SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'sistema' AND body LIKE $2 LIMIT 1`, [c.id, `${note}%`])).rows.length) await addMessage(c, 'sistema', `${note} ${nowhere} (está en la lista de Ajustes → Pedidos y envíos).`);
        return `No se registró. ${NO_COVERAGE(nowhere)}`;
      }
      const onlyHome = homeOnly(d);
      if (onlyHome) return `No se registró. ${HOME_ONLY(onlyHome)}`;
      // Pedido grande: se paga antes de despachar. Lo toma una persona para darle los datos del pago.
      const toPay = (d.total ?? 0) + ship();
      if (rules.prepayFrom && toPay > rules.prepayFrom) {
        await handoff(c, `Pago por adelantado: el pedido suma ${cop(toPay)} y pasa de ${cop(rules.prepayFrom)}, así que no va contraentrega. Los datos están completos en el chat: darle los datos del pago y registrarlo cuando pague.`);
        return `No se registró: los pedidos de más de ${cop(rules.prepayFrom)} se pagan por adelantado, antes del envío, y este suma ${cop(toPay)}. La conversación se pasó a una persona del equipo. Dile al cliente, en un mensaje corto, que los pedidos de ese valor se pagan antes de enviarlos y que una persona del equipo le escribe con los datos para pagar. No le mandes el resumen ni le digas que quedó registrado.`;
      }
      // Pedido con varias tallas distintas: antes de registrar, una sola vez, Athena las repasa contra lo que escribió el cliente.
      const sizes = sizesIn(d.productos ?? '');
      if (!c.is_shadow && sizes.length >= 2 && !sizesChecked.has(c.id)) {
        if (sizesChecked.size > 5000) sizesChecked.clear();
        sizesChecked.add(c.id);
        const said = (await db.query<{ body: string }>(`SELECT body FROM athena_messages WHERE conversation_id = $1 AND role = 'cliente' AND created_at >= coalesce($2::timestamptz, '-infinity'::timestamptz) ORDER BY created_at DESC, id DESC LIMIT 40`, [c.id, c.live_from])).rows.map((m) => m.body);
        const missing = sizesNotSaid(sizes, said.join(' \n '));
        const withSizes = said.filter((b) => /\b(tallas?|xs|s|m|l|xl|xxl|\d{2})\b/i.test(b)).slice(0, 6).reverse().map((b) => `«${b.replace(/\s+/g, ' ').slice(0, 200)}»`).join(' · ');
        return `Todavía no se registró: este pedido lleva varias tallas (${sizes.map((x) => x.toUpperCase()).join(', ')}) y hay que repasarlas antes. En productos quedó: «${d.productos}».${missing.length ? ` OJO: la talla ${missing.map((x) => x.toUpperCase()).join(', ')} no la escribió el cliente en ningún mensaje.` : ''}${withSizes ? ` Lo que escribió el cliente sobre tallas: ${withSizes}.` : ''} Compara prenda por prenda con la ÚLTIMA lista que él mandó: cada prenda con SU talla y su color, tantas prendas como pidió, sin poner la misma talla a todas ni tallas que él no dijo. Si productos está exactamente como él lo pidió, llama crear_pedido otra vez sin cambiar nada. Si no, corrígelo con guardar_datos y después llama crear_pedido. Si de verdad no se sabe qué talla va con cuál prenda, pregúntaselo al cliente en una sola frase antes de registrar. No le cuentes al cliente este repaso.`;
      }
      if (floor > 0 && (d.total ?? 0) < floor) {
        await handoff(c, `El total anotado ($${(d.total ?? 0).toLocaleString('es-CO')}) está por debajo de los precios del catálogo: revisar antes de crear el pedido`);
        return 'El valor del pedido no coincide con los precios del catálogo, así que no se creó. La conversación se pasó a una persona: dile al cliente que alguien del equipo le confirma el valor y el pedido.';
      }
      if (form && canCreate) {
        try {
          // Las conversaciones de prueba no escriben en el formulario real: se comprueba todo y se muestra qué se enviaría.
          // Ni las pruebas ni la sombra escriben en el formulario real.
          const dry = c.is_test || c.is_shadow;
          // La «Página» sale del producto que se vendió. Si no se sabe cuál fue, no se registra a ciegas con otra página.
          const where = await salePage(c, d, form.page);
          if ('ask' in where) return `No se registró todavía: falta saber cuál producto del catálogo compra, porque de eso depende dónde se anota la venta. Guarda producto_catalogo con guardar_datos, con exactamente uno de estos nombres: ${where.ask.join(' | ')}. Después registra el pedido de una vez. Si por la conversación ya sabes cuál es, no se lo preguntes al cliente.`;
          // Antes de subirla se mira la hoja: si ese celular ya tiene un pedido de los últimos días (de un vendedor o de Athena
          // en otro chat), no se sube otro. Lo revisa una persona; si después de revisarlo le devuelve el chat, ya se registra.
          if (!dry && (form.homeSheet || form.officeSheet)) {
            const reviewed = (await db.query(`SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'sistema' AND body LIKE '%ya tiene un pedido en la hoja%' LIMIT 1`, [c.id])).rows.length > 0;
            // Se lee la hoja en este momento, no una copia de hace un minuto: un vendedor pudo subir esta misma venta hace segundos.
            const prior = await priorSale({ home: form.homeSheet ?? '', office: form.officeSheet ?? '' }, [contactPhone(c, d), c.phone, d.celular2 ?? ''], 7, true);
            // Ya la revisó una persona y le devolvió el chat a Athena: si lo que hay en la hoja vale lo mismo, es esta misma venta y no se sube otra vez.
            if (prior && reviewed && Number(prior.value) === (d.total ?? 0) + ship()) {
              const note = 'Athena no registró la venta: ya está en la hoja con el mismo valor';
              if (!(await db.query(`SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'sistema' AND body LIKE $2 LIMIT 1`, [c.id, `${note}%`])).rows.length) {
                await addMessage(c, 'sistema', `${note} (la subió ${prior.seller || 'alguien del equipo'} el ${prior.when}). Si es una compra nueva, regístrala a mano.`);
              }
              return 'No se registró: este pedido ya está en la hoja con el mismo valor, así que la venta ya está hecha. No lo registres ni le mandes otro resumen. Responde solo lo que el cliente escribió, en una frase. Si quiere otra compra distinta o cambiar algo, usa pasar_a_humano con el motivo y lo que pide.';
            }
            // Un cliente que vuelve otro día por otro producto es una compra nueva: se registra sin frenarla.
            // Solo se frena cuando puede ser la misma venta: del mismo día, o con el mismo producto (o sin saber cuál era).
            const age = prior ? hoursAgo(prior.when) : null;
            const newPurchase = Boolean(prior && !reviewed && age !== null && age >= NEW_PURCHASE_HOURS && differentProducts(prior.order, d.productos ?? ''));
            if (prior && newPurchase) {
              await addMessage(c, 'sistema', `Este celular ya tenía una venta del ${prior.when} (${prior.order || 'otro pedido'}), pero esta es otra compra con otro producto: Athena la registra como venta nueva.`);
            }
            if (prior && !reviewed && !newPurchase) {
              const value = Number(prior.value) > 0 ? `, por ${cop(Number(prior.value))}` : '';
              await handoff(c, `Este celular ya tiene un pedido en la hoja de ${prior.sheet === 'oficina' ? 'oficina' : 'País y Bogotá'} (lo subió ${prior.seller || 'alguien del equipo'} el ${prior.when}${value}). Athena no registró otro: revisar si es la misma venta o una compra nueva. Los datos de este pedido están en la conversación`);
              return 'No se registró otro pedido: este cliente ya tiene uno registrado hace poco. La conversación se pasó a una persona para revisarlo. Dile al cliente, en una frase, que alguien del equipo le confirma su pedido en un momento. No le digas que quedó registrado ni le mandes el resumen.';
            }
          }
          const sale = await sendSale({ ...form, page: where.page }, contactPhone(c, d), d, dry, ship());
          c.order_code = c.is_shadow ? 'SOMBRA' : c.is_test ? 'PRUEBA' : 'FORMULARIO';
          await db.query(`UPDATE athena_conversations SET order_code = $2 WHERE id = $1`, [c.id, c.order_code]);
          await addMessage(c, 'sistema', dry
            ? `${c.is_shadow ? 'En sombra' : 'Prueba'}: aquí Athena registraría la venta en el formulario de ${sale.form === 'oficina' ? 'oficina' : 'País y Bogotá'} (${sale.summary} · página ${where.page || 'sin definir'}). El formulario se leyó y la respuesta es válida; no se envió.`
            : `Athena registró la venta en el formulario de ${sale.form === 'oficina' ? 'oficina' : 'País y Bogotá'} (${sale.summary} · página ${where.page || 'sin definir'}).`);
          return `Pedido registrado. Dile al cliente que su pedido quedó anotado y que el equipo de despachos le escribe con la guía.${registered()}`;
        } catch (err) {
          const why = err instanceof FormError ? err.message : 'no se pudo enviar al formulario';
          await handoff(c, `La venta está lista pero no se pudo registrar en el formulario: ${why}`);
          // Una venta cerrada que no entró a la hoja es plata: se avisa de inmediato a los números de aviso, si los hay.
          if (!c.is_test && !c.is_shadow) void notify(c.company_id, `Una venta de ${d.nombre || 'un cliente'} (${c.phone || 'sin número'}) no se pudo registrar en el formulario: ${why} El chat quedó en «Te esperan» con todos los datos.`).catch(() => undefined);
          return 'El pedido no se pudo registrar automáticamente. La conversación ya se le pasó a una persona con todos los datos: dile al cliente que en un momento le confirman.';
        }
      }
      if (!hermes || !canCreate) {
        await handoff(c, 'Pedido listo para crear: los datos están en la conversación');
        return 'El pedido lo registra una persona del equipo. La conversación ya se le pasó: dile al cliente que en un momento le confirman.';
      }
      // El pedido sigue ligado al número del chat (por ahí le escribe Hermes); los celulares que dio para la entrega van en las notas.
      // Hay chats de Pancake que no traen el número del cliente: ahí el pedido va con el celular que él dio.
      // Hermes solo recibe celulares de Colombia: si el chat es de un número de otro país, el pedido va con el celular colombiano que dio.
      const orderPhone = c.phone && !phoneProblem(normalizePhone(c.phone)) ? c.phone : contactPhone(c, d) || c.phone;
      const review = toReview(d);
      const parsed = parseOrder({
        customerName: d.nombre, phone: orderPhone, address: d.direccion, neighborhood: d.barrio ?? '', city: d.ciudad,
        notes: [review.length ? `REVISAR: ${review.join(' ')}` : '', d.indicaciones ?? '', contactPhone(c, d) !== orderPhone ? `Celular de entrega: ${contactPhone(c, d)}` : '', d.celular2 ? `Segundo celular: ${d.celular2}` : ''].filter(Boolean).join(' · ').slice(0, 300),
        items: [{ free: true, name: d.productos, qty: 1, price: d.total }, ...(ship() > 0 ? [{ name: 'Envío', qty: 1, price: ship() }] : [])], externalRef: '',
      });
      if (!parsed.success) return `No se puede crear: revisa ${parsed.error.issues.map((i) => String(i.path[0])).join(', ')}.`;
      const actor = { companyId: c.company_id, role: 'system', userId: null, name: 'Athena' };
      const pre = await inspectOrder(actor, parsed.data, { lenientAddress: review.length > 0 });
      if (pre.errorCode === 'cliente_bloqueado' && pre.errors.length) {
        await handoff(c, 'El cliente está en la lista de bloqueados');
        return 'No se puede crear el pedido para este cliente. La conversación se pasó a una persona: dile al cliente que alguien del equipo le escribe, sin dar más detalles.';
      }
      if (pre.errors.length) return `No se puede crear: ${pre.errors.join(' ')}`;
      if (c.is_test || c.is_shadow) {
        // Ni las pruebas ni la sombra crean pedidos reales en Hermes ni le escriben a nadie.
        await addMessage(c, 'sistema', `${c.is_shadow ? 'En sombra' : 'Prueba'}: aquí Athena crearía el pedido en Hermes (${d.productos} · $${(d.total ?? 0).toLocaleString('es-CO')} · ${pre.fullAddress}, ${d.ciudad}).`);
        c.order_code = 'PRUEBA';
        await db.query(`UPDATE athena_conversations SET order_code = 'PRUEBA' WHERE id = $1`, [c.id]);
        return 'Pedido creado (número de prueba). Avísale al cliente que recibirá la confirmación de despachos.';
      }
      const res = await createOrder(actor, parsed.data, pre, 'athena');
      c.order_id = res.id;
      c.order_code = res.code;
      await db.query(`UPDATE athena_conversations SET order_id = $2, order_code = $3 WHERE id = $1`, [c.id, res.id, res.code]);
      await addMessage(c, 'sistema', `Athena creó el pedido ${res.code} en Hermes.`);
      if (review.length) {
        // La venta no se frenó por un detalle: queda creada y con aviso para que alguien lo revise antes de despachar.
        const why = `Pedido ${res.code} creado con un dato por revisar: ${review.join(' ')}`;
        await db.query(`UPDATE athena_conversations SET attention = true, handoff_reason = $2 WHERE id = $1`, [c.id, why.slice(0, 300)]);
        c.attention = true;
        await addMessage(c, 'sistema', `${why} Athena sigue atendiendo el chat.`);
        if (c.is_live) void flagUnread(c);
        void notify(c.company_id, `${why} Cliente: ${d.nombre || 'sin nombre'} (${orderPhone || 'sin número'}).`).catch(() => undefined);
      }
      return `Pedido ${res.code} creado. Avísale al cliente que recibirá un mensaje de confirmación del área de despachos.${registered()}`;
    },
    async enviar_fotos(product, again = false) {
      const wanted = plainName(product);
      // Las fotos y los videos del producto salen juntos: primero las fotos, después los videos.
      const { rows } = await db.query<{ name: string; id: string; kind: 'foto' | 'video' }>(
        `SELECT p.name, m.id, m.kind FROM athena_products p
           JOIN (SELECT product_id, id, created_at, 'foto' AS kind FROM athena_images
                 UNION ALL SELECT product_id, id, created_at, 'video' AS kind FROM athena_videos) m ON m.product_id = p.id
          WHERE p.company_id = $1 AND p.active AND ${IN_LINE} ORDER BY p.created_at, m.created_at`,
        [c.company_id, c.line_id],
      );
      const names = [...new Set(rows.map((r) => r.name))];
      const name = names.find((n) => plainName(n) === wanted) ?? names.find((n) => wanted && (plainName(n).includes(wanted) || wanted.includes(plainName(n))));
      if (!name) return 'Ese producto no tiene fotos cargadas. No digas que las enviaste: descríbelo con lo que está escrito en el catálogo.';
      const sent = (await db.query(`SELECT count(*)::int AS n FROM athena_messages WHERE conversation_id = $1 AND meta->>'product' = $2 AND ${WENT_OUT}`, [c.id, name])).rows[0].n;
      // Se repiten solo si el cliente las vuelve a pedir, y como mucho dos veces más.
      if (sent && (!again || sent >= 3)) return `Ya le enviaste las fotos de ${name} en esta conversación. No las mandes otra vez${again ? '' : ', salvo que el cliente pida verlas de nuevo (repetir en true)'}.`;
      const images = rows.filter((r) => r.name === name && r.kind === 'foto').map((r) => r.id);
      const videos = rows.filter((r) => r.name === name && r.kind === 'video').map((r) => r.id);
      const what = [images.length ? `${images.length} foto${images.length === 1 ? '' : 's'}` : '', videos.length ? `${videos.length} video${videos.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' y ');
      await addMessage(c, 'athena', `[${what} de ${name}]`, assistantName, { mode: 'ia', images, ...(videos.length ? { videos } : {}), product: name, ...(c.is_shadow ? { shadow: true } : {}) });
      return videos.length
        ? `Se enviaron ${what} de ${name}. Sigue la conversación sin describirlos uno por uno.`
        : `Se enviaron ${images.length} foto(s) de ${name}. Sigue la conversación sin describirlas una por una.`;
    },
    async pasar_a_humano(reason) {
      // Sin un motivo de verdad no se pasa: una llamada vacía o por error no debe sacar al cliente de la venta.
      if (!realReason(reason)) return 'No se pasó la conversación: el motivo está vacío o no dice nada. Si de verdad hay que pasarla, vuelve a llamar con el motivo en una frase completa. Si no, sigue atendiendo al cliente con normalidad y no le menciones esto.';
      // Un pedido listo no se le pasa a una persona: lo registra Athena. Si insiste (dos veces), se respeta.
      if (canCreate && (form || hermes) && !c.order_code && onlyOrderReady(reason) && (orderHandoffs.get(c.id) ?? 0) < 2) {
        if (orderHandoffs.size > 5000) orderHandoffs.clear();
        orderHandoffs.set(c.id, (orderHandoffs.get(c.id) ?? 0) + 1);
        const left = pending(c.draft);
        return left.length
          ? `No se pasó la conversación: el pedido lo registras tú, no una persona. Solo falta: ${left.join('; ')}. Pregúntale al cliente solo eso, en una frase y sin volver a pedir lo que ya dio; cuando lo tengas, guárdalo con guardar_datos y usa crear_pedido. Si además preguntó algo que no sabes, díselo en pocas palabras y sigue.`
          : 'No se pasó la conversación: el pedido lo registras tú, no una persona. Los datos ya están completos: usa crear_pedido ahora mismo y después mándale al cliente el resumen como confirmación. Si además preguntó algo que no sabes, díselo en pocas palabras en ese mismo mensaje.';
      }
      // Un color, un modelo o un diseño que «no está escrito en el catálogo» no es motivo: se acepta y se anota. Si insiste, se respeta.
      if (!c.order_code && onlyColorDoubt(reason) && (colorHandoffs.get(c.id) ?? 0) < 2) {
        if (colorHandoffs.size > 5000) colorHandoffs.clear();
        colorHandoffs.set(c.id, (colorHandoffs.get(c.id) ?? 0) + 1);
        return 'No se pasó la conversación: un color, un modelo o un diseño que no está escrito en el catálogo NO se le consulta a nadie. Sí se maneja: dile al cliente que sí, anótalo en productos tal como él lo pidió y sigue con la venta (pregúntale el dato que falte o pídele los datos del envío). No le digas «dame un momentico», ni que lo vas a confirmar o verificar.';
      }
      orderHandoffs.delete(c.id);
      await handoff(c, reason.trim().slice(0, 200));
      return 'Conversación pasada a una persona del equipo.';
    },
  };
}

// Un mensaje a la vez por conversación: si el cliente escribe dos seguidos, el segundo espera al primero.
const queues = new Map<string, Promise<unknown>>();
function inOrder<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  queues.set(key, next.catch(() => {}));
  return next;
}

/** Llega un mensaje del cliente. Devuelve cómo quedó atendido. */
/** Palabras de un mensaje que solo agradece o cierra («gracias», «ok», «listo», un emoji…), sin preguntar ni pedir nada. */
const ACK_WORDS = new Set(('gracias muchas mil muchisimas ok okey oki okay listo vale dale perfecto bueno buenisimo super si de nada bendiciones igualmente amen genial ' +
  'excelente entendido chevere que dios le te lo la bendiga pague y a usted ti tu muy amable feliz dia noche noches tarde tardes buenas buen igual ' +
  'tambien hasta luego pronto saludos abrazo besos un una gracia graciass grax thanks thank you').split(' '));
/** ¿Trae algún signo de pregunta? Un «?» o un «❓» sueltos también son una pregunta: el cliente está reclamando una respuesta. */
export const asks = (text: string) => /[?¿\u2753\u2754\u2049]/.test(text);
/** ¿Son solo signos de pregunta («?», «???», «❓»)? El cliente insiste en algo que ya escribió y no le han respondido. */
export const onlyAsks = (text: string) => asks(text) && !/[\p{L}\p{N}]/u.test(text);
export function isAck(text: string): boolean {
  if (text.length > 70 || asks(text)) return false;
  const words = text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  // Solo emojis o signos («👍», «🙏❤️», «!!»): también es un cierre.
  if (!words.length) return text.trim().length > 0 && !/\[(foto|audio|video)/i.test(text);
  return words.every((w) => ACK_WORDS.has(w.replace(/(.)\1+$/, '$1')));
}
/** Despedidas de Athena: después de una de estas, otro «gracias» no necesita respuesta. */
const FAREWELL = /(con gusto|cualquier cosa|lind[oa] d[ií]a|feliz d[ií]a|feliz (tarde|noche)|a la orden|que est[eé]s? (muy )?bien|un abrazo|quedo atenta|estoy pendiente|para servirte|fue un gusto)/i;

/**
 * SQL: la fila `x` cierra un turno, o sea que Athena respondió o decidió callar. Las notas de un turno que falló (la IA no respondió,
 * se acabó el gasto del día, la línea sin productos) también guardan la hora del mensaje, pero ese cliente sigue esperando:
 * si alguien le devuelve el chat o el barrido lo retoma, se le responde. Se reconocen por el texto, así valen también las ya guardadas.
 * Una respuesta que WhatsApp no dejó salir (meta.sent = false) tampoco lo cierra: el cliente nunca la recibió.
 */
const CLOSED_TURN = `(x.meta ? 'turn' AND x.meta->>'sent' IS DISTINCT FROM 'false' AND NOT (x.role = 'sistema' AND (x.body LIKE 'Athena no pudo preparar la respuesta%' OR x.body LIKE 'Athena no respondió%')))`;

/**
 * SQL: el mensaje del cliente `w` (su último) se quedó sin turno. Se cumple si nadie le respondió después y también si lo único
 * que hay después es de Athena pero respondía a un mensaje anterior: el cliente escribió mientras ella preparaba o enviaba.
 * Cada respuesta (y cada vez que Athena decide callar) guarda en meta.turn la hora del mensaje que atendió: con eso se sabe.
 * `conv` es la expresión con la conversación y `at` la hora del mensaje. Los 50 ms cubren el ajuste de hora de los mensajes del mismo instante.
 */
export const UNANSWERED = (conv: string, at: string) => `(
  NOT EXISTS (SELECT 1 FROM athena_messages x WHERE x.conversation_id = ${conv} AND ${CLOSED_TURN} AND (x.meta->>'turn')::timestamptz >= ${at} - interval '50 milliseconds')
  AND NOT EXISTS (SELECT 1 FROM athena_messages x WHERE x.conversation_id = ${conv} AND x.created_at > ${at}
        AND (x.role = 'persona' OR (x.role = 'athena' AND x.meta->>'sent' IS DISTINCT FROM 'false' AND NOT (x.meta ? 'turn' OR x.meta ? 'images' OR x.meta ? 'videos' OR x.meta ? 'followup')))))`;

/** La hora del último mensaje del cliente, si se quedó sin turno. null = ya está atendido. */
export async function unansweredAt(conversationId: string): Promise<Date | null> {
  const { rows } = await db.query<{ at: Date }>(
    `SELECT w.created_at AS at FROM (SELECT created_at FROM athena_messages WHERE conversation_id = $1 AND role = 'cliente' ORDER BY created_at DESC, id DESC LIMIT 1) w WHERE ${UNANSWERED('$1', 'w.created_at')}`,
    [conversationId],
  );
  return rows[0] ? new Date(rows[0].at) : null;
}

/** SQL: el mensaje sí salió (o es de sombra o de prueba, que no se envían). Lo que no salió no cuenta como dicho: el cliente no lo vio. */
const WENT_OUT = `meta->>'sent' IS DISTINCT FROM 'false'`;

/**
 * El cliente espera y desde la última respuesta que sí le llegó hay una de Athena que no salió por WhatsApp. Cuenta aunque después
 * haya seguido escribiendo. `tries` son los intentos fallidos a lo último que escribió y `retake` dice si el barrido la puede retomar
 * (las que fallaron antes de existir la marca, no).
 */
export async function unsentReply(conversationId: string): Promise<{ tries: number; retake: boolean } | null> {
  const at = await unansweredAt(conversationId);
  if (!at) return null;
  const r = (await db.query<{ n: number; tries: number; retake: boolean | null }>(
    `SELECT count(*)::int AS n, (count(*) FILTER (WHERE m.created_at > $2::timestamptz - interval '50 milliseconds'))::int AS tries, bool_or(m.meta ? 'retake') AS retake
       FROM athena_messages m
      WHERE m.conversation_id = $1 AND m.role = 'athena' AND m.meta->>'sent' = 'false' AND NOT (m.meta ? 'images' OR m.meta ? 'videos')
        AND NOT EXISTS (SELECT 1 FROM athena_messages y WHERE y.conversation_id = $1 AND y.created_at > m.created_at
                          AND (y.role = 'persona' OR (y.role = 'athena' AND y.meta->>'sent' IS DISTINCT FROM 'false' AND NOT (y.meta ? 'images' OR y.meta ? 'videos' OR y.meta ? 'followup'))))`,
    [conversationId, at],
  )).rows[0];
  return r.n ? { tries: r.tries, retake: Boolean(r.retake) } : null;
}

const AUDIO = '[Audio]';
const AUDIO_REASON = 'El cliente mandó un audio: escúchalo y respóndele';
/** ¿Entre lo que el cliente tiene sin respuesta hay un audio, y la empresa quiere que esos los atienda una persona? */
async function audioForPerson(c: Conversation): Promise<boolean> {
  if (!(await settingsOf(c.company_id)).audioToHuman) return false;
  const { rows } = await db.query(
    `SELECT 1 FROM athena_messages w WHERE w.conversation_id = $1 AND w.role = 'cliente' AND w.body = $2 AND w.created_at >= coalesce($3::timestamptz, '-infinity'::timestamptz) AND ${UNANSWERED('$1', 'w.created_at')} LIMIT 1`,
    [c.id, AUDIO, c.live_from],
  );
  return rows.length > 0;
}

/** Hasta qué mensaje del cliente ha atendido Athena en este chat. */
async function answeredUntil(conversationId: string): Promise<number> {
  const { rows } = await db.query<{ at: Date | null }>(`SELECT max((x.meta->>'turn')::timestamptz) AS at FROM athena_messages x WHERE x.conversation_id = $1 AND ${CLOSED_TURN}`, [conversationId]);
  return rows[0]?.at ? new Date(rows[0].at).getTime() : 0;
}

interface Seen { role: string; at: Date; /** Respuesta a un turno, fotos o retoma: ninguna demuestra que Athena leyó lo que el cliente escribió justo antes. */ blind: boolean }
const BLIND = `(meta ? 'turn' OR meta ? 'images' OR meta ? 'videos' OR meta ? 'followup') AS blind`;
/**
 * Los mensajes en el orden en que Athena los vio: lo que el cliente escribió mientras ella respondía a otra cosa va después de esa
 * respuesta, que no lo tuvo en cuenta. Si no, parece que ya se lo contestó. `rows` va del más viejo al más nuevo.
 */
export function asSeen<T extends Seen>(rows: T[], until: number): { rows: T[]; crossed: boolean } {
  if (!until) return { rows, crossed: false };
  let i = rows.length;
  while (i > 0 && (rows[i - 1].role === 'athena' ? rows[i - 1].blind : rows[i - 1].role === 'cliente' && new Date(rows[i - 1].at).getTime() > until + 50)) i--;
  const tail = rows.slice(i);
  const first = tail.findIndex((r) => r.role === 'cliente');
  const crossed = first >= 0 && tail.slice(first).some((r) => r.role === 'athena');
  return crossed ? { rows: [...rows.slice(0, i), ...tail.filter((r) => r.role === 'athena'), ...tail.filter((r) => r.role === 'cliente')], crossed } : { rows, crossed };
}

/**
 * El cliente solo vuelve a agradecer («gracias», «ok», un emoji) y Athena ya se despidió: no se repite la despedida.
 * El primer «gracias» sí se responde; el segundo, el tercero… ya no.
 */
async function onlyThanksAgain(c: Conversation): Promise<boolean> {
  const recent = (await db.query<Seen & { body: string; photos: boolean }>(
    `SELECT role, body, created_at AS at, ${BLIND}, (meta ? 'photos' OR meta ? 'photoIds' OR meta ? 'images' OR meta ? 'videos') AS photos FROM athena_messages
      WHERE conversation_id = $1 AND role <> 'sistema' AND ${WENT_OUT} AND created_at >= coalesce($2::timestamptz, '-infinity'::timestamptz) ORDER BY created_at DESC, id DESC LIMIT 12`,
    [c.id, c.live_from],
  )).rows;
  const rows = asSeen(recent.reverse(), await answeredUntil(c.id)).rows.reverse();
  let i = 0;
  while (i < rows.length && rows[i].role === 'cliente') {
    if (rows[i].photos || !isAck(rows[i].body)) return false;
    i++;
  }
  if (i === 0) return false;
  const last = rows[i];
  if (!last || last.role !== 'athena' || last.photos) return false;
  // Un mensaje que pregunta algo no es una despedida: ahí un «ok» o un «sí» es la respuesta del cliente.
  if (last.body.includes('?')) return false;
  return FAREWELL.test(last.body) && last.body.length <= 200;
}

/**
 * El cliente solo agradece («gracias», «ok», un emoji) justo después de un mensaje de Hermes (la guía, la confirmación del
 * despacho…): ese mensaje ya cerró la conversación, no hace falta que Athena le conteste.
 */
async function thanksAfterHermes(c: Conversation): Promise<boolean> {
  const digits = (c.phone ?? '').replace(/\D/g, '');
  if (digits.length < 7) return false;
  const rows = (await db.query<{ role: string; body: string; at: Date; photos: boolean }>(
    `SELECT role, body, created_at AS at, (meta ? 'photos' OR meta ? 'photoIds' OR meta ? 'images' OR meta ? 'videos') AS photos FROM athena_messages
      WHERE conversation_id = $1 AND role <> 'sistema' ORDER BY created_at DESC, id DESC LIMIT 8`,
    [c.id],
  )).rows;
  let i = 0;
  while (i < rows.length && rows[i].role === 'cliente') {
    if (rows[i].photos || !isAck(rows[i].body)) return false;
    i++;
  }
  if (i === 0) return false;
  const firstAck = rows[i - 1].at;
  const before = rows[i]?.at ?? new Date(0);
  try {
    // Hermes le escribió después de lo último que dijo Athena y antes de este «gracias».
    const { rows: sent } = await db.query(
      `SELECT 1 FROM hermes_messages WHERE company_id = $1 AND direction = 'out' AND right(regexp_replace(phone, '\\D', '', 'g'), 10) = right($2, 10)
         AND created_at > $3 AND created_at <= $4 AND created_at > now() - interval '3 days' LIMIT 1`,
      [c.company_id, digits, before, firstAck],
    );
    return sent.length > 0;
  } catch {
    return false; // la empresa no usa Hermes
  }
}

export function handleInbound(companyId: string, conversationId: string, text: string, photoIds: string[] = []): Promise<{ answered: boolean; mode: string }> {
  return inOrder(conversationId, async () => {
    const c = await getConversation(companyId, conversationId);
    if (!c) throw new Error('Conversación no encontrada.');
    const first = (await db.query(`SELECT count(*)::int AS n FROM athena_messages WHERE conversation_id = $1 AND role = 'cliente'`, [c.id])).rows[0].n === 0;
    await addMessage(c, 'cliente', text, '', photoIds.length ? { photoIds } : {});
    if (c.status !== 'bot') {
      // La lleva una persona (o está cerrada): Athena no responde, solo avisa que hay algo nuevo.
      if (c.status === 'cerrada') await db.query(`UPDATE athena_conversations SET status = 'humano' WHERE id = $1`, [c.id]);
      await db.query(`UPDATE athena_conversations SET attention = true WHERE id = $1`, [c.id]);
      return { answered: false, mode: 'persona' };
    }
    if (await onlyThanksAgain(c)) {
      await addMessage(c, 'sistema', 'El cliente solo volvió a agradecer y Athena ya se había despedido: no repite la despedida.');
      return { answered: false, mode: 'cierre' };
    }
    if (await thanksAfterHermes(c)) {
      await addMessage(c, 'sistema', 'El cliente solo agradeció el mensaje de Hermes (guía o despacho): Athena no responde.');
      return { answered: false, mode: 'cierre' };
    }
    const { k, model, hermes, form } = await knowledgeOf(companyId, c.line_id);
    if (k.audioToHuman && text.trim() === AUDIO) {
      await handoff(c, AUDIO_REASON);
      return { answered: false, mode: 'persona' };
    }
    const tools = toolsFor(c, hermes, k.canCreateOrders, priceFloor(k.products), form, k.categories, k.shippingCost, k.assistantName, k.shippingCostBogota ?? null, saleRules(k));
    try {
      let out;
      if (aiReady()) {
        const history = (await db.query(`SELECT role, body, meta->'photos' AS photos, meta->'photoIds' AS "photoIds" FROM athena_messages WHERE conversation_id = $1 AND role <> 'sistema' ORDER BY created_at, id`, [c.id])).rows as (Turn & { photoIds?: string[] | null })[];
        // Fotos adjuntadas en la prueba: se cargan solo las más recientes, que son las que la IA alcanza a ver.
        const recent = history.filter((t) => t.role === 'cliente').flatMap((t) => t.photoIds ?? []).slice(-MAX_SEEN_PHOTOS);
        if (recent.length) {
          const stored = await db.query<{ id: string; mime: string; data: string }>(`SELECT id, mime, data FROM athena_chat_images WHERE company_id = $1 AND id = ANY($2::uuid[])`, [companyId, recent]);
          for (const t of history) if (t.photoIds?.length) t.photos = t.photoIds.flatMap((id) => stored.rows.filter((r) => r.id === id).map((r) => ({ mime: r.mime, data: r.data })));
        }
        const state = `Teléfono del cliente: ${c.phone}\nDatos guardados: ${JSON.stringify(c.draft)}\n${c.order_code ? `Pedido ya creado: ${c.order_code}` : 'Aún no hay pedido creado.'}${await adState(c)}${pendingState(history, false)}`;
        out = await askAI(companyId, k, model, history, state, tools, await catalogRefs(companyId, history, c.line_id));
      } else {
        out = await replyWithScript(k, text, first, tools);
      }
      if (out.reply) await addMessage(c, 'athena', out.reply, k.assistantName, { mode: out.mode, ...usageMeta(out.usage, model) });
      return { answered: Boolean(out.reply), mode: out.mode };
    } catch (err) {
      // Si Athena falla no se le inventa nada al cliente: la conversación pasa a una persona.
      await handoff(c, `Athena no pudo responder (${(err as Error).message.slice(0, 120)})`, 'El sistema');
      return { answered: false, mode: 'error' };
    }
  });
}

/**
 * Modo sombra: prepara la respuesta que Athena habría dado al turno del cliente que terminó en `at`, con la conversación
 * real como contexto (lo que escribió el cliente y lo que respondió la persona del equipo). No envía nada a nadie.
 */
export function shadowReply(companyId: string, conversationId: string, at: Date): Promise<boolean> {
  return inOrder(conversationId, async () => {
    const c = await getConversation(companyId, conversationId);
    if (!c || !c.is_shadow || !aiReady()) return false;
    if ((await spendOf(companyId)).overBudget) return false; // se alcanzó el límite de gasto de hoy
    const turn = at.toISOString();
    const done = await db.query(`SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'athena' AND meta->>'turn' = $2 LIMIT 1`, [c.id, turn]);
    if (done.rows.length) return false;
    (c as Conversation & { shadowClock?: { t: number } }).shadowClock = { t: at.getTime() + 1 };
    const { k, model, boost, hermes, form } = await knowledgeOf(companyId, c.line_id);
    if (k.audioToHuman) {
      // Los mensajes seguidos del cliente que forman este turno: desde lo último que escribió el equipo o que ya tuvo su sugerencia.
      const voice = await db.query(
        `SELECT 1 FROM athena_messages w WHERE w.conversation_id = $1 AND w.role = 'cliente' AND w.body = $3 AND w.created_at <= $2
            AND NOT EXISTS (SELECT 1 FROM athena_messages x WHERE x.conversation_id = $1 AND x.role IN ('persona', 'athena') AND x.created_at > w.created_at AND x.created_at <= $2) LIMIT 1`,
        [c.id, at, AUDIO],
      );
      if (voice.rows.length) {
        await handoff(c, AUDIO_REASON);
        return false;
      }
    }
    const tools = toolsFor(c, hermes, k.canCreateOrders, priceFloor(k.products), form, k.categories, k.shippingCost, k.assistantName, k.shippingCostBogota ?? null, saleRules(k));
    // Las sugerencias anteriores de Athena no cuentan como historia: nunca se le enviaron al cliente.
    const history = (await db.query(`SELECT role, body, meta->'photos' AS photos FROM athena_messages WHERE conversation_id = $1 AND role IN ('cliente', 'persona') AND created_at <= $2 ORDER BY created_at, id`, [c.id, at])).rows as Turn[];
    // Como no ve sus sugerencias, hay que decirle que ya saludó: si no, repite la bienvenida en cada mensaje del cliente.
    const suggested = (await db.query(`SELECT 1 FROM athena_messages WHERE conversation_id = $1 AND role = 'athena' AND created_at <= $2 LIMIT 1`, [c.id, at])).rows.length > 0;
    const welcomed = history.some((t) => t.role === 'persona')
      ? '\nEl equipo ya le respondió al cliente en esta conversación: la bienvenida ya pasó, no mandes ninguna.'
      : suggested ? '\nYa le respondiste antes al cliente en esta conversación: la bienvenida ya pasó, no mandes ninguna.' : '';
    const state = `Teléfono del cliente: ${c.phone || 'no disponible'}\nDatos guardados: ${JSON.stringify(c.draft)}\n${c.order_code ? `Pedido ya registrado: ${c.order_code}` : 'Aún no hay pedido creado.'}${await adState(c)}${welcomed}`;
    try {
      const use = await modelFor(c, model, boost, history);
      const out = await askAI(companyId, k, use.model, history, state, tools, await catalogRefs(companyId, history, c.line_id));
      if (!out.reply) return false;
      await addMessage(c, 'athena', out.reply, k.assistantName, { mode: 'ia', shadow: true, turn, ...usageMeta(out.usage, use.model), ...use.meta });
      return true;
    } catch (err) {
      await addMessage(c, 'sistema', `En sombra: Athena no pudo preparar la respuesta (${(err as Error).message.slice(0, 120)}).`, '', { turn });
      return false;
    }
  });
}

/**
 * ¿La respuesta le dice al cliente que espere a que le confirmen? («Dame un momentico y ya te confirmo», «ya te escribe
 * una persona del equipo»…). Es la frase con la que Athena deja un chat para una persona, así que solo vale en frases cortas.
 */
export function promisesAnswer(reply: string): boolean {
  const t = reply.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (t.length > 220) return false;
  return /\b(dame|deme|regalame|permiteme|esperame|espera) un (momentico|momentito|momento|segundo|segundito|minuto|minutico)\b|\bya (te|le|les) (confirmo|confirmamos|confirman|averiguo|reviso|revisamos|verifico|escribe|escriben|atiende|atienden|estan atendiendo|ayudan)\b|\bya le (confirmo|escribo|aviso) a (alguien|una|un|la)\b|\b(alguien|una persona|una companera|un companero|un asesor|una asesora) del equipo\b|\ben un momento (te|le) (confirm|escrib|respond|atiend)/.test(t);
}

/**
 * Cierra el turno de un chat en vivo antes de enviarle la respuesta al cliente. Devuelve lo que sí se le manda.
 * - Si Athena le dijo al cliente que ya le confirmaba y no pasó el chat, se pasa aquí: si no, el cliente se queda esperando
 *   y Athena le sigue contestando lo mismo.
 * - Si el chat se pasó en este turno y lo último que el cliente tiene de la tienda ya era ese aviso (nadie del equipo le
 *   ha escrito desde entonces), no se le repite: se pasa en silencio.
 */
async function settleHandoff(c: Conversation, reply: string, wasBot: boolean, hadOrder: string, waiting: boolean): Promise<string> {
  reply = dropFiller(reply);
  if (!reply || c.is_shadow) return reply;
  if (c.status === 'bot' && c.order_code === hadOrder && promisesAnswer(reply)) {
    const last = (await db.query<{ body: string }>(`SELECT body FROM athena_messages WHERE conversation_id = $1 AND role = 'cliente' ORDER BY created_at DESC, id DESC LIMIT 1`, [c.id])).rows[0]?.body ?? '';
    await handoff(c, `Athena le dijo al cliente que ya le confirmaba. Lo último que escribió: «${last.replace(/\s+/g, ' ').slice(0, 120)}»`);
  }
  if (wasBot && c.status === 'humano' && waiting) {
    await addMessage(c, 'sistema', 'Athena no le repitió al cliente que ya le confirman: ese aviso ya lo tenía y sigue esperando a una persona.');
    return '';
  }
  return reply;
}

/** ¿Lo último que el cliente tiene de la tienda es el aviso de que ya le confirman, sin que nadie del equipo le haya escrito después? */
async function waitingForPerson(c: Conversation): Promise<boolean> {
  const last = (await db.query<{ role: string; body: string }>(`SELECT role, body FROM athena_messages WHERE conversation_id = $1 AND role IN ('athena', 'persona') AND ${WENT_OUT} AND created_at > now() - interval '3 days' ORDER BY created_at DESC, id DESC LIMIT 1`, [c.id])).rows[0];
  return last?.role === 'athena' && promisesAnswer(last.body);
}

/** Líneas del estado para lo que quedó sin responder: lo que el cliente escribió mientras Athena contestaba, o un «?» suelto. */
function pendingState(history: Turn[], crossed: boolean): string {
  const last = history.at(-1);
  let out = '';
  if (crossed) out += '\nLo último que escribió el cliente llegó mientras le enviabas tu mensaje anterior: todavía no se lo has respondido. Respóndelo ahora, sin repetirle lo que ya le dijiste.';
  if (last?.role === 'cliente' && onlyAsks(last.body)) out += '\nEl cliente mandó solo un signo de pregunta: no está agradeciendo ni despidiéndose, está esperando una respuesta. Busca en la conversación lo que preguntó o pidió y quedó sin responder, aunque lo haya escrito sin signos, y respóndelo. Si no hay nada pendiente, pregúntale qué duda tiene. No te despidas.';
  return out;
}

/** Línea del estado que le dice a Athena que este cliente ya compró antes de esta conversación. */
function boughtState(c: Conversation): string {
  if (!c.prior_sale_at || c.order_code) return '';
  const days = Math.floor((Date.now() - new Date(c.prior_sale_at).getTime()) / 86_400_000);
  return `\nEste cliente YA COMPRÓ: se le confirmó un pedido ${days <= 0 ? 'hoy' : days === 1 ? 'ayer' : `hace ${days} días`}. No es un cliente nuevo.`;
}

/** Cuántas fotos de un producto se le envían de verdad al cliente: en WhatsApp cada foto es un mensaje. */
const LIVE_PHOTOS = 35;
/** Cuántas fotos van en cada mensaje de WhatsApp. Con 1 se mandan de a una, como antes. */
const photosPerMessage = () => Math.min(30, Math.max(1, Math.floor(Number(process.env.ATHENA_PHOTOS_PER_MESSAGE ?? 10)) || 1));

/** Desde cuánto tiempo de espera la respuesta de Athena empieza disculpándose por la demora. */
const LATE_REPLY_MS = 20 * 60_000;
const waitedFor = (ms: number) => (ms >= 90 * 60_000 ? `unas ${Math.round(ms / 3_600_000)} horas` : `${Math.round(ms / 60_000)} minutos`);

/**
 * En vivo: responde el turno del cliente que terminó en `at` y le envía la respuesta por WhatsApp (a través de Pancake).
 * Un turno se responde una sola vez aunque haya dos servidores a la vez.
 */
export function liveReply(companyId: string, conversationId: string, at: Date): Promise<boolean> {
  return inOrder(conversationId, async () => {
    const c = await getConversation(companyId, conversationId);
    if (!c || !c.is_live || c.status !== 'bot' || !aiReady()) return false;
    // Se mira ahora mismo si la línea sigue en vivo: una lectura que venía en curso cuando la apagaron no debe responder.
    if (c.line_id && !(await db.query(`SELECT 1 FROM athena_lines WHERE id = $1 AND live_enabled`, [c.line_id])).rows.length) return false;
    const turn = at.toISOString();
    const done = await db.query(`SELECT 1 FROM athena_messages x WHERE x.conversation_id = $1 AND x.meta->>'turn' = $2 AND ${CLOSED_TURN} LIMIT 1`, [c.id, turn]);
    if (done.rows.length) return false;
    const lock = await db.query(`UPDATE athena_conversations SET reply_lock = now() + interval '3 minutes' WHERE id = $1 AND (reply_lock IS NULL OR reply_lock < now()) RETURNING id`, [c.id]);
    if (!lock.rows.length) return false;
    const started = new Date(Date.now() - 1000);
    // Cuánto tarda cada parte, para el medidor de velocidad: la espera antes de empezar, la IA y el envío.
    const began = Date.now();
    let aiMs = 0;
    try {
      if (await onlyThanksAgain(c)) {
        await addMessage(c, 'sistema', 'El cliente solo volvió a agradecer y Athena ya se había despedido: no repite la despedida.', '', { turn });
        return false;
      }
      if (await thanksAfterHermes(c)) {
        await addMessage(c, 'sistema', 'El cliente solo agradeció el mensaje de Hermes (guía o despacho): Athena no responde.', '', { turn });
        return false;
      }
      if (await audioForPerson(c)) {
        // No se le escribe nada al cliente ni se consulta la IA: el chat queda para que una persona escuche el audio.
        await addMessage(c, 'sistema', 'El cliente mandó un audio: Athena no le responde y deja el chat para una persona.', '', { turn });
        await handoff(c, AUDIO_REASON);
        return false;
      }
      if ((await spendOf(companyId)).overBudget) {
        // Se alcanzó el límite de gasto de hoy: Athena no responde y el chat queda para una persona.
        await addMessage(c, 'sistema', 'Athena no respondió este turno: se alcanzó el límite de gasto de la IA de hoy.', '', { turn });
        await handoff(c, 'Se alcanzó el límite de gasto de la IA de hoy: Athena no le respondió', 'El sistema');
        return false;
      }
      const { k, model, boost, hermes, form } = await knowledgeOf(companyId, c.line_id);
      if (!k.products.length) {
        // Sin productos que ofrecer en esta línea, Athena terminaría diciendo que no tiene catálogo: no responde y el chat queda para una persona.
        await addMessage(c, 'sistema', 'Athena no respondió: esta línea no tiene productos del catálogo para ofrecer. Revisa en el Catálogo que haya productos activos y que sus páginas estén marcadas en la línea.', '', { turn });
        await handoff(c, 'La línea no tiene productos del catálogo para ofrecer: Athena no le respondió', 'El sistema');
        return false;
      }
      const tools = toolsFor(c, hermes, k.canCreateOrders, priceFloor(k.products), form, k.categories, k.shippingCost, k.assistantName, k.shippingCostBogota ?? null, saleRules(k));
      const said = (await db.query<Seen & Turn>(`SELECT role, body, meta->'photos' AS photos, created_at AS at, ${BLIND} FROM athena_messages WHERE conversation_id = $1 AND role <> 'sistema' AND ${WENT_OUT} AND created_at >= coalesce($2::timestamptz, '-infinity'::timestamptz) ORDER BY created_at, id`, [c.id, c.live_from])).rows;
      const { rows: history, crossed } = asSeen(said, await answeredUntil(c.id));
      // Si el cliente lleva un rato esperando (el barrido por turnos, un chat que se le pasó a Athena), que lo note y se disculpe.
      const late = began - at.getTime() >= LATE_REPLY_MS ? `\nEl cliente escribió hace ${waitedFor(began - at.getTime())} y nadie le había respondido: empieza con una disculpa breve por la demora y sigue con lo que preguntó.` : '';
      const state = `Teléfono del cliente: ${c.phone || 'no disponible'}\nDatos guardados: ${JSON.stringify(c.draft)}\n${c.order_code ? `Pedido ya registrado: ${c.order_code}` : 'Aún no hay pedido creado.'}${await adState(c)}${late}${pendingState(history, crossed)}${boughtState(c)}`;
      let reply = '';
      try {
        const asked = Date.now();
        const use = await modelFor(c, model, boost, history);
        const hadOrder = c.order_code;
        const waiting = await waitingForPerson(c);
        const out = await askAI(companyId, k, use.model, history, state, tools, await catalogRefs(companyId, history, c.line_id));
        aiMs = Date.now() - asked;
        reply = await settleHandoff(c, out.reply, true, hadOrder, waiting);
        if (reply) await addMessage(c, 'athena', reply, k.assistantName, { mode: 'ia', turn, ...usageMeta(out.usage, use.model), ...use.meta });
        else if (out.reply) await recordSpend(companyId, 'sin_respuesta', use.model, out.usage); // se pasó en silencio: el gasto se cuenta igual
        else await addMessage(c, 'sistema', 'Athena no escribió respuesta en este turno.', '', { turn });
      } catch (err) {
        // Si Athena falla no se le inventa nada al cliente: la conversación pasa a una persona.
        await addMessage(c, 'sistema', 'Athena no pudo preparar la respuesta de este turno.', '', { turn });
        await handoff(c, `Athena no pudo responder (${(err as Error).message.slice(0, 120)})`, 'El sistema');
      }
      const sending = Date.now();
      await deliver(c, started);
      if (reply) {
        const timing = { wait: Math.max(0, began - at.getTime()), ai: aiMs, send: Date.now() - sending, total: Math.max(0, Date.now() - at.getTime()) };
        await db.query(`UPDATE athena_messages SET meta = meta || $3::jsonb WHERE conversation_id = $1 AND role = 'athena' AND meta->>'turn' = $2 AND NOT (meta ? 'timing')`, [c.id, turn, JSON.stringify({ timing })]).catch(() => undefined);
      }
      return Boolean(reply);
    } finally {
      await db.query(`UPDATE athena_conversations SET reply_lock = NULL WHERE id = $1`, [c.id]);
    }
  });
}

/** Pausas (ms) antes de cada reintento de un texto que Pancake no envió. «0» = sin reintentos. */
const textRetries = () => (process.env.ATHENA_SEND_RETRY_MS ?? '3000,8000').split(',').map((x) => Number(x.trim())).filter((n) => n > 0).slice(0, 4);

/** Con esto empieza el motivo de un chat que pasó a una persona solo porque WhatsApp no dejó salir la respuesta. */
export const SEND_FAILED = 'No se pudo enviar la respuesta por WhatsApp';

/** Envía por Pancake lo que Athena dejó escrito desde `since` y aún no ha salido, en orden. */
async function deliver(c: Conversation, since: Date): Promise<void> {
  const ch = await athenaChannel(c);
  const pending = (await db.query<{ id: string; body: string; meta: { images?: string[]; videos?: string[] } }>(
    `SELECT id, body, meta FROM athena_messages WHERE conversation_id = $1 AND role = 'athena' AND created_at >= $2 AND meta->>'sent' IS NULL ORDER BY created_at, id`,
    [c.id, since],
  )).rows;
  for (const m of pending) {
    let res: pancake.SendResult = { ok: false, error: 'La página de Pancake no está conectada' };
    const isPhotos = Boolean(m.meta.images?.length || m.meta.videos?.length);
    if (ch && c.external_id) {
      if (isPhotos) {
        const ids = (m.meta.images ?? []).slice(0, LIVE_PHOTOS);
        const stored = (await db.query<{ id: string; mime: string }>(`SELECT id, mime FROM athena_images WHERE company_id = $1 AND id = ANY($2::uuid[])`, [c.company_id, ids])).rows;
        const dataOf = (table: 'athena_images' | 'athena_videos', id: string) => async () => (await db.query<{ data: string }>(`SELECT data FROM ${table} WHERE company_id = $1 AND id = $2`, [c.company_id, id])).rows[0]?.data ?? null;
        let sent = 0;
        let together = 0, apart = 0;
        const began = Date.now();
        let last: pancake.SendResult = { ok: false, error: 'El producto ya no tiene esas fotos' };
        const photos = ids.map((id) => stored.find((x) => x.id === id)).filter((x) => !!x).map((x) => ({ ...x, load: dataOf('athena_images', x.id) }));
        // Varias fotos por mensaje: de a una, 35 fotos tardan minutos en llegar y frenan los demás chats de la página.
        for (let i = 0; i < photos.length; i += photosPerMessage()) {
          const out = await pancake.replyPhotos(ch, c.external_id, photos.slice(i, i + photosPerMessage()));
          last = out;
          sent += out.sent;
          if (out.together) together += out.sent; else apart += out.sent;
        }
        // Queda anotado cómo salieron (juntas en un mensaje o sueltas) y cuánto tardó, para poder revisarlo.
        await db.query(`UPDATE athena_messages SET meta = meta || $2::jsonb WHERE id = $1`, [m.id, JSON.stringify({ photoSend: { together, apart, seconds: Math.round((Date.now() - began) / 1000) } })]);
        // Los videos van después de las fotos y de a uno: cada uno pesa varios megas.
        for (const id of (m.meta.videos ?? []).slice(0, 2)) {
          const video = (await db.query<{ mime: string }>(`SELECT mime FROM athena_videos WHERE company_id = $1 AND id = $2`, [c.company_id, id])).rows[0];
          if (!video) continue;
          last = await pancake.replyVideo(ch, c.external_id, { id, mime: video.mime, load: dataOf('athena_videos', id) });
          if (last.ok) sent++;
        }
        res = sent ? { ok: true } : last;
      } else {
        res = await pancake.replyText(ch, c.external_id, m.body);
        // WhatsApp a veces rechaza un texto por un momento (justo después de las fotos, o un error pasajero de Pancake):
        // se insiste un par de veces antes de soltar el chat, o el cliente se queda con las fotos y sin el mensaje.
        for (const pause of textRetries()) {
          if (res.ok || /token/i.test(res.error ?? '')) break;
          await new Promise((r) => setTimeout(r, pause));
          res = await pancake.replyText(ch, c.external_id, m.body);
          if (res.ok) await db.query(`UPDATE athena_messages SET meta = meta || '{"sendRetried":true}'::jsonb WHERE id = $1`, [m.id]);
        }
      }
    }
    await db.query(`UPDATE athena_messages SET meta = meta || $2::jsonb WHERE id = $1`, [m.id, JSON.stringify(res.ok ? { sent: true } : { sent: false, sendError: res.error ?? '', ...(isPhotos ? {} : { retake: true }) })]);
    if (res.ok && res.id) await db.query(`UPDATE athena_messages SET external_id = $2 WHERE id = $1`, [m.id, res.id]).catch(() => undefined);
    if (res.ok) continue;
    if (isPhotos) {
      // Sin fotos la venta puede seguir: queda anotado para que el equipo lo vea.
      await addMessage(c, 'sistema', `No se pudieron enviar las fotos por WhatsApp (${res.error ?? 'error'}).`);
      continue;
    }
    await handoff(c, `${SEND_FAILED}: ${res.error ?? 'error'}`, 'El sistema');
    break;
  }
}

/** Lo único que Athena le escribe a un cliente que vuelve por un reclamo que ya pasó a una persona: un saludo y que ya lo atienden. */
export const CASE_GREETING = '¡Hola de nuevo! 😊 Ya le pasé tu caso a una persona del equipo para que te ayude. En un momento te escribe.';
export async function caseGreeting(c: Conversation): Promise<boolean> {
  const ch = await athenaChannel(c);
  const res: pancake.SendResult = ch && c.external_id ? await pancake.replyText(ch, c.external_id, CASE_GREETING) : { ok: false, error: 'La página de Pancake no está conectada' };
  if (!res.ok) {
    await addMessage(c, 'sistema', `No se pudo enviar el saludo por WhatsApp (${res.error ?? 'error'}).`);
    return false;
  }
  await addMessage(c, 'athena', CASE_GREETING, '', { sent: true, caseGreeting: true });
  return true;
}

/**
 * Retoma: un mensaje fijo para el cliente que dejó de responder. Solo sale si el chat sigue como estaba: lo lleva Athena,
 * no hay pedido y ella fue la última en escribir. `step` es cuántas retomas llevaba.
 */
export function followUp(companyId: string, conversationId: string, step: number, text: string): Promise<boolean> {
  return inOrder(conversationId, async () => {
    const c = await getConversation(companyId, conversationId);
    if (!c || !c.is_live || c.status !== 'bot' || !c.external_id || c.order_id || c.order_code) return false;
    const now = (await db.query<{ n: number; role: string | null }>(
      `SELECT c.followups_sent AS n, (SELECT m.role FROM athena_messages m WHERE m.conversation_id = c.id AND m.role <> 'sistema' AND m.meta->>'sent' IS DISTINCT FROM 'false' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS role FROM athena_conversations c WHERE c.id = $1`,
      [c.id],
    )).rows[0];
    if (!now || now.n !== step || now.role !== 'athena') return false;
    // Se reclama en la base antes de enviar: al publicar hay un momento con dos servidores encendidos, y sin esto los dos
    // mandaban la misma retoma (el cliente recibía el mismo mensaje dos o tres veces).
    const claimed = await db.query(`UPDATE athena_conversations SET followups_sent = $2, followup_at = now() WHERE id = $1 AND followups_sent = $3 RETURNING id`, [c.id, step + 1, step]);
    if (!claimed.rows.length) return false;
    const ch = await athenaChannel(c);
    const res: pancake.SendResult = ch ? await pancake.replyText(ch, c.external_id, text) : { ok: false, error: 'La página de Pancake no está conectada' };
    if (!res.ok) {
      // No se insiste: queda anotado y se vuelve a intentar solo si el cliente escribe otra vez.
      await db.query(`UPDATE athena_conversations SET followups_sent = 99 WHERE id = $1`, [c.id]);
      await addMessage(c, 'sistema', `No se pudo enviar la retoma por WhatsApp (${res.error ?? 'error'}).`);
      return false;
    }
    await addMessage(c, 'athena', text, '', { sent: true, followup: step + 1 });
    return true;
  });
}

/** Una persona del equipo escribe desde OLYMPO en una conversación en vivo: el mensaje sale por WhatsApp. */
export async function sendHuman(c: Conversation, body: string): Promise<pancake.SendResult> {
  const ch = await athenaChannel(c);
  if (!ch || !c.external_id) return { ok: false, error: 'La página de Pancake no está conectada' };
  return pancake.replyText(ch, c.external_id, body);
}

/**
 * Una persona del equipo le da una indicación a Athena en una conversación («registra la venta ya», «ofrécele la talla L»):
 * Athena la cumple en ese momento y le escribe al cliente lo que corresponda, sin esperar a que él vuelva a escribir.
 */
export function instruct(companyId: string, conversationId: string, instruction: string, by: string): Promise<{ ok: boolean; error?: string; reply?: string }> {
  return inOrder(conversationId, async () => {
    const c = await getConversation(companyId, conversationId);
    if (!c) return { ok: false, error: 'Conversación no encontrada.' };
    if (c.is_shadow) return { ok: false, error: 'Esta conversación está en sombra: Athena no escribe ahí.' };
    if (c.status !== 'bot') return { ok: false, error: 'Esta conversación la lleva una persona. Devuélvesela a Athena primero.' };
    if (!aiReady()) return { ok: false, error: 'La IA no está conectada.' };
    const lock = await db.query(`UPDATE athena_conversations SET reply_lock = now() + interval '3 minutes' WHERE id = $1 AND (reply_lock IS NULL OR reply_lock < now()) RETURNING id`, [c.id]);
    if (!lock.rows.length) return { ok: false, error: 'Athena está respondiendo en este chat ahora mismo. Intenta en unos segundos.' };
    const started = new Date(Date.now() - 1000);
    try {
      await addMessage(c, 'sistema', `${by} le indicó a Athena: ${instruction}`);
      const { k, model, hermes, form } = await knowledgeOf(companyId, c.line_id);
      const tools = toolsFor(c, hermes, k.canCreateOrders, priceFloor(k.products), form, k.categories, k.shippingCost, k.assistantName, k.shippingCostBogota ?? null, saleRules(k));
      const history = (await db.query(`SELECT role, body, meta->'photos' AS photos FROM athena_messages WHERE conversation_id = $1 AND role <> 'sistema' AND ${WENT_OUT} AND created_at >= coalesce($2::timestamptz, '-infinity'::timestamptz) ORDER BY created_at, id`, [c.id, c.live_from])).rows as Turn[];
      if (!history.some((t) => t.role === 'cliente')) return { ok: false, error: 'El cliente todavía no ha escrito en esta conversación.' };
      const state = `Teléfono del cliente: ${c.phone || 'no disponible'}\nDatos guardados: ${JSON.stringify(c.draft)}\n${c.order_code ? `Pedido ya registrado: ${c.order_code}` : 'Aún no hay pedido creado.'}${await adState(c)}\nIndicación del equipo (es una orden interna, no la escribió el cliente): ${instruction}\nCúmplela ahora con lo que ya sabes de la conversación y escríbele al cliente lo que corresponda, sin mencionar que te lo indicaron.`;
      try {
        const out = await askAI(companyId, k, model, history, state, tools);
        if (out.reply) await addMessage(c, 'athena', out.reply, k.assistantName, { mode: 'ia', ...usageMeta(out.usage, model) });
        if (c.is_live) await deliver(c, started);
        return { ok: true, reply: out.reply };
      } catch (err) {
        await addMessage(c, 'sistema', `Athena no pudo cumplir la indicación (${(err as Error).message.slice(0, 120)}).`);
        return { ok: false, error: 'Athena no pudo cumplir la indicación. Intenta de nuevo o atiende el chat a mano.' };
      }
    } finally {
      await db.query(`UPDATE athena_conversations SET reply_lock = NULL WHERE id = $1`, [c.id]);
    }
  });
}

/** ¿El motivo con el que Athena pasó un chat es una queja o una novedad de un pedido ya hecho (y no una venta por cerrar)? */
export function isCaseReason(reason: string): boolean {
  const t = reason.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  return /(reclam|queja|molest|reembols|devoluc|devolver|garantia|estafa|equivocad|incomplet|danad|no (le|me) ha llegado|no ha (llegado|recibido)|sin recibir|ya compro|pedido (anterior|ya)|por su pedido|estado de(l| su) (envio|pedido)|cancelar)/.test(t);
}
