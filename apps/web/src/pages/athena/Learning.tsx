// Athena · aprendizajes: lo que Athena saca de ver cómo responde el vendedor. Nada se aplica hasta que un administrador lo aprueba.
import { useState } from 'react';
import { api, useApi } from '../../lib/api';
import { useAuth } from '../../auth';
import { Badge, Empty, ErrorNote, Field, FormModal, Loading, PageHero } from '../../components/ui';

type Status = 'propuesta' | 'aprobada' | 'descartada';
interface Lesson { id: string; lineId: string | null; lineName: string | null; situation: string; lesson: string; example: string; status: Status; decidedBy: string; decidedAt: string | null; createdAt: string }
interface Line { id: string; name: string; learnAt: string | null; learnStatus: string; studied: number }
const TABS: { key: Status; label: string; empty: string }[] = [
  { key: 'propuesta', label: 'Por revisar', empty: 'No hay lecciones por revisar. Athena analiza los chats del vendedor una vez al día.' },
  { key: 'aprobada', label: 'Aprobadas', empty: 'Todavía no has aprobado ninguna lección.' },
  { key: 'descartada', label: 'Descartadas', empty: 'No hay lecciones descartadas.' },
];
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

export function AthenaLearning() {
  const { me } = useAuth();
  const admin = me?.user.role === 'admin';
  const data = useApi<{ lessons: Lesson[]; lines: Line[]; aiReady: boolean }>('/api/athena/lessons');
  const [tab, setTab] = useState<Status>('propuesta');
  const [line, setLine] = useState('');
  const [editing, setEditing] = useState<Lesson | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const lessons = data.data?.lessons ?? [];
  const lines = data.data?.lines ?? [];
  const inLine = lessons.filter((l) => !line || l.lineId === line);
  const count = (s: Status) => inLine.filter((l) => l.status === s).length;
  const shown = inLine.filter((l) => l.status === tab);

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    setNotice('');
    try {
      await fn();
      await data.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }
  const decide = (l: Lesson, status: Status) => run(l.id, () => api('PUT', `/api/athena/lessons/${l.id}`, { status }));
  const study = (l: Line) => run(`linea:${l.id}`, async () => {
    const r = await api<{ status: string }>('POST', '/api/athena/lessons/study', { lineId: l.id });
    setNotice(`${l.name || 'Línea'}: ${r.status}`);
  });

  return (
    <>
      <PageHero
        tone="athena"
        title="Aprendizajes"
        subtitle="Athena lee los chats que atendió el vendedor y propone lecciones de cómo vende. Solo aplica las que tú apruebas."
        kpis={[{ label: 'Por revisar', value: lessons.filter((l) => l.status === 'propuesta').length }, { label: 'Aprobadas', value: lessons.filter((l) => l.status === 'aprobada').length }]}
      />
      <ErrorNote error={error ?? data.error} />
      {notice && <p className="muted" role="status">{notice}</p>}
      {data.data && !data.data.aiReady && <p className="muted">La IA no está conectada: Athena no puede analizar chats por ahora.</p>}

      <div className="card">
        <div className="card-head"><h3>Líneas</h3></div>
        {!data.data ? <Loading /> : lines.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Línea</th><th>Chats estudiados</th><th>Último análisis</th><th></th></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td><strong>{l.name || 'Sin nombre'}</strong></td>
                    <td>{l.studied}</td>
                    <td style={{ maxWidth: 460 }}>{l.learnAt ? <>{when(l.learnAt)}<span className="sub">{l.learnStatus}</span></> : <span className="muted">Aún no se ha analizado</span>}</td>
                    <td className="nowrap">{admin && <button className="btn sm" disabled={busy !== '' || !data.data?.aiReady} onClick={() => study(l)}>{busy === `linea:${l.id}` ? 'Analizando…' : 'Analizar ahora'}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Conecta una línea en Ajustes de Athena para que pueda aprender de sus chats.</Empty>}
      </div>

      <div className="card">
        <div className="card-head">
          <h3>Lecciones</h3>
          {lines.length > 1 && (
            <select aria-label="Filtrar por línea" value={line} onChange={(e) => setLine(e.target.value)}>
              <option value="">Todas las líneas</option>
              {lines.map((l) => <option key={l.id} value={l.id}>{l.name || 'Sin nombre'}</option>)}
            </select>
          )}
        </div>
        <div className="tabs" role="tablist">
          {TABS.map((t) => <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}>{t.label} ({count(t.key)})</button>)}
        </div>
        {!data.data ? <Loading /> : shown.length ? (
          <div className="stack" style={{ padding: 'var(--space-3) 0' }}>
            {shown.map((l) => (
              <article key={l.id} style={{ border: '1px solid var(--color-border)', borderRadius: 10, padding: 'var(--space-3)' }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div className="grow">
                    {l.situation && <p className="muted" style={{ margin: 0 }}>{l.situation}</p>}
                    <p style={{ margin: '4px 0 0', fontWeight: 600 }}>{l.lesson}</p>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    {l.lineName && <Badge tone="plain">{l.lineName}</Badge>}
                    {l.status === 'aprobada' && <Badge tone="ok">Athena la aplica</Badge>}
                    {l.status === 'descartada' && <Badge tone="plain">Descartada</Badge>}
                  </div>
                </div>
                {l.example && (
                  <details style={{ marginTop: 8 }}>
                    <summary className="muted" style={{ cursor: 'pointer' }}>Ver ejemplo del chat</summary>
                    <pre style={{ whiteSpace: 'pre-wrap', font: 'inherit', margin: '6px 0 0', padding: 'var(--space-2) var(--space-3)', background: 'var(--color-surface-2, rgba(127,127,127,.08))', borderRadius: 8 }}>{l.example}</pre>
                  </details>
                )}
                <div className="row" style={{ marginTop: 10, justifyContent: 'space-between' }}>
                  <span className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                    {l.status === 'propuesta' ? `Propuesta el ${when(l.createdAt)}` : `${l.status === 'aprobada' ? 'Aprobada' : 'Descartada'} por ${l.decidedBy || 'el equipo'} el ${when(l.decidedAt)}`}
                  </span>
                  {admin && (
                    <div className="row" style={{ gap: 6 }}>
                      {l.status !== 'aprobada' && <button className="btn primary sm" disabled={busy !== ''} onClick={() => decide(l, 'aprobada')}>Aprobar</button>}
                      <button className="btn sm" disabled={busy !== ''} onClick={() => setEditing(l)}>Editar</button>
                      {l.status !== 'descartada' && <button className="btn sm ghost" disabled={busy !== ''} onClick={() => decide(l, 'descartada')}>{l.status === 'aprobada' ? 'Quitar' : 'Descartar'}</button>}
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : <Empty>{TABS.find((t) => t.key === tab)!.empty}</Empty>}
      </div>
      {editing && <LessonModal lesson={editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await data.reload(); }} />}
    </>
  );
}

function LessonModal({ lesson, onClose, onSaved }: { lesson: Lesson; onClose: () => void; onSaved: () => Promise<void> }) {
  const [f, setF] = useState({ situation: lesson.situation, lesson: lesson.lesson });
  async function save() {
    await api('PUT', `/api/athena/lessons/${lesson.id}`, { status: 'aprobada', ...f });
    await onSaved();
  }
  return (
    <FormModal title="Editar y aprobar la lección" submitLabel="Guardar y aprobar" onClose={onClose} onSubmit={save}>
      <Field label="Cuándo aplica"><input maxLength={200} value={f.situation} onChange={(e) => setF({ ...f, situation: e.target.value })} placeholder="Ej.: Cuando el cliente pregunta si es original" /></Field>
      <Field label="Qué hace Athena" hint="Escríbelo como una instrucción. No pongas precios aquí: esos salen del catálogo."><textarea required minLength={15} maxLength={500} rows={4} value={f.lesson} onChange={(e) => setF({ ...f, lesson: e.target.value })} /></Field>
    </FormModal>
  );
}
