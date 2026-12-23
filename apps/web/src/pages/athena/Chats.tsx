// Athena · conversaciones: qué atiende Athena sola, cuáles esperan a una persona y un probador para hacer de cliente.
import { shrink } from './catalog/media';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth';
import { api, useApi } from '../../lib/api';
import { fmtDateTime, fmtTime } from '../../lib/format';
import { Badge, Empty, ErrorNote, Freshness, Loading } from '../../components/ui';
import { Icon } from '../../components/Icon';

interface Row { id: string; phone: string; customerName: string; isTest: boolean; isShadow: boolean; status: 'bot' | 'humano' | 'cerrada'; attention: boolean; handoffReason: string; takenBy: string; orderCode: string; lastMessageAt: string; lastBody: string | null; lastRole: string | null; saleProducts: string | null; saleTotal: number | null; saleCity: string | null; soldAt: string | null; lineId: string | null; lineName: string | null }
interface Counts { shadow: number; persona: number; attention: number; bot: number; closed: number; orders: number; total: number; tests: number }
interface Msg { id: string; role: 'cliente' | 'athena' | 'persona' | 'sistema'; body: string; sender: string; meta: { mode?: 'ia' | 'guion'; images?: string[]; videos?: string[]; photoIds?: string[]; sent?: boolean; sendError?: string }; createdAt: string }
interface Detail {
  conversation: { id: string; phone: string; customerName: string; isTest: boolean; isShadow: boolean; status: 'bot' | 'humano' | 'cerrada'; attention: boolean; handoffReason: string; takenBy: string; orderCode: string; draft: Record<string, string | number> };
  messages: Msg[];
}

/** Los cuadros de arriba, en grupos: [vista, etiqueta, contador, ayuda]. Tocar el que ya está elegido vuelve a «Todas». */
const GROUPS: [string, [string, string, keyof Counts, string][]][] = [
  ['Bandejas', [
    ['espera', 'Te esperan', 'attention', 'Athena las pasó a una persona o el cliente volvió a escribir: necesitan a alguien del equipo.'],
    ['bot', 'Con Athena', 'bot', 'Las está atendiendo Athena.'],
    ['persona', 'Con una persona', 'persona', 'Las lleva alguien del equipo: Athena no responde ahí.'],
    ['venta', 'Ventas', 'orders', 'Chats en los que Athena dejó un pedido registrado.'],
    ['cerrada', 'Cerradas', 'closed', 'Conversaciones que el equipo dio por terminadas.'],
    ['', 'Todas', 'total', 'Todas las conversaciones con clientes.'],
  ]],
];
/** Vistas que se usan poco: van en el menú «Más» para no llenar la pantalla. */
const EXTRA: [string, string, keyof Counts, string][] = [
  ['prueba', 'Pruebas', 'tests', 'Conversaciones de prueba: tú haces de cliente. No le escriben a nadie.'],
  ['sombra', 'Sombra', 'shadow', 'Chats reales que atiende el equipo: Athena solo prepara lo que respondería, sin enviarlo.'],
];

/** Por qué una conversación espera a una persona, en pocas palabras. El motivo completo queda al pasar el mouse. */
export function reasonLabel(reason: string): string {
  const r = (reason ?? '').trim();
  if (!r) return 'Volvió a escribir';
  if (/reclam|queja|denunci/i.test(r)) return 'Reclamo';
  if (/ya compr|pedido (ya )?registrado|tiene (el |un )?pedido|por su pedido|pedido registrado/i.test(r)) return 'Pregunta por su pedido';
  if (/no (lo )?atiende en esta l[ií]nea|otra l[ií]nea/i.test(r)) return 'Producto de otra línea';
  if (/hablar con|asesor|una persona|humano/i.test(r)) return 'Pidió una persona';
  if (/error/i.test(r)) return 'Error, revisar';
  if (/pregunta|no (lo )?sé|no est[áa]|no tengo|sin (el )?dato|no sabe/i.test(r)) return 'Pregunta que Athena no sabe';
  return 'Revisar';
}

