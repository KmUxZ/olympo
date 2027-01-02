// Hermes · Chats: centro de control de las conversaciones del bot.
// Cada conversación dice quién "tiene la pelota" (una persona, el cliente o nadie) y cuánto lleva esperando.
// En el hilo se mezclan los mensajes con los hitos del pedido, para leer la historia completa de arriba abajo.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, FormEvent, KeyboardEvent } from 'react';
import { useAuth } from '../../auth';
import { api, useApi, useNow } from '../../lib/api';
import { fmtDateTime, fmtTime } from '../../lib/format';
import { Badge, Empty, ErrorNote, Freshness, Loading } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { CUSTOMER_CHOICE, EVENT_LABEL, INCIDENT_STATUS, INCIDENT_TYPE, itemsLabel, money, OrderDetailModal, ORDER_STATUS, STEPS, ValidationBox } from './shared';
import type { Message } from './shared';
import { BlockCustomerModal } from './Blocked';
import { shrink } from '../athena/catalog/media';

interface Chat {
  /** Etapa de la guía en Hoko, si el pedido está enlazado a una orden suya. */
  stage: string | null;
  createdAt: string; trackingNumber: string;
  /** Va en devolución (lo dice el pedido o la guía en Hoko). */
  isReturn: boolean;
  /** Devolución rectificada: cuándo se pistoleó la guía del paquete que volvió, y quién. */
  returnReceivedAt: string | null; returnReceivedBy: string;
  /** Bandeja de gestión en la que lo apartó quien lo revisó ('' = ninguna). */
  reviewTag: string; reviewNote: string;
  /** Desde cuándo la guía no se mueve (null = no está quieta) y en qué estado está en la transportadora. */
  quietSince: string | null; guidePlatform: string;
  id: string; code: string; customerName: string; phone: string; city: string; status: string; awaiting: string | null;
  attention: boolean; attentionReason: string; botPaused: boolean; ball: 'persona' | 'cliente' | 'proceso' | 'cerrado';
  waitingSince: string | null; unread: boolean; lastBody: string | null; lastDirection: 'in' | 'out' | null; lastSender: string | null; lastAt: string;
}

