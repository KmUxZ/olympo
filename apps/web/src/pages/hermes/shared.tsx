// Hermes · piezas compartidas: etiquetas de estado y el detalle de un pedido con su conversación.
import { useState } from 'react';
import type { FormEvent } from 'react';
import { useAuth } from '../../auth';
import { api, useApi } from '../../lib/api';
import { fmtDateTime, fmtTime } from '../../lib/format';
import { Badge, ErrorNote, Field, Loading, Modal } from '../../components/ui';
import { CARRIER_LABEL, carrierLabel, storeForLine } from './sheet';

export const ORDER_STATUS: Record<string, { label: string; tone: string }> = {
  por_confirmar: { label: 'Por confirmar', tone: 'warn' },
  confirmado: { label: 'Confirmado', tone: 'info' },
  despachado: { label: 'Despachado', tone: 'info' },
  en_reparto: { label: 'En reparto', tone: 'info' },
  novedad: { label: 'Con novedad', tone: 'danger' },
  entregado: { label: 'Entregado', tone: 'ok' },
  devuelto: { label: 'Devuelto', tone: '' },
  cancelado: { label: 'Cancelado', tone: '' },
};
export const INCIDENT_TYPE: Record<string, string> = {
  direccion: 'Dirección errada o incompleta', ausente: 'Cliente ausente', rehusado: 'Pedido rehusado',
  telefono: 'Teléfono no contesta o errado', zona: 'Zona de difícil acceso', otro: 'Otra novedad',
};
export const INCIDENT_STATUS: Record<string, { label: string; tone: string }> = {
  esperando_cliente: { label: 'Esperando al cliente', tone: 'warn' },
  por_gestionar: { label: 'Por gestionar con la transportadora', tone: 'danger' },
  resuelta: { label: 'Gestionada', tone: 'ok' },
  devolucion: { label: 'Terminó en devolución', tone: '' },
};
export const CUSTOMER_CHOICE: Record<string, string> = { reprogramar: 'Pide reprogramar la entrega', corrige_direccion: 'Corrigió la dirección', rechaza: 'Ya no quiere el pedido' };
/** Texto de los productos de un pedido. Los escritos como texto libre se muestran tal cual. */
/** «Inter», «Interrapidísimo», «envia»… → el código de la transportadora; '' si no es una de las de LogiGho. */
const carrierCodeOf = (name: string | null | undefined): string => {
  const k = (name ?? '').toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
  return k.startsWith('inter') ? 'INTERRAPIDISIMO' : k.startsWith('envia') ? 'ENVIA' : k === 'tcc' ? 'TCC' : k.startsWith('servientrega') ? 'SERVIENTREGA' : '';
};
export const itemsLabel = (items: { name: string; qty: number; free?: boolean }[]) => items.map((i) => (i.free ? i.name : `${i.qty} × ${i.name}`)).join(', ');
export const money = (n: number) => `$${Number(n ?? 0).toLocaleString('es-CO')}`;

export const STEPS = ['por_confirmar', 'confirmado', 'despachado', 'en_reparto', 'entregado'];
export const EVENT_LABEL: Record<string, string> = {
  devolucion_recibida: 'Devolución rectificada',
  bot_pausado: 'Una persona tomó la conversación', bot_reanudado: 'La conversación volvió al bot', direccion_incompleta: 'Dirección incompleta', direccion_por_revisar: 'Dirección por revisar',
  creado: 'Pedido creado', confirmacion_enviada: 'Confirmación enviada', recordatorio: 'Recordatorio', confirmado: 'Confirmado', cancelado: 'Cancelado',
  operador_asignado: 'Operador logístico', guia_fallida: 'La guía no se pudo crear', guia_incierta: 'Guía por confirmar', guia_anulada: 'Guía anulada', en_oficina: 'Para reclamar en oficina', oficina_recordatorio: 'Recordatorio de oficina', oficina_respuesta: 'Respuesta sobre la oficina', oficina_gestion: 'Gestión de oficina', exportado: 'Descargado para el operador', despachado: 'Despachado', en_reparto: 'En reparto', novedad: 'Novedad', novedad_gestionada: 'Novedad gestionada', entregado: 'Entregado', devuelto: 'Devuelto',
  atencion: 'Requiere atención', atendido: 'Atendido', gestion: 'Apartado para gestión', gestion_retirada: 'Sacado de la bandeja de gestión', direccion_corregida: 'Dirección corregida',
  correccion_pedida: 'Corrección pedida a la vendedora', correccion_retirada: 'Corrección retirada', corregido: 'Datos corregidos por la vendedora', editado: 'Pedido editado',
};

