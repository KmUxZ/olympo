import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../auth';
import { api, useApi } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { Badge, Empty, ErrorNote, Field, FormModal, Freshness, Loading, PageHero } from '../../components/ui';
import { itemsLabel, money, OrderDetailModal, ORDER_STATUS, ValidationBox } from './shared';
import type { Validation } from './shared';
import { ImportModal } from './Import';
import { NoticesModal } from './Notices';
import { carrierLabel } from './sheet';
import { MyOrders } from './MyOrders';

/** Un día en formato AAAA-MM-DD, contado hacia atrás desde hoy (hora del navegador). */
const dayAgo = (n: number) => { const d = new Date(Date.now() - n * 86400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
import { GuidesModal, LogighoGuidesModal } from './Operators';
import type { OperatorList } from './Operators';

interface Order { id: string; code: string; customerName: string; phone: string; city: string; items: { name: string; qty: number; free?: boolean }[]; total: number; payment: string; status: string; attention: boolean; attentionReason: string; addressCheck: { level: string } | null; customerRisk: string; sellerName: string | null; carrier: string; trackingNumber: string; operatorId: string | null; operatorName: string | null; createdAt: string; address: string; customerDocument?: string; guideState?: string; storeName?: string; wantedCarrier?: string }

const TABS: [string, string][] = [['', 'Todos'], ['atencion', 'Por atender'], ['por_confirmar', 'Por confirmar'], ['confirmado', 'Por despachar'], ['despachado', 'Despachados'], ['en_reparto', 'En reparto'], ['novedad', 'Con novedad'], ['entregado', 'Entregados'], ['devuelto', 'Devueltos'], ['cancelado', 'Cancelados']];
/** Los estados en el orden en que avanza un pedido, por grupos, con el color que los distingue. */
const TAB_GROUPS: { title: string; tabs: [string, string, string][] }[] = [
  { title: 'Antes de salir', tabs: [['atencion', 'Por atender', 'danger'], ['por_confirmar', 'Por confirmar', 'info'], ['confirmado', 'Por despachar', 'accent']] },
  { title: 'En camino', tabs: [['despachado', 'Despachados', 'accent'], ['en_reparto', 'En reparto', 'accent'], ['novedad', 'Con novedad', 'warn']] },
  { title: 'Cerrados', tabs: [['entregado', 'Entregados', 'ok'], ['devuelto', 'Devueltos', 'muted'], ['cancelado', 'Cancelados', 'muted']] },
];

/** La vendedora tiene su propia pantalla: solo lo que subió y lo que debe corregir. */
export function HermesOrders() {
  const { me } = useAuth();
  return me!.user.role === 'seller' ? <MyOrders /> : <ManageOrders />;
}

function ManageOrders() {
  const { me } = useAuth();
  const [tab, setTab] = useState('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [noticing, setNoticing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [operator, setOperator] = useState('');
  const [line, setLine] = useState('');
  const [carrier, setCarrier] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [datePreset, setDatePreset] = useState('');
  const guidesMenu = useRef<HTMLDetailsElement>(null);
  function pickDate(v: string) {
    setDatePreset(v);
    setChosen([]);
    const range: Record<string, [number, number]> = { hoy: [0, 0], ayer: [1, 1], '7': [6, 0], '30': [29, 0] };
    if (v === '') { setFrom(''); setTo(''); }
    else if (range[v]) { setFrom(dayAgo(range[v][0])); setTo(dayAgo(range[v][1])); }
  }
  const [chosen, setChosen] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const missingPhoto = useApi<{ orders: number }>('/api/hermes/guides/missing-photo', 120_000);
  const [resending, setResending] = useState(false);
  async function resendPhotos() {
    const n = missingPhoto.data?.orders ?? 0;
    if (!n || !confirm(`¿Mandarle la foto de la guía a ${n.toLocaleString('es-CO')} cliente(s) que no la recibieron? Cada uno recibe un WhatsApp (plantilla).`)) return;
    setResending(true);
    try {
      const r = await api('POST', '/api/hermes/guides/resend-photo');
      setNotice(`Foto de la guía en cola para ${r.queued.toLocaleString('es-CO')} cliente(s)${r.skipped ? `; ${r.skipped} no se pudieron (sin plantilla o sin foto de la guía)` : ''}.`);
      await missingPhoto.reload();
    } catch (e) { setNotice((e as Error).message); } finally { setResending(false); }
  }
  const [error, setError] = useState<string | null>(null);
  const ops = useApi<OperatorList>('/api/hermes/operators');
  const operators = ops.data?.operators ?? [];
  const path = useMemo(() => {
    const q = new URLSearchParams();
    if (tab === 'atencion') q.set('attention', '1');
    else if (tab) q.set('status', tab);
    if (search.trim()) q.set('q', search.trim());
    if (operator) q.set('operator', operator);
    if (line) q.set('store', line);
    if (carrier) q.set('carrier', carrier);
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    return `/api/hermes/orders?${q}`;
  }, [tab, search, operator, line, carrier, from, to]);
  const list = useApi<{ orders: Order[]; counts: { status: string; n: number; attention: number }[]; filters?: { stores: string[]; carriers: { value: string; label: string }[] } }>(path, 15_000);
  // Opciones de los botones: las que hay en pedidos sin despachar, y la elegida aunque ya no quede ninguno.
  const carrierOptions = [...(list.data?.filters?.carriers ?? [])];
  if (carrier && !carrierOptions.some((c) => c.value === carrier)) carrierOptions.push({ value: carrier, label: carrierLabel(carrier) });
  const lineOptions = [...(list.data?.filters?.stores ?? [])];
  const filtersOn = Boolean(search.trim() || from || to || carrier || line || operator);
  function clearFilters() { setSearch(''); pickDate(''); setCarrier(''); setLine(''); setOperator(''); }
  if (line && !lineOptions.includes(line)) lineOptions.push(line);
  const count = (...statuses: string[]) => (list.data?.counts ?? []).filter((c) => statuses.includes(c.status)).reduce((n, c) => n + c.n, 0);
  const attention = (list.data?.counts ?? []).reduce((n, c) => n + c.attention, 0);
  // El operador solo se puede cambiar mientras el pedido no ha salido.
  const assignable = (list.data?.orders ?? []).filter((o) => o.status === 'por_confirmar' || o.status === 'confirmado');
  // Pedidos de la lista que ya tienen guía hecha por un operador: de esos hay etiqueta para imprimir.
  const withLabel = (list.data?.orders ?? []).filter((o) => o.trackingNumber && o.operatorName && !['cancelado', 'devuelto', 'entregado'].includes(o.status));
  const picked = chosen.filter((id) => assignable.some((o) => o.id === id));
  const allPicked = assignable.length > 0 && picked.length === assignable.length;
  // LogiGho crea la guía desde aquí: pedidos confirmados, sin guía en curso, sin operador o con uno de LogiGho.
  const logighoOps = operators.filter((op) => op.driver === 'logigho' && op.hasAccount && op.active);
  const canGuide = (o: Order) => logighoOps.length > 0 && o.status === 'confirmado' && !o.trackingNumber && o.guideState !== 'creando' && o.guideState !== 'incierta' && (!o.operatorId || logighoOps.some((op) => op.id === o.operatorId));
  const guidable = (list.data?.orders ?? []).filter((o) => picked.includes(o.id) && canGuide(o));
  const [guiding, setGuiding] = useState<Order[] | null>(null);
  // Subir guías hechas por fuera: el PDF de etiquetas de Interrapidísimo o el Excel de un operador.
  const [uploading, setUploading] = useState(false);
  const toggle = (id: string) => setChosen(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);

  async function assign() {
    setError(null);
    try {
      const res = await api<{ assigned: number }>('POST', '/api/hermes/orders/assign-operator', { orderIds: picked, operatorId: target === 'ninguno' ? null : target });
      const name = operators.find((op) => op.id === target)?.name;
      setNotice(name ? `${res.assigned} pedido(s) saldrán por ${name}.` : `${res.assigned} pedido(s) quedaron sin operador.`);
      setChosen([]);
      setTarget('');
      await Promise.all([list.reload(), ops.reload()]);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <PageHero
        tone="hermes"
        title="Pedidos"
        subtitle="Hermes confirma cada pedido con el cliente, envía la guía y acompaña la entrega."
        kpis={[
          { label: 'Por confirmar', value: count('por_confirmar') },
          { label: 'Por atender', value: attention },
          { label: 'En camino', value: count('despachado', 'en_reparto', 'novedad') },
          { label: 'Entregados', value: count('entregado') },
        ]}
      >
        <button className="btn primary" onClick={() => setCreating(true)}>Nuevo pedido</button>
        {me!.user.role !== 'seller' && <button className="btn" onClick={() => setImporting(true)}>Importar en lote</button>}
        {me!.user.role !== 'seller' && <button className="btn" onClick={() => setNoticing(true)}>Avisos desde Excel</button>}
        <Freshness updatedAt={list.updatedAt} error={list.error} />
      </PageHero>
      {notice && <div className="alert ok" role="status">{notice}</div>}
      <ErrorNote error={error} />

      <div className="row" style={{ flexWrap: 'wrap' }}>
        <div className="status-tabs" role="tablist" aria-label="Estado del pedido">
          <button role="tab" className="status-tab all" aria-selected={tab === ''} onClick={() => setTab('')}>
            <span className="status-label">Todos</span>
            <span className="status-n">{TABS.slice(2).reduce((n, [v]) => n + count(v), 0).toLocaleString('es-CO')}</span>
          </button>
          {TAB_GROUPS.map((g) => (
            <div key={g.title} className="status-group" role="presentation">
              <span className="status-group-title">{g.title}</span>
              <div className="status-group-tabs">
                {g.tabs.map(([v, label, tone]) => {
                  const n = v === 'atencion' ? attention : count(v);
                  return (
                    <button key={v} role="tab" className={`status-tab tone-${tone} ${n === 0 ? 'empty' : ''} ${v === 'atencion' && n > 0 ? 'alert' : ''}`} aria-selected={tab === v} onClick={() => setTab(v)}>
                      <span className="status-dot" aria-hidden="true" />
                      <span className="status-label">{label}</span>
                      <span className="status-n">{n.toLocaleString('es-CO')}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="orders-toolbar" role="group" aria-label="Buscar y filtrar pedidos">
        <input type="search" aria-label="Buscar pedido" placeholder="Buscar por nombre, teléfono, pedido o guía" value={search} onChange={(e) => setSearch(e.target.value)} className="orders-search" />
        <select aria-label="Fecha" value={datePreset} onChange={(e) => pickDate(e.target.value)}>
          <option value="">Todas las fechas</option>
          <option value="hoy">Hoy</option>
          <option value="ayer">Ayer</option>
          <option value="7">Últimos 7 días</option>
          <option value="30">Últimos 30 días</option>
          <option value="rango">Escoger días…</option>
        </select>
        {datePreset === 'rango' && (
          <span className="row" style={{ gap: 6 }}>
            <input type="date" aria-label="Desde el día" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setChosen([]); }} style={{ width: 'auto' }} />
            <span className="small muted">al</span>
            <input type="date" aria-label="Hasta el día" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setChosen([]); }} style={{ width: 'auto' }} />
          </span>
        )}
        {carrierOptions.length > 0 && (
          <select aria-label="Transportadora" value={carrier} onChange={(e) => { setCarrier(e.target.value); setChosen([]); }}>
            <option value="">Todas las transportadoras</option>
            {carrierOptions.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        )}
        {lineOptions.length > 0 && (
          <select aria-label="Línea" value={line} onChange={(e) => { setLine(e.target.value); setChosen([]); }}>
            <option value="">Todas las líneas</option>
            {lineOptions.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        )}
        {operators.length > 0 && (
          <select aria-label="Operador logístico" value={operator} onChange={(e) => setOperator(e.target.value)}>
            <option value="">Todos los operadores</option>
            {operators.map((op) => <option key={op.id} value={op.id}>{op.name}</option>)}
            <option value="ninguno">Sin operador</option>
          </select>
        )}
        {filtersOn && <button type="button" className="btn sm ghost" onClick={clearFilters}>Limpiar filtros</button>}
        <span className="spacer" />
        <details className="menu" ref={guidesMenu}>
          <summary className="btn">Guías{(missingPhoto.data?.orders ?? 0) > 0 ? ` · ${missingPhoto.data!.orders.toLocaleString('es-CO')} sin foto` : ''} ▾</summary>
          <div className="menu-panel" role="menu" onClick={() => guidesMenu.current?.removeAttribute('open')}>
            {withLabel.length > 0
              ? <a role="menuitem" href={path.replace('/api/hermes/orders?', '/api/hermes/labels?')} target="_blank" rel="noopener noreferrer"><b>Imprimir etiquetas</b><span>Las de esta lista, de a 300 por hoja</span></a>
              : <span className="menu-off"><b>Imprimir etiquetas</b><span>Ningún pedido de esta lista tiene guía</span></span>}
            {operators.some((op) => op.active) && <button type="button" role="menuitem" onClick={() => setUploading(true)}><b>Subir guías</b><span>PDF de Interrapidísimo o Excel de un operador</span></button>}
            <a role="menuitem" href="/api/hermes/guides/failed" download><b>Guías con error</b><span>Excel para corregir y volver a importar</span></a>
            {(missingPhoto.data?.orders ?? 0) > 0 && <button type="button" role="menuitem" disabled={resending} onClick={() => void resendPhotos()}><b>Reenviar foto de la guía ({missingPhoto.data!.orders.toLocaleString('es-CO')})</b><span>A los despachados que no la recibieron</span></button>}
          </div>
        </details>
      </div>
      {(from || to) && <p className="small muted" style={{ margin: 0 }}>Las pestañas y la lista muestran solo los pedidos creados esos días.</p>}

      {operators.length > 0 && picked.length > 0 && (
        <div className="card card-pad row" role="group" aria-label="Asignar operador">
          <strong>{picked.length} pedido(s) elegidos</strong>
          <select aria-label="Operador para los pedidos elegidos" value={target} onChange={(e) => setTarget(e.target.value)} style={{ width: 220 }}>
            <option value="">Sale por…</option>
            {operators.filter((op) => op.active).map((op) => <option key={op.id} value={op.id}>{op.name}</option>)}
            <option value="ninguno">Quitar operador</option>
          </select>
          <button className="btn primary sm" disabled={!target} onClick={() => void assign()}>Asignar</button>
          {logighoOps.length > 0 && <button className="btn primary sm" disabled={!guidable.length} title={guidable.length ? undefined : 'Elige pedidos confirmados que salgan por LogiGho o sin operador'} onClick={() => setGuiding(guidable)}>Generar {guidable.length || ''} guía(s) en LogiGho</button>}
          <button className="btn sm" onClick={() => setChosen([])}>Quitar selección</button>
        </div>
      )}

      <div className="card">
        {!list.data ? (list.error ? <ErrorNote error={list.error} /> : <Loading />) : list.data.orders.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr>{operators.length > 0 && <th><input type="checkbox" aria-label="Elegir todos los pedidos sin despachar" disabled={!assignable.length} checked={allPicked} onChange={() => setChosen(allPicked ? [] : assignable.map((o) => o.id))} /></th>}<th>Pedido</th><th>Cliente</th><th>Productos</th><th className="num">Valor</th><th>Estado</th><th>Guía y operador</th><th>Venta de</th><th></th></tr></thead>
              <tbody>
                {list.data.orders.map((o) => (
                  <tr key={o.id}>
                    {operators.length > 0 && <td>{assignable.some((a) => a.id === o.id) && <input type="checkbox" aria-label={`Elegir el pedido ${o.code}`} checked={chosen.includes(o.id)} onChange={() => toggle(o.id)} />}</td>}
                    <td className="nowrap"><strong>{o.code}</strong><span className="sub">{fmtDateTime(o.createdAt)}</span></td>
                    <td>
                      {o.customerName}<span className="sub">{o.phone} · {o.city}</span>
                      {o.addressCheck && o.addressCheck.level !== 'completa' && <span className="sub" style={{ color: 'var(--color-warn)' }}>Dirección {o.addressCheck.level === 'incompleta' ? 'incompleta' : 'por revisar'}</span>}
                      {o.customerRisk === 'alto' && <span className="sub" style={{ color: 'var(--color-danger)' }}>Riesgo alto de devolución</span>}
                    </td>
                    <td style={{ maxWidth: 240 }}>{itemsLabel(o.items)}</td>
                    <td className="nowrap num">{money(o.total)}{o.payment === 'pagado' && <span className="sub">Ya pagado</span>}</td>
                    <td>
                      <Badge tone={ORDER_STATUS[o.status]?.tone}>{ORDER_STATUS[o.status]?.label ?? o.status}</Badge>
                      {o.attention && <span className="sub" style={{ color: 'var(--color-danger)' }}>Necesita atención: {o.attentionReason}</span>}
                    </td>
                    <td>{o.trackingNumber ? <><span className="mono">{o.trackingNumber}</span><span className="sub">{[o.carrier, o.operatorName, o.storeName].filter(Boolean).join(' · ')}</span></> : o.operatorName || o.storeName || o.wantedCarrier ? <span className="sub">{[o.operatorName && `Sale por ${o.operatorName}`, carrierLabel(o.wantedCarrier), o.storeName].filter(Boolean).join(' · ')}</span> : '—'}</td>
                    <td>{o.sellerName ?? <span className="muted">—</span>}</td>
                    <td className="nowrap">{canGuide(o) && <><button className="btn primary sm" onClick={() => setGuiding([o])}>Guía LogiGho</button>{' '}</>}<button className="btn sm" onClick={() => setOpen(o.id)}>Abrir</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{tab || search ? 'No hay pedidos con ese filtro.' : 'Aún no hay pedidos. Crea el primero con «Nuevo pedido» y Hermes le pedirá la confirmación al cliente.'}</Empty>
        )}
      </div>

      {creating && (
        <CreateOrderModal
          canAssign={me!.user.role !== 'seller'}
          onClose={() => setCreating(false)}
          onSaved={async (res) => {
            setCreating(false);
            setNotice(res.possibleDuplicateOf ? `Pedido ${res.code} creado. Ojo: ese teléfono ya tenía abierto el pedido ${res.possibleDuplicateOf}.` : `Pedido ${res.code} creado. Hermes ya le pidió la confirmación al cliente.`);
            await list.reload();
            setOpen(res.id);
          }}
        />
      )}
      {uploading && <GuidesModal operators={operators} onClose={() => setUploading(false)} onDone={() => { void list.reload(); void ops.reload(); }} />}
      {noticing && <NoticesModal onClose={() => setNoticing(false)} />}
      {importing && <ImportModal onClose={() => setImporting(false)} onImported={() => void list.reload()} />}
      {guiding && <LogighoGuidesModal orders={guiding} operators={guiding.length === 1 && guiding[0].operatorId ? logighoOps.filter((op) => op.id === guiding[0].operatorId) : logighoOps} onClose={() => setGuiding(null)} onDone={() => { setChosen([]); void Promise.all([list.reload(), ops.reload()]); }} />}
      {open && <OrderDetailModal orderId={open} onClose={() => setOpen(null)} onChanged={() => void list.reload()} />}
    </>
  );
}

export function CreateOrderModal({ canAssign, onClose, onSaved }: { canAssign: boolean; onClose: () => void; onSaved: (r: { id: string; code: string; possibleDuplicateOf?: string | null }) => Promise<void> }) {
  const users = useApi<{ users: { id: string; name: string; role: string; status: string }[] }>(canAssign ? '/api/users' : null);
  const [f, setF] = useState({ customerName: '', phone: '', address: '', neighborhood: '', city: '', notes: '', payment: 'contraentrega', sellerUserId: '', externalRef: '' });
  const [items, setItems] = useState([{ name: '', qty: '1', price: '' }]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const setItem = (i: number, k: 'name' | 'qty' | 'price', v: string) => setItems(items.map((it, n) => (n === i ? { ...it, [k]: v } : it)));
  const valid = items.filter((i) => i.name.trim());
  const total = valid.reduce((n, i) => n + (Number(i.qty) || 0) * (Number(i.price) || 0), 0);

  // Validación en vivo de los datos de entrega, un momento después de dejar de escribir.
  const [validation, setValidation] = useState<Validation | null>(null);
  useEffect(() => {
    if (!f.address.trim() && !f.phone.trim()) return setValidation(null);
    const id = setTimeout(() => {
      api('POST', '/api/hermes/validate', { address: f.address, neighborhood: f.neighborhood, city: f.city, phone: f.phone, customerName: f.customerName }).then(setValidation).catch(() => {});
    }, 450);
    return () => clearTimeout(id);
  }, [f.address, f.neighborhood, f.city, f.phone, f.customerName]);
  const blocked = Boolean(validation?.address?.issues.some((i) => i.severity === 'error'));
  const customerBlocked = Boolean(validation?.blocked);

  async function save() {
    if (!valid.length) throw new Error('Añade al menos un producto.');
    const res = await api('POST', '/api/hermes/orders', {
      ...f,
      sellerUserId: f.sellerUserId || null,
      items: valid.map((i) => ({ name: i.name.trim(), qty: Math.max(1, Math.round(Number(i.qty) || 1)), price: Math.max(0, Math.round(Number(i.price) || 0)) })),
    });
    await onSaved(res);
  }

  return (
    <FormModal title="Nuevo pedido" submitLabel="Crear y pedir confirmación" onClose={onClose} onSubmit={save} wide>
      <div className="row">
        <div className="grow"><Field label="Nombre del cliente"><input required minLength={2} value={f.customerName} onChange={set('customerName')} /></Field></div>
        <div className="grow"><Field label="WhatsApp del cliente" hint="Celular de 10 dígitos o con indicativo."><input required inputMode="tel" value={f.phone} onChange={set('phone')} placeholder="300 123 4567" /></Field></div>
      </div>
      <div className="row">
        <div className="grow" style={{ flex: 2 }}><Field label="Dirección" hint="Calle o carrera, número y, si aplica, torre y apartamento. Ej.: Calle 10 # 5-20 apto 201"><input required minLength={5} value={f.address} onChange={set('address')} /></Field></div>
        <div className="grow"><Field label="Barrio"><input required minLength={2} maxLength={80} value={f.neighborhood} onChange={set('neighborhood')} /></Field></div>
        <div className="grow"><Field label="Ciudad"><input required minLength={2} value={f.city} onChange={set('city')} /></Field></div>
      </div>
      <ValidationBox value={validation} />
      {customerBlocked && <div className="alert danger" role="alert">Este cliente está en la lista de bloqueados: no se le puede crear el pedido. Un supervisor puede desbloquearlo en «Clientes bloqueados».</div>}
      {blocked && <div className="alert danger" role="alert">Completa la dirección para poder crear el pedido. Una dirección incompleta es la causa más frecuente de devolución.</div>}
      <Field label="Indicaciones para la entrega (opcional)"><input maxLength={300} value={f.notes} onChange={set('notes')} placeholder="Ej.: portería, dejar con el vecino, llamar antes" /></Field>

      <fieldset className="stack" style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: 'var(--space-3)' }}>
        <legend className="small muted">Productos</legend>
        {items.map((it, i) => (
          <div className="row" key={i}>
            <div className="grow" style={{ flex: 3 }}><input aria-label={`Producto ${i + 1}`} placeholder="Producto" value={it.name} onChange={(e) => setItem(i, 'name', e.target.value)} /></div>
            <input aria-label={`Cantidad del producto ${i + 1}`} type="number" min={1} value={it.qty} onChange={(e) => setItem(i, 'qty', e.target.value)} style={{ width: 80 }} />
            <input aria-label={`Precio unitario del producto ${i + 1}`} type="number" min={0} placeholder="Precio unitario" value={it.price} onChange={(e) => setItem(i, 'price', e.target.value)} style={{ width: 150 }} />
          </div>
        ))}
        <div className="row">
          <button type="button" className="btn sm" onClick={() => setItems([...items, { name: '', qty: '1', price: '' }])}>Añadir producto</button>
          <strong className="grow" style={{ textAlign: 'right' }}>Total: {money(total)}</strong>
        </div>
      </fieldset>

      <div className="row">
        <div className="grow">
          <Field label="Pago">
            <select value={f.payment} onChange={set('payment')}><option value="contraentrega">Contraentrega</option><option value="pagado">Ya pagado</option></select>
          </Field>
        </div>
        {canAssign && (
          <div className="grow">
            <Field label="Venta de (opcional)">
              <select value={f.sellerUserId} onChange={set('sellerUserId')}>
                <option value="">Sin atribuir</option>
                {(users.data?.users ?? []).filter((u) => u.status === 'active' && u.role === 'seller').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </Field>
          </div>
        )}
        <div className="grow"><Field label="Referencia externa (opcional)" hint="Número en tu otro sistema."><input maxLength={120} value={f.externalRef} onChange={set('externalRef')} /></Field></div>
      </div>
    </FormModal>
  );
}