const BALL: Record<string, { label: string; tone: string; help: string }> = {
  persona: { label: 'Te toca', tone: 'danger', help: 'Necesita que alguien del equipo responda o gestione.' },
  cliente: { label: 'Esperando al cliente', tone: 'warn', help: 'Se le preguntó algo y aún no responde.' },
  proceso: { label: 'En curso', tone: 'info', help: 'Nadie debe responder: el pedido sigue su camino.' },
  cerrado: { label: 'Cerrado', tone: 'plain', help: 'Entregado, devuelto o cancelado.' },
};
const TABS: [string, string][] = [['persona', 'Te toca'], ['cliente', 'Esperando al cliente'], ['proceso', 'En curso'], ['cancelado', 'Cancelados']];
/** Devoluciones: las que faltan por llegar y las que ya llegaron y se confirmaron pistoleando la guía. */
const RETURNS: [string, string, string][] = [
  ['devolucion', 'Faltan por llegar', 'Pedidos en devolución cuyo paquete todavía no se ha pistoleado: no han llegado.'],
  ['rectificada', 'Rectificadas', 'Devoluciones que ya llegaron: se pistoleó su guía.'],
];
/** Gestión: lo que el equipo apartó al revisar, para pedírselo a la transportadora y bajarlo en Excel. */
const REVIEWS: [string, string, string][] = [
  ['modificacion', 'Modificación', 'Pedidos apartados para pedir que se modifique un dato del envío (dirección, teléfono…).'],
  ['nuevo_intento', 'Nuevo intento', 'Pedidos apartados para pedir un nuevo intento de entrega.'],
];
const REVIEW_LABEL: Record<string, string> = Object.fromEntries(REVIEWS.map(([k, label]) => [k, label]));
/** Día local de hace `n` días, como lo pide un campo de fecha (AAAA-MM-DD). */
const dayAgo = (n: number) => { const d = new Date(Date.now() - n * 86400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
interface Scan { code: string; result: 'ok' | 'ya' | 'no_encontrada'; order?: { id: string; code: string; customerName: string; trackingNumber: string; isReturn: boolean } }
const MAIN_STAGES = ['activa', 'transito', 'bodega', 'reparto', 'finalizada'];
// Hitos del pedido que se intercalan en la conversación.
const STREAM_EVENTS = new Set(['creado', 'confirmado', 'cancelado', 'despachado', 'en_reparto', 'novedad', 'novedad_gestionada', 'entregado', 'devuelto', 'atencion', 'atendido', 'gestion', 'gestion_retirada', 'devolucion_recibida', 'direccion_corregida', 'direccion_incompleta', 'bot_pausado', 'bot_reanudado']);
const EVENT_TONE: Record<string, string> = { entregado: 'ok', confirmado: 'ok', novedad: 'danger', atencion: 'danger', devuelto: 'warn', cancelado: 'warn', bot_pausado: 'info', bot_reanudado: 'info' };

/** Etapa de la guía según el último estado que informó Hoko. */
const STAGES: [string, string, string][] = [
  ['activa', 'Activa', 'Guía generada, aún sin despachar'],
  ['transito', 'Tránsito', 'En camino'],
  ['bodega', 'Bodega', 'En la bodega de destino'],
  ['reparto', 'Reparto', 'Sale para la entrega'],
  ['finalizada', 'Finalizada', 'Entregado o pagado'],
  ['novedad', 'Novedad', 'La transportadora reportó una novedad'],
  ['oficina', 'Oficina', 'Para reclamar en oficina'],
  ['devolucion', 'Devolución', 'En devolución o devuelto'],
];
const STAGE_LABEL = Object.fromEntries(STAGES.map(([k, label]) => [k, label]));
const STAGE_TONE: Record<string, string> = { activa: 'plain', transito: 'info', bodega: 'info', reparto: 'warn', finalizada: 'ok', novedad: 'danger', oficina: 'warn', devolucion: 'danger' };

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
/** Tiempo de espera compacto: 45 s, 12 min, 2 h 05, 3 d. */
function waited(since: string | null, now: number): string {
  if (!since) return '';
  const s = Math.max(0, Math.round((now - new Date(since).getTime()) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
  return `${Math.floor(s / 86400)} d`;
}
/** Qué tan urgente es la espera, para colorear el cronómetro. */
const urgency = (since: string | null, now: number, ball: string) => {
  if (!since || ball !== 'persona') return '';
  const min = (now - new Date(since).getTime()) / 60000;
  return min >= 30 ? 'late' : min >= 10 ? 'soon' : '';
};

/** Respuestas sugeridas según el momento del pedido. Rellenan el cuadro de texto; la persona decide si enviarlas. */
function quickReplies(o: { status: string; awaiting: string | null; customerName: string; code: string; trackingNumber: string; carrier: string; total: number; payment: string }, agent: string): string[] {
  const name = o.customerName.split(' ')[0];
  const hello = `Hola ${name}, te escribe ${agent.split(' ')[0]}.`;
  if (o.status === 'por_confirmar') return [`${hello} ¿Te ayudo con alguna duda para confirmar tu pedido ${o.code}?`, '¿Te podemos llamar ahora para confirmar la entrega?', 'Tu pedido sigue reservado. Cuando quieras lo confirmamos y lo despachamos hoy mismo.'];
  if (o.status === 'confirmado') return [`${hello} Tu pedido ${o.code} ya está confirmado y lo estamos alistando.`, 'Te avisamos por aquí apenas salga con el número de guía.'];
  if (o.status === 'despachado' || o.status === 'en_reparto') return [`${hello} Tu pedido va en camino con ${o.carrier}, guía ${o.trackingNumber}.`, o.payment === 'pagado' ? 'Recuerda que ya está pago, solo debes recibirlo.' : `Recuerda tener listos ${money(o.total)} para recibirlo.`, '¿En qué horario hay alguien para recibir?'];
  if (o.status === 'novedad') return [`${hello} Vimos la novedad con tu entrega y ya la estamos resolviendo con la transportadora.`, '¿Nos confirmas la dirección completa con barrio y un punto de referencia?', 'Reprogramamos la entrega. ¿Mañana hay alguien para recibir?'];
  return [`${hello} ¿En qué te podemos ayudar?`];
}

export function HermesChats() {
  const { me } = useAuth();
  const [ball, setBall] = useState('persona');
  const [search, setSearch] = useState('');
  const [stage, setStage] = useState('');
  const [carrier, setCarrier] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [scanText, setScanText] = useState('');
  const [scans, setScans] = useState<Scan[]>([]);
  const [scanning, setScanning] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const path = useMemo(() => {
    const q = new URLSearchParams();
    if (ball) q.set('ball', ball);
    if (stage) q.set('stage', stage);
    if (carrier) q.set('carrier', carrier);
    if (search.trim()) q.set('q', search.trim());
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    return `/api/hermes/chats?${q}`;
  }, [ball, stage, carrier, search, from, to]);
  const list = useApi<{ chats: Chat[]; counts: Record<string, number>; stages: Record<string, number>; carriers?: { value: string; label: string; n: number }[] }>(path, 8000);
  const carriers = list.data?.carriers ?? [];
  const carrierLabel = carrier ? carriers.find((c) => c.value === carrier)?.label ?? carrier : '';
  // Los Excel bajan lo mismo que se está viendo: con las fechas y la transportadora escogidas.
  const exportUrl = (tray: string) => {
    const q = new URLSearchParams({ ball: tray, format: 'xlsx' });
    if (carrier) q.set('carrier', carrier);
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    return `/api/hermes/chats?${q}`;
  };
  const now = useNow(5000);
  const chats = list.data?.chats ?? [];
  const counts = list.data?.counts ?? {};
  const stages = list.data?.stages ?? {};
  // Al elegir una etapa de Hoko se muestran todas las conversaciones de esa etapa, sin el filtro de arriba.
  // Un solo filtro a la vez; tocar el que ya está elegido lo quita y muestra todas.
  const pickBall = (value: string) => { setBall(!stage && ball === value ? '' : value); setStage(''); setSelected(null); };
  const pickStage = (value: string) => { setStage(stage === value ? '' : value); if (stage !== value) setBall(''); setSelected(null); };

  const inReturns = !stage && (ball === 'devolucion' || ball === 'rectificada');
  const inQuiet = !stage && !search.trim() && ball === 'quieta';
  const inReview = !stage && !search.trim() && (ball === 'modificacion' || ball === 'nuevo_intento');
  /** Ya se le pasó la lista a la transportadora: la bandeja queda en cero. */
  async function clearReview() {
    if (!window.confirm(`¿Vaciar la bandeja «${REVIEW_LABEL[ball]}»? Los pedidos no se borran: solo salen de esta bandeja.${carrier || from || to ? ' OJO: se vacía completa, con todas las transportadoras y fechas, no solo lo que estás filtrando.' : ''} Descarga primero el Excel si lo necesitas.`)) return;
    await api('POST', '/api/hermes/review/clear', { tag: ball }).catch(() => undefined);
    setSelected(null);
    await list.reload();
  }
  /** Pistolear una guía (o pegar varias): el paquete devuelto queda confirmado como recibido. */
  async function scan(e: FormEvent) {
    e.preventDefault();
    const code = scanText.trim();
    if (!code || scanning) return;
    setScanning(true);
    setScanText('');
    try {
      const res = await api<{ results: Scan[] }>('POST', '/api/hermes/returns/scan', { code });
      setScans((prev) => [...res.results.reverse(), ...prev].slice(0, 8));
      await list.reload();
    } catch (err) {
      setScans((prev) => [{ code: (err as Error).message, result: 'no_encontrada' as const }, ...prev].slice(0, 8));
    } finally {
      setScanning(false);
    }
  }
  async function undoScan(s: Scan) {
    if (!s.order) return;
    await api('POST', `/api/hermes/returns/${s.order.id}/undo`, {}).catch(() => undefined);
    setScans((prev) => prev.filter((x) => x !== s));
    await list.reload();
  }

  // Si "Te toca" está vacío al entrar, se muestra todo para no abrir una bandeja en blanco.
  const autoSwitched = useRef(false);
  useEffect(() => {
    if (!autoSwitched.current && list.data && ball === 'persona' && !stage && !list.data.chats.length) {
      autoSwitched.current = true;
      setBall('');
    } else if (list.data) autoSwitched.current = true;
  }, [list.data, ball]);
  // Se abre la primera conversación de la lista si no hay ninguna elegida.
  useEffect(() => {
    if (!selected && chats.length) setSelected(chats[0].id);
  }, [chats, selected]);

  return (
    <>
      <div className="inbox-head">
        <div>
          <h1>Chats</h1>
          <p className="muted small">Las conversaciones del bot con cada cliente. Primero, las que llevan más tiempo esperándote.</p>
        </div>
        <div className="actions" style={{ alignItems: 'center' }}>
          <Freshness updatedAt={list.updatedAt} error={list.error} staleAfterMs={30_000} />
          <a
            className={`btn-download${counts.novedad ? '' : ' empty'}`}
            href={counts.novedad ? exportUrl('novedad') : undefined}
            download
            aria-disabled={!counts.novedad}
            title={counts.novedad ? `Baja en Excel los pedidos con novedad${carrier ? ` de ${carrierLabel}` : ''}${from || to ? ' de los días escogidos' : ''}: guía, cliente, teléfono, dirección, ciudad, transportadora, motivo y total.` : 'No hay pedidos con novedad ahora mismo.'}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg>
            <span className="btn-download-text"><strong>Descargar novedades</strong><small>Excel{carrier ? ` · ${carrierLabel}` : ''}{from || to ? ' · días escogidos' : ''}</small></span>
            <em>{counts.novedad ?? 0}</em>
          </a>
        </div>
      </div>

      <div className="inbox-board card" role="group" aria-label="Filtrar conversaciones">
        <div className="inbox-dates">
          <span className="inbox-group-title">Pedidos del</span>
          <input type="date" aria-label="Desde el día" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setSelected(null); }} />
          <span className="small muted">al</span>
          <input type="date" aria-label="Hasta el día" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setSelected(null); }} />
          {([['Hoy', 0, 0], ['Ayer', 1, 1], ['7 días', 6, 0]] as [string, number, number][]).map(([label, a, b]) => (
            <button key={label} type="button" className="btn sm ghost" aria-pressed={from === dayAgo(a) && to === dayAgo(b)} onClick={() => { setFrom(dayAgo(a)); setTo(dayAgo(b)); setSelected(null); }}>{label}</button>
          ))}
          <button type="button" className="btn sm ghost" aria-pressed={!from && !to} onClick={() => { setFrom(''); setTo(''); setSelected(null); }}>Todos</button>
          {(from || to) && <span className="small muted">Los contadores y la lista muestran solo los pedidos de esos días.</span>}
        </div>
        {carriers.length > 0 && (
          <div className="inbox-dates" role="group" aria-label="Transportadora">
            <span className="inbox-group-title">Transportadora</span>
            <button type="button" className="btn sm ghost" aria-pressed={!carrier} onClick={() => { setCarrier(''); setSelected(null); }}>Todas</button>
            {carriers.map((c) => (
              <button key={c.value} type="button" className="btn sm ghost" aria-pressed={carrier === c.value} onClick={() => { setCarrier(carrier === c.value ? '' : c.value); setSelected(null); }}>
                {c.label} <span className="muted">({c.n})</span>
              </button>
            ))}
            {carrier && <span className="small muted">Los contadores y la lista muestran solo los pedidos de {carriers.find((c) => c.value === carrier)?.label ?? carrier}.</span>}
          </div>
        )}
        <div className="inbox-groups">
          <div className="inbox-group">
            <span className="inbox-group-title">Bandejas</span>
            <div className="inbox-counts">
              {TABS.map(([v, label]) => (
                <button key={v} type="button" className={`inbox-count ${v === 'persona' && counts.persona ? 'alert' : ''}`} aria-pressed={!stage && ball === v} title={BALL[v]?.help ?? 'Pedidos cancelados por el cliente o por el equipo'} onClick={() => pickBall(v)}>
                  <b>{counts[v] ?? 0}</b><span>{label}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="inbox-group">
            <span className="inbox-group-title">Guía en Hoko</span>
            <div className="inbox-counts">
              {STAGES.filter(([v]) => v !== 'devolucion' && (stages[v] || stage === v || MAIN_STAGES.includes(v))).map(([v, label, hint]) => (
                <button key={v} type="button" className="inbox-count" aria-pressed={stage === v} title={`Hoko · ${hint}`} onClick={() => pickStage(v)}>
                  <b>{stages[v] ?? 0}</b><span>{label}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="inbox-group">
            <span className="inbox-group-title">Gestión</span>
            <div className="inbox-counts">
              <button type="button" className={`inbox-count ${counts.quieta ? 'warn' : ''}`} aria-pressed={!stage && ball === 'quieta'} title="Guías que llevan 3 días o más en el mismo estado: para reclamarle a la transportadora. Salen solas cuando la guía se mueve." onClick={() => pickBall('quieta')}>
                <b>{counts.quieta ?? 0}</b><span>Guías quietas</span>
              </button>
              {REVIEWS.map(([v, label, hint]) => (
                <button key={v} type="button" className="inbox-count" aria-pressed={!stage && ball === v} title={hint} onClick={() => pickBall(v)}>
                  <b>{counts[v] ?? 0}</b><span>{label}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="inbox-group">
            <span className="inbox-group-title">Devoluciones</span>
            <div className="inbox-counts">
              {RETURNS.map(([v, label, hint]) => (
                <button key={v} type="button" className={`inbox-count ${v === 'devolucion' && counts.devolucion ? 'warn' : ''}`} aria-pressed={!stage && ball === v} title={hint} onClick={() => pickBall(v)}>
                  <b>{counts[v] ?? 0}</b><span>{label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="inbox card">
        {/* ── Lista de conversaciones ── */}
        <aside className="inbox-list" aria-label="Conversaciones">
          <div className="inbox-filters">
            <input aria-label="Buscar conversación" placeholder="Buscar cliente, teléfono, pedido o guía" value={search} onChange={(e) => setSearch(e.target.value)} />
            {search.trim() && <span className="xs muted">Buscando en <strong>todos</strong> los pedidos, sin importar la bandeja ni las fechas. <button type="button" className="link" onClick={() => setSearch('')}>Quitar búsqueda</button></span>}
            {inQuiet && (
              <div className="scan-box">
                <span className="xs"><strong>Guías quietas</strong> · {chats.length ? 'primero las que llevan más días sin moverse. Salen solas cuando la guía avanza.' : 'ninguna'}{carrier ? ` Solo ${carrierLabel}.` : ''}</span>
                {chats.length > 0 && <div className="actions"><a className="btn sm primary" download href={exportUrl('quieta')}>Descargar Excel</a></div>}
              </div>
            )}
            {inReview && (
              <div className="scan-box">
                <span className="xs"><strong>{REVIEW_LABEL[ball]}</strong> · {chats.length ? `${counts[ball] ?? chats.length} ${(counts[ball] ?? chats.length) === 1 ? 'pedido apartado' : 'pedidos apartados'}` : 'nada apartado'}{from || to ? ' en esos días' : ''}</span>
                {chats.length > 0 && (
                  <div className="actions">
                    <a className="btn sm primary" download href={exportUrl(ball)}>Descargar Excel</a>
                    <button type="button" className="btn sm" onClick={() => void clearReview()} title="Cuando ya le pasaste la lista a la transportadora">Vaciar bandeja</button>
                  </div>
                )}
              </div>
            )}
            {inReturns && (
              <form className="scan-box" onSubmit={scan}>
                <label className="xs" htmlFor="scan-guide"><strong>Rectificar devoluciones</strong> · pistolea la guía del paquete que llegó</label>
                <input id="scan-guide" autoFocus autoComplete="off" placeholder="Pistolea o escribe la guía y Enter" value={scanText} onChange={(e) => setScanText(e.target.value)} disabled={scanning} />
                {scans.length > 0 && (
                  <ul className="scan-log" aria-live="polite">
                    {scans.map((s, k) => (
                      <li key={`${s.code}-${k}`} className={s.result}>
                        {s.result === 'ok' ? <>✓ <strong>{s.order?.trackingNumber || s.code}</strong> · {s.order?.code} {s.order?.customerName}{s.order && !s.order.isReturn ? ' · la transportadora aún no la reporta como devolución' : ''} <button type="button" className="link" onClick={() => void undoScan(s)}>Deshacer</button></>
                          : s.result === 'ya' ? <>• <strong>{s.order?.trackingNumber || s.code}</strong> ya estaba rectificada ({s.order?.code})</>
                          : <>✕ <strong>{s.code}</strong> no coincide con ninguna guía ni pedido</>}
                      </li>
                    ))}
                  </ul>
                )}
              </form>
            )}
          </div>
          <div className="inbox-items">
            {!list.data ? <Loading /> : chats.length ? chats.map((c) => (
              <button key={c.id} className={`inbox-item ${selected === c.id ? 'active' : ''} ${c.unread ? 'unread' : ''}`} onClick={() => setSelected(c.id)}>
                <span className={`chat-avatar ball-${c.ball}`} aria-hidden="true">{initials(c.customerName)}</span>
                <span className="inbox-item-body">
                  <span className="inbox-item-top">
                    <strong>{c.customerName}</strong>
                    <time className={urgency(c.waitingSince, now, c.ball)}>{c.waitingSince && c.ball !== 'cerrado' && c.ball !== 'proceso' ? waited(c.waitingSince, now) : fmtTime(c.lastAt)}</time>
                  </span>
                  <span className="inbox-item-snippet">
                    {c.lastBody ? <>{c.lastDirection === 'out' ? (c.lastSender === 'Hermes' ? 'Bot: ' : `${c.lastSender?.split(' ')[0]}: `) : ''}{c.lastBody}</> : 'Sin mensajes'}
                  </span>
                  <span className="inbox-item-tags">
                    <span className={`badge ${BALL[c.ball].tone}`}>{BALL[c.ball].label}</span>
                    <span className="xs muted">{c.code} · {ORDER_STATUS[c.status]?.label}</span>
                    {c.stage && c.stage !== 'devolucion' && <span className={`badge ${STAGE_TONE[c.stage] ?? 'plain'}`} title="Estado de la guía en Hoko">Hoko: {STAGE_LABEL[c.stage]}</span>}
                    {c.returnReceivedAt ? <span className="badge ok" title={`La pistoleó ${c.returnReceivedBy || 'el equipo'}`}>Rectificada · {fmtDateTime(c.returnReceivedAt)}</span> : c.isReturn ? <span className="badge danger">Devolución · no ha llegado</span> : null}
                    {c.quietSince && <span className="badge warn" title="La guía no cambia de estado en la transportadora">{Math.floor((now - new Date(c.quietSince).getTime()) / 86400_000)} días en «{c.guidePlatform}»</span>}
                    {c.reviewTag && <span className="badge info" title={c.reviewNote || 'Apartado para gestión'}>{REVIEW_LABEL[c.reviewTag] ?? c.reviewTag}</span>}
                    {c.botPaused && <span className="xs" title="Una persona tomó esta conversación">· bot en pausa</span>}
                  </span>
                </span>
              </button>
            )) : <Empty>{search ? 'No hay ningún pedido con ese nombre, celular, código o guía. Se buscó en todos los pedidos.' : ball === 'persona' ? 'Nada pendiente: ninguna conversación te espera.' : inQuiet ? 'Ninguna guía lleva 3 días sin moverse.' : inReview ? 'Nada apartado aquí. Abre un chat y usa «Mandar a» para apartarlo.' : ball === 'devolucion' && !stage ? 'Ninguna devolución pendiente por llegar' + (from || to ? ' en esos días.' : '.') : ball === 'rectificada' && !stage ? 'Aún no se ha rectificado ninguna devolución. Pistolea la guía del paquete que llegó.' : from || to ? 'No hay conversaciones de pedidos de esos días aquí.' : 'No hay conversaciones aquí.'}</Empty>}
          </div>
        </aside>

        {selected ? <Conversation key={selected} orderId={selected} agent={me!.user.name} onChanged={() => void list.reload()} /> : (
          <div className="inbox-empty"><Empty>Elige una conversación de la lista. Cuando se cree un pedido en Hermes, su chat aparece aquí.</Empty></div>
        )}
      </div>
    </>
  );
}

const MAX_PHOTOS = 5;
/** Textos que solo dicen que llegó un archivo: si el archivo se ve, sobran. */
const MEDIA_ONLY = new Set(['[Audio]', '[Foto]', '[Video]', '[Archivo adjunto]']);

function MessageMedia({ media }: { media: NonNullable<Message['media']> }) {
  return (
    <div className="bubble-media">
      {media.map((x, i) => {
        const src = x.id ? `/api/hermes/chat-images/${x.id}` : x.url;
        if (!src) return null;
        if (x.type === 'audio') return <audio key={i} controls preload="none" src={src} aria-label="Audio del chat">Tu navegador no puede reproducir este audio.</audio>;
        if (x.type === 'video') return <video key={i} controls preload="none" src={src} aria-label="Video del chat" />;
        return <a key={i} href={src} target="_blank" rel="noopener noreferrer" title="Ver la foto completa"><img src={src} alt="Foto del chat" loading="lazy" /></a>;
      })}
    </div>
  );
}

function Conversation({ orderId, agent, onChanged }: { orderId: string; agent: string; onChanged: () => void }) {
  const detail = useApi(`/api/hermes/orders/${orderId}`, 4000);
  const now = useNow(5000);
  const [text, setText] = useState('');
  const [photos, setPhotos] = useState<{ mime: string; data: string }[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const [simText, setSimText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manage, setManage] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const messageCount = detail.data?.messages.length ?? 0;
  const lastInbound = detail.data?.messages.filter((m: Message) => m.direction === 'in').length ?? 0;

  // Al abrir (y cada vez que llega un mensaje del cliente) la conversación queda como vista.
  useEffect(() => {
    void api('POST', `/api/hermes/orders/${orderId}/seen`).then(onChanged).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, lastInbound]);
  // Audios y fotos de antes de que Hermes los guardara: se buscan una vez en Pancake al abrir la conversación.
  const missing = detail.data?.messages.some((m: Message) => m.body === '[Archivo adjunto]' && !m.media) ?? false;
  useEffect(() => {
    if (missing) void api<{ found: number }>('POST', `/api/hermes/orders/${orderId}/media`, {}).then((r) => (r.found ? detail.reload() : undefined)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, missing]);
  // El hilo baja solo al último mensaje.
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messageCount, orderId]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await detail.reload();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!detail.data) return <div className="inbox-empty">{detail.error ? <ErrorNote error={detail.error} /> : <Loading />}</div>;

  const { order: o, events, incidents, driver } = detail.data;
  const messages: Message[] = detail.data.messages;
  const final = ['entregado', 'devuelto', 'cancelado'].includes(o.status);
  const ball = o.attention ? 'persona' : final ? 'cerrado' : o.awaiting ? 'cliente' : 'proceso';
  const waitingSince = o.attention ? o.attentionAt : null;
  const stepIndex = STEPS.indexOf(o.status === 'novedad' ? 'en_reparto' : o.status);
  const lastButtons = [...messages].reverse().find((m) => m.direction === 'out' && m.buttons.length)?.buttons ?? [];
  // Mensajes e hitos del pedido en una sola línea de tiempo.
  const stream = [
    ...messages.map((m) => ({ kind: 'message' as const, at: m.createdAt, message: m })),
    ...(events as { id: string; at: string; type: string; detail: string; actor: string }[]).filter((e) => STREAM_EVENTS.has(e.type)).map((e) => ({ kind: 'event' as const, at: e.at, event: e })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const sendText = (e?: FormEvent) => {
    e?.preventDefault();
    const body = text.trim();
    if ((!body && !photos.length) || busy) return;
    // Cada foto que sale se quita de la lista: si una falla, quedan las que faltan y el texto, sin repetir las enviadas.
    void run(async () => {
      for (const p of photos) {
        await api('POST', `/api/hermes/orders/${orderId}/image`, p);
        setPhotos((left) => left.filter((x) => x !== p));
      }
      if (body) await api('POST', `/api/hermes/orders/${orderId}/message`, { body });
      setText('');
    });
  };
  const addPhotos = async (files: File[]) => {
    const images = files.filter((x) => x.type.startsWith('image/'));
    if (!images.length) return;
    setError(null);
    try {
      const ready = await Promise.all(images.slice(0, MAX_PHOTOS).map(shrink));
      setPhotos((now) => [...now, ...ready].slice(0, MAX_PHOTOS));
    } catch {
      setError('No se pudo abrir esa imagen. Prueba con otra en JPG o PNG.');
    }
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files].filter((x) => x.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); void addPhotos(files); }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendText();
    }
  };
  const act = (body: Record<string, unknown>) => run(() => api('POST', `/api/hermes/orders/${orderId}/action`, body));
  const review = (tag: string) => run(() => api('POST', `/api/hermes/orders/${orderId}/review`, { tag, note: tag ? reviewNote.trim() : '' })).then(() => setReviewNote(''));
  const simulate = (body: { text?: string; payload?: string }) => run(() => api('POST', `/api/hermes/orders/${orderId}/simulate-reply`, body));

  return (
    <>
      {/* ── Hilo ── */}
      <section className="inbox-thread" aria-label={`Conversación con ${o.customerName}`}>
        <header className="thread-head">
          <div>
            <strong>{o.customerName}</strong>
            <div className="xs muted">{o.phone} · {o.city} · Pedido {o.code}</div>
          </div>
          <div className="actions">
            <span className={`badge ${BALL[ball].tone}`} title={BALL[ball].help}>{BALL[ball].label}{waitingSince ? ` · ${waited(waitingSince, now)}` : ''}</span>
            {!final && (
              <button className={`btn sm ${o.botPaused ? 'primary' : ''}`} disabled={busy} onClick={() => void run(() => api('POST', `/api/hermes/orders/${orderId}/takeover`, { paused: !o.botPaused }))}
                title={o.botPaused ? 'El bot volverá a responder en esta conversación' : 'El bot dejará de responder aquí hasta que se la devuelvas'}>
                {o.botPaused ? 'Devolver al bot' : 'Tomar la conversación'}
              </button>
            )}
          </div>
        </header>

        {o.attention && (
          <div className="thread-alert" role="status">
            <Icon name="alert" size={16} /> <span><strong>Te toca.</strong> {o.attentionReason}</span>
            <button className="btn sm" disabled={busy} onClick={() => void act({ action: 'atendido' })}>Marcar atendido</button>
          </div>
        )}
        <div className="thread-review">
          {o.reviewTag ? (
            <>
              <span><strong>Apartado: {REVIEW_LABEL[o.reviewTag] ?? o.reviewTag}</strong>{o.reviewNote ? ` · ${o.reviewNote}` : ''}{o.reviewBy ? ` · ${o.reviewBy}` : ''}</span>
              <button className="btn sm" disabled={busy} onClick={() => void review('')}>Sacar de la bandeja</button>
            </>
          ) : (
            <>
              <span className="xs muted">Mandar a:</span>
              <input aria-label="Nota para la gestión (opcional)" placeholder="Nota opcional: qué hay que cambiar o pedir" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} maxLength={300} />
              {REVIEWS.map(([v, label, hint]) => <button key={v} className="btn sm" disabled={busy} title={hint} onClick={() => void review(v)}>{label}</button>)}
            </>
          )}
        </div>
        {o.botPaused && <div className="thread-note">El bot está en pausa en esta conversación{o.takenBy ? ` (la tomó ${o.takenBy})` : ''}. Los mensajes del cliente no reciben respuesta automática.</div>}
        <ErrorNote error={error} />

        <div className="chat thread-scroll" ref={scroller} aria-live="polite">
          {stream.map((item) => item.kind === 'event' ? (
            <div key={`e${item.event.id}`} className={`stream-event ${EVENT_TONE[item.event.type] ?? ''}`}>
              <span><strong>{EVENT_LABEL[item.event.type] ?? item.event.type}</strong>{item.event.detail && item.event.type !== 'creado' ? ` · ${item.event.detail}` : ''}</span>
              <time>{fmtTime(item.at)}</time>
            </div>
          ) : (
            <div key={item.message.id} className={`bubble ${item.message.direction} ${item.message.direction === 'out' && item.message.sender !== 'Hermes' ? 'human' : ''}`}>
              <div className="bubble-meta">{item.message.direction === 'in' ? 'Cliente' : item.message.sender === 'Hermes' ? 'Bot' : item.message.sender} · {fmtTime(item.message.createdAt)}</div>
              {item.message.media?.length ? <MessageMedia media={item.message.media} /> : null}
              {!(item.message.media?.length && MEDIA_ONLY.has(item.message.body)) && <div style={{ whiteSpace: 'pre-wrap' }}>{item.message.body}</div>}
              {item.message.buttons.length > 0 && <div className="bubble-buttons">{item.message.buttons.map((b) => <span key={b.payload}>{b.label}</span>)}</div>}
              {item.message.status === 'en_cola' && <div className="bubble-meta">En cola de envío…</div>}
                  {(item.message.status === 'fallido' || item.message.status === 'omitido') && <div className="bubble-error" role="note">{item.message.status === 'fallido' ? 'No se envió' : 'No se envió (aviso opcional)'}{item.message.error ? `: ${item.message.error}` : ''}</div>}
            </div>
          ))}
        </div>

        <div className="quick" aria-label="Respuestas sugeridas">
          {quickReplies(o, agent).map((r) => <button key={r} type="button" onClick={() => setText(r)} title="Rellena el cuadro de texto; revisa antes de enviar">{r}</button>)}
          {o.status === 'por_confirmar' && <button type="button" className="quick-action" disabled={busy} onClick={() => void run(() => api('POST', `/api/hermes/orders/${orderId}/resend-confirmation`))}>↻ Reenviar confirmación con botones</button>}
        </div>
        {photos.length > 0 && (
          <div className="composer-photos" aria-label="Fotos por enviar">
            {photos.map((p, i) => (
              <button key={i} type="button" disabled={busy} onClick={() => setPhotos((now) => now.filter((x) => x !== p))} title="Quitar esta foto" aria-label={`Quitar la foto ${i + 1}`}>
                <img src={`data:${p.mime};base64,${p.data}`} alt="" /><span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        )}
        <form className="composer" onSubmit={sendText}>
          <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(e) => { void addPhotos([...(e.target.files ?? [])]); e.target.value = ''; }} />
          <button type="button" className="btn" disabled={busy || photos.length >= MAX_PHOTOS} onClick={() => picker.current?.click()} title="Adjuntar fotos (también puedes pegarlas)" aria-label="Adjuntar fotos"><Icon name="image" /></button>
          <textarea aria-label="Escribir al cliente" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onPaste={onPaste} placeholder="Escribe como persona… (Enter envía, Mayús+Enter salta de línea)" maxLength={1000} rows={2} />
          <button className="btn primary" disabled={busy || (!text.trim() && !photos.length)}>Enviar</button>
        </form>
        {driver === 'simulado' && (
          <div className="sim">
            <strong className="xs">Modo simulado · haz de cliente para probar</strong>
            <div className="actions">
              {!final && lastButtons.map((b) => <button key={b.payload} className="btn sm" disabled={busy} onClick={() => void simulate({ payload: b.payload })}>{b.label}</button>)}
            </div>
            <form className="chat-form" onSubmit={(e: FormEvent) => { e.preventDefault(); if (simText.trim()) void simulate({ text: simText.trim() }).then(() => setSimText('')); }}>
              <input aria-label="Texto que escribiría el cliente" value={simText} onChange={(e) => setSimText(e.target.value)} placeholder="…o escribe lo que diría el cliente" maxLength={500} />
              <button className="btn sm" disabled={busy || !simText.trim()}>Simular</button>
            </form>
          </div>
        )}
      </section>

      {/* ── Contexto del pedido ── */}
      <aside className="inbox-context" aria-label="Datos del pedido">
        <div className="context-block">
          <div className="row"><h3 className="grow">Pedido {o.code}</h3><Badge tone={ORDER_STATUS[o.status]?.tone}>{ORDER_STATUS[o.status]?.label}</Badge></div>
          {!['cancelado', 'devuelto'].includes(o.status) && (
            <ol className="steps compact" aria-label="Avance del pedido">
              {STEPS.map((s, i) => <li key={s} className={i < stepIndex ? 'done' : i === stepIndex ? (o.status === 'novedad' ? 'current problem' : 'current') : ''} title={ORDER_STATUS[s].label} />)}
            </ol>
          )}
          <dl className="context-data">
            <dt>Productos</dt><dd>{itemsLabel(o.items)}</dd>
            <dt>Valor</dt><dd><strong>{money(o.total)}</strong> {o.payment === 'pagado' ? '· ya pagado' : '· contraentrega'}</dd>
            <dt>Dirección</dt><dd>{o.address}, {o.city}{o.notes ? ` · ${o.notes}` : ''}</dd>
            {o.trackingNumber && <><dt>Guía</dt><dd><span className="mono">{o.trackingNumber}</span> · {o.carrier}{/^https?:\/\//i.test(o.trackingUrl ?? '') && <> · <a href={o.trackingUrl} target="_blank" rel="noopener noreferrer">Rastrear</a></>}</dd></>}
            {o.sellerName && <><dt>Venta de</dt><dd>{o.sellerName}</dd></>}
            <dt>Creado</dt><dd>{fmtDateTime(o.createdAt)}</dd>
          </dl>
          {notice && <div className="alert ok" role="status">{notice}</div>}
          <div><button className="btn sm danger" onClick={() => setBlocking(true)}>Bloquear cliente</button></div>
        </div>

        {(o.addressCheck?.level !== 'completa' || o.customerRisk === 'alto' || o.customerRisk === 'medio') && !final && (
          <div className="context-block">
            <ValidationBox compact value={{ address: o.addressCheck ?? null, history: o.customerRisk && o.customerRisk !== 'nuevo' ? { risk: o.customerRisk, message: '' } : null }} />
          </div>
        )}

        {!final && (
          <div className="context-block">
            <h3>Qué sigue</h3>
            <div className="actions">
              {o.status === 'por_confirmar' && <button className="btn sm primary" disabled={busy} onClick={() => void act({ action: 'confirmar' })}>Confirmar manualmente</button>}
              {['despachado', 'novedad'].includes(o.status) && <button className="btn sm primary" disabled={busy} onClick={() => void act({ action: 'en_reparto' })}>{o.status === 'novedad' ? 'Sale de nuevo a reparto' : 'Sale a reparto'}</button>}
              {['despachado', 'en_reparto', 'novedad'].includes(o.status) && <button className="btn sm" disabled={busy} onClick={() => void act({ action: 'entregado' })}>Entregado</button>}
              <button className="btn sm" onClick={() => setManage(true)}>{o.status === 'confirmado' ? 'Despachar y enviar guía…' : 'Más acciones…'}</button>
            </div>
          </div>
        )}

        {incidents.length > 0 && (
          <div className="context-block">
            <h3>Novedades</h3>
            {incidents.map((i: { id: string; type: string; description: string; status: string; customerChoice: string; resolution: string }) => (
              <div key={i.id} className="context-incident">
                <strong>{INCIDENT_TYPE[i.type]}</strong> <Badge tone={INCIDENT_STATUS[i.status]?.tone}>{INCIDENT_STATUS[i.status]?.label}</Badge>
                {i.description && <div className="muted">{i.description}</div>}
                {i.customerChoice && <div>Cliente: {CUSTOMER_CHOICE[i.customerChoice]}</div>}
                {i.resolution && <div className="muted">Gestión: {i.resolution}</div>}
              </div>
            ))}
          </div>
        )}
      </aside>

      {blocking && <BlockCustomerModal phone={o.phone} name={o.customerName} onClose={() => setBlocking(false)} onSaved={() => { setBlocking(false); setNotice('Cliente bloqueado: no se le podrán crear pedidos nuevos.'); }} />}
      {manage && <OrderDetailModal orderId={orderId} onClose={() => { setManage(false); void detail.reload(); onChanged(); }} onChanged={() => { void detail.reload(); onChanged(); }} />}
    </>
  );
}