/** Conversaciones ya abiertas en este computador: así se distinguen las que nadie ha mirado. No cambia nada en Pancake. */
const SEEN_KEY = 'athena.bandeja.vistos';
function readSeen(): Record<string, string> { try { const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
const STATUS: Record<string, { label: string; tone: string }> = { bot: { label: 'La lleva Athena', tone: 'ok' }, humano: { label: 'La lleva una persona', tone: 'warn' }, cerrada: { label: 'Cerrada', tone: '' } };
const DRAFT_LABEL: [string, string][] = [['nombre', 'Nombre'], ['productos', 'Productos'], ['total', 'Valor'], ['direccion', 'Dirección'], ['barrio', 'Barrio'], ['ciudad', 'Ciudad'], ['indicaciones', 'Indicaciones']];
const LINES_KEY = 'athena.bandeja.lineas';
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?';

export function AthenaChats() {
  const { me } = useAuth();
  // Desde Auditoría se llega con el celular en el enlace: la bandeja abre ya filtrada por ese cliente.
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  // Abre en lo que necesita a alguien; si se llega buscando un cliente, en todas.
  const [view, setView] = useState(() => (search ? '' : 'espera'));
  const [seen, setSeen] = useState<Record<string, string>>(readSeen);
  const markSeen = (id: string, at: string) => {
    setSeen((prev) => {
      if (prev[id] === at) return prev;
      const next = { ...prev, [id]: at };
      // Solo se guardan las últimas 500: suficiente para la bandeja del día.
      const keys = Object.keys(next);
      if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete next[k];
      try { localStorage.setItem(SEEN_KEY, JSON.stringify(next)); } catch { /* sin almacenamiento */ }
      return next;
    });
  };
  // Las líneas escogidas se recuerdan en este computador: al volver a la bandeja siguen las mismas.
  const [picked, setPicked] = useState<string[]>(() => { try { const v = JSON.parse(localStorage.getItem(LINES_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } });
  useEffect(() => { try { localStorage.setItem(LINES_KEY, JSON.stringify(picked)); } catch { /* sin almacenamiento */ } }, [picked]);
  const lines = useApi<{ lines: { id: string; name: string; pageId: string }[] }>('/api/athena/lines').data?.lines ?? [];
  // Una línea que ya no existe deja de contar.
  const shown = lines.length ? picked.filter((id) => lines.some((l) => l.id === id)) : picked;
  const toggleLine = (id: string) => { setPicked(shown.includes(id) ? shown.filter((x) => x !== id) : [...shown, id]); setSelected(null); };
  // Avisos que no dan espera: se alcanzó el límite de gasto o una línea dejó de leerse.
  const warnings = useApi<{ warnings: string[] }>('/api/athena/health', 60_000).data?.warnings ?? [];
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Escogerlas todas es lo mismo que no filtrar.
  const lineParam = shown.length && shown.length < lines.length ? shown.join(',') : '';
  const path = useMemo(() => {
    const q = new URLSearchParams();
    if (view) q.set('view', view);
    if (search.trim()) q.set('q', search.trim());
    if (lineParam) q.set('line', lineParam);
    return `/api/athena/conversations?${q}`;
  }, [view, search, lineParam]);
  const list = useApi<{ conversations: Row[]; counts: Counts; aiReady: boolean }>(path, 8000);
  const rows = list.data?.conversations ?? [];
  const counts = list.data?.counts;

  useEffect(() => {
    if (rows.length && !rows.some((r) => r.id === selected)) setSelected(rows[0].id);
  }, [rows, selected]);
  // La que está abierta cuenta como vista hasta su último mensaje.
  const open = rows.find((r) => r.id === selected);
  useEffect(() => { if (open) markSeen(open.id, open.lastMessageAt); }, [open?.id, open?.lastMessageAt]);

  /** Pasarle a Athena un chat real de Pancake, por el celular del cliente. */
  async function adoptChat() {
    const chat = window.prompt('Celular del cliente (10 dígitos) del chat que quieres que atienda Athena:');
    if (!chat?.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ conversationId: string; replied: boolean }>('POST', '/api/athena/live/adopt', { chat: chat.trim() });
      setView('');
      setSelected(res.conversationId);
      await list.reload();
      if (!res.replied) window.alert('Athena ya tiene ese chat, pero no le escribió todavía: lo último no es del cliente o es de hace más de dos horas y media. Le responde apenas el cliente escriba.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** Empieza una conversación de prueba: tú haces de cliente. */
  async function newTest() {
    setBusy(true);
    setError(null);
    try {
      const res = await api('POST', '/api/athena/simulate', { text: 'Hola' });
      setView('prueba');
      setSelected(res.conversationId);
      await list.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="inbox-head">
        <div>
          <h1>Conversaciones</h1>
          <p className="muted small">Athena atiende a los clientes y te pasa las que necesitan a una persona. Esas van primero.</p>
        </div>
        <div className="actions" style={{ alignItems: 'center' }}>
          <Freshness updatedAt={list.updatedAt} error={list.error} staleAfterMs={30_000} />
          <button className="btn" disabled={busy} title="Pásale a Athena un chat de Pancake con el celular del cliente: lo toma aunque lo llevara una vendedora y, si el cliente está esperando, le responde." onClick={() => void adoptChat()}>Pasarle un chat a Athena</button>
          <button className="btn primary" disabled={busy} onClick={() => void newTest()}>{busy ? 'Abriendo…' : 'Probar Athena'}</button>
        </div>
      </div>

      <div className="inbox-board card" role="group" aria-label="Filtrar conversaciones">
        <div className="inbox-groups">
          {GROUPS.map(([title, tiles]) => (
            <div className="inbox-group" key={title}>
              <span className="inbox-group-title">{title}</span>
              <div className="inbox-counts">
                {tiles.map(([v, label, key, hint]) => (
                  <button key={v || 'todas'} type="button" className={`inbox-count ${v === 'espera' && counts?.attention ? 'alert' : ''}`} aria-pressed={view === v} title={hint} onClick={() => { setView(v); setSelected(null); }}>
                    <b>{counts?.[key] ?? 0}</b><span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          <details className="menu inbox-more">
            <summary className={`inbox-count ${EXTRA.some(([v]) => v === view) ? 'pressed' : ''}`} title="Pruebas y conversaciones en sombra">
              <b>{EXTRA.find(([v]) => v === view)?.[1] ?? 'Más'}</b><span>{EXTRA.some(([v]) => v === view) ? 'toca para cambiar' : 'pruebas y sombra'}</span>
            </summary>
            <div className="menu-panel">
              {EXTRA.map(([v, label, key, hint]) => (
                <button key={v} type="button" onClick={(e) => { setView(view === v ? 'espera' : v); setSelected(null); (e.currentTarget.closest('details') as HTMLDetailsElement).open = false; }}>
                  <strong>{label} · {counts?.[key] ?? 0}</strong><span className="xs muted">{hint}</span>
                </button>
              ))}
            </div>
          </details>
        </div>
      </div>
      {warnings.map((w) => <div key={w} className="alert danger" role="alert"><strong>Atención.</strong> {w}</div>)}
      {list.data && !list.data.aiReady && (
        <div className="alert warn" role="status">
          <strong>La IA aún no está conectada.</strong> Athena funciona en modo básico: solo repite lo que está escrito en el catálogo y las políticas, y pasa todo lo demás a una persona. No toma pedidos sola. Se conecta al final, con las credenciales.
        </div>
      )}
      <ErrorNote error={error} />

      <div className="inbox card">
        <aside className="inbox-list" aria-label="Conversaciones">
          <div className="inbox-filters">
            <input aria-label="Buscar conversación" placeholder="Buscar cliente o teléfono" value={search} onChange={(e) => setSearch(e.target.value)} />
            {lines.length > 1 && (
              <div className="chips" role="group" aria-label="Filtrar por línea: puedes escoger varias">
                <button type="button" aria-pressed={!shown.length} onClick={() => { setPicked([]); setSelected(null); }}>Todas las líneas</button>
                {lines.map((l) => <button key={l.id} type="button" aria-pressed={shown.includes(l.id)} onClick={() => toggleLine(l.id)}>{l.name || l.pageId}</button>)}
              </div>
            )}
          </div>
          <div className="inbox-items">
            {!list.data ? <Loading /> : rows.length ? rows.map((c) => (
              <button key={c.id} className={`inbox-item ${selected === c.id ? 'active' : ''} ${c.attention && seen[c.id] !== c.lastMessageAt ? 'unread' : ''}`} onClick={() => setSelected(c.id)}>
                <span className={`chat-avatar ${c.attention ? 'ball-persona' : c.status === 'bot' ? 'ball-proceso' : 'ball-cliente'}`} aria-hidden="true">{initials(c.customerName || c.phone)}</span>
                <span className="inbox-item-body">
                  <span className="inbox-item-top"><strong>{c.customerName || c.phone}</strong><time>{fmtTime(c.lastMessageAt)}</time></span>
                  <span className="inbox-item-snippet">{c.lastBody ? <>{c.lastRole === 'athena' ? 'Athena: ' : c.lastRole === 'persona' ? 'Equipo: ' : ''}{c.lastBody}</> : 'Sin mensajes'}</span>
                  <span className="inbox-item-tags">
                    {c.isShadow
                      ? <span className="badge info">La atiende el equipo</span>
                      : c.attention
                        ? <span className="badge danger" title={c.handoffReason || 'El cliente volvió a escribir'}>{reasonLabel(c.handoffReason)}</span>
                        : <span className={`badge ${STATUS[c.status].tone}`}>{STATUS[c.status].label}</span>}
                    {c.orderCode && !c.isShadow && <span className="badge ok">Venta{c.saleTotal ? ` · $${Number(c.saleTotal).toLocaleString('es-CO')}` : ''}</span>}
                    {view === 'venta' && <span className="xs muted">{[c.saleProducts, c.saleCity, c.soldAt ? fmtDateTime(c.soldAt) : ''].filter(Boolean).join(' · ')}</span>}
                    {lines.length > 1 && c.lineName && <span className="xs muted">· {c.lineName}</span>}
                    {c.isTest && <span className="xs muted">· prueba</span>}
                    {c.isShadow && <span className="xs muted">· sombra</span>}
                  </span>
                </span>
              </button>
            )) : (
              <Empty>
                {view === 'sombra' ? 'Aún no hay conversaciones en sombra. Se enciende en Ajustes de Athena → Modo sombra; después aparecen aquí las conversaciones nuevas de esa página.' : view === 'prueba' ? 'Aún no hay pruebas. Pulsa «Probar Athena» y escribe como si fueras un cliente.' : view === 'espera' ? 'Nada pendiente: ninguna conversación te espera.' : view === 'venta' ? 'Aún no hay ventas cerradas por Athena.' : search ? 'Ninguna conversación coincide.' : 'Aún no hay conversaciones con clientes. Llegarán aquí cuando se conecte el número de WhatsApp; mientras tanto puedes probar Athena.'}
              </Empty>
            )}
          </div>
        </aside>

        {selected ? <Thread key={selected} id={selected} agent={me!.user.name} onChanged={() => void list.reload()} /> : (
          <div className="inbox-empty"><Empty>Elige una conversación, o pulsa «Probar Athena» para hacer de cliente.</Empty></div>
        )}
      </div>
    </>
  );
}

function Thread({ id, agent, onChanged }: { id: string; agent: string; onChanged: () => void }) {
  const detail = useApi<Detail>(`/api/athena/conversations/${id}`, 4000);
  const [text, setText] = useState('');
  const [simText, setSimText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const count = detail.data?.messages.length ?? 0;
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [count]);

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
  const { conversation: c, messages } = detail.data;
  const draft = DRAFT_LABEL.filter(([k]) => c.draft[k] !== undefined && c.draft[k] !== '');
  // Lo esencial del chat de un vistazo: qué quiere, cuánto vale, a dónde va y si ya hay pedido.
  const summary: [string, string][] = [
    ['Quiere', String(c.draft.productos ?? '')],
    ['Valor', c.draft.total ? `$${Number(c.draft.total).toLocaleString('es-CO')}` : ''],
    ['Ciudad', String(c.draft.ciudad ?? '')],
    ['Pedido', c.orderCode && c.orderCode !== 'PRUEBA' ? c.orderCode : ''],
  ].filter(([, v]) => v) as [string, string][];

  const agentName = [...messages].reverse().find((m) => m.role === 'athena')?.sender || 'Athena';
  return (
    <>
      <section className="inbox-thread" aria-label={`Conversación con ${c.customerName || c.phone}`}>
        <header className="thread-head">
          <div>
            <strong>{c.customerName || 'Cliente sin nombre'}</strong>
            <div className="xs muted">{c.phone}{c.isTest ? ' · conversación de prueba' : ''}{c.isShadow ? ' · conversación real, en sombra' : ''}</div>
          </div>
          <div className="actions">
            {c.isShadow ? <Badge tone="info">Solo lectura</Badge> : <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}{c.takenBy ? ` · ${c.takenBy}` : ''}</Badge>}
            {!c.isShadow && c.status === 'bot' && <button className="btn sm" disabled={busy} onClick={() => void run(() => api('POST', `/api/athena/conversations/${id}/takeover`, { human: true }))} title="Athena dejará de responder aquí hasta que se la devuelvas">Tomar la conversación</button>}
            {!c.isShadow && c.status === 'humano' && <button className="btn sm primary" disabled={busy} onClick={() => void run(() => api('POST', `/api/athena/conversations/${id}/takeover`, { human: false }))} title="Athena volverá a responder en esta conversación">Devolver a Athena</button>}
            {!c.isShadow && c.status !== 'cerrada' && (
              <details className="menu">
                <summary className="btn sm ghost">Más acciones ▾</summary>
                <div className="menu-panel" onClick={(e) => { const d = (e.currentTarget.closest('details') as HTMLDetailsElement); if ((e.target as HTMLElement).closest('button')) d.open = false; }}>
                  {c.status === 'bot' && <button type="button" disabled={busy} onClick={() => { if (window.confirm('Athena va a registrar la venta ahora con los datos que ya tiene y a confirmársela al cliente. ¿Seguimos?')) void run(() => api('POST', `/api/athena/conversations/${id}/instruct`, { text: 'Registra la venta ya con los datos que tienes, con envío a domicilio a la dirección que dio, y mándale al cliente el resumen como confirmación. No le hagas más preguntas salvo que falte un dato indispensable.' })); }}>
                    <strong>Registrar la venta ya</strong><span className="xs muted">Athena la registra con los datos que tiene y le confirma al cliente.</span>
                  </button>}
                  {c.status === 'bot' && <button type="button" disabled={busy} onClick={() => { const t = window.prompt('¿Qué debe hacer Athena en este chat? (El cliente no ve esta indicación.)'); if (t?.trim()) void run(() => api('POST', `/api/athena/conversations/${id}/instruct`, { text: t.trim() })); }}>
                    <strong>Darle una indicación a Athena</strong><span className="xs muted">Le dices qué hacer en este chat; el cliente no lo ve.</span>
                  </button>}
                  <button type="button" disabled={busy} onClick={() => void run(() => api('POST', `/api/athena/conversations/${id}/close`))}>
                    <strong>Cerrar la conversación</strong><span className="xs muted">La da por terminada y sale de las bandejas activas.</span>
                  </button>
                </div>
              </details>
            )}
          </div>
        </header>

        {!c.isTest && summary.length > 0 && (
          <div className="thread-summary">
            {summary.map(([label, value]) => <span key={label}><small>{label}</small><b>{value}</b></span>)}
          </div>
        )}

        {c.attention && <div className="thread-alert" role="status"><Icon name="alert" size={16} /> <span><strong>{reasonLabel(c.handoffReason)}.</strong> {c.handoffReason || 'El cliente volvió a escribir.'}</span></div>}
        {c.isShadow && <div className="thread-note">Esta conversación la atiende el equipo en Pancake. Los mensajes con borde punteado son lo que {agentName} <strong>habría respondido</strong>: no se le enviaron al cliente.</div>}
        {c.status === 'humano' && !c.attention && <div className="thread-note">La lleva una persona: Athena no responde aquí hasta que se la devuelvas.</div>}
        <ErrorNote error={error} />

        <div className="chat thread-scroll" ref={scroller} aria-live="polite">
          {messages.map((m) => m.role === 'sistema' ? (
            <div key={m.id} className="stream-event quiet" title="Nota interna: el cliente no la ve"><span>{m.body}</span><time>{fmtTime(m.createdAt)}</time></div>
          ) : (
            <div key={m.id} className={`bubble ${m.role === 'cliente' ? 'in' : 'out'} ${m.role === 'persona' ? 'human' : ''}`} style={c.isShadow && m.role === 'athena' ? { outline: '2px dashed var(--color-border-strong, #94a3b8)', outlineOffset: 2, opacity: 0.92 } : undefined}>
              <div className="bubble-meta">
                {m.role === 'cliente' ? 'Cliente' : m.role === 'athena' ? (c.isShadow ? `${m.sender || 'Athena'} habría respondido · no se envió` : `${m.sender || 'Athena'}${m.meta.mode === 'guion' ? ' · modo básico, sin IA' : ' · IA'}`) : c.isShadow ? `${m.sender} · respuesta real` : m.sender} · {fmtTime(m.createdAt)}
              </div>
              {m.meta.sent === false && <div className="xs" style={{ color: 'var(--color-danger)' }}>No se envió por WhatsApp{m.meta.sendError ? `: ${m.meta.sendError}` : ''}</div>}
              {m.meta.images?.length || m.meta.videos?.length ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 6, marginTop: 4 }}>
                  {(m.meta.images ?? []).map((id) => <img key={id} src={`/api/athena/images/${id}`} alt="Foto del producto" loading="lazy" style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 8 }} />)}
                  {(m.meta.videos ?? []).map((id) => <video key={id} src={`/api/athena/videos/${id}`} controls preload="none" aria-label="Video del producto" style={{ gridColumn: '1 / -1', width: '100%', maxWidth: 260, borderRadius: 8, background: '#000' }} />)}
                </div>
              ) : m.meta.photoIds?.length ? (
                <>
                  {m.meta.photoIds.map((pid) => <img key={pid} src={`/api/athena/chat-images/${pid}`} alt="Foto enviada como cliente" loading="lazy" style={{ maxWidth: 220, width: '100%', borderRadius: 8, display: 'block', marginTop: 4 }} />)}
                  {m.body !== '[Foto]' && <div style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{m.body}</div>}
                </>
              ) : <div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div>}
            </div>
          ))}
        </div>

        {!c.isShadow && <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); if (text.trim()) void run(() => api('POST', `/api/athena/conversations/${id}/message`, { body: text.trim() })).then(() => setText('')); }}>
          <textarea aria-label="Escribir al cliente" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Escribe como ${agent.split(' ')[0]}. Al enviar tomas la conversación y Athena deja de responder aquí.`} maxLength={1500} rows={2} />
          <button className="btn primary" disabled={busy || !text.trim()}>Enviar</button>
        </form>}
        {c.isTest && (
          <div className="sim">
            <strong className="xs">Prueba · escribe lo que diría el cliente</strong>
            <form className="chat-form" onSubmit={(e: FormEvent) => { e.preventDefault(); const t = simText.trim(); if (t) { setSimText(''); void run(() => api('POST', '/api/athena/simulate', { conversationId: id, text: t })); } }}>
              <input aria-label="Texto que escribiría el cliente" value={simText} onChange={(e) => setSimText(e.target.value)} placeholder="Ej.: ¿cuánto vale y cuánto demora el envío?" maxLength={1000} />
              <label className={`btn sm ghost${busy ? ' disabled' : ''}`} title="Adjuntar una foto como si la mandara el cliente. Si escribiste un texto, se envía junto con la foto." style={{ cursor: busy ? 'default' : 'pointer' }}>
                Foto
                <input type="file" accept="image/*" hidden disabled={busy} onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  const t = simText.trim();
                  setSimText('');
                  void run(async () => api('POST', '/api/athena/simulate', { conversationId: id, text: t, photo: await shrink(file) }));
                }} />
              </label>
              <button type="button" className="btn sm ghost" disabled={busy} title="Simula que el cliente manda una nota de voz." onClick={() => void run(() => api('POST', '/api/athena/simulate', { conversationId: id, text: '[Audio]' }))}>Audio</button>
              <button className="btn sm" disabled={busy || !simText.trim()}>{busy ? 'Athena responde…' : 'Enviar como cliente'}</button>
            </form>
          </div>
        )}
      </section>

      <aside className="inbox-context" aria-label="Datos reunidos">
        <div className="context-block">
          <h3>Pedido en esta conversación</h3>
          {c.orderCode ? (
            <p className="small">
              {c.orderCode === 'PRUEBA' ? <>En una conversación real, Athena habría creado aquí el pedido en Hermes. Las pruebas no crean pedidos.</> : <>Athena creó el pedido <strong>{c.orderCode}</strong>. <Link to="/hermes/pedidos">Verlo en Hermes</Link></>}
            </p>
          ) : <p className="small muted">Aún no hay pedido creado.</p>}
          {draft.length > 0 ? (
            <dl className="context-data">
              {draft.flatMap(([k, label]) => [<dt key={`t${k}`}>{label}</dt>, <dd key={`d${k}`}>{k === 'total' ? `$${Number(c.draft[k]).toLocaleString('es-CO')}` : String(c.draft[k])}</dd>])}
            </dl>
          ) : <p className="small muted">Athena todavía no ha reunido datos del cliente.</p>}
        </div>
        <div className="context-block">
          <h3>Cómo decide Athena</h3>
          <p className="small muted">Responde solo con lo que está en <Link to="/athena/catalogo">Catálogo y respuestas</Link> y en los <Link to="/athena/ajustes">ajustes</Link>. Si el dato no está, pasa la conversación a una persona en vez de suponerlo.</p>
        </div>
      </aside>
    </>
  );
}
