// Hermes · devoluciones: se pistolea cada paquete que vuelve y queda en una sola lista, sea de LogiGho o de Hoko.
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, useApi } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { Badge, Empty, ErrorNote, Freshness, Loading, PageHero } from '../../components/ui';
import { itemsLabel, money, OrderDetailModal } from './shared';

type View = 'pendientes' | 'llegaron' | 'sin_pedido';
interface Row {
  id: string; code: string; customerName: string; phone: string; city: string; carrier: string; trackingNumber: string; returnGuide: string; platform: 'logigho' | 'hoko' | 'otra'; operatorName: string | null;
  items: { name: string; qty: number }[]; total: number; returnedAt: string | null; receivedAt: string | null; receivedBy: string;
}
interface Data { counts: Record<View, number>; orders: Row[]; unknown: { id: string; code: string; scannedAt: string; scannedBy: string }[]; limit: number }
interface Scan { key: number; code: string; result: 'ok' | 'ya' | 'no_encontrada' | 'error'; order?: { id: string; code: string; customerName: string; trackingNumber: string; isReturn: boolean } }

const PLATFORM = { logigho: 'LogiGho', hoko: 'Hoko', otra: 'Otra' };
const VIEWS: [View, string][] = [['pendientes', 'Faltan por llegar'], ['llegaron', 'Ya llegaron'], ['sin_pedido', 'Sin pedido']];

