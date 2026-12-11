// Athena · ajustes: retomas, tiempo de respuesta y avisos. Cada bloque pide sus datos cuando se abre su sección.
import { useEffect, useState } from 'react';
import { api, useApi } from '../../../lib/api';
import { Badge, ErrorNote, Field } from '../../../components/ui';
import type { Line } from './types';

interface SpeedSlice { replies: number; total: number; wait: number; ai: number; send: number; late: number }
interface SpeedRow { name: string; lineId: string | null; today: SpeedSlice; hour: SpeedSlice }
const secs = (n: number) => (n >= 90 ? `${Math.floor(n / 60)} min ${Math.round(n % 60)} s` : `${Math.round(n)} s`);

interface Followups { enabled: boolean; from: string; to: string; steps: { minutes: number; text: string }[]; stats: { sent: number; answered: number } }

/** Retomas: mensajes fijos para el cliente que dejó de responder. */
export function FollowupsCard({ canEdit }: { canEdit: boolean }) {
  const state = useApi<Followups>('/api/athena/followups');
  const [f, setF] = useState<Followups | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (state.data) setF(state.data); }, [state.data]);
  if (!f) return null;
  const change = (patch: Partial<Followups>) => { setF({ ...f, ...patch }); setSaved(false); };
  const step = (i: number, patch: Partial<{ minutes: number; text: string }>) => change({ steps: f.steps.map((s, n) => (n === i ? { ...s, ...patch } : s)) });
  const time = (m: number) => (m % 60 === 0 ? `${m / 60} hora${m === 60 ? '' : 's'}` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
  async function save() {
    if (!f) return;
    setBusy(true);
    setError(null);
    try {
      setF(await api<Followups>('PUT', '/api/athena/followups', { enabled: f.enabled, from: f.from, to: f.to, steps: f.steps.map((s) => ({ minutes: Math.round(Number(s.minutes) || 0), text: s.text.trim() })) }));
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="subsection">
      <div className="row">
        <h4 className="grow">Retomas</h4>
        {f.stats.sent > 0 && <span className="xs muted">Últimas 24 horas: {f.stats.sent} enviada{f.stats.sent === 1 ? '' : 's'} · {f.stats.answered} respondida{f.stats.answered === 1 ? '' : 's'}</span>}
        <Badge tone={f.enabled ? 'ok' : 'plain'}>{f.enabled ? 'Encendidas' : 'Apagadas'}</Badge>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Cuando un cliente deja de responder, Athena le vuelve a escribir con el mensaje que pongas aquí. Solo en los chats en vivo que ella lleva, sin pedido registrado y donde ella fue la última en escribir.
        Si el cliente responde, Athena sigue la conversación normal y las retomas empiezan de cero. Después de 23 horas sin que el cliente escriba ya no se le retoma, porque WhatsApp no deja.
      </p>
      <ErrorNote error={error} />
      <fieldset disabled={!canEdit || busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start', gap: 24 }}>
          <label className="switch">
            <input type="checkbox" role="switch" checked={f.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
            <span className="switch-track" aria-hidden="true" /><span className="small"><strong>Enviar retomas</strong></span>
          </label>
          <Field label="Desde" hint="Hora en que puede empezar a retomar."><input type="time" value={f.from} onChange={(e) => change({ from: e.target.value })} /></Field>
          <Field label="Hasta" hint="Fuera de este horario espera al día siguiente."><input type="time" value={f.to} onChange={(e) => change({ to: e.target.value })} /></Field>
        </div>
        {f.steps.map((s, i) => (
          <div className="row" key={i} style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <Field label={`${i === 0 ? 'Primera' : 'Segunda'} retoma: minutos sin responder`} hint={`Ahora: ${time(Number(s.minutes) || 0)} después del último mensaje del cliente.`}>
              <input type="number" min={5} max={1380} style={{ width: 140 }} value={s.minutes} onChange={(e) => step(i, { minutes: Number(e.target.value) })} />
            </Field>
            <div className="grow">
              <Field label={`Mensaje de la ${i === 0 ? 'primera' : 'segunda'} retoma`} hint={i === 0 ? 'Se manda igual a todos los clientes.' : 'Déjalo vacío si solo quieres una retoma.'}>
                <textarea rows={2} maxLength={1000} value={s.text} onChange={(e) => step(i, { text: e.target.value })} placeholder={i === 0 ? 'Ej.: Hola 😊 ¿Te quedó alguna duda? Sigo por aquí para ayudarte con tu pedido.' : 'Ej.: Hola, te escribo por última vez para no molestarte. La oferta sigue disponible hoy, ¿te lo separo?'} />
              </Field>
            </div>
          </div>
        ))}
      </fieldset>
      {canEdit && <div className="actions"><button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? 'Guardando…' : 'Guardar retomas'}</button>{saved && <span className="small" style={{ color: 'var(--color-ok)' }}>Guardado.</span>}</div>}
    </div>
  );
}

export function SpeedCard({ full }: { full: boolean }) {
  const speed = useApi<{ all: SpeedRow; lines: SpeedRow[] }>('/api/athena/speed', 60_000);
  if (!speed.data) return null;
  const { all, lines } = speed.data;
  const rows = lines.length > 1 ? [all, ...lines] : lines.length ? lines : [all];
  const cell = (s: SpeedSlice) => (s.replies ? <><strong>{secs(s.total)}</strong><span className="sub">{s.replies} respuesta(s){s.late ? ` · ${s.late} de más de 3 min` : ''}</span></> : <span className="muted">Sin respuestas</span>);
  return (
    <div className="subsection">
      <div className="row"><h4 className="grow">Tiempo de respuesta</h4>{all.hour.replies ? <Badge tone={all.hour.total <= 60 ? 'ok' : all.hour.total <= 120 ? 'info' : 'warn'}>{secs(all.hour.total)} en la última hora</Badge> : <Badge tone="info">Sin respuestas en la última hora</Badge>}</div>
      <p className="small muted" style={{ margin: 0 }}>Desde el último mensaje del cliente hasta que le llega la respuesta de Athena, en vivo. Es el tiempo típico: la mitad de las respuestas tarda eso o menos.</p>
      {all.today.replies ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Línea</th><th>Última hora</th><th>Hoy</th>{full && <><th>Antes de empezar</th><th>La IA pensando</th><th>Enviar por WhatsApp</th></>}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.lineId ?? 'todas'}>
                  <td>{r.name}</td><td>{cell(r.hour)}</td><td>{cell(r.today)}</td>
                  {full && <><td>{secs(r.today.wait)}</td><td>{secs(r.today.ai)}</td><td>{secs(r.today.send)}</td></>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="small" style={{ margin: 0 }}>Hoy Athena aún no ha respondido en vivo. Los tiempos aparecen aquí con la primera respuesta.</p>}
      {full && <p className="small muted" style={{ margin: 0 }}>«Antes de empezar» es la espera por si el cliente manda varios mensajes seguidos, más la fila cuando llegan muchos chats a la vez. La espera se cambia aquí abajo y el modelo de IA en «Consumo de IA».</p>}
    </div>
  );
}

export function AlertsCard({ canEdit, lines }: { canEdit: boolean; lines: Line[] }) {
  const state = useApi<{ phones: string[]; lineId: string | null; templateId: string; status: string }>('/api/athena/alerts');
  const [phones, setPhones] = useState('');
  const [lineId, setLineId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const s = state.data;
  useEffect(() => {
    if (s) { setPhones(s.phones.join(', ')); setLineId(s.lineId ?? ''); setTemplateId(s.templateId); }
  }, [s]);
  if (!s) return state.error ? <ErrorNote error={state.error} /> : null;

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      await state.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const body = () => ({ phones: phones.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean), lineId: lineId || null, templateId: templateId.trim() });

  return (
    <div className="subsection">
      <div className="row"><h4 className="grow">Avisos por WhatsApp</h4>{s.phones.length ? <Badge tone="ok">{s.phones.length} número{s.phones.length === 1 ? '' : 's'}</Badge> : <Badge tone="plain">Sin configurar</Badge>}</div>
      <p className="small muted" style={{ margin: 0 }}>
        Athena te escribe cuando <strong>una línea deja de leerse</strong> o cuando se llega al <strong>límite de gasto</strong> de la IA (aviso al 80 % y al 100 %). Mientras el problema siga, lo repite cada 3 horas.
        Los números que pongas aquí son del equipo: si escriben a una línea, Athena no les responde como a un cliente.
      </p>
      <ErrorNote error={error} />
      {notice && <div className="alert ok" role="status">{notice}</div>}
      <fieldset disabled={!canEdit || busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div className="grow"><Field label="Celulares que reciben los avisos" hint="Hasta 5, separados por coma. Ej.: 3001234567, 3109876543"><input value={phones} onChange={(e) => setPhones(e.target.value)} placeholder="3001234567" /></Field></div>
          <div className="grow">
            <Field label="Línea desde la que se envían" hint="Si esa línea es la que se cayó, Athena lo intenta por otra.">
              <select value={lineId} onChange={(e) => setLineId(e.target.value)}>
                <option value="">La primera que funcione</option>
                {lines.map((l) => <option key={l.id} value={l.id}>{l.name || l.pageId}</option>)}
              </select>
            </Field>
          </div>
          <div className="grow"><Field label="Plantilla aprobada (opcional)" hint="El identificador de una plantilla de esa línea con una variable llamada «mensaje»."><input maxLength={120} value={templateId} onChange={(e) => setTemplateId(e.target.value)} /></Field></div>
        </div>
      </fieldset>
      <div className="alert info" role="status">
        <strong>Regla de WhatsApp:</strong> una línea de empresa solo puede mandarte texto libre si tú le escribiste en las últimas 24 horas. Para que el aviso llegue siempre, hay dos caminos:
        crear en Pancake una plantilla aprobada con una variable <code>mensaje</code> y pegar aquí su identificador (lo seguro), o escribirle un «hola» a esa línea una vez al día desde tu celular.
      </div>
      {s.status && <p className="small" style={{ margin: 0 }}>{s.status}</p>}
      {canEdit ? (
        <div className="actions">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void run(() => api('PUT', '/api/athena/alerts', body()), 'Avisos guardados.')}>Guardar avisos</button>
          <button type="button" className="btn" disabled={busy || !s.phones.length} onClick={() => void run(() => api('POST', '/api/athena/alerts/test', {}), 'Mensaje de prueba enviado. Revisa tu WhatsApp.')}>Enviar una prueba</button>
        </div>
      ) : <div className="alert info" role="status">Solo el administrador puede cambiar los avisos.</div>}
    </div>
  );
}
