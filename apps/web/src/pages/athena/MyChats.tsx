// Athena · «Mis chats» del vendedor: los chats que Athena pasó a una persona y los que él tomó.
// Se puede contestar aquí o en Pancake, al mismo tiempo: todo queda en el mismo chat de los dos lados.
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useAuth } from '../../auth';
import { api, useApi } from '../../lib/api';
import { fmtTime } from '../../lib/format';
import { Empty, ErrorNote, Loading } from '../../components/ui';
import { Icon } from '../../components/Icon';

interface Row { id: string; phone: string; customerName: string; lineName: string | null; status: 'bot' | 'humano' | 'cerrada'; attention: boolean; handoffReason: string; takenBy: string; mine: boolean; lastMessageAt: string; lastBody: string | null; lastRole: string | null }
interface Msg { id: string; role: 'cliente' | 'athena' | 'persona' | 'sistema'; body: string; sender: string; createdAt: string }
interface Detail { chat: { id: string; phone: string; customerName: string; lineName: string; status: string; attention: boolean; handoffReason: string; takenBy: string; mine: boolean }; messages: Msg[] }

const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

export function AthenaMyChats() {
  const list = useApi<{ chats: Row[]; waiting: number }>('/api/athena/inbox', 8000);
  const [selected, setSelected] = useState<string | null>(null);
  const rows = list.data?.chats ?? [];
  const mine = rows.filter((r) => r.mine);
  const free = rows.filter((r) => !r.mine);

  const item = (c: Row) => (
    <button key={c.id} type="button" className={`inbox-item ${selected === c.id ? 'active' : ''} ${c.attention ? 'unread' : ''}`} onClick={() => setSelected(c.id)}>
      <span className={`chat-avatar ${c.attention ? 'ball-persona' : 'ball-cliente'}`} aria-hidden="true">{initials(c.customerName || c.phone)}</span>
      <span className="inbox-item-body">
        <span className="inbox-item-top"><strong>{c.customerName || c.phone}</strong><time>{fmtTime(c.lastMessageAt)}</time></span>
        <span className="inbox-item-snippet">{c.lastBody ? <>{c.lastRole === 'athena' ? 'Athena: ' : c.lastRole === 'persona' ? 'Equipo: ' : ''}{c.lastBody}</> : 'Sin mensajes'}</span>
        <span className="inbox-item-tags">
          {c.mine
            ? <span className={`badge ${c.attention ? 'danger' : 'info'}`}>{c.attention ? 'El cliente escribió' : 'Tuyo'}</span>
            : <span className="badge danger">Espera a alguien</span>}
          {c.lineName && <span className="xs muted">· {c.lineName}</span>}
        </span>
        {!c.mine && c.handoffReason && <span className="inbox-reason">{c.handoffReason}</span>}
      </span>
    </button>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Mis chats</h1>
          <p className="muted">Los chats que Athena pasó a una persona. Tómalo y contéstale aquí o en Pancake: lo que escribas en uno aparece en el otro.</p>
        </div>
      </div>
      <ErrorNote error={list.error} />
      <div className={`inbox two card${selected ? ' has-thread' : ''}`}>
        <aside className="inbox-list" aria-label="Chats">
          <div className="inbox-items">
            {!list.data ? <Loading /> : rows.length ? (
              <>
                {mine.length > 0 && <div className="inbox-section">Los que tomaste ({mine.length})</div>}
                {mine.map(item)}
                {free.length > 0 && <div className="inbox-section">Esperan a alguien ({free.length})</div>}
                {free.map(item)}
              </>
            ) : <Empty>Nada pendiente: ningún chat espera a una persona.</Empty>}
          </div>
        </aside>
        {selected
          ? <Thread key={selected} id={selected} onBack={() => setSelected(null)} onChanged={() => void list.reload()} onGone={() => { setSelected(null); void list.reload(); }} />
          : <div className="inbox-empty"><Empty>Elige un chat para verlo.</Empty></div>}
      </div>
    </>
  );
}

