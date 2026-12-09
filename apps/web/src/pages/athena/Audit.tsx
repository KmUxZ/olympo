// Athena · auditoría de ventas: las ventas que Athena registró, con las señales de las que hay que revisar.
// Rojo = casi seguro repetida; amarillo = rara. Quien revisa deja dicho si está bien o es repetida; las repetidas dejan de contar como venta.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useApi } from '../../lib/api';
import { Badge, Empty, ErrorNote, Loading, PageHero } from '../../components/ui';

type Level = 'rojo' | 'amarillo' | 'ok';
type Verdict = '' | 'ok' | 'repetida';
type SheetState = 'ok' | 'sin_conectar' | 'no_legible';
interface Flag { code: string; level: 'rojo' | 'amarillo'; text: string }
interface Sale { id: string; customerName: string; phone: string; lineName: string | null; soldAt: string; total: number; products: string; city: string; level: Level; flags: Flag[]; inSheet: boolean | null; verdict: Verdict; reviewedBy: string }
interface Audit {
  days: number; sheets: { home: SheetState; office: SheetState };
  summary: { total: number; rojo: number; amarillo: number; ok: number; pending: number; notInSheet: number; repeated: number };
  byDay: { day: string; total: number; rojo: number; amarillo: number; value: number }[];
  sales: Sale[];
}
interface FormSale { at: string; sheet: string; seller: string; athena: boolean; name: string; phone: string; phone2: string; value: number; page: string; city: string; order: string }
interface Search { sheets: { home: SheetState; office: SheetState }; sales: FormSale[]; more: boolean }
type Tab = 'revisar' | 'rojo' | 'amarillo' | 'ok' | 'revisadas';
const RANGES = [{ days: 1, label: 'Últimas 24 horas' }, { days: 2, label: 'Últimos 2 días' }, { days: 7, label: 'Últimos 7 días' }, { days: 14, label: 'Últimos 14 días' }];
const money = (n: number) => `$${Math.round(n).toLocaleString('es-CO')}`;
const when = (iso: string) => new Date(iso).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const dayLabel = (day: string) => new Date(`${day}T12:00:00-05:00`).toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short' });
const SHEET_NOTE: Record<SheetState, string> = { ok: '', sin_conectar: 'no está conectada', no_legible: 'no se pudo leer' };

