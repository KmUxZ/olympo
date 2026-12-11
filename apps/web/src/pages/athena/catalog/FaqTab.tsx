// Athena · catálogo: las preguntas frecuentes y lo que Athena responde a cada una.
import { useState } from 'react';
import { api } from '../../../lib/api';
import { Badge, Empty, ErrorNote, Field, FormModal, Loading } from '../../../components/ui';
import type { ApiError } from '../../../lib/api';
import type { Faq } from './types';

export function FaqTab({ items, error, reload }: { items: Faq[] | undefined; error?: ApiError; reload: () => Promise<void> }) {
  const [faq, setFaq] = useState<Faq | 'new' | null>(null);
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const list = items ?? [];
  const shown = list.filter((f) => !needle || f.question.toLowerCase().includes(needle) || f.answer.toLowerCase().includes(needle));
  return (
    <div className="card">
      <div className="toolbar">
        <input type="search" aria-label="Buscar pregunta" placeholder="Buscar pregunta o respuesta" value={search} onChange={(e) => setSearch(e.target.value)} />
        {needle && <span className="small muted">{shown.length} de {list.length}</span>}
        <span className="spacer" />
        <button className="btn primary sm" onClick={() => setFaq('new')}>Añadir pregunta</button>
      </div>
      <ErrorNote error={error} />
      {!items ? <Loading /> : !list.length ? <Empty>Sin preguntas frecuentes. Añade las dudas que más se repiten: tallas, garantía, cómo se usa, tiempos.</Empty> : !shown.length ? <Empty>Ninguna pregunta coincide con la búsqueda.</Empty> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Cuando pregunten</th><th>Athena responde</th><th>Estado</th></tr></thead>
            <tbody>
              {shown.map((f) => (
                <tr key={f.id}>
                  <td style={{ maxWidth: 300 }}><button type="button" className="link-name" onClick={() => setFaq(f)} aria-label={`Abrir la pregunta ${f.question}`}>{f.question}</button></td>
                  <td style={{ maxWidth: 520 }}>{f.answer}</td>
                  <td>{f.active ? <Badge tone="ok">Activa</Badge> : <Badge>Oculta</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {faq && <FaqSheet faq={faq === 'new' ? null : faq} onClose={() => setFaq(null)} onDone={async () => { setFaq(null); await reload(); }} />}
    </div>
  );
}

function FaqSheet({ faq, onClose, onDone }: { faq: Faq | null; onClose: () => void; onDone: () => Promise<void> }) {
  const [f, setF] = useState({ question: faq?.question ?? '', answer: faq?.answer ?? '', active: faq?.active ?? true });
  const [removing, setRemoving] = useState(false);
  async function save() {
    await (faq ? api('PUT', `/api/athena/knowledge/${faq.id}`, f) : api('POST', '/api/athena/knowledge', f));
    await onDone();
  }
  async function remove() {
    if (!faq || !window.confirm(`¿Quitar la pregunta «${faq.question}»? Athena dejará de usarla.`)) return;
    setRemoving(true);
    try {
      await api('DELETE', `/api/athena/knowledge/${faq.id}`);
      await onDone();
    } catch (err) {
      window.alert((err as Error).message);
      setRemoving(false);
    }
  }
  return (
    <FormModal side title={faq ? 'Pregunta frecuente' : 'Añadir pregunta'} onClose={onClose} onSubmit={save}
      footerStart={faq && <button type="button" className="btn danger" disabled={removing} onClick={() => void remove()}>{removing ? 'Quitando…' : 'Quitar pregunta'}</button>}>
      <Field label="Cuando pregunten"><input required minLength={3} maxLength={300} value={f.question} onChange={(e) => setF({ ...f, question: e.target.value })} placeholder="Ej.: ¿Tiene garantía?" /></Field>
      <Field label="Athena responde"><textarea required minLength={2} maxLength={1500} rows={8} value={f.answer} onChange={(e) => setF({ ...f, answer: e.target.value })} /></Field>
      <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Activa</label>
    </FormModal>
  );
}
