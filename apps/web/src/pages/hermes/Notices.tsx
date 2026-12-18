// Hermes · avisos desde el Excel de LogiGho: oficina, novedad y reparto para pedidos que no están en Hermes.
import { useState } from 'react';
import { api } from '../../lib/api';
import { sheetFileText } from '../../lib/xlsx';
import { ErrorNote, Modal } from '../../components/ui';
import { splitRecords } from './sheet';

interface NoticeRow { phone: string; name: string; city: string; guide: string; state: string; carrier: string; total: string }
interface Summary {
  rows: number; finished: number; noPhone: number; alreadyMessaged: number; channel: boolean;
  groups: { group: 'oficina' | 'novedad' | 'reparto'; found: number; toSend: number; template: boolean }[];
}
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
  const [rows, setRows] = useState<NoticeRow[]>([]);
  const [file, setFile] = useState('');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [done, setDone] = useState<{ queued: number; noTemplate: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toSend = (summary?.groups ?? []).filter((g) => g.template).reduce((n, g) => n + g.toSend, 0);

  async function load(f?: File) {
    if (!f) return;
    setError(null); setSummary(null); setDone(null); setBusy(true);
    try {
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
        </p>
        <div className="actions">
          <label className="btn" style={{ cursor: busy ? 'default' : 'pointer' }}>
            {busy && !summary ? 'Leyendo…' : file ? 'Subir otro Excel' : 'Subir Excel'}
            <input type="file" accept=".xlsx,.xlsm,.csv,.txt,.tsv" className="sr-only" disabled={busy} onChange={(e) => void load(e.target.files?.[0])} />
          </label>
          {file && <span className="muted">{file} · {rows.length.toLocaleString('es-CO')} filas</span>}
        </div>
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
        <button className="btn" disabled={busy} onClick={onClose}>{done ? 'Cerrar' : 'Cancelar'}</button>
        {!done && <button className="btn primary" disabled={busy || !summary?.channel || !toSend} onClick={() => void send()}>{busy && summary ? 'Enviando…' : `Enviar ${toSend.toLocaleString('es-CO')} avisos`}</button>}
        </div>
      </div>
    </Modal>
  );
}