export function AthenaAudit() {
  const [days, setDays] = useState(2);
  const data = useApi<Audit>(`/api/athena/audit?days=${days}`);
  const [tab, setTab] = useState<Tab>('revisar');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [term, setTerm] = useState('');
  const [found, setFound] = useState<Search | null>(null);
  const [searching, setSearching] = useState(false);
  const a = data.data;
  const sales = a?.sales ?? [];
  const groups: Record<Tab, Sale[]> = {
    revisar: sales.filter((s) => s.level !== 'ok' && !s.verdict),
    // Las repetidas ya no cuentan como venta: solo se ven en «Revisadas».
    rojo: sales.filter((s) => s.level === 'rojo' && s.verdict !== 'repetida'),
    amarillo: sales.filter((s) => s.level === 'amarillo' && s.verdict !== 'repetida'),
    ok: sales.filter((s) => s.level === 'ok' && s.verdict !== 'repetida'),
    revisadas: sales.filter((s) => s.verdict),
  };
  const TABS: { key: Tab; label: string; empty: string }[] = [
    { key: 'revisar', label: 'Por revisar', empty: 'No hay ventas por revisar en este rango.' },
    { key: 'rojo', label: 'Rojas', empty: 'Ninguna venta con señal roja.' },
    { key: 'amarillo', label: 'Amarillas', empty: 'Ninguna venta con señal amarilla.' },
    { key: 'ok', label: 'Sin señales', empty: 'Ninguna venta sin señales.' },
    { key: 'revisadas', label: 'Revisadas', empty: 'Todavía no has revisado ninguna.' },
  ];
  const shown = groups[tab];
  const sheetProblems = a ? ([['País y Bogotá', a.sheets.home], ['oficina', a.sheets.office]] as const).filter(([, s]) => s !== 'ok') : [];

  /** Busca al cliente en las dos hojas del formulario: con números por celular, con letras por nombre. */
  async function search(e: React.FormEvent) {
    e.preventDefault();
    const q = term.trim();
    if (q.length < 3) return;
    setSearching(true);
    setError(null);
    try {
      setFound(await api<Search>('GET', `/api/athena/audit/search?q=${encodeURIComponent(q)}`));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSearching(false);
    }
  }

  async function decide(s: Sale, verdict: Verdict) {
    setBusy(s.id);
    setError(null);
    try {
      await api('PUT', `/api/athena/audit/${s.id}`, { verdict });
      await data.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <>
      <PageHero
        tone="athena"
        title="Auditoría de ventas"
        subtitle="Revisa las ventas que registró Athena y señala las que parecen repetidas o raras. Rojo: un vendedor ya la había cerrado o subido. Amarillo: conviene abrir el chat. Las que marques como repetidas dejan de contar como venta de Athena."
        kpis={[{ label: 'Ventas de Athena', value: a?.summary.total ?? '—' }, { label: 'Rojas', value: a?.summary.rojo ?? '—' }, { label: 'Amarillas', value: a?.summary.amarillo ?? '—' }, { label: 'Por revisar', value: a?.summary.pending ?? '—' }, { label: 'Repetidas (no cuentan)', value: a?.summary.repeated ?? '—' }]}
      />
      <ErrorNote error={error ?? data.error} />
      {sheetProblems.length > 0 && (
        <div className="alert warn" role="status">
          {sheetProblems.map(([name, s]) => `La hoja de ${name} ${SHEET_NOTE[s]}`).join('. ')}. Sin las hojas, el auditor no puede ver si un vendedor ya subió el mismo pedido. <Link to="/athena/ajustes">Revisar en Ajustes de Athena</Link>
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <h3>Por día</h3>
          <select aria-label="Rango de fechas" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {RANGES.map((r) => <option key={r.days} value={r.days}>{r.label}</option>)}
          </select>
        </div>
        {!a ? <Loading /> : a.byDay.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Día</th><th>Ventas de Athena</th><th>Rojas</th><th>Amarillas</th><th>Valor registrado</th></tr></thead>
              <tbody>
                {a.byDay.map((d) => (
                  <tr key={d.day}>
                    <td><strong>{dayLabel(d.day)}</strong></td>
                    <td>{d.total}</td>
                    <td>{d.rojo ? <Badge tone="danger">{d.rojo}</Badge> : '0'}</td>
                    <td>{d.amarillo ? <Badge tone="warn">{d.amarillo}</Badge> : '0'}</td>
                    <td>{money(d.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Athena no registró ventas en este rango.</Empty>}
        {a && a.summary.notInSheet > 0 && <p className="small muted" style={{ marginTop: 'var(--space-2)' }}>{a.summary.notInSheet} de estas ventas ya no tienen su fila en las hojas (alguien la borró).</p>}
      </div>

      <div className="card">
        <div className="card-head"><h3>Buscar en las ventas del formulario</h3></div>
        <p className="small muted" style={{ marginTop: 0 }}>Busca un cliente en las dos hojas (País y Bogotá y oficina), con las ventas de Athena y de los vendedores de los últimos 30 días. Escribe el celular o el nombre.</p>
        <form className="row" style={{ gap: 8, flexWrap: 'wrap' }} onSubmit={search}>
          <input aria-label="Celular o nombre del cliente" placeholder="Celular o nombre del cliente" value={term} onChange={(e) => setTerm(e.target.value)} style={{ flex: '1 1 260px', minWidth: 0 }} />
          <button className="btn" type="submit" disabled={searching || term.trim().length < 3}>{searching ? 'Buscando…' : 'Buscar'}</button>
          {found && <button className="btn" type="button" onClick={() => { setFound(null); setTerm(''); }}>Limpiar</button>}
        </form>
        {found && (
          <>
            {([['País y Bogotá', found.sheets.home], ['oficina', found.sheets.office]] as const).filter(([, st]) => st !== 'ok').map(([name, st]) => <p key={name} className="small" style={{ color: 'var(--color-warn)' }}>La hoja de {name} {SHEET_NOTE[st]}: ahí no se buscó.</p>)}
            {found.sales.length ? (
              <div className="table-wrap" style={{ marginTop: 'var(--space-2)' }}>
                <table>
                  <thead><tr><th>Fecha</th><th>Lo subió</th><th>Hoja</th><th>Cliente</th><th>Celular</th><th>Valor</th><th>Pedido</th><th></th></tr></thead>
                  <tbody>
                    {found.sales.map((f, i) => (
                      <tr key={`${f.at}-${i}`}>
                        <td className="nowrap">{when(f.at)}</td>
                        <td>{f.athena ? <Badge tone="plain">Athena</Badge> : f.seller || '—'}</td>
                        <td>{f.sheet}</td>
                        <td>{f.name || '—'}{f.city && <span className="sub">{f.city}</span>}</td>
                        <td className="nowrap">{f.phone}{f.phone2 && <span className="sub">{f.phone2}</span>}</td>
                        <td className="nowrap">{f.value ? money(f.value) : '—'}</td>
                        <td style={{ maxWidth: 320 }}>{f.order || '—'}{f.page && <span className="sub">{f.page}</span>}</td>
                        <td className="nowrap">{f.athena && f.phone && <Link className="btn sm" to={`/athena/conversaciones?q=${encodeURIComponent(f.phone)}`}>Ver el chat</Link>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty>No hay ventas de ese cliente en las hojas en los últimos 30 días.</Empty>}
            {found.sales.length > 1 && <p className="small muted">{found.sales.length} pedidos{found.more ? ' (se muestran los 100 más recientes)' : ''}. Si son del mismo cliente y de fechas cercanas, revisa si es un repetido.</p>}
          </>
        )}
      </div>

      <div className="card">
        <div className="card-head"><h3>Ventas</h3></div>
        <div className="tabs" role="tablist">
          {TABS.map((t) => <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}>{t.label} ({groups[t.key].length})</button>)}
        </div>
        {!a ? <Loading /> : shown.length ? (
          <div className="stack" style={{ padding: 'var(--space-3) 0' }}>
            {shown.slice(0, 200).map((s) => (
              <article key={s.id} style={{ border: '1px solid var(--color-border)', borderRadius: 10, padding: 'var(--space-3)' }}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-3)' }}>
                  <div className="grow">
                    <p style={{ margin: 0, fontWeight: 600 }}>{s.customerName || 'Sin nombre'} · {s.phone}</p>
                    <p className="small muted" style={{ margin: '2px 0 0' }}>{when(s.soldAt)}{s.total ? ` · ${money(s.total)}` : ''}{s.products ? ` · ${s.products}` : ''}{s.city ? ` · ${s.city}` : ''}</p>
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {s.lineName && <Badge tone="plain">{s.lineName}</Badge>}
                    {s.level === 'rojo' && <Badge tone="danger">Roja</Badge>}
                    {s.level === 'amarillo' && <Badge tone="warn">Amarilla</Badge>}
                    {s.level === 'ok' && <Badge tone="ok">Sin señales</Badge>}
                    {s.inSheet === false && <Badge tone="plain">Ya no está en la hoja</Badge>}
                    {s.verdict === 'ok' && <Badge tone="ok">Revisada: está bien</Badge>}
                    {s.verdict === 'repetida' && <Badge tone="danger">Revisada: repetida</Badge>}
                  </div>
                </div>
                {s.flags.length > 0 && (
                  <ul style={{ margin: 'var(--space-2) 0 0', paddingLeft: 18 }}>
                    {s.flags.map((f) => <li key={f.code} className="small" style={{ color: f.level === 'rojo' ? 'var(--color-danger)' : 'var(--color-warn)' }}>{f.text}</li>)}
                  </ul>
                )}
                <div className="row" style={{ gap: 8, marginTop: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
                  <Link className="btn sm" to={`/athena/conversaciones?q=${encodeURIComponent(s.phone)}`}>Ver el chat</Link>
                  {s.verdict ? (
                    <>
                      <span className="small muted">{s.reviewedBy ? `La revisó ${s.reviewedBy}` : 'Revisada'}</span>
                      <button className="btn sm" disabled={busy !== ''} onClick={() => decide(s, '')}>Quitar revisión</button>
                    </>
                  ) : (
                    <>
                      <button className="btn sm" disabled={busy !== ''} onClick={() => decide(s, 'ok')}>{busy === s.id ? 'Guardando…' : 'Está bien'}</button>
                      <button className="btn sm danger" disabled={busy !== ''} onClick={() => decide(s, 'repetida')}>Es repetida</button>
                    </>
                  )}
                </div>
              </article>
            ))}
            {shown.length > 200 && <p className="small muted">Se muestran las 200 más recientes de {shown.length}.</p>}
          </div>
        ) : <Empty>{TABS.find((t) => t.key === tab)?.empty}</Empty>}
      </div>
    </>
  );
}
