// Hermes · importación de pedidos en lote: pegar desde Excel o subir un CSV, revisar y crear.
import { sheetFileText } from '../../lib/xlsx';
import { useState } from 'react';
import { api } from '../../lib/api';
import { Badge, ErrorNote, Modal } from '../../components/ui';
import { parseSheet, type Row } from './sheet';
export { parseColumns, parseSheet } from './sheet';

interface PreviewRow { index: number; ok: boolean; errors: string[]; warnings: string[]; customerName: string; phone: string; city: string; address: string; operatorName?: string; storeName?: string; carrierName?: string; guide?: boolean; retryCode?: string; free?: boolean }
interface ImportResult { created: { index: number; code: string; id?: string; guide?: boolean; guideNote?: string; retried?: boolean }[]; skipped: { index: number; customerName: string; errors: string[] }[] }

// El servidor recibe hasta 300 filas por llamada; los archivos grandes se mandan por partes.
const MAX_ROWS = 1000;
const PREVIEW_PART = 150;
// Al crear, cada pedido le escribe al cliente: partes pequeñas para que ninguna llamada se quede esperando mucho.
const IMPORT_PART = 40;
const parts = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

export function ImportModal({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [preview, setPreview] = useState<{ total: number; valid: number; rows: PreviewRow[] } | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  // Guías de LogiGho que se piden apenas se crean los pedidos: cada una es un envío real, así que se puede apagar.
  const [withGuides, setWithGuides] = useState(true);
  const [guides, setGuides] = useState<Record<string, { ok: boolean; text: string }>>({});
  // Transportadora para las filas que no traen la suya. Vacío = la de siempre del operador.
  const [carrier, setCarrier] = useState<'' | 'INTERRAPIDISIMO' | 'ENVIA'>('');
  // Resumen de cómo van a salir las filas listas: por operador, transportadora y línea.
  const ready = (preview?.rows ?? []).filter((r) => r.ok);
  const showRoute = ready.some((r) => r.storeName || r.carrierName);
  const guideCount = ready.filter((r) => r.guide).length;
  const noCarrier = ready.filter((r) => r.guide && !r.carrierName).length;
  // Filas del Excel de guías que fallaron: corrigen un pedido que ya existe en vez de crear otro.
  const retryCount = ready.filter((r) => r.retryCode).length;
  // Ventas en $0: el cliente ya pagó o es un cambio; salen sin cobro al entregar.
  const freeCount = ready.filter((r) => r.free).length;
  const newCount = ready.length - retryCount;
  const failedCodes = Object.entries(guides).filter(([, g]) => !g.ok).map(([code]) => code);
  const tally = (pick: (r: PreviewRow) => string, empty: string): [string, number][] => {
    const m = new Map<string, number>();
    for (const r of ready) { const k = pick(r) || empty; m.set(k, (m.get(k) ?? 0) + 1); }
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  const groups: [string, [string, number][]][] = showRoute
    ? [['Operador', tally((r) => r.operatorName ?? '', 'Sin operador')], ['Transportadora', tally((r) => r.carrierName ?? '', 'La del operador')], ['Línea', tally((r) => r.storeName ?? '', 'Sin línea')]]
    : [];
  const [error, setError] = useState<string | null>(null);

  async function review(source = text) {
    setError(null);
    const parsed = parseSheet(source);
    if (!parsed.rows.length) return setError('No hay filas para revisar. Pega las filas desde Excel o elige un archivo.');
    if (parsed.rows.length > MAX_ROWS) return setError(`Son ${parsed.rows.length.toLocaleString('es-CO')} filas; el máximo es ${MAX_ROWS.toLocaleString('es-CO')} por vez. Divide el archivo.`);
    setBusy(true);
    try {
      setRows(parsed.rows);
      const merged: { total: number; valid: number; rows: PreviewRow[] } = { total: 0, valid: 0, rows: [] };
      for (const [n, part] of parts(parsed.rows, PREVIEW_PART).entries()) {
        setProgress(`Revisando ${Math.min((n + 1) * PREVIEW_PART, parsed.rows.length).toLocaleString('es-CO')} de ${parsed.rows.length.toLocaleString('es-CO')}…`);
        const res = await api<{ total: number; valid: number; rows: PreviewRow[] }>('POST', '/api/hermes/import/preview', { rows: part });
        merged.total += res.total;
        merged.valid += res.valid;
        merged.rows.push(...res.rows.map((r) => ({ ...r, index: r.index + n * PREVIEW_PART })));
      }
      // El servidor solo ve los repetidos dentro de cada parte: se revisan también entre partes.
      const seen = new Map<string, number>();
      for (const r of merged.rows) {
        if (r.phone.length < 10) continue;
        const first = seen.get(r.phone);
        if (first === undefined) seen.set(r.phone, r.index);
        else if (!r.warnings.some((w) => w.includes('se repite'))) r.warnings.push(`El teléfono se repite en la fila ${first + 1} de este archivo.`);
      }
      setPreview(merged);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      setProgress('');
    }
  }
  async function loadFile(file: File | undefined) {
    if (!file) return;
    try {
      const content = await sheetFileText(file);
      setText(content);
      await review(content);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  /** Pide a LogiGho la guía de cada pedido recién creado que ya está listo para salir. Una por una: si una falla, las demás siguen. */
  async function requestGuides(created: ImportResult['created']) {
    const list = created.filter((c) => c.guide && c.id);
    for (const [n, c] of list.entries()) {
      setProgress(`Generando guías: ${n + 1} de ${list.length}…`);
      try {
        const res = await api<{ state: string; guide: string; message: string }>('POST', `/api/hermes/orders/${c.id}/guide`, carrier && !preview?.rows.find((r) => r.index === c.index)?.carrierName ? { carrier } : {});
        setGuides((g) => ({ ...g, [c.code]: { ok: true, text: res.guide ? `Guía ${res.guide}` : res.message } }));
      } catch (err) {
        setGuides((g) => ({ ...g, [c.code]: { ok: false, text: (err as Error).message } }));
      }
    }
  }
  async function run() {
    setBusy(true);
    setError(null);
    const done: ImportResult = { created: [], skipped: [] };
    let from = 0;
    try {
      for (const [n, part] of parts(rows, IMPORT_PART).entries()) {
        from = n * IMPORT_PART;
        setProgress(`Creando pedidos: ${from.toLocaleString('es-CO')} de ${rows.length.toLocaleString('es-CO')} filas…`);
        const res = await api<ImportResult>('POST', '/api/hermes/import', { rows: part });
        done.created.push(...res.created.map((c) => ({ ...c, index: c.index + from })));
        done.skipped.push(...res.skipped.map((c) => ({ ...c, index: c.index + from })));
      }
      setResult(done);
      if (withGuides) await requestGuides(done.created);
    } catch (err) {
      // Lo que ya se creó queda creado: se muestra, y se dice desde qué fila falta.
      setResult(done);
      setError(`${(err as Error).message} Se detuvo en la fila ${from + 1}: desde ahí no se importó nada. Vuelve a importar esas filas.`);
    } finally {
      onImported();
      setBusy(false);
      setProgress('');
    }
  }
  return (
    <Modal title="Importar pedidos en lote" onClose={busy ? () => {} : onClose} wide>
      <div className="modal-body">
        <ErrorNote error={error} />

        {result ? (
          <>
            <div className={`alert ${result.created.length ? 'ok' : 'warn'}`} role="status">
              {result.created.some((c) => !c.retried) && <><strong>{result.created.filter((c) => !c.retried).length.toLocaleString('es-CO')} pedido(s) creados.</strong> Hermes ya le pidió la confirmación a cada cliente. </>}
              {result.created.some((c) => c.retried) && <strong>{result.created.filter((c) => c.retried).length.toLocaleString('es-CO')} pedido(s) corregidos para reintentar su guía. </strong>}
              {!result.created.length && <strong>No se creó ni se corrigió ningún pedido.</strong>}
              {result.skipped.length > 0 && ` ${result.skipped.length} fila(s) se omitieron.`}
            </div>
            {result.skipped.length > 0 && (
              <table>
                <thead><tr><th>Fila</th><th>Cliente</th><th>Por qué no se creó</th></tr></thead>
                <tbody>{result.skipped.map((s) => <tr key={s.index}><td>{s.index + 1}</td><td>{s.customerName || '—'}</td><td>{s.errors.join(' ')}</td></tr>)}</tbody>
              </table>
            )}
            {(busy || Object.keys(guides).length > 0 || result.created.some((c) => c.guideNote)) && (
              <>
                <div className="small" role="status">
                  <strong>Guías de LogiGho:</strong> {busy ? progress || 'Generando…' : `${Object.values(guides).filter((g) => g.ok).length} pedida(s)${Object.values(guides).some((g) => !g.ok) ? `, ${Object.values(guides).filter((g) => !g.ok).length} sin crear` : ''}.`}
                  {!busy && failedCodes.length > 0 && <> Las que no se crearon: <a href={`/api/hermes/guides/failed?codes=${encodeURIComponent(failedCodes.join(','))}`} download><strong>descárgalas en Excel ({failedCodes.length.toLocaleString('es-CO')})</strong></a>, corrige lo que dice la columna «Error de la guía» y vuelve a importar ese mismo archivo para reintentarlas.</>}
                  {!busy && (() => {
                    // De a 300 por hoja: un lote grande trae varios enlaces, uno por cada tanda.
                    const ready = result.created.filter((c) => c.id && guides[c.code]?.ok);
                    const sheets = Array.from({ length: Math.ceil(ready.length / 300) }, (_, n) => ready.slice(n * 300, n * 300 + 300));
                    return sheets.map((sheet, n) => (
                      <span key={n}> <a href={`/api/hermes/labels?ids=${sheet.map((c) => c.id).join(',')}`} target="_blank" rel="noopener noreferrer"><strong>{sheets.length === 1 ? 'Imprimir las etiquetas de este lote' : `Imprimir etiquetas ${n * 300 + 1} a ${n * 300 + sheet.length}`}</strong></a>{n < sheets.length - 1 && ' ·'}</span>
                    ));
                  })()}
                </div>
                <div className="table-wrap" style={{ maxHeight: '40vh', overflowY: 'auto' }}>
                  <table>
                    <thead><tr><th>Pedido</th><th>Guía</th></tr></thead>
                    <tbody>
                      {result.created.filter((c) => guides[c.code] || c.guideNote || (busy && c.guide)).map((c) => {
                        const g = guides[c.code];
                        return (
                          <tr key={c.code}>
                            <td className="nowrap"><strong>{c.code}</strong><span className="sub">fila {c.index + 1}</span></td>
                            <td>{g ? (g.ok ? <Badge tone="ok">{g.text}</Badge> : <><Badge tone="danger">No se creó</Badge><div className="small muted">{g.text}</div></>) : c.guideNote ? <><Badge tone="warn">No se pidió</Badge><div className="small muted">{c.guideNote}</div></> : <span className="muted">En espera…</span>}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            <div className="actions"><button className="btn primary" disabled={busy} onClick={onClose}>{busy ? 'Generando guías…' : 'Listo'}</button></div>
          </>
        ) : !preview ? (
          <>
            <p className="small muted">
              Copia las filas en Excel o Google Sheets y pégalas aquí, o sube el libro de Excel (.xlsx) tal cual; también sirve un CSV. Columnas: <strong>Nombre, Teléfono, Dirección, Barrio, Ciudad, Productos, Valor</strong>,
              y opcionales Pago, Indicaciones, Vendedora, Referencia, Cédula y Operador (por cuál sale: el nombre que le pusiste, por ejemplo Hoko o LogiGho). Si incluyes la fila de títulos, el orden no importa.
            </p>
            <textarea aria-label="Filas a importar" value={text} onChange={(e) => setText(e.target.value)} placeholder={'Nombre\tTeléfono\tDirección\tBarrio\tCiudad\tProductos\tValor\nLaura Gómez\t3001234567\tCalle 10 # 5-20\tCentro\tCali\t2 fajas talla M\t120000'} className="mono" style={{ minHeight: 190 }} />
            <div className="actions">
              <button className="btn primary" disabled={busy || !text.trim()} onClick={() => void review()}>{busy ? progress || 'Revisando…' : 'Revisar antes de importar'}</button>
              <label className="btn" style={{ cursor: 'pointer' }}>
                Subir Excel
                <input type="file" accept=".xlsx,.xlsm,.xls,.csv,.txt,.tsv,text/csv,text/plain" className="sr-only" onChange={(e) => void loadFile(e.target.files?.[0])} />
              </label>
              <a className="btn ghost" href="/api/hermes/import/template" download>Descargar plantilla (Excel)</a>
              <a className="btn ghost" href="/api/hermes/guides/failed" download>Guías con error (Excel)</a>
            </div>
            <p className="xs muted">¿Guías que no se crearon? Descarga «Guías con error», corrige en Excel lo que dice la última columna y súbelo aquí sin quitar la columna «Código Hermes»: Hermes corrige esos mismos pedidos y reintenta la guía, sin crear pedidos repetidos.</p>
            <p className="xs muted">Nada se crea todavía: primero verás qué filas están listas y cuáles tienen problemas. Hasta 1.000 filas por vez.</p>
          </>
        ) : (
          <>
            <div className="row">
              <div className="grow">
                <strong style={{ fontSize: 'var(--text-lg)' }}>{preview.valid} de {preview.total} filas listas{retryCount ? '' : ' para crear'}</strong>
                {retryCount > 0 && <div className="small"><strong>{retryCount.toLocaleString('es-CO')} corrigen pedidos que ya existen</strong> (traen su código Hermes) y se les reintenta la guía{newCount ? `; ${newCount.toLocaleString('es-CO')} son pedidos nuevos` : ''}.</div>}
                {freeCount > 0 && <div className="small" style={{ color: 'var(--warn, #b7791f)' }}><strong>{freeCount.toLocaleString('es-CO')} pedido(s) en $0 salen como pagados, sin cobro al cliente.</strong> Revisa que de verdad estén pagados o sean cambios antes de crearlos.</div>}
                <div className="small muted">Las que tienen problemas no se crearán; puedes corregirlas en tu hoja y volver a importarlas.</div>
              </div>
              <div className="actions">
                <button className="btn" disabled={busy} onClick={() => setPreview(null)}>Volver a editar</button>
                <button className="btn primary" disabled={busy || preview.valid === 0} onClick={() => void run()}>{busy ? progress || 'Creando…' : `${[newCount ? `Crear ${newCount.toLocaleString('es-CO')} pedido(s)` : '', retryCount ? `${newCount ? 'corregir' : 'Corregir'} ${retryCount.toLocaleString('es-CO')}` : ''].filter(Boolean).join(' y ')}${withGuides && guideCount ? ` y generar ${guideCount.toLocaleString('es-CO')} guía(s)` : ''}`}</button>
              </div>
            </div>
            {groups.length > 0 && (
              <div className="stack" style={{ gap: 6 }} aria-label="Cómo van a salir los pedidos">
                {groups.map(([label, counts]) => (
                  <div key={label} className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="small muted" style={{ minWidth: 104 }}>{label}</span>
                    {counts.map(([name, n]) => <Badge key={name} tone={name.startsWith('Sin ') ? 'warn' : undefined}>{name}: {n.toLocaleString('es-CO')}</Badge>)}
                  </div>
                ))}
              </div>
            )}
            {guideCount > 0 ? (
              <div className={`alert ${withGuides ? 'warn' : ''}`} role="note" style={{ margin: 0 }}>
                <label className="row" style={{ gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
                  <input type="checkbox" checked={withGuides} disabled={busy} onChange={(e) => setWithGuides(e.target.checked)} style={{ marginTop: 3 }} />
                  <span>
                    <strong>Generar de una vez las {guideCount.toLocaleString('es-CO')} guía(s) de LogiGho.</strong> Cada guía es un envío real y cuesta: revisa direcciones y valores antes de crear.
                    {' '}No subas esta misma hoja en LogiGho, porque saldrían guías repetidas.{guideCount < ready.length ? ` Las otras ${(ready.length - guideCount).toLocaleString('es-CO')} fila(s) se crean sin guía.` : ''}
                  </span>
                </label>
                {withGuides && noCarrier > 0 && (
                  <label className="row small" style={{ gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
                    <span>{noCarrier === guideCount ? 'Transportadora de estas guías' : `Transportadora de las ${noCarrier.toLocaleString('es-CO')} fila(s) que no traen la suya`}</span>
                    <select aria-label="Transportadora de las guías" value={carrier} disabled={busy} onChange={(e) => setCarrier(e.target.value as typeof carrier)} style={{ width: 'auto' }}>
                      <option value="">La de siempre del operador</option>
                      <option value="INTERRAPIDISIMO">Interrapidísimo</option>
                      <option value="ENVIA">Envía</option>
                    </select>
                  </label>
                )}
              </div>
            ) : (
              <div className="alert" role="note" style={{ margin: 0 }}>
              <strong>Crear los pedidos no genera guías.</strong> Solo le pide la confirmación a cada cliente. Las guías se generan después en Pedidos,
              {showRoute ? ' y cada una sale por la tienda y la transportadora de su fila.' : ' cuando eliges el operador.'}
              </div>
            )}
            <div className="table-wrap" style={{ maxHeight: '50vh', overflowY: 'auto' }}>
              <table>
                <thead><tr><th>Fila</th><th>Cliente</th><th>Dirección</th>{showRoute && <th>Sale por</th>}<th>Resultado</th><th>Detalle</th></tr></thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={r.index}>
                      <td>{r.index + 1}</td>
                      <td>{r.customerName || '—'}<span className="sub">{r.phone}</span></td>
                      <td style={{ maxWidth: 260 }}>{r.address || '—'}<span className="sub">{r.city}{!showRoute && r.operatorName ? ` · sale por ${r.operatorName}` : ''}</span></td>
                      {showRoute && <td style={{ maxWidth: 200 }}>{r.carrierName ? <strong>{r.carrierName}</strong> : <span className="muted">La del operador</span>}<span className="sub">{[r.storeName, r.operatorName].filter(Boolean).join(' · ') || 'Sin operador'}</span></td>}
                      <td>{r.ok ? (r.warnings.length ? <Badge tone="warn">Lista, con avisos</Badge> : <Badge tone="ok">Lista</Badge>) : <Badge tone="danger">No se puede crear</Badge>}{r.retryCode && <span className="sub">Corrige {r.retryCode}</span>}{r.ok && r.free && <span className="sub"><Badge tone="warn">$0 · sin cobro</Badge></span>}</td>
                      <td style={{ maxWidth: 380 }}>
                        {r.errors.map((e, i) => <div key={`e${i}`} style={{ color: 'var(--color-danger)' }}>{e}</div>)}
                        {r.warnings.map((w, i) => <div key={`w${i}`} className="muted">{w}</div>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
