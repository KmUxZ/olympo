// Athena · aprendizajes: lo que Athena saca de ver cómo responde el vendedor. Nada se aplica hasta que un administrador lo aprueba.
import { useState } from 'react';
import { api, useApi } from '../../lib/api';
import { useAuth } from '../../auth';
import { Badge, Empty, ErrorNote, Field, FormModal, Loading, PageHero } from '../../components/ui';

type Status = 'observacion' | 'propuesta' | 'aprobada' | 'descartada';
interface Lesson { id: string; lineId: string | null; lineName: string | null; situation: string; lesson: string; example: string; status: Status; decidedBy: string; decidedAt: string | null; createdAt: string; needsEvidence: boolean; filterReason: string; seenIn: number; sellers: string[]; warning: string }
interface Line { id: string; name: string; learnAt: string | null; learnStatus: string; studied: number; gradeAt: string | null; gradeStatus: string; inShadow: boolean }
const TABS: { key: Status; label: string; empty: string }[] = [
  { key: 'propuesta', label: 'Por revisar', empty: 'No hay lecciones por revisar. Athena lee las ventas del vendedor una vez al día.' },
  { key: 'observacion', label: 'En observación', empty: 'No hay lecciones en observación.' },
  { key: 'aprobada', label: 'Aprobadas', empty: 'Todavía no has aprobado ninguna lección.' },
  { key: 'descartada', label: 'Descartadas', empty: 'No hay lecciones descartadas.' },
];
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

/** En cuántas ventas se vio y con quién. Las de antes del filtro no lo guardaban. */
const evidence = (l: Lesson) => (l.needsEvidence
  ? `Vista en ${l.seenIn} ${l.seenIn === 1 ? 'venta' : 'ventas'}${l.sellers.length ? ` de ${l.sellers.join(', ')}` : ''}${l.sellers.length === 1 ? ' (un solo vendedor)' : ''} · `
  : 'De antes del filtro, sin evidencia · ');

interface Tally { total: number; igual: number; mejor: number; peor: number; grave: number; score: number | null }
interface Review { id: string; conversationId: string; lineName: string | null; topic: string; verdict: 'peor' | 'grave'; reason: string; customer: string; athena: string; seller: string; createdAt: string }
interface Grades { sinceDays: number; all: Tally; topics: (Tally & { topic: string })[]; week: Tally | null; before: Tally | null; review: Review[] }
const TOPICS: Record<string, string> = { saludo: 'Saludo', producto: 'Producto', talla_color: 'Tallas y colores', precio: 'Precio', envio: 'Envío', pago: 'Pago', cierre: 'Cierre de la venta', reclamo: 'Reclamos', otro: 'Otros' };
/** Con menos respuestas comparadas que estas, el porcentaje no dice nada. */
const ENOUGH = 10;