export function HermesReturns() {
  const [view, setView] = useState<View>('pendientes');
  const [platform, setPlatform] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [scans, setScans] = useState<Scan[]>([]);
  const [waiting, setWaiting] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => { const t = setTimeout(() => setTerm(search.trim()), 300); return () => clearTimeout(t); }, [search]);

  const qs = new URLSearchParams({ view });
  if (platform && view !== 'sin_pedido') qs.set('platform', platform);
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  if (term) qs.set('q', term);
  const list = useApi<Data>(`/api/hermes/returns?${qs}`, 30_000);
  const reload = useRef(list.reload);
  reload.current = list.reload;
  const data = list.data;

  // La pistola no espera: cada lectura entra en fila y el campo queda libre para el siguiente paquete.
  function scan(e: FormEvent) {
    e.preventDefault();
    const code = text.trim();
    if (!code) return;
    setText('');
    setWaiting((n) => n + 1);
    queue.current = queue.current.then(async () => {
      const show = (found: Omit<Scan, 'key'>[]) => setScans((prev) => [...found.map((s) => ({ ...s, key: ++seq.current })).reverse(), ...prev].slice(0, 10));
      try {
        show((await api<{ results: Omit<Scan, 'key'>[] }>('POST', '/api/hermes/returns/scan', { code })).results);
        void reload.current();
      } catch (err) {
        show([{ code: `${code}: no se guardó. ${(err as Error).message}`, result: 'error' }]);
      } finally {
        setWaiting((n) => n - 1);
      }
    });
  }
  async function undo(id: string) {
    try {
      await api('POST', `/api/hermes/returns/${id}/undo`, {});
      setScans((prev) => prev.filter((s) => s.order?.id !== id));
    } catch (err) {
      setScans((prev) => [{ key: ++seq.current, code: (err as Error).message, result: 'error' as const }, ...prev]);
    }
    await reload.current();
    input.current?.focus();
  }
  async function removeUnknown(id: string) {
    await api('POST', `/api/hermes/returns/unknown/${id}/remove`, {}).catch(() => undefined);
    await reload.current();
  }

  const shown = view === 'sin_pedido' ? data?.unknown.length ?? 0 : data?.orders.length ?? 0;
  return (
    <>
      <PageHero
        tone="hermes"
        title="Devoluciones"
        subtitle="Los paquetes que vuelven por LogiGho y por Hoko, en una sola lista. Pistolea cada uno al llegar."
        kpis={VIEWS.map(([v, label]) => ({ label, value: data ? data.counts[v].toLocaleString('es-CO') : '—' }))}
      >
        <Freshness updatedAt={list.updatedAt} error={list.error} />
      </PageHero>

      <form className="card card-pad" onSubmit={scan} style={{ display: 'grid', gap: 'var(--space-2)' }}>
        <label htmlFor="return-scan"><strong>Escanear paquete</strong></label>
        <input ref={input} id="return-scan" autoFocus autoComplete="off" placeholder="Pistolea la guía, o escríbela y dale Enter" value={text} onChange={(e) => setText(e.target.value)} style={{ fontSize: 'var(--text-lg)' }} />
        {waiting > 0 && <span className="xs muted">Guardando {waiting}…</span>}
        {scans.length > 0 && (
          <ul className="scan-log" aria-live="polite" style={{ fontSize: 'var(--text-sm)' }}>
            {scans.map((s) => (
              <li key={s.key} className={s.result === 'error' ? 'no_encontrada' : s.result}>
                {s.result === 'ok' ? <>✓ <strong>{s.code}</strong> · {s.order?.code} {s.order?.customerName}{s.order && !s.order.isReturn ? ' · la transportadora aún no la reporta como devolución' : ''} <button type="button" className="link" onClick={() => void undo(s.order!.id)}>Deshacer</button></>
                  : s.result === 'ya' ? <>• <strong>{s.code}</strong> ya se había escaneado ({s.order?.code} {s.order?.customerName})</>
                  : s.result === 'error' ? <>✕ {s.code}</>
                  : <>✕ <strong>{s.code}</strong> no es de ningún pedido de Hermes. Mira en «Sin pedido».</>}
              </li>
            ))}
          </ul>
        )}
      </form>

      <div className="tabs" role="tablist" style={{ flexWrap: 'wrap' }}>
        {VIEWS.map(([v, label]) => (
          <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}>
            {label}{data && data.counts[v] > 0 && <> <Badge tone={v === 'sin_pedido' ? 'warn' : 'plain'}>{data.counts[v].toLocaleString('es-CO')}</Badge></>}
          </button>
        ))}
      </div>

      <div className="card">
        <div className="actions" style={{ flexWrap: 'wrap', padding: 'var(--space-3)' }}>
          <input type="search" aria-label="Buscar devolución" placeholder="Buscar cliente, celular, pedido o guía" value={search} onChange={(e) => setSearch(e.target.value)} style={{ flex: '1 1 220px', width: 'auto' }} />
          {view !== 'sin_pedido' && (
            <select aria-label="Plataforma" value={platform} onChange={(e) => setPlatform(e.target.value)} style={{ width: 'auto' }}>
              <option value="">Todas las plataformas</option>
              {Object.entries(PLATFORM).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          )}
          <label className="xs">Desde <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} style={{ width: 'auto' }} /></label>
          <label className="xs">Hasta <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} style={{ width: 'auto' }} /></label>
          <a className="btn" download href={`/api/hermes/returns?${qs}&format=xlsx`}>Descargar Excel</a>
        </div>
        {!data ? (list.error ? <ErrorNote error={list.error} /> : <Loading />) : !shown ? (
          <Empty>{term || from || to || platform ? 'Nada con esos filtros.' : view === 'pendientes' ? 'No hay devoluciones por llegar.' : view === 'llegaron' ? 'Todavía no se ha escaneado ningún paquete.' : 'Todo lo escaneado tiene su pedido.'}</Empty>
        ) : view === 'sin_pedido' ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Código escaneado</th><th>Cuándo</th><th>Quién</th><th></th></tr></thead>
              <tbody>
                {data.unknown.map((u) => (
                  <tr key={u.id}>
                    <td className="mono">{u.code}</td><td className="nowrap">{fmtDateTime(u.scannedAt)}</td><td>{u.scannedBy}</td>
                    <td><button className="btn sm" onClick={() => void removeUnknown(u.id)}>Quitar</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Plataforma</th><th>Guía</th><th>Cliente</th><th>Producto</th><th>{view === 'llegaron' ? 'Escaneada' : 'En devolución desde'}</th><th></th></tr></thead>
              <tbody>
                {data.orders.map((r) => (
                  <tr key={r.id}>
                    <td><Badge tone={r.platform === 'logigho' ? 'info' : 'plain'}>{PLATFORM[r.platform]}</Badge><span className="sub">{r.carrier}</span></td>
                    <td><span className="mono">{r.trackingNumber || '—'}</span>{r.returnGuide && r.returnGuide !== r.trackingNumber && <span className="sub">Regreso: <span className="mono">{r.returnGuide}</span></span>}</td>
                    <td><strong>{r.customerName}</strong><span className="sub">{r.code} · {r.city}</span></td>
                    <td style={{ maxWidth: 260 }}>{itemsLabel(r.items)}<span className="sub">{money(r.total)}</span></td>
                    <td className="nowrap">{view === 'llegaron' ? <>{r.receivedAt ? fmtDateTime(r.receivedAt) : '—'}<span className="sub">{r.receivedBy}</span></> : r.returnedAt ? fmtDateTime(r.returnedAt) : '—'}</td>
                    <td className="nowrap">
                      <button className="btn sm" onClick={() => setOpen(r.id)}>Abrir</button>{' '}
                      {view === 'llegaron' && <button className="btn sm" onClick={() => void undo(r.id)}>Deshacer</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && shown >= data.limit && <p className="xs muted" style={{ padding: '0 var(--space-3)' }}>Se muestran las {data.limit} más recientes. Usa los filtros para ver otras, o descarga el Excel, que las trae todas.</p>}
      </div>
      {open && <OrderDetailModal orderId={open} onClose={() => setOpen(null)} onChanged={() => void list.reload()} />}
    </>
  );
}
