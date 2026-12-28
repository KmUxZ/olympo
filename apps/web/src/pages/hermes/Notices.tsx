// Hermes · avisos desde el Excel de LogiGho: oficina, novedad y reparto para pedidos que no están en Hermes.
import { useState } from 'react';
import { api } from '../../lib/api';
import { sheetFileText } from '../../lib/xlsx';
import { ErrorNote, Modal } from '../../components/ui';
import { useAuth } from '../../auth';
import { openPdf, pdfPhoto, pdfTexts } from './guidePdf';
import { parseSheet, splitRecords } from './sheet';

interface NoticeRow { phone: string; name: string; city: string; guide: string; state: string; carrier: string; total: string }
interface Summary {
  rows: number; finished: number; noPhone: number; alreadyMessaged: number; channel: boolean;
  groups: { group: 'oficina' | 'novedad' | 'reparto'; found: number; toSend: number; template: boolean }[];
}
/** Guías cargadas por fuera: el PDF de etiquetas cruzado con el Excel de la carga. */
interface GuidePlan {
  pages: number; matched: number; already: number; channel: boolean; photo: boolean; text: boolean;
  pending: { page: number; guide: string; name: string; phone: string }[];
  misses: { page: number; guide: string; name: string; detail: string }[];
  failed: { guide: string; error: string }[];
}
const GUIDE_PART = 6;
const LABEL = { oficina: 'Reclame en oficina', novedad: 'Con novedad', reparto: 'En reparto' };
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
// Títulos del Excel de LogiGho («exportacion_PedidosInter»).
const HEADERS: Record<keyof NoticeRow, string[]> = {
  phone: ['telefono'], name: ['nombrecompleto'], city: ['ciudad'], guide: ['numeropreenvio'], state: ['estado'], carrier: ['transportadora'], total: ['totalrecaudo'],
};

export function rowsFromSheet(text: string): NoticeRow[] {
  const [head, ...body] = splitRecords(text);
  if (!head) return [];
  const names = head.map(norm);
  const at = Object.fromEntries(Object.entries(HEADERS).map(([k, opts]) => [k, names.findIndex((n) => opts.includes(n))])) as Record<keyof NoticeRow, number>;
  if (at.phone < 0 || at.state < 0) throw new Error('Este no parece el Excel de pedidos de LogiGho: le faltan las columnas «Estado» y «Telefono».');
  return body.map((r) => Object.fromEntries(Object.entries(at).map(([k, i]) => [k, i >= 0 ? (r[i] ?? '') : ''])) as unknown as NoticeRow);
}

