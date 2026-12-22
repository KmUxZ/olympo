// Cliente de la API de LogiGho (docs/logigho). Las llaves son por aplicación: con el identificador y el secreto
// se pide un token de una hora, y cada llamada lleva ese token más la llave de la API.
// Nunca se registran los datos del destinatario: de un fallo solo se guarda el código y el traceId.
// LOGIGHO_TOKEN_URL y LOGIGHO_API_URL permiten probar contra un LogiGho de mentira.

const tokenUrl = () => process.env.LOGIGHO_TOKEN_URL ?? 'https://auth.logigho.com/oauth2/token';
const apiUrl = () => (process.env.LOGIGHO_API_URL ?? 'https://api.logigho.com').replace(/\/+$/, '');
const TIMEOUT = 30_000;

export interface Credentials { clientId: string; clientSecret: string; apiKey: string }
export const CARRIERS = ['INTERRAPIDISIMO', 'ENVIA', 'TCC', 'SERVIENTREGA'] as const;
export type Carrier = (typeof CARRIERS)[number];

export class LogighoError extends Error {
  status: number;
  code: string;
  traceId: string;
  reason: string;
  requestId: string;
  constructor(status: number, code: string, message: string, extra: { traceId?: string; reason?: string; requestId?: string } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.traceId = extra.traceId ?? '';
    this.reason = extra.reason ?? '';
    this.requestId = extra.requestId ?? '';
  }
}

const tokens = new Map<string, { token: string; until: number }>();