function Thread({ id, onBack, onChanged, onGone }: { id: string; onBack: () => void; onChanged: () => void; onGone: () => void }) {
  const { me } = useAuth();
  const detail = useApi<Detail>(`/api/athena/inbox/${id}`, 4000);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const count = detail.data?.messages.length ?? 0;
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); }, [count]);

  async function run(fn: () => Promise<unknown>, leaves = false): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (leaves) { onGone(); return true; }
      await detail.reload();
      onChanged();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!detail.data) {
    return (
      <section className="inbox-thread">
        <header className="thread-head"><button type="button" className="btn sm ghost thread-back" onClick={onBack}>← Volver</button></header>
        <div className="inbox-empty">{detail.error ? <ErrorNote error={detail.error} /> : <Loading />}</div>
      </section>
    );
  }
  const { chat: c, messages } = detail.data;
  const takenByOther = c.status === 'humano' && !c.mine && c.takenBy;

  return (
    <section className="inbox-thread" aria-label={`Chat con ${c.customerName || c.phone}`}>
      <header className="thread-head">
        <button type="button" className="btn sm ghost thread-back" onClick={onBack} aria-label="Volver a la lista">←</button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong>{c.customerName || 'Cliente sin nombre'}</strong>
          <div className="xs muted">{c.phone}{c.lineName ? ` · ${c.lineName}` : ''}</div>
        </div>
        <div className="actions">
          {c.mine ? (
            <>
              <button className="btn sm" disabled={busy} title="Athena vuelve a atender este chat" onClick={() => void run(() => api('POST', `/api/athena/inbox/${id}/release`), true)}>Devolver a Athena</button>
              <button className="btn sm primary" disabled={busy} title="El chat se cierra y sale de tu bandeja" onClick={() => void run(() => api('POST', `/api/athena/inbox/${id}/done`), true)}>Listo</button>
            </>
          ) : !takenByOther && (
            <button className="btn sm primary" disabled={busy} title="Queda a tu nombre y sale de la bandeja de los demás" onClick={() => void run(() => api('POST', `/api/athena/inbox/${id}/take`))}>Tomar</button>
          )}
        </div>
      </header>

      {c.handoffReason && <div className="thread-alert" role="status"><Icon name="alert" size={16} /> <span><strong>Por qué te lo pasó Athena:</strong> {c.handoffReason}</span></div>}
      {takenByOther && <div className="thread-note">Este chat ya lo tomó {c.takenBy}.</div>}
      {c.mine && <div className="thread-note">Es tuyo: Athena no le responde mientras lo tengas. También puedes seguir en Pancake.</div>}
      <ErrorNote error={error} />

      <div className="chat thread-scroll" ref={scroller} aria-live="polite">
        {messages.map((m) => m.role === 'sistema' ? (
          <div key={m.id} className="stream-event"><span>{m.body}</span><time>{fmtTime(m.createdAt)}</time></div>
        ) : (
          <div key={m.id} className={`bubble ${m.role === 'cliente' ? 'in' : 'out'} ${m.role === 'persona' ? 'human' : ''}`}>
            <div className="bubble-meta">{m.role === 'cliente' ? 'Cliente' : m.role === 'athena' ? (m.sender || 'Athena') : m.sender || 'Equipo'} · {fmtTime(m.createdAt)}</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div>
          </div>
        ))}
      </div>

      {!takenByOther && (
        <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); const t = text.trim(); if (t) void run(() => api('POST', `/api/athena/inbox/${id}/message`, { body: t })).then((ok) => { if (ok) setText(''); }); }}>
          <textarea aria-label="Escribir al cliente" value={text} onChange={(e) => setText(e.target.value)} placeholder={c.mine ? `Escribe como ${me!.user.name.split(' ')[0]}. Sale por WhatsApp.` : 'Al enviar tomas el chat y le escribes por WhatsApp.'} maxLength={1500} rows={2} />
          <button className="btn primary" disabled={busy || !text.trim()}>Enviar</button>
        </form>
      )}
    </section>
  );
}