function ShadowGrade({ data, error }: { data?: Grades; error?: Parameters<typeof ErrorNote>[0]['error'] }) {
  return (
    <div className="card">
      <div className="card-head">
        <h3>Nota en sombra</h3>
        {data?.week && data.before && <span className="muted">Esta semana {data.week.score}% · la anterior {data.before.score}%</span>}
      </div>
      <ErrorNote error={error} />
      {!data ? (error ? null : <Loading />) : !data.all.total ? <Empty>Todavía no hay respuestas calificadas. Una vez al día se compara una muestra de lo que Athena habría respondido con lo que respondió el vendedor.</Empty> : (
        <>
          <p className="muted" style={{ margin: 'var(--space-3) var(--space-4)' }}>
            En los últimos {data.sinceDays} días, Athena respondió igual o mejor que el vendedor en {data.all.igual + data.all.mejor} de {data.all.total} respuestas comparadas.
          </p>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Tema</th><th>Igual o mejor</th><th>Comparadas</th><th>Mejor</th><th>Igual</th><th>Peor</th><th>Error grave</th></tr></thead>
              <tbody>
                {data.topics.map((t) => (
                  <tr key={t.topic}>
                    <td><strong>{TOPICS[t.topic] ?? t.topic}</strong></td>
                    <td>{t.total < ENOUGH ? <span className="muted">Faltan datos</span> : `${t.score}%`}</td>
                    <td>{t.total}</td><td>{t.mejor}</td><td>{t.igual}</td><td>{t.peor}</td>
                    <td>{t.grave ? <Badge tone="danger">{t.grave}</Badge> : 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.review.length > 0 && (
            <div className="stack" style={{ padding: 'var(--space-3) var(--space-4)' }}>
              <h4 style={{ margin: 0 }}>Respuestas de Athena para revisar</h4>
              {data.review.map((r) => (
                <details key={r.id} style={{ border: '1px solid var(--color-border)', borderRadius: 10, padding: 'var(--space-3)' }}>
                  <summary style={{ cursor: 'pointer' }}>
                    <Badge tone={r.verdict === 'grave' ? 'danger' : 'warn'}>{r.verdict === 'grave' ? 'Error grave' : 'Peor'}</Badge>{' '}
                    <strong>{TOPICS[r.topic] ?? r.topic}</strong>{r.lineName ? ` · ${r.lineName}` : ''} · {r.reason || 'Sin motivo'}
                  </summary>
                  <dl style={{ margin: '10px 0 0', whiteSpace: 'pre-wrap' }}>
                    <dt className="muted">Cliente</dt><dd style={{ margin: '0 0 8px' }}>{r.customer}</dd>
                    <dt className="muted">Athena (no enviado)</dt><dd style={{ margin: '0 0 8px' }}>{r.athena}</dd>
                    <dt className="muted">Vendedor</dt><dd style={{ margin: 0 }}>{r.seller}</dd>
                  </dl>
                </details>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function AthenaLearning() {
  const { me } = useAuth();
  const admin = me?.user.role === 'admin';
  const data = useApi<{ lessons: Lesson[]; lines: Line[]; aiReady: boolean; minChats: number }>('/api/athena/lessons');
  const [tab, setTab] = useState<Status>('propuesta');
  const [line, setLine] = useState('');
  const [editing, setEditing] = useState<Lesson | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const grades = useApi<Grades>(`/api/athena/grades${line ? `?line=${line}` : ''}`);
  const minChats = data.data?.minChats ?? 3;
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
      await Promise.all([data.reload(), grades.reload()]);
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
  const grade = (l: Line) => run(`nota:${l.id}`, async () => {
    const r = await api<{ status: string }>('POST', '/api/athena/grades/run', { lineId: l.id });
    setNotice(`${l.name || 'Línea'}: ${r.status}`);
  });

  return (
    <>
      <PageHero
        tone="athena"
        title="Aprendizajes"
        subtitle="Athena aprende de las ventas del vendedor, no de sus mañas. Solo aplica lo que tú apruebas."
        kpis={[{ label: 'Por revisar', value: lessons.filter((l) => l.status === 'propuesta').length }, { label: 'Aprobadas', value: lessons.filter((l) => l.status === 'aprobada').length }, { label: 'Nota en sombra', value: grades.data?.all.score == null ? '—' : `${grades.data.all.score}%` }]}
      />
      <ErrorNote error={error ?? data.error} />
      {notice && <p className="muted" role="status">{notice}</p>}
      {data.data && !data.data.aiReady && <p className="muted">La IA no está conectada: Athena no puede analizar chats por ahora.</p>}

      <div className="card">
        <div className="card-head">
          <h3>Líneas</h3>
          {lines.length > 1 && (
            <select aria-label="Filtrar por línea" style={{ width: 'auto' }} value={line} onChange={(e) => setLine(e.target.value)}>
              <option value="">Todas las líneas</option>
              {lines.map((l) => <option key={l.id} value={l.id}>{l.name || 'Sin nombre'}</option>)}
            </select>
          )}
        </div>
        {!data.data ? <Loading /> : lines.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Línea</th><th>Ventas leídas</th><th>Lecciones</th><th>Nota en sombra</th><th></th></tr></thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td><strong>{l.name || 'Sin nombre'}</strong></td>
                    <td>{l.studied}</td>
                    <td style={{ maxWidth: 340 }}>{l.learnAt ? <>{when(l.learnAt)}<span className="sub">{l.learnStatus}</span></> : <span className="muted">Aún no se ha analizado</span>}</td>
                    <td style={{ maxWidth: 340 }}>{l.gradeAt ? <>{when(l.gradeAt)}<span className="sub">{l.gradeStatus}</span></> : <span className="muted">{l.inShadow ? 'Aún no se ha calificado' : 'Solo se califica en sombra'}</span>}</td>
                    <td className="nowrap">{admin && l.inShadow && <button className="btn sm" style={{ marginRight: 6 }} disabled={busy !== '' || !data.data?.aiReady} onClick={() => grade(l)}>{busy === `nota:${l.id}` ? 'Calificando…' : 'Calificar ahora'}</button>}{admin && <button className="btn sm" disabled={busy !== '' || !data.data?.aiReady} onClick={() => study(l)}>{busy === `linea:${l.id}` ? 'Analizando…' : 'Analizar ahora'}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Conecta una línea en Ajustes de Athena para que pueda aprender de sus chats.</Empty>}
      </div>

      <div className="card">
        <div className="card-head"><h3>Lecciones</h3></div>
        <div className="tabs" role="tablist">
          {TABS.map((t) => <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}>{t.label} ({count(t.key)})</button>)}
        </div>
        {tab === 'observacion' && <p className="muted" style={{ margin: 'var(--space-3) var(--space-4) 0' }}>Athena las vio en alguna venta, pero todavía no se repiten lo suficiente. Pasan solas a «Por revisar» cuando se ven en {minChats} ventas distintas.</p>}
        {!data.data ? <Loading /> : shown.length ? (
          <div className="stack" style={{ padding: 'var(--space-3) var(--space-4)' }}>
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
                {l.warning && <div className="alert warn" style={{ marginTop: 8 }}>Athena la está aplicando, pero {l.warning}. Corrígela o quítala.</div>}
                {l.filterReason && <p className="muted" style={{ margin: '6px 0 0' }}>La frenó el filtro: {l.filterReason}.</p>}
                {l.example && (
                  <details style={{ marginTop: 8 }}>
                    <summary className="muted" style={{ cursor: 'pointer' }}>Ver ejemplo del chat</summary>
                    <pre style={{ whiteSpace: 'pre-wrap', font: 'inherit', margin: '6px 0 0', padding: 'var(--space-2) var(--space-3)', background: 'var(--color-surface-2, rgba(127,127,127,.08))', borderRadius: 8 }}>{l.example}</pre>
                  </details>
                )}
                <div className="row" style={{ marginTop: 10, justifyContent: 'space-between' }}>
                  <span className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                    {evidence(l)}{l.status === 'propuesta' || l.status === 'observacion' ? `Encontrada el ${when(l.createdAt)}` : `${l.status === 'aprobada' ? 'Aprobada' : 'Descartada'} por ${l.decidedBy || 'el equipo'} el ${when(l.decidedAt)}`}
                  </span>
                  {admin && (
                    <div className="row" style={{ gap: 6 }}>
                      {l.status !== 'aprobada' && l.status !== 'observacion' && !l.filterReason && (!l.needsEvidence || l.seenIn >= minChats) && <button className="btn primary sm" disabled={busy !== ''} onClick={() => decide(l, 'aprobada')}>Aprobar</button>}
                      {l.status !== 'observacion' && (!l.needsEvidence || l.seenIn >= minChats) && <button className="btn sm" disabled={busy !== ''} onClick={() => setEditing(l)}>Editar</button>}
                      {l.status !== 'descartada' && <button className="btn sm ghost" disabled={busy !== ''} onClick={() => decide(l, 'descartada')}>{l.status === 'aprobada' ? 'Quitar' : 'Descartar'}</button>}
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : <Empty>{TABS.find((t) => t.key === tab)!.empty}</Empty>}
      </div>

      <ShadowGrade data={grades.data} error={grades.error} />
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
      <Field label="Qué hace Athena" hint="Escríbelo como una instrucción. No pongas precios, descuentos ni tiempos de entrega: esos salen del catálogo y de los ajustes."><textarea required minLength={15} maxLength={500} rows={4} value={f.lesson} onChange={(e) => setF({ ...f, lesson: e.target.value })} /></Field>
    </FormModal>
  );
}