export function NoticesModal({ onClose }: { onClose: () => void }) {
  const isAdmin = useAuth().me?.user.role === 'admin';
  const [plan, setPlan] = useState<GuidePlan | null>(null);
  const [pdf, setPdf] = useState<Awaited<ReturnType<typeof openPdf>>>(null);
  const [progress, setProgress] = useState('');
  const [sent, setSent] = useState<{ queued: number; skipped: number } | null>(null);
  const [rows, setRows] = useState<NoticeRow[]>([]);
  const [file, setFile] = useState('');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [done, setDone] = useState<{ queued: number; noTemplate: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toSend = (summary?.groups ?? []).filter((g) => g.template).reduce((n, g) => n + g.toSend, 0);

  async function load(files: File[]) {
    if (!files.length) return;
    const isPdf = (x: File) => /\.pdf$/i.test(x.name);
    const label = files.find(isPdf), f = files.find((x) => !isPdf(x));
    setError(null); setSummary(null); setDone(null); setPlan(null); setPdf(null); setSent(null); setBusy(true);
    try {
      if (files.length > 2 || (files.length === 2 && !label)) throw new Error('Elige un solo Excel, o un Excel con su PDF de guías.');
      if (!f) throw new Error('Falta el Excel de la carga: elige los dos archivos a la vez.');
      if (label) return await loadGuides(label, f);
      const list = rowsFromSheet(await sheetFileText(f));
      if (!list.length) throw new Error('El archivo no trae filas.');
      setRows(list); setFile(f.name);
      setSummary(await api<Summary>('POST', '/api/hermes/notices/preview', { rows: list }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function loadGuides(label: File, sheet: File) {
    const list = parseSheet(await sheetFileText(sheet)).rows
      .filter((r) => r.customerName || r.phone)
      .map((r) => ({ phone: r.phone ?? '', name: r.customerName ?? '', city: r.city ?? '', total: Math.round(Number(String(r.total ?? '').replace(/[^\d]/g, ''))) || 0 }));
    if (!list.length) throw new Error('El Excel no trae clientes.');
    const doc = await openPdf(label);
    if (doc.numPages > 500) throw new Error(`El PDF tiene ${doc.numPages} páginas; el máximo es 500. Divídelo.`);
    const found = await api<GuidePlan>('POST', '/api/hermes/notices/guides/preview', { pages: await pdfTexts(doc), rows: list });
    if (!found.matched && !found.misses.length) throw new Error('No se encontró ninguna guía en ese PDF. ¿Es el PDF de etiquetas de Interrapidísimo, con texto?');
    setPdf(doc); setPlan(found); setFile(`${label.name} + ${sheet.name}`); setRows([]);
  }

  /** De a pocas: si algo falla a mitad, lo que ya entró a la cola sale y lo demás se puede volver a enviar. */
  async function sendGuides() {
    if (!plan) return;
    setError(null); setBusy(true);
    const total = { queued: 0, skipped: 0 };
    try {
      for (let i = 0; i < plan.pending.length; i += GUIDE_PART) {
        setProgress(`${i.toLocaleString('es-CO')} de ${plan.pending.length.toLocaleString('es-CO')}…`);
        const items = [];
        for (const g of plan.pending.slice(i, i + GUIDE_PART)) items.push({ guide: g.guide, phone: g.phone, image: await pdfPhoto(pdf, g.page) });
        const r = await api<{ queued: number; skipped: number }>('POST', '/api/hermes/notices/guides/send', { items });
        total.queued += r.queued; total.skipped += r.skipped;
      }
    } catch (e) {
      setError(`${(e as Error).message} Vuelve a subir los dos archivos para enviar las que faltan: las que ya salieron no se repiten.`);
    } finally {
      setSent(total); setProgress(''); setBusy(false);
    }
  }

  async function send() {
    setError(null); setBusy(true);
    try {
      const r = await api<{ queued: number; noTemplate: number; summary: Summary }>('POST', '/api/hermes/notices/send', { rows });
      setDone(r); setSummary(r.summary);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Avisos desde el Excel de LogiGho" onClose={busy ? () => {} : onClose} wide>
      <div className="modal-body">
        <ErrorNote error={error} />
        <p className="muted">
          Sube el Excel de pedidos que exportas de LogiGho. A cada cliente le llega un aviso según el estado de su guía: oficina, novedad o reparto.
          No se le escribe a quien ya recibió un mensaje de Hermes en los últimos 7 días, ni a los pedidos que ya terminaron o van en camino.
          {isAdmin && <> Para enviarle a cada cliente <strong>la foto de su guía</strong>, elige a la vez el PDF de guías y el Excel de esa carga.</>}
        </p>
        <div className="actions">
          <label className="btn" style={{ cursor: busy ? 'default' : 'pointer' }}>
            {busy && !summary && !plan ? 'Leyendo…' : file ? 'Subir otro archivo' : 'Subir Excel'}
            <input type="file" multiple={isAdmin} accept={`.xlsx,.xlsm,.csv,.txt,.tsv${isAdmin ? ',.pdf' : ''}`} className="sr-only" disabled={busy} onChange={(e) => { const picked = [...(e.target.files ?? [])]; e.target.value = ''; void load(picked); }} />
          </label>
          {file && <span className="muted">{file}{rows.length > 0 && ` · ${rows.length.toLocaleString('es-CO')} filas`}</span>}
        </div>
        {plan && (
          <>
            {!plan.channel && <div className="alert warn" role="status">La línea de WhatsApp de Hermes no está conectada: no se puede enviar.</div>}
            {plan.channel && !plan.photo && <div className="alert warn" role="status">{plan.text ? 'No hay plantilla con foto: se envía el texto con el número de guía.' : 'Falta la plantilla de «Pedido despachado»: no se puede enviar.'}</div>}
            <table>
              <thead><tr><th>Guías en el PDF</th><th>Ya enviadas</th><th>Sin cruzar</th><th>Se envían</th></tr></thead>
              <tbody><tr>
                <td>{(plan.matched + plan.misses.length).toLocaleString('es-CO')}</td>
                <td>{plan.already.toLocaleString('es-CO')}</td>
                <td>{plan.misses.length.toLocaleString('es-CO')}</td>
                <td><strong>{plan.pending.length.toLocaleString('es-CO')}</strong></td>
              </tr></tbody>
            </table>
            {plan.failed.length > 0 && <div className="alert warn" role="status">{plan.failed.length.toLocaleString('es-CO')} no pudieron salir antes y se vuelven a intentar. Motivo: {plan.failed[0].error}</div>}
            {plan.misses.length > 0 && (
              <div className="table-wrap" style={{ maxHeight: '30vh', overflowY: 'auto' }}>
                <table>
                  <thead><tr><th>Página</th><th>Guía sin cruzar</th><th>Por qué no se envía</th></tr></thead>
                  <tbody>{plan.misses.map((m) => <tr key={m.page}><td>{m.page}</td><td>{m.guide}<span className="sub">{m.name}</span></td><td>{m.detail}</td></tr>)}</tbody>
                </table>
              </div>
            )}
            {sent && <div className="alert ok" role="status">{sent.queued.toLocaleString('es-CO')} guías en cola{sent.skipped ? ` y ${sent.skipped.toLocaleString('es-CO')} que ya estaban enviadas` : ''}. Salen de a poco; para ver si alguna falló, vuelve a subir los dos archivos en unos minutos.</div>}
          </>
        )}
        {summary && (
          <>
            {!summary.channel && <div className="alert warn" role="status">La línea de WhatsApp de Hermes no está conectada: no se puede enviar.</div>}
            <table>
              <thead><tr><th>Aviso</th><th>Clientes</th><th>Ya avisados (7 días)</th><th>Se envían</th></tr></thead>
              <tbody>
                {summary.groups.map((g) => (
                  <tr key={g.group}>
                    <td>{LABEL[g.group]}{!g.template && <span className="muted"> · sin plantilla, no se envía</span>}</td>
                    <td>{g.found.toLocaleString('es-CO')}</td>
                    <td>{(g.found - g.toSend).toLocaleString('es-CO')}</td>
                    <td><strong>{g.template ? g.toSend.toLocaleString('es-CO') : 0}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted">
              {summary.finished.toLocaleString('es-CO')} guías ya terminaron o van en camino
              {summary.noPhone ? ` y ${summary.noPhone.toLocaleString('es-CO')} no traen un celular válido` : ''}: a esas no se les escribe.
            </p>
            {done && <div className="alert ok" role="status">Listo: {done.queued.toLocaleString('es-CO')} avisos en cola. Hermes los manda de a poco en los próximos minutos.</div>}
          </>
        )}
        <div className="actions">
        <button className="btn" disabled={busy} onClick={onClose}>{done || sent ? 'Cerrar' : 'Cancelar'}</button>
        {plan && !sent && <button className="btn primary" disabled={busy || !plan.channel || !(plan.photo || plan.text) || !plan.pending.length} onClick={() => void sendGuides()}>{busy ? `Enviando ${progress}` : `Enviar ${plan.pending.length.toLocaleString('es-CO')} guías`}</button>}
        {!plan && !done && <button className="btn primary" disabled={busy || !summary?.channel || !toSend} onClick={() => void send()}>{busy && summary ? 'Enviando…' : `Enviar ${toSend.toLocaleString('es-CO')} avisos`}</button>}
        </div>
      </div>
    </Modal>
  );
}