export interface Message { id: string; direction: 'in' | 'out'; kind: string; template: string; body: string; buttons: { label: string; payload: string }[]; status: string; sender: string; error?: string; createdAt: string; media?: { type: 'audio' | 'image' | 'video'; url?: string; id?: string }[] | null }

/** Detalle de un pedido: datos, avance, acciones, novedades, historial y la conversación con el cliente. */
export function OrderDetailModal({ orderId, onClose, onChanged }: { orderId: string; onClose: () => void; onChanged?: () => void }) {
  const { me } = useAuth();
  const canManage = me!.user.role !== 'seller';
  const detail = useApi(`/api/hermes/orders/${orderId}`, 5000);
  const [panel, setPanel] = useState<'despachar' | 'logigho' | 'novedad' | 'cancelar' | 'editar' | null>(null);
  const [edit, setEdit] = useState<{ customerName: string; phone: string; address: string; city: string; notes: string; carrier: string; items: { free?: boolean; name: string; qty: number; price: number }[] }>({ customerName: '', phone: '', address: '', city: '', notes: '', carrier: '', items: [] });
  const operators = useApi<{ operators: { id: string; name: string; carrier: string; active: boolean; hasAccount?: boolean; driver?: string; logigho?: { document?: string; carrier?: string; storeId?: number; stores?: { id: number; name: string }[] } | null }[] }>(canManage ? '/api/hermes/operators' : null);
  const [form, setForm] = useState({ operatorId: '', operatorRef: '', carrier: '', trackingNumber: '', trackingUrl: '', type: 'ausente', description: '', reason: '' });
  const [text, setText] = useState('');
  const [simText, setSimText] = useState('');
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [guide, setGuide] = useState({ operatorId: '', document: '', storeId: '', carrier: '' });
  const [notice, setNotice] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setPanel(null);
      await detail.reload();
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const act = (body: Record<string, unknown>) => run(() => api('POST', `/api/hermes/orders/${orderId}/action`, body));
  const makeGuide = (body: Record<string, unknown>) => run(async () => { setNotice(null); const res = await api<{ message: string }>('POST', `/api/hermes/orders/${orderId}/guide`, body); setNotice(res.message); });
  const cancelGuide = (comment: string) => run(async () => { setNotice(null); const res = await api<{ message: string }>('POST', `/api/hermes/orders/${orderId}/guide/cancel`, { comment }); setNotice(res.message); });
  const simulate = (body: { text?: string; payload?: string }) => run(() => api('POST', `/api/hermes/orders/${orderId}/simulate-reply`, body));

  if (!detail.data) return <Modal title="Pedido" onClose={onClose} wide><div className="modal-body">{detail.error ? <ErrorNote error={detail.error} /> : <Loading />}</div></Modal>;
  const { order: o, events, incidents, driver } = detail.data;
  const messages: Message[] = detail.data.messages;
  const st = ORDER_STATUS[o.status];
  const stepIndex = STEPS.indexOf(o.status === 'novedad' ? 'en_reparto' : o.status);
  const lastButtons = [...messages].reverse().find((m) => m.direction === 'out' && m.buttons.length)?.buttons ?? [];
  const is = (...s: string[]) => s.includes(o.status);
  const activeOperators = (operators.data?.operators ?? []).filter((op) => op.active || op.id === o.operatorId);
  // Con la cuenta del operador conectada, el número de su orden es lo que permite pedirle el PDF de la guía.
  const chosenOperator = activeOperators.find((op) => op.id === (form.operatorId || o.operatorId));
  const wantsRef = Boolean(chosenOperator?.hasAccount) && chosenOperator?.driver !== 'logigho';
  // LogiGho crea la guía desde aquí: solo si el pedido no tiene operador o el suyo es de LogiGho.
  const logighoOps = activeOperators.filter((op) => op.driver === 'logigho' && op.hasAccount && op.active && (!o.operatorId || op.id === o.operatorId));
  const guideOp = logighoOps.find((op) => op.id === guide.operatorId) ?? (logighoOps.length === 1 ? logighoOps[0] : undefined);
  const hasHoko = activeOperators.some((op) => op.driver === 'hoko');
  const guideBusy = o.guideState === 'creando' || o.guideState === 'incierta';

  return (
    <Modal title={`Pedido ${o.code}`} onClose={onClose} wide>
      <div className="modal-body">
        <ErrorNote error={error} />
        {notice && <div className="alert ok" role="status">{notice}</div>}
        <div className="row">
          <div className="grow">
            <strong style={{ fontSize: 'var(--text-lg)' }}>{o.customerName}</strong>
            <div className="small muted">{o.phone} · {o.address}, {o.city}{o.notes ? ` · ${o.notes}` : ''}</div>
            <div className="small muted">{itemsLabel(o.items)} · <strong>{money(o.total)}</strong> {o.payment === 'pagado' ? '(ya pagado)' : 'contraentrega'}{o.sellerName ? ` · Venta de ${o.sellerName}` : ''}</div>
            {(o.storeName || o.wantedCarrier) && !o.trackingNumber && <div className="small">{o.storeName && <>Línea <strong>{o.storeName}</strong></>}{o.storeName && o.wantedCarrier && ' · '}{o.wantedCarrier && <>Sale por <strong>{carrierLabel(o.wantedCarrier)}</strong></>}</div>}
            {o.storeName && o.trackingNumber && <div className="small">Línea <strong>{o.storeName}</strong></div>}
            {o.operatorName && !o.trackingNumber && <div className="small">Sale por <strong>{o.operatorName}</strong></div>}
            {o.trackingNumber && <div className="small">Guía <span className="mono">{o.trackingNumber}</span> · {o.carrier}{o.operatorName ? ` · por ${o.operatorName}` : ''}{/^https?:\/\//i.test(o.trackingUrl ?? '') && <> · <a href={o.trackingUrl} target="_blank" rel="noopener noreferrer">Rastrear</a></>}{o.operatorName && <> · <a href={`/api/hermes/orders/${o.id}/guide-pdf`} target="_blank" rel="noopener noreferrer">Ver PDF</a></>}</div>}
          </div>
          <Badge tone={st?.tone}>{st?.label ?? o.status}</Badge>
        </div>

        {!is('cancelado', 'devuelto') && (
          <ol className="steps" aria-label="Avance del pedido">
            {STEPS.map((s, i) => (
              <li key={s} className={i < stepIndex ? 'done' : i === stepIndex ? (o.status === 'novedad' ? 'current problem' : 'current') : ''}>
                <span>{ORDER_STATUS[s].label}</span>
              </li>
            ))}
          </ol>
        )}

        {(o.addressCheck?.level !== 'completa' || o.customerRisk === 'alto' || o.customerRisk === 'medio') && !is('entregado', 'cancelado') && (
          <ValidationBox compact value={{ address: o.addressCheck ?? null, history: o.customerRisk && o.customerRisk !== 'nuevo' ? { risk: o.customerRisk, message: '' } : null }} />
        )}

        {o.attention && (
          <div className="alert danger row" role="status">
            <span className="grow"><strong>Necesita a una persona.</strong> {o.attentionReason}</span>
            {canManage && <button className="btn sm" disabled={busy} onClick={() => void act({ action: 'atendido' })}>Marcar atendido</button>}
          </div>
        )}

        {o.correctionRequestedAt && (
          <div className="alert warn row" role="status">
            <span className="grow"><strong>Corrección pedida a {o.sellerName ?? 'la vendedora'}.</strong> {o.correctionNote}</span>
            {canManage && <button className="btn sm" disabled={busy} onClick={() => void run(() => api('POST', `/api/hermes/orders/${orderId}/cancel-correction`))}>Retirar</button>}
          </div>
        )}
        {canManage && asking && (
          <form className="card card-pad stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => api('POST', `/api/hermes/orders/${orderId}/request-correction`, { note: note.trim() })).then(() => { setAsking(false); setNote(''); }); }}>
            <h3>Pedir corrección a {o.sellerName}</h3>
            <Field label="Qué debe corregir" hint="Lo verá en «Mis pedidos». Ella no ve el estado del envío ni la conversación con el cliente.">
              <input required minLength={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ej.: el cliente dice que la dirección es otra; confírmala y corrígela" />
            </Field>
            <div className="actions"><button type="button" className="btn sm" onClick={() => setAsking(false)}>Volver</button><button className="btn primary sm" disabled={busy}>Pedir corrección</button></div>
          </form>
        )}

        <div className="grid cols-2">
          {/* Conversación */}
          <div className="card chat-card">
            <div className="card-head">
              <h3>Conversación con el cliente</h3>
              {driver === 'simulado' ? <Badge tone="warn">Modo simulado · no se envía nada</Badge> : <Badge tone="ok">WhatsApp</Badge>}
            </div>
            <div className="chat" aria-live="polite">
              {messages.map((m) => (
                <div key={m.id} className={`bubble ${m.direction}`}>
                  <div className="bubble-meta">{m.direction === 'in' ? 'Cliente' : m.sender} · {fmtTime(m.createdAt)}</div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div>
                  {m.buttons.length > 0 && <div className="bubble-buttons">{m.buttons.map((b) => <span key={b.payload}>{b.label}</span>)}</div>}
                  {m.status === 'en_cola' && <div className="bubble-meta">En cola de envío…</div>}
                  {(m.status === 'fallido' || m.status === 'omitido') && <div className="bubble-error" role="note">{m.status === 'fallido' ? 'No se envió' : 'No se envió (aviso opcional)'}{m.error ? `: ${m.error}` : ''}</div>}
                </div>
              ))}
            </div>
            {canManage && (
              <form className="chat-form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (text.trim()) void run(() => api('POST', `/api/hermes/orders/${orderId}/message`, { body: text.trim() })).then(() => setText('')); }}>
                <input aria-label="Responder al cliente" value={text} onChange={(e) => setText(e.target.value)} placeholder="Escribe una respuesta como persona…" maxLength={1000} />
                <button className="btn primary sm" disabled={busy || !text.trim()}>Enviar</button>
              </form>
            )}
            {canManage && driver === 'simulado' && (
              <div className="sim">
                <strong className="xs">Simular la respuesta del cliente</strong>
                <div className="actions">
                  {!is('entregado', 'devuelto', 'cancelado') && lastButtons.map((b) => <button key={b.payload} className="btn sm" disabled={busy} onClick={() => void simulate({ payload: b.payload })}>{b.label}</button>)}
                </div>
                <form className="chat-form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (simText.trim()) void simulate({ text: simText.trim() }).then(() => setSimText('')); }}>
                  <input aria-label="Texto que escribiría el cliente" value={simText} onChange={(e) => setSimText(e.target.value)} placeholder="…o escribe lo que diría el cliente" maxLength={500} />
                  <button className="btn sm" disabled={busy || !simText.trim()}>Simular</button>
                </form>
              </div>
            )}
          </div>

          {/* Gestión */}
          <div className="stack">
            {canManage && is('cancelado') && !o.trackingNumber && (
              <div className="card card-pad stack">
                <h3>¿Se canceló por error?</h3>
                <p className="small muted">Vuelve a quedar confirmado, sin escribirle al cliente. Después puedes sacarle la guía.</p>
                <div className="actions"><button className="btn sm primary" disabled={busy} onClick={() => window.confirm(`¿Reabrir el pedido ${o.code}? Vuelve a confirmado.`) && void act({ action: 'reabrir' })}>Reabrir pedido</button></div>
              </div>
            )}
            {canManage && !is('entregado', 'devuelto', 'cancelado') && (
              <div className="card card-pad stack">
                <h3>Qué sigue</h3>
                {panel === null && (
                  <div className="actions">
                    {is('por_confirmar') && <button className="btn primary sm" disabled={busy} onClick={() => void act({ action: 'confirmar' })}>Confirmar manualmente</button>}
                    {is('confirmado') && logighoOps.length > 0 && !guideBusy && <button className="btn primary sm" onClick={() => { setGuide({ operatorId: guideOp?.id ?? '', document: o.customerDocument ?? '', storeId: '', carrier: '' }); setPanel('logigho'); }}>Generar guía en LogiGho</button>}
                    {is('confirmado') && <button className={`btn sm${logighoOps.length > 0 ? '' : ' primary'}`} onClick={() => setPanel('despachar')}>{logighoOps.length > 0 ? (hasHoko ? 'Poner a mano una guía de Hoko u otra' : 'Poner a mano una guía que ya tengo') : 'Despachar y enviar guía'}</button>}
                    {is('despachado') && o.operatorDriver === 'logigho' && o.guideState === 'creada' && <button className="btn sm danger" disabled={busy} onClick={() => { const why = window.prompt(`¿Anular la guía ${o.trackingNumber} en LogiGho? El cliente ya la recibió. Escribe el motivo (opcional):`, ''); if (why !== null) void cancelGuide(why.trim().slice(0, 250)); }}>Anular guía</button>}
                    {is('despachado', 'novedad') && <button className="btn primary sm" disabled={busy} onClick={() => void act({ action: 'en_reparto' })}>{is('novedad') ? 'Sale de nuevo a reparto' : 'Sale a reparto'}</button>}
                    {is('despachado', 'en_reparto') && <button className="btn sm" onClick={() => setPanel('novedad')}>Reportar novedad</button>}
                    {is('despachado', 'en_reparto', 'novedad') && <button className="btn sm" disabled={busy} onClick={() => void act({ action: 'entregado' })}>Entregado</button>}
                    {is('despachado', 'en_reparto', 'novedad') && <button className="btn sm" disabled={busy} onClick={() => window.confirm('¿Marcar el pedido como devuelto?') && void act({ action: 'devuelto' })}>Devuelto</button>}
                    {is('por_confirmar', 'confirmado') && !o.trackingNumber && !guideBusy && <button className="btn sm" title="Corrige los datos, los productos o el valor mientras el pedido no tenga guía" onClick={() => { setEdit({ customerName: o.customerName ?? '', phone: String(o.phone ?? '').replace(/^57(?=3\d{9}$)/, ''), address: o.address ?? '', city: o.city ?? '', notes: o.notes ?? '', carrier: carrierCodeOf(o.wantedCarrier), items: (o.items ?? []).map((i: { free?: boolean; name: string; qty: number; price?: number }) => ({ ...(i.free ? { free: true } : {}), name: i.name, qty: i.qty, price: i.price ?? 0 })) }); setPanel('editar'); }}>Editar</button>}
                    {is('por_confirmar', 'confirmado', 'novedad') && <button className="btn sm danger" onClick={() => setPanel('cancelar')}>Cancelar pedido</button>}
                    {o.sellerUserId && !o.correctionRequestedAt && !asking && <button className="btn sm" onClick={() => setAsking(true)}>Pedir corrección a la vendedora</button>}
                  </div>
                )}
                {panel === null && is('confirmado') && o.guideState === 'creando' && <div className="alert warn" role="status">LogiGho está creando la guía. Cuando quede lista, el pedido se despacha solo y el cliente la recibe.</div>}
                {panel === null && is('confirmado') && o.guideState === 'incierta' && <div className="alert warn" role="status">La transportadora no respondió y LogiGho está revisando si la guía quedó creada. No generes otra hasta que se aclare.</div>}
                {panel === null && is('confirmado') && o.guideState === 'fallida' && o.guideError && <div className="alert danger" role="alert"><strong>La última guía no se pudo crear.</strong> {o.guideError}</div>}
                {panel === 'logigho' && (
                  <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void makeGuide({ operatorId: guideOp?.id, document: guide.document.trim() || undefined, storeId: guide.storeId ? Number(guide.storeId) : undefined, carrier: guide.carrier || undefined }); }}>
                    {logighoOps.length > 1 && (
                      <Field label="Operador">
                        <select required value={guide.operatorId} onChange={(e) => setGuide({ ...guide, operatorId: e.target.value, storeId: '' })}>
                          <option value="">Elegir…</option>
                          {logighoOps.map((op) => <option key={op.id} value={op.id}>{op.name}</option>)}
                        </select>
                      </Field>
                    )}
                    {(guideOp?.logigho?.stores?.length ?? 0) > 1 && (
                      <Field label="Tienda de LogiGho" hint={o.storeName ? (storeForLine(guideOp!.logigho, o.storeName) ? `Va la tienda de su línea (${o.storeName}). Cámbiala solo si sale por otra.` : `Su línea (${o.storeName}) no coincide con ninguna tienda: elige por cuál sale.`) : 'Por cuál de tus tiendas sale esta guía.'}>
                        <select value={guide.storeId || String(storeForLine(guideOp!.logigho, o.storeName) ?? guideOp!.logigho!.storeId ?? '')} onChange={(e) => setGuide({ ...guide, storeId: e.target.value })}>
                          {guideOp!.logigho!.stores!.map((s) => <option key={s.id} value={s.id}>{s.name || `n.º ${s.id}`}{s.id === guideOp!.logigho!.storeId ? ' (la de siempre)' : ''}</option>)}
                        </select>
                      </Field>
                    )}
                    {guideOp?.logigho && (
                      <Field label="Transportadora" hint={o.wantedCarrier ? (CARRIER_LABEL[o.wantedCarrier] ? `Va la del pedido (${carrierLabel(o.wantedCarrier)}). Cámbiala solo si sale por otra.` : `La del pedido («${o.wantedCarrier}») no es de LogiGho: elige por cuál sale.`) : 'La del operador, salvo que elijas otra.'}>
                        <select value={guide.carrier || (CARRIER_LABEL[o.wantedCarrier ?? ''] ? o.wantedCarrier : guideOp.logigho.carrier ?? '')} onChange={(e) => setGuide({ ...guide, carrier: e.target.value })}>
                          {Object.entries(CARRIER_LABEL).map(([v, label]) => <option key={v} value={v}>{label}{v === guideOp.logigho!.carrier ? ' (la del operador)' : ''}</option>)}
                        </select>
                      </Field>
                    )}
                    <Field label="Cédula del cliente (opcional)" hint={guideOp?.logigho?.document ? 'Si la dejas vacía, la guía sale con el documento por defecto del operador.' : 'Si la dejas vacía, la guía sale con el celular del cliente como identificación.'}>
                      <input inputMode="numeric" maxLength={20} value={guide.document} onChange={(e) => setGuide({ ...guide, document: e.target.value })} placeholder="Solo números" />
                    </Field>
                    <p className="small muted" style={{ margin: 0 }}>Se crea un envío real a nombre de <strong>{o.customerName}</strong> en <strong>{o.city}</strong>, {o.payment === 'pagado' ? 'sin cobro al entregar' : <>cobrando <strong>{money(o.total)}</strong> al entregar</>}. Revisa la dirección antes: una guía creada cuesta.</p>
                    <div className="actions"><button type="button" className="btn sm" onClick={() => setPanel(null)}>Volver</button><button className="btn primary sm" disabled={busy || (logighoOps.length > 1 && !guide.operatorId)}>{busy ? 'Creando la guía…' : 'Generar guía y avisar al cliente'}</button></div>
                  </form>
                )}
                {panel === 'despachar' && (
                  <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void act({ action: 'despachar', carrier: form.carrier, trackingNumber: form.trackingNumber, trackingUrl: form.trackingUrl, operatorId: (form.operatorId || o.operatorId) || null, operatorRef: form.operatorRef }); }}>
                    {activeOperators.length > 0 && (
                      <div className="row">
                        <div className="grow">
                          <Field label="Operador logístico">
                            <select value={form.operatorId || o.operatorId || ''} onChange={(e) => { const op = activeOperators.find((x) => x.id === e.target.value); setForm({ ...form, operatorId: e.target.value, carrier: form.carrier || op?.carrier || '' }); }}>
                              <option value="">Sin operador</option>
                              {activeOperators.map((op) => <option key={op.id} value={op.id}>{op.name}</option>)}
                            </select>
                          </Field>
                        </div>
                        <div className="grow">
                          <Field label={wantsRef ? `Número de la orden en ${chosenOperator!.name}` : 'Número del pedido en el operador (opcional)'} hint={wantsRef ? 'Con este número el mensaje lleva el enlace al PDF de la guía. Si lo dejas vacío, la guía sale sin enlace.' : undefined}>
                            <input maxLength={120} inputMode={wantsRef ? 'numeric' : undefined} value={form.operatorRef} onChange={(e) => setForm({ ...form, operatorRef: e.target.value })} />
                          </Field>
                          {wantsRef && !form.operatorRef.trim() && <span className="xs" style={{ color: 'var(--color-warn)' }}>Sin el número de la orden, el cliente no recibe el PDF.</span>}
                        </div>
                      </div>
                    )}
                    <div className="row">
                      <div className="grow"><Field label="Transportadora"><input required minLength={2} value={form.carrier} onChange={(e) => setForm({ ...form, carrier: e.target.value })} placeholder="Ej.: Interrapidísimo" /></Field></div>
                      <div className="grow"><Field label="Número de guía"><input required minLength={3} value={form.trackingNumber} onChange={(e) => setForm({ ...form, trackingNumber: e.target.value })} /></Field></div>
                    </div>
                    <Field label="Enlace de rastreo (opcional)"><input type="url" value={form.trackingUrl} onChange={(e) => setForm({ ...form, trackingUrl: e.target.value })} placeholder="https://…" /></Field>
                    <div className="actions"><button type="button" className="btn sm" onClick={() => setPanel(null)}>Volver</button><button className="btn primary sm" disabled={busy}>Despachar y avisar al cliente</button></div>
                  </form>
                )}
                {panel === 'novedad' && (
                  <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void act({ action: 'novedad', type: form.type, description: form.description }); }}>
                    <Field label="Qué reportó la transportadora">
                      <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>{Object.entries(INCIDENT_TYPE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                    </Field>
                    <Field label="Detalle (opcional)"><input maxLength={300} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
                    <p className="small muted">El bot le escribirá al cliente de inmediato con opciones para resolverla.</p>
                    <div className="actions"><button type="button" className="btn sm" onClick={() => setPanel(null)}>Volver</button><button className="btn primary sm" disabled={busy}>Reportar y avisar al cliente</button></div>
                  </form>
                )}
                {panel === 'editar' && (
                  <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void run(async () => { const res = await api<{ changes: string[]; addressNotes?: string[] }>('PUT', `/api/hermes/orders/${orderId}`, { customerName: edit.customerName, phone: edit.phone, address: edit.address, city: edit.city, notes: edit.notes, carrier: edit.carrier, items: edit.items.map((i) => ({ ...i, qty: Number(i.qty) || 1, price: Number(i.price) || 0 })) }); setNotice((res.changes.length ? `Pedido corregido: ${res.changes.join(', ')}.${is('confirmado') && logighoOps.length > 0 ? ' Ya puedes generar la guía.' : ''}` : 'No había nada que cambiar.') + (res.addressNotes?.length ? ` Ojo con la dirección: ${res.addressNotes.join(' ')}` : '')); }); }}>
                    <h3>Editar el pedido</h3>
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <div className="grow"><Field label="Nombre y apellido"><input required minLength={2} maxLength={120} value={edit.customerName} onChange={(e) => setEdit({ ...edit, customerName: e.target.value })} /></Field></div>
                      <div className="grow"><Field label="Celular" hint="Solo celulares de Colombia: 10 dígitos que empiezan por 3."><input required minLength={7} maxLength={25} inputMode="tel" value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field></div>
                    </div>
                    <Field label="Dirección completa" hint="Con el barrio y lo que haga falta para llegar (torre, apartamento)."><input required minLength={5} maxLength={300} value={edit.address} onChange={(e) => setEdit({ ...edit, address: e.target.value })} /></Field>
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <div className="grow"><Field label="Ciudad"><input required minLength={2} maxLength={80} value={edit.city} onChange={(e) => setEdit({ ...edit, city: e.target.value })} /></Field></div>
                      <div className="grow"><Field label="Indicaciones (opcional)"><input maxLength={300} value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></Field></div>
                    </div>
                    <Field label="Transportadora" hint="Por cuál debe salir la guía. Si una no llega a ese destino o no acepta la contraentrega, prueba con otra.">
                      <select value={edit.carrier} onChange={(e) => setEdit({ ...edit, carrier: e.target.value })}>
                        <option value="">La de siempre del operador</option>
                        {Object.entries(CARRIER_LABEL).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                      </select>
                    </Field>
                    {edit.items.map((it, n) => (
                      <div className="row" key={n} style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
                        <div className="grow" style={{ minWidth: 220 }}><Field label={n === 0 ? 'Producto' : `Producto ${n + 1}`}><input required maxLength={400} value={it.name} onChange={(e) => setEdit({ ...edit, items: edit.items.map((x, k) => (k === n ? { ...x, name: e.target.value } : x)) })} /></Field></div>
                        <div style={{ width: 90 }}><Field label="Cantidad"><input required type="number" min={1} max={999} value={it.qty} onChange={(e) => setEdit({ ...edit, items: edit.items.map((x, k) => (k === n ? { ...x, qty: Number(e.target.value) } : x)) })} /></Field></div>
                        <div style={{ width: 150 }}><Field label="Valor de cada uno"><input required type="number" min={0} max={100000000} step={100} value={it.price} onChange={(e) => setEdit({ ...edit, items: edit.items.map((x, k) => (k === n ? { ...x, price: Number(e.target.value) } : x)) })} /></Field></div>
                      </div>
                    ))}
                    <div className="small">Total del pedido: <strong>{money(edit.items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.price) || 0), 0))}</strong>{is('por_confirmar') && ' · Al guardar, Hermes le vuelve a pedir la confirmación al cliente con los datos corregidos.'}</div>
                    <div className="actions"><button type="button" className="btn sm" onClick={() => setPanel(null)}>Volver</button><button className="btn primary sm" disabled={busy}>Guardar cambios</button></div>
                  </form>
                )}
                {panel === 'cancelar' && (
                  <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void act({ action: 'cancelar', reason: form.reason }); }}>
                    <Field label="Motivo de la cancelación"><input required minLength={2} maxLength={200} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
                    <div className="actions"><button type="button" className="btn sm" onClick={() => setPanel(null)}>Volver</button><button className="btn danger sm" disabled={busy}>Cancelar pedido</button></div>
                  </form>
                )}
              </div>
            )}

            {incidents.length > 0 && (
              <div className="card">
                <div className="card-head"><h3>Novedades</h3></div>
                <ul className="feed">
                  {incidents.map((i: { id: string; type: string; description: string; status: string; customerChoice: string; resolution: string; createdAt: string }) => (
                    <li key={i.id}>
                      <time>{fmtDateTime(i.createdAt)}</time>
                      <div>
                        <strong>{INCIDENT_TYPE[i.type]}</strong> <Badge tone={INCIDENT_STATUS[i.status]?.tone}>{INCIDENT_STATUS[i.status]?.label}</Badge>
                        {i.description && <div className="muted">{i.description}</div>}
                        {i.customerChoice && <div>Cliente: {CUSTOMER_CHOICE[i.customerChoice]}</div>}
                        {i.resolution && <div className="muted">Gestión: {i.resolution}</div>}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="card">
              <div className="card-head"><h3>Historial</h3></div>
              <ul className="feed">
                {events.map((e: { id: string; at: string; type: string; detail: string; actor: string }) => (
                  <li key={e.id}>
                    <time>{fmtDateTime(e.at)}</time>
                    <div><strong>{EVENT_LABEL[e.type] ?? e.type}</strong> <span className="muted">· {e.actor}</span>{e.detail && <div className="muted">{e.detail}</div>}</div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export interface Validation {
  address: { level: 'completa' | 'revisar' | 'incompleta'; issues: { code: string; message: string; severity: string }[]; normalizedAddress: string; city: { name: string; department: string } | null } | null;
  contact?: { code: string; message: string; severity: string }[];
  history?: { risk: 'alto' | 'medio' | 'bueno' | 'nuevo'; message: string } | null;
  blocked?: { reason: string } | null;
}
const LEVEL: Record<string, { label: string; tone: string }> = {
  completa: { label: 'Dirección completa', tone: 'ok' },
  revisar: { label: 'Dirección por revisar', tone: 'warn' },
  incompleta: { label: 'Dirección incompleta', tone: 'danger' },
};
const RISK_TONE: Record<string, string> = { alto: 'danger', medio: 'warn', bueno: 'ok', nuevo: 'plain' };
const RISK_LABEL: Record<string, string> = { alto: 'Riesgo alto de devolución', medio: 'Historial mixto', bueno: 'Cliente cumplido', nuevo: 'Cliente nuevo' };

/** Resultado del validador de datos de entrega: qué falta en la dirección y cómo le ha ido a este cliente antes. */
export function ValidationBox({ value, compact }: { value: Validation | null; compact?: boolean }) {
  if (!value || (!value.address && !value.contact?.length && !value.history && !value.blocked)) return null;
  const issues = [...(value.contact ?? []), ...(value.address?.issues ?? [])];
  return (
    <div className="check-box" role="status">
      <div className="actions">
        {value.address && <Badge tone={LEVEL[value.address.level].tone}>{LEVEL[value.address.level].label}</Badge>}
        {value.address?.city && <span className="xs muted">{value.address.city.name}, {value.address.city.department}</span>}
        {value.history && <Badge tone={RISK_TONE[value.history.risk]}>{RISK_LABEL[value.history.risk]}</Badge>}
      </div>
      {value.blocked && <p className="is-error" style={{ color: 'var(--color-danger)', fontWeight: 600 }}>Cliente bloqueado: {value.blocked.reason}. No se le pueden crear pedidos.</p>}
      {issues.length > 0 && (
        <ul>
          {issues.map((i) => <li key={i.code} className={i.severity === 'error' ? 'is-error' : ''}>{i.message}</li>)}
        </ul>
      )}
      {value.history && value.history.risk !== 'nuevo' && <p className="small">{value.history.message}</p>}
      {!compact && value.address && value.address.level === 'completa' && value.address.normalizedAddress && (
        <p className="xs muted">Se entiende como: {value.address.normalizedAddress}</p>
      )}
      {!compact && <p className="xs muted">Revisa la forma de la dirección, no si existe en el mapa ni la cobertura de la transportadora.</p>}
    </div>
  );
}