async function tokenOf(c: Credentials, renew = false): Promise<string> {
  const cached = tokens.get(c.clientId);
  if (!renew && cached && cached.until > Date.now()) return cached.token;
  let res: Response;
  try {
    res = await fetch(tokenUrl(), {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch {
    throw new LogighoError(0, 'sin_conexion', 'No se pudo conectar con LogiGho. Intenta de nuevo en unos minutos.');
  }
  const data: any = await res.json().catch(() => null);
  if (!res.ok || typeof data?.access_token !== 'string' || !data.access_token) {
    if (res.status === 400 || res.status === 401) throw new LogighoError(401, 'credenciales', 'LogiGho rechazó el identificador o el secreto de la aplicación.');
    throw new LogighoError(res.status, 'token', `LogiGho no entregó la sesión (respondió ${res.status}).`);
  }
  const seconds = Number(data.expires_in) > 120 ? Number(data.expires_in) : 600;
  tokens.set(c.clientId, { token: data.access_token, until: Date.now() + (seconds - 60) * 1000 });
  return data.access_token;
}

/** Explicación en palabras de quien despacha. El detalle de LogiGho se añade cuando lo trae. */
const MEANING: Record<string, string> = {
  SCOPE_INSUFICIENTE: 'La aplicación de LogiGho no tiene permiso para esta acción. Crea una con el permiso «Operar todo».',
  CLIENTE_NO_REGISTRADO: 'La cuenta de LogiGho aún no está habilitada para la conexión. Pídele a LogiGho que la active.',
  CLIENTE_BLOQUEADO: 'La cuenta de LogiGho está bloqueada. Habla con LogiGho.',
  IP_NO_PERMITIDA: 'LogiGho no acepta llamadas desde este servidor. Pídeles que permitan su dirección.',
  TIENDA_NO_PERMITIDA: 'Esa tienda no está asignada a la aplicación de LogiGho.',
  TIENDA_BLOQUEADA: 'Esa tienda está bloqueada en LogiGho para crear envíos.',
  TRANSPORTADORA_NO_PERMITIDA: 'La cuenta de LogiGho no tiene habilitada esa transportadora.',
  PRODUCTO_NO_PERMITIDO: 'El producto configurado no está disponible para esa tienda en LogiGho.',
  CUPO_SUSPENDIDO: 'El cupo de LogiGho está suspendido. Revisa «Cobros y cupo».',
  CUPO_INSUFICIENTE: 'No alcanza el cupo de LogiGho para este envío. Recarga o pide más cupo.',
  CUPO_TARIFA_NO_RESUELTA: 'LogiGho no pudo calcular el costo de este envío para esa ruta.',
  CIUDAD_SIN_COBERTURA: 'La transportadora no llega a esa ciudad.',
  PRODUCTOS_REQUERIDOS: 'Esta tienda de LogiGho exige indicar el producto. Configúralo en el operador.',
  ORIGEN_NO_CONFIGURADO: 'La tienda no tiene dirección de origen en LogiGho. Pídeles que la configuren.',
  TRANSPORTADORA_RECHAZO: 'La transportadora no aceptó el envío.',
  TRANSPORTADORA_NO_DISPONIBLE: 'La transportadora no está respondiendo. Intenta de nuevo en unos minutos.',
  LIMITE_DIARIO_ALCANZADO: 'Se llegó al máximo de envíos de hoy en LogiGho.',
  PEDIDO_NO_ENCONTRADO: 'LogiGho no encuentra ese pedido.',
  GUIA_NO_ENCONTRADA: 'LogiGho no encuentra esa guía.',
  SOLICITUD_EN_CURSO: 'LogiGho todavía está creando esa guía.',
  IDEMPOTENCY_CONFLICTO: 'Ese pedido ya se había enviado a LogiGho con otros datos.',
};
const NOT_CANCELLABLE: Record<string, string> = {
  NoCreada: 'El pedido nunca llegó a tener guía: no hay nada que anular.',
  EnProceso: 'La guía todavía se está creando. Espera un momento y vuelve a intentar.',
  EstadoNoAnulable: 'La transportadora ya recibió o movió el paquete: ya no se puede anular desde aquí.',
  TransportadoraNoAnulo: 'La transportadora no aceptó la anulación. Intenta más tarde.',
  AnuladaEnTransportadoraSinConfirmarEnLogiGho: 'La transportadora la anuló pero LogiGho no lo confirmó: escríbele a LogiGho, no lo intentes de nuevo.',
};

function problem(status: number, data: any): LogighoError {
  const code = String(data?.codigo ?? (status === 403 ? 'SIN_PERMISO' : 'ERROR')).slice(0, 60);
  const fields = Array.isArray(data?.errores) ? data.errores.map((e: any) => [e?.campo, e?.mensaje].filter((x) => typeof x === 'string').join(': ')).filter(Boolean).slice(0, 5).join('; ') : '';
  const detail = typeof data?.detail === 'string' ? data.detail : typeof data?.message === 'string' ? data.message : '';
  const reason = typeof data?.motivo === 'string' ? data.motivo : '';
  const base = code === 'PEDIDO_NO_ANULABLE' ? (NOT_CANCELLABLE[reason] ?? 'LogiGho no permite anular este pedido.') : (MEANING[code] ?? '');
  // En una validación el detalle dice qué campo corregir; en un rechazo, el motivo de la transportadora.
  const extra = [fields, !fields || !base ? detail : ''].filter(Boolean).join(' · ').slice(0, 300);
  const message = [base || (status === 403 ? 'LogiGho no permite esta consulta con estas llaves.' : `LogiGho respondió ${status}.`), extra && extra !== base ? `(${extra})` : ''].filter(Boolean).join(' ');
  return new LogighoError(status, code, message, { traceId: typeof data?.traceId === 'string' ? data.traceId.slice(0, 80) : '', reason, requestId: typeof data?.solicitudId === 'string' ? data.solicitudId.slice(0, 80) : '' });
}

interface Reply { status: number; data: any; retryAfter: number }

async function request(c: Credentials, method: 'GET' | 'POST', path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  const once = async (renew: boolean): Promise<Response> => {
    const token = await tokenOf(c, renew);
    try {
      return await fetch(apiUrl() + path, {
        method,
        headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'x-api-key': c.apiKey, ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...opts.headers },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch {
      throw new LogighoError(0, 'sin_conexion', 'No se pudo conectar con LogiGho. Intenta de nuevo en unos minutos.');
    }
  };
  let res = await once(false);
  if (res.status === 401) res = await once(true);
  const data: any = await res.json().catch(() => null);
  if (res.status === 401) throw new LogighoError(401, 'credenciales', 'LogiGho no aceptó las llaves guardadas. Vuelve a conectar la cuenta.');
  if (!res.ok) throw problem(res.status, data);
  return { status: res.status, data, retryAfter: Number(res.headers.get('retry-after')) || 15 };
}

export interface Shipment {
  requestId: string;
  /** RECIBIDA | CREANDO | CREADA | FALLIDA | INCIERTA | ANULADA */
  state: string;
  guide: string;
  reason: string;
  labelUrl: string;
  labelReady: boolean;
  /** Transportadora con que salió (INTERRAPIDISIMO, ENVIA…), si LogiGho la devuelve. */
  carrier: string;
}

const shipment = (d: any): Shipment => ({
  requestId: String(d?.solicitudId ?? ''),
  state: String(d?.estado ?? '').toUpperCase(),
  guide: typeof d?.numeroGuia === 'string' ? d.numeroGuia : '',
  reason: typeof d?.motivo === 'string' ? d.motivo.slice(0, 300) : '',
  labelUrl: typeof d?.urlGuia === 'string' ? d.urlGuia : '',
  labelReady: d?.etiquetaLista === true,
  carrier: typeof d?.transportadora === 'string' ? d.transportadora.toUpperCase() : '',
});

/** Comprueba las llaves y devuelve las transportadoras habilitadas en la cuenta. */
export async function carriers(c: Credentials): Promise<string[]> {
  const { data } = await request(c, 'GET', '/v1/transportadoras');
  const list: unknown[] = Array.isArray(data?.transportadoras) ? data.transportadoras : [];
  return list.filter((x): x is string => typeof x === 'string').map((x) => x.toUpperCase());
}

/** Tiendas de la cuenta. LogiGho puede negar la consulta directa: entonces se sacan de los pedidos recientes. */
export async function stores(c: Credentials): Promise<{ id: number; name: string }[]> {
  const found = new Map<number, string>();
  const add = (id: unknown, name: unknown) => { const n = Number(id); if (Number.isInteger(n) && n > 0 && !found.has(n)) found.set(n, typeof name === 'string' ? name.trim().slice(0, 80) : ''); };
  try {
    const { data } = await request(c, 'GET', '/v1/tiendas');
    const list: any[] = Array.isArray(data) ? data : Array.isArray(data?.tiendas) ? data.tiendas : Array.isArray(data?.Resultado) ? data.Resultado : [];
    for (const t of list) add(t?.id ?? t?.tiendaId ?? t?.idTienda ?? t?.Idtienda, t?.nombre ?? t?.Tienda ?? t?.name);
  } catch (err) {
    if (!(err instanceof LogighoError) || (err.status !== 403 && err.status !== 404)) throw err;
  }
  if (!found.size) {
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const { data } = await request(c, 'GET', `/v1/pedidos?pageSize=200&fechaDesde=${day(Date.now() - 10 * 86_400_000)}&fechaHasta=${day(Date.now())}`);
    for (const row of Array.isArray(data?.Resultado) ? data.Resultado : []) add(row?.Idtienda, row?.Tienda);
  }
  return [...found].map(([id, name]) => ({ id, name })).sort((a, b) => a.id - b.id);
}

/** Crea el pedido (la guía). `key` identifica el intento: repetirlo con la misma clave no duplica la guía. */
export async function createShipment(c: Credentials, key: string, body: Record<string, unknown>): Promise<Shipment> {
  const { data } = await request(c, 'POST', '/v1/pedidos', { body, headers: { 'idempotency-key': key } });
  return shipment(data);
}

export async function getShipment(c: Credentials, requestId: string): Promise<Shipment> {
  return shipment((await request(c, 'GET', `/v1/pedidos/${encodeURIComponent(requestId)}`)).data);
}

/** Anula el pedido. `atCarrier` = false: quedó anulado solo en LogiGho y hay que anularlo también en la transportadora. */
export async function cancelShipment(c: Credentials, requestId: string, comment: string): Promise<{ atCarrier: boolean }> {
  const { data } = await request(c, 'POST', `/v1/pedidos/${encodeURIComponent(requestId)}/anulacion`, { body: comment ? { comentario: comment.slice(0, 250) } : {} });
  return { atCarrier: data?.anuladaEnTransportadora !== false };
}

/** Dirección del PDF de la etiqueta, o null si todavía se está preparando. */
export async function labelUrl(c: Credentials, guide: string): Promise<string | null> {
  const { status, data } = await request(c, 'GET', `/v1/guias/${encodeURIComponent(guide)}/etiqueta`);
  return status === 200 && typeof data?.url === 'string' && data.url ? data.url : null;
}

export interface PlatformRow { state: string; dispatchedAt: string; deliveredAt: string; returnedAt: string; /** Guía con la que vuelve el paquete; puede ser distinta a la de ida. */ returnGuide: string }

/** Cómo va esa guía en la plataforma de LogiGho (estado y fechas de despacho, entrega y devolución), o null si no aparece. */
export async function platformRow(c: Credentials, guide: string, since: Date): Promise<PlatformRow | null> {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const { data } = await request(c, 'GET', `/v1/pedidos?pageSize=5&numeroGuia=${encodeURIComponent(guide)}&fechaDesde=${day(new Date(since.getTime() - 2 * 86_400_000))}&fechaHasta=${day(new Date(Date.now() + 86_400_000))}`);
  const rows: any[] = Array.isArray(data?.Resultado) ? data.Resultado : [];
  const row = rows.find((r) => String(r?.Numeropreenvio ?? '') === guide) ?? (rows.length === 1 ? rows[0] : null);
  if (!row) return null;
  const text = (v: unknown) => (v == null ? '' : String(v).trim());
  return { state: text(row.Estado), dispatchedAt: text(row['Fecha Despacho']), deliveredAt: text(row['Fecha Entrega']), returnedAt: text(row['Fecha Devolucion']), returnGuide: text(row.GuiaDevolucion) };
}
