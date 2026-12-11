// Hermes · operadores logísticos: las plataformas por las que salen los pedidos (cada una genera sus guías)
// y la subida de guías en lote desde el archivo que entrega el operador.
import { useState } from 'react';
import { useAuth } from '../../auth';
import { api, useApi } from '../../lib/api';
import { ago, downloadCsv, fmtDateTime } from '../../lib/format';
import { sheetFileText } from '../../lib/xlsx';
import { Badge, Empty, ErrorNote, Field, FormModal, Loading, Modal } from '../../components/ui';
import { CARRIER_LABEL as CARRIER_NAME, carrierLabel, parseColumns, storeForLine } from './sheet';

export interface Operator { logigho?: LogighoConfig | null; accountStore?: string | null; accountError?: string | null; accountErrorAt?: string | null; id: string; name: string; carrier: string; driver: string; active: boolean; toDispatch: number; onTheWay: number; webhookUrl: string | null; lastEventAt: string | null; unmatched: number; hasAccount: boolean; accountEmail: string }
interface OperatorEvent { id: string; at: string; externalRef: string; guideNumber: string; stateName: string; phone: string; result: string; code: string | null }
export interface OperatorList { operators: Operator[]; unassignedToDispatch: number }

/** Tarjeta del panel: qué operadores hay y cuántos pedidos tiene cada uno. Solo el administrador los edita. */
export function OperatorsCard() {
  const { me } = useAuth();
  const isAdmin = me?.user.role === 'admin';
  const list = useApi<OperatorList>('/api/hermes/operators');
  const [editing, setEditing] = useState<Operator | 'nuevo' | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const rows = list.data?.operators ?? [];
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Operadores logísticos</h2>
          <span className="xs muted">Las plataformas por las que despachas. La persona encargada elige el operador de cada pedido en «Pedidos».</span>
        </div>
        {isAdmin && <button className="btn sm" onClick={() => setEditing('nuevo')}>Añadir operador</button>}
      </div>
      <ErrorNote error={list.error} />
      {!list.data ? <Loading /> : rows.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Operador</th><th>Transportadora</th><th>Guías</th><th>Por despachar</th><th>En camino</th><th></th></tr></thead>
            <tbody>
              {rows.map((op) => (
                <tr key={op.id}>
                  <td><strong>{op.name}</strong>{!op.active && <> <Badge tone="plain">Desactivado</Badge></>}</td>
                  <td>{op.carrier || '—'}</td>
                  <td className="small">
                    {op.driver === 'logigho' ? <><Badge tone="ok">Se crean aquí</Badge><span className="sub">LogiGho{op.logigho?.storeName ? ` · ${op.logigho.storeName}` : ''}</span></> : op.driver === 'hoko' ? <><Badge tone="ok">Automáticas</Badge><span className="sub">{op.lastEventAt ? `Último aviso ${ago(op.lastEventAt)}` : 'Aún no llega ningún aviso'}{op.unmatched > 0 ? ` · ${op.unmatched} sin pedido` : ''}</span></> : 'Por archivo o a mano'}
                  </td>
                  <td>{op.toDispatch}</td>
                  <td>{op.onTheWay}</td>
                  <td className="nowrap"><button className="btn sm" onClick={() => setConnecting(op.id)}>{op.driver === 'logigho' ? (isAdmin ? 'LogiGho' : 'Avisos') : op.driver === 'hoko' ? 'Avisos' : isAdmin ? 'Conectar' : 'Avisos'}</button>{isAdmin && <>{' '}<button className="btn sm" onClick={() => setEditing(op)}>Editar</button></>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>{isAdmin ? 'Aún no hay operadores. Añade las plataformas por las que despachas para saber por cuál sale cada pedido.' : 'Aún no hay operadores. El administrador los añade aquí.'}</Empty>}
      {list.data && list.data.unassignedToDispatch > 0 && rows.length > 0 && (
        <p className="card-pad small muted" style={{ margin: 0 }}>{list.data.unassignedToDispatch} pedido(s) por despachar todavía sin operador.</p>
      )}
      {connecting && rows.find((op) => op.id === connecting) && <ConnectModal operator={rows.find((op) => op.id === connecting)!} isAdmin={isAdmin} onClose={() => setConnecting(null)} onChanged={() => list.reload()} />}
      {editing && <OperatorModal operator={editing === 'nuevo' ? null : editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await list.reload(); }} />}
    </div>
  );
}

function OperatorModal({ operator, onClose, onSaved }: { operator: Operator | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(operator?.name ?? '');
  const [carrier, setCarrier] = useState(operator?.carrier ?? '');
  const [active, setActive] = useState(operator?.active ?? true);
  async function save() {
    await api(operator ? 'PATCH' : 'POST', operator ? `/api/hermes/operators/${operator.id}` : '/api/hermes/operators', { name: name.trim(), carrier: carrier.trim(), active });
    await onSaved();
  }
  return (
    <FormModal title={operator ? `Editar ${operator.name}` : 'Añadir operador logístico'} onClose={onClose} onSubmit={save}>
      <Field label="Nombre" hint="Como lo conoce tu equipo. Ej.: el nombre de la plataforma donde generas las guías."><input required minLength={2} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Transportadora (opcional)" hint="Con cuál despacha. Es el nombre que el cliente ve en el aviso de la guía."><input maxLength={60} value={carrier} onChange={(e) => setCarrier(e.target.value)} placeholder="Ej.: Interrapidísimo" /></Field>
      {operator && <div className="checks"><label><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Activo (se puede elegir en pedidos nuevos)</label></div>}
    </FormModal>
  );
}

/** Conexión automática: el operador avisa cada cambio de guía a una dirección secreta de Hermes. */
function ConnectModal({ operator, isAdmin, onClose, onChanged }: { operator: Operator; isAdmin: boolean; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const on = operator.driver === 'hoko';
  const events = useApi<{ events: OperatorEvent[] }>(on ? `/api/hermes/operators/${operator.id}/events` : null, 20_000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  async function saveAccount() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('PUT', `/api/hermes/operators/${operator.id}/account`, { email: email.trim(), password });
      setPassword('');
      setNotice('Cuenta conectada. Las guías nuevas saldrán con el enlace al PDF.');
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function removeAccount() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('DELETE', `/api/hermes/operators/${operator.id}/account`);
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function set(driver: 'hoko' | 'manual') {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/api/hermes/operators/${operator.id}/connect`, { driver });
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={`${operator.name} · guías automáticas`} onClose={onClose} wide>
      <div className="modal-body">
        <ErrorNote error={error} />
        {!on && operator.driver === 'logigho' ? (
          isAdmin ? <LogighoCard operator={operator} onChanged={onChanged} /> : <p className="small muted">Las guías de este operador se crean desde cada pedido, con LogiGho. Solo el administrador cambia la cuenta.</p>
        ) : !on ? (
          <>
            <p>Si este operador es <strong>Hoko</strong>, Hermes puede recibir solo las guías y los estados: Hoko avisa cada vez que una guía cambia y Hermes despacha el pedido, le envía la guía al cliente y registra reparto, novedades, entregas y devoluciones.</p>
            <p className="small muted">No hace falta guardar aquí tu usuario ni tu contraseña de Hoko. Para los demás operadores, sigue subiendo el archivo de guías en «Pedidos».</p>
            {isAdmin ? <div className="actions"><button className="btn primary" disabled={busy} onClick={() => void set('hoko')}>Activar avisos de Hoko</button></div> : <p className="small muted">Solo el administrador puede activarlo.</p>}
            {isAdmin && <LogighoCard operator={operator} onChanged={onChanged} />}
          </>
        ) : (
          <>
            {isAdmin && operator.webhookUrl && (
              <div className="card card-pad stack">
                <strong>Dirección para registrar en Hoko</strong>
                <div className="row">
                  <input readOnly className="mono grow" aria-label="Dirección de avisos" value={operator.webhookUrl} onFocus={(e) => e.target.select()} />
                  <button className="btn sm" onClick={() => void navigator.clipboard.writeText(operator.webhookUrl!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {})}>{copied ? 'Copiado ✓' : 'Copiar'}</button>
                </div>
                <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
                  <li>En tu panel de Hoko abre la configuración de webhooks de la tienda.</li>
                  <li>Crea uno nuevo, pega esta dirección y elige la acción <strong>«Reporte de actualización de guía»</strong>.</li>
                  <li>Genera una guía de prueba: debe aparecer abajo en menos de un minuto.</li>
                </ol>
                <p className="xs muted" style={{ margin: 0 }}>Esta dirección es secreta: quien la tenga puede enviar estados falsos. No la compartas. Si se filtra, desconecta y vuelve a activar para cambiarla.</p>
                <div className="actions"><button className="btn sm danger" disabled={busy} onClick={() => window.confirm('¿Desconectar los avisos de Hoko? La dirección dejará de funcionar.') && void set('manual')}>Desconectar</button></div>
              </div>
            )}
            {notice && <div className="alert ok" role="status">{notice}</div>}
            {isAdmin && (
              <div className="card card-pad stack">
                <div className="row">
                  <strong className="grow">PDF de la guía en el mensaje</strong>
                  {operator.hasAccount ? (operator.accountError ? <Badge tone="danger">El PDF está fallando</Badge> : <Badge tone="ok">Cuenta conectada</Badge>) : <Badge tone="plain">Sin conectar</Badge>}
                </div>
                {operator.hasAccount && operator.accountError && (
                  <div className="alert danger" role="alert">
                    <strong>El último enlace de guía no abrió.</strong> {operator.accountError}
                    {operator.accountErrorAt && <span className="xs"> · {fmtDateTime(operator.accountErrorAt)}</span>}
                  </div>
                )}
                <p className="small muted" style={{ margin: 0 }}>
                  Para que el mensaje de la guía lleve el enlace a su PDF, Hermes necesita entrar a Hoko con la cuenta de esta tienda y pedirlo. La contraseña se guarda cifrada y no se vuelve a mostrar.
                  También debe estar aprobada la plantilla <span className="mono">hermes_guia_pdf</span>.
                </p>
                {operator.hasAccount ? (
                  <div className="row">
                    <span className="small grow">Conectada como <strong>{operator.accountEmail}</strong>{operator.accountStore ? <> · tienda de Hoko: <strong>{operator.accountStore}</strong></> : null}<br /><span className="xs muted">Hoko solo entrega el PDF de las órdenes creadas por esa tienda.</span></span>
                    <button className="btn sm danger" disabled={busy} onClick={() => window.confirm('¿Quitar la cuenta de Hoko? Los mensajes de guía volverán a salir sin el enlace al PDF.') && void removeAccount()}>Quitar cuenta</button>
                  </div>
                ) : (
                  <form className="stack" onSubmit={(e) => { e.preventDefault(); void saveAccount(); }}>
                    <div className="row">
                      <div className="grow"><Field label="Correo de la cuenta de Hoko"><input type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} /></Field></div>
                      <div className="grow"><Field label="Contraseña de Hoko"><input type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field></div>
                    </div>
                    <div><button className="btn primary sm" disabled={busy || !email.trim() || !password}>{busy ? 'Comprobando…' : 'Conectar cuenta'}</button></div>
                  </form>
                )}
              </div>
            )}
            <h3>Últimos avisos recibidos</h3>
            {!events.data ? (events.error ? <ErrorNote error={events.error} /> : <Loading />) : events.data.events.length ? (
              <div className="table-wrap" style={{ maxHeight: '40vh', overflowY: 'auto' }}>
                <table>
                  <thead><tr><th>Cuándo</th><th>Orden en Hoko</th><th>Guía</th><th>Estado</th><th>Pedido</th><th>Qué hizo Hermes</th></tr></thead>
                  <tbody>
                    {events.data.events.map((e) => (
                      <tr key={e.id}>
                        <td className="nowrap small">{fmtDateTime(e.at)}</td>
                        <td>{e.externalRef || '—'}</td>
                        <td><span className="mono">{e.guideNumber || '—'}</span></td>
                        <td>{e.stateName}</td>
                        <td>{e.code ?? <Badge tone="warn">Sin pedido</Badge>}{!e.code && e.phone && <span className="sub">{e.phone}</span>}</td>
                        <td className="small" style={{ maxWidth: 320 }}>{e.result}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty>Aún no ha llegado ningún aviso. Llegan cuando Hoko crea o actualiza una guía.</Empty>}
          </>
        )}
      </div>
    </Modal>
  );
}

// ───────── LogiGho ─────────
export interface LogighoConfig { storeId: number; storeName: string; stores?: { id: number; name: string }[]; carrier: string; productId: number | null; weight: number; length: number; width: number; height: number; document: string }
const CARRIER_LABEL: Record<string, string> = { INTERRAPIDISIMO: 'Interrapidísimo', ENVIA: 'Envía', TCC: 'TCC', SERVIENTREGA: 'Servientrega' };

/** Cuenta de LogiGho del operador: con ella Hermes crea la guía desde el pedido. */
function LogighoCard({ operator, onChanged }: { operator: Operator; onChanged: () => Promise<unknown> }) {
  const saved = operator.driver === 'logigho' ? operator.logigho ?? null : null;
  const [editing, setEditing] = useState(false);
  const [keys, setKeys] = useState({ clientId: '', clientSecret: '', apiKey: '' });
  const [options, setOptions] = useState<{ carriers: string[]; stores: { id: number; name: string }[] } | null>(null);
  const [cfg, setCfg] = useState({ storeId: String(saved?.storeId ?? ''), carrier: saved?.carrier ?? '', productId: String(saved?.productId ?? ''), weight: String(saved?.weight ?? 1), length: String(saved?.length ?? 10), width: String(saved?.width ?? 10), height: String(saved?.height ?? 10), document: saved?.document ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const hasKeys = Boolean(keys.clientId.trim() && keys.clientSecret.trim() && keys.apiKey.trim());
  const typed = hasKeys ? { clientId: keys.clientId.trim(), clientSecret: keys.clientSecret.trim(), apiKey: keys.apiKey.trim() } : {};

  async function attempt(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const check = () => attempt(async () => {
    const res = await api<{ carriers: string[]; stores: { id: number; name: string }[] }>('POST', `/api/hermes/operators/${operator.id}/logigho/check`, typed);
    setOptions(res);
    setCfg((c) => ({ ...c, carrier: c.carrier && res.carriers.includes(c.carrier) ? c.carrier : res.carriers.includes('INTERRAPIDISIMO') ? 'INTERRAPIDISIMO' : res.carriers[0] ?? '', storeId: c.storeId || (res.stores.length === 1 ? String(res.stores[0].id) : '') }));
  });
  const save = () => attempt(async () => {
    const storeId = Number(cfg.storeId);
    await api('PUT', `/api/hermes/operators/${operator.id}/logigho`, {
      ...typed, storeId, storeName: options?.stores.find((s) => s.id === storeId)?.name ?? (saved?.storeId === storeId ? saved.storeName : ''), stores: options?.stores.length ? options.stores : saved?.stores ?? [], carrier: cfg.carrier,
      productId: cfg.productId.trim() ? Number(cfg.productId) : null, weight: Number(cfg.weight), length: Number(cfg.length), width: Number(cfg.width), height: Number(cfg.height), document: cfg.document.replace(/\D/g, ''),
    });
    setKeys({ clientId: '', clientSecret: '', apiKey: '' });
    setEditing(false);
    setOptions(null);
    setNotice('Cuenta de LogiGho conectada. Ya puedes generar la guía desde cada pedido confirmado.');
    await onChanged();
  });
  const remove = () => attempt(async () => {
    await api('DELETE', `/api/hermes/operators/${operator.id}/logigho`);
    setOptions(null);
    await onChanged();
  });
  const num = (key: 'weight' | 'length' | 'width' | 'height', label: string) => (
    <div className="grow"><Field label={label}><input type="number" required min={key === 'weight' ? 0.1 : 1} step={key === 'weight' ? 0.1 : 1} value={cfg[key]} onChange={(e) => setCfg({ ...cfg, [key]: e.target.value })} /></Field></div>
  );

  return (
    <div className="card card-pad stack">
      <div className="row">
        <strong className="grow">Crear las guías con LogiGho</strong>
        {saved ? <Badge tone="ok">Cuenta conectada</Badge> : <Badge tone="plain">Sin conectar</Badge>}
      </div>
      <ErrorNote error={error} />
      {notice && <div className="alert ok" role="status">{notice}</div>}
      {saved && !editing ? (
        <>
          <p className="small" style={{ margin: 0 }}>
            Tienda <strong>{saved.storeName || `n.º ${saved.storeId}`}</strong> · <strong>{CARRIER_LABEL[saved.carrier] ?? saved.carrier}</strong> · {saved.weight} kg, {saved.length}×{saved.width}×{saved.height} cm
            {(saved.stores?.length ?? 0) > 1 ? <> · al generar cada guía se puede elegir otra de las {saved.stores!.length} tiendas</> : null}{saved.productId ? <> · producto n.º {saved.productId}</> : null} · {saved.document ? 'con documento por defecto' : 'identificación: el celular del cliente'}
          </p>
          <p className="xs muted" style={{ margin: 0 }}>En cada pedido confirmado aparece «Generar guía en LogiGho». LogiGho no avisa reparto ni novedades: Hermes solo trae de allí la entrega y la devolución, unas horas después de que pasan.</p>
          <div className="actions">
            <button className="btn sm" disabled={busy} onClick={() => { setEditing(true); void check(); }}>Cambiar configuración</button>
            <button className="btn sm danger" disabled={busy} onClick={() => window.confirm('¿Quitar la cuenta de LogiGho? Ya no se podrán generar guías desde los pedidos.') && void remove()}>Quitar cuenta</button>
          </div>
        </>
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void (options ? save() : check()); }}>
          {!saved && <p className="small muted" style={{ margin: 0 }}>Si este operador es <strong>LogiGho</strong>, Hermes puede crear la guía desde el pedido. Pega las tres llaves de la aplicación que creaste en su portal: se guardan cifradas y no se vuelven a mostrar.</p>}
          {(!saved || options === null || hasKeys) && !(saved && options) && (
            <>
              <Field label="Identificador de la aplicación (client id)"><input required={!saved} autoComplete="off" value={keys.clientId} onChange={(e) => { setKeys({ ...keys, clientId: e.target.value }); setOptions(null); }} /></Field>
              <div className="row">
                <div className="grow"><Field label="Secreto (client secret)"><input type="password" required={!saved} autoComplete="new-password" value={keys.clientSecret} onChange={(e) => { setKeys({ ...keys, clientSecret: e.target.value }); setOptions(null); }} /></Field></div>
                <div className="grow"><Field label="Llave de la API (api key)"><input type="password" required={!saved} autoComplete="new-password" value={keys.apiKey} onChange={(e) => { setKeys({ ...keys, apiKey: e.target.value }); setOptions(null); }} /></Field></div>
              </div>
            </>
          )}
          {options && (
            <>
              <div className="row">
                <div className="grow">
                  <Field label="Tienda de LogiGho" hint={options.stores.length ? undefined : 'LogiGho no dejó ver la lista: escribe el número de la tienda.'}>
                    {options.stores.length ? (
                      <select required value={cfg.storeId} onChange={(e) => setCfg({ ...cfg, storeId: e.target.value })}>
                        <option value="">Elegir…</option>
                        {options.stores.map((s) => <option key={s.id} value={s.id}>{s.name ? `${s.name} (n.º ${s.id})` : `n.º ${s.id}`}</option>)}
                      </select>
                    ) : <input type="number" required min={1} value={cfg.storeId} onChange={(e) => setCfg({ ...cfg, storeId: e.target.value })} />}
                  </Field>
                </div>
                <div className="grow">
                  <Field label="Transportadora">
                    <select required value={cfg.carrier} onChange={(e) => setCfg({ ...cfg, carrier: e.target.value })}>
                      {options.carriers.map((c) => <option key={c} value={c}>{CARRIER_LABEL[c] ?? c}</option>)}
                    </select>
                  </Field>
                </div>
              </div>
              <div className="row">{num('weight', 'Peso (kg)')}{num('length', 'Largo (cm)')}{num('width', 'Ancho (cm)')}{num('height', 'Alto (cm)')}</div>
              <div className="row">
                <div className="grow"><Field label="Producto de LogiGho (número)" hint="El producto del catálogo con el que sale cada guía. Las tiendas de dropshipping lo exigen."><input type="number" min={1} value={cfg.productId} onChange={(e) => setCfg({ ...cfg, productId: e.target.value })} /></Field></div>
                <div className="grow"><Field label="Documento por defecto (opcional)" hint="Se usa cuando el pedido no trae la cédula del cliente. Vacío: va el celular del cliente como identificación."><input inputMode="numeric" maxLength={15} value={cfg.document} onChange={(e) => setCfg({ ...cfg, document: e.target.value })} /></Field></div>
              </div>
            </>
          )}
          <div className="actions">
            {saved && <button type="button" className="btn sm" disabled={busy} onClick={() => { setEditing(false); setOptions(null); setError(null); }}>Cancelar</button>}
            <button className="btn primary sm" disabled={busy || (!options && !saved && !hasKeys)}>{busy ? 'Comprobando…' : options ? 'Guardar' : 'Comprobar llaves'}</button>
          </div>
        </form>
      )}
    </div>
  );
}

export interface GuideOrder { id: string; code: string; customerName: string; city: string; address: string; total: number; payment: string; customerDocument?: string; storeName?: string; wantedCarrier?: string }
type GuideOutcome = { ok: boolean; text: string };

/** Genera en LogiGho las guías de varios pedidos confirmados, una por una, y muestra cómo quedó cada una. */
export function LogighoGuidesModal({ orders, operators, onClose, onDone }: { orders: GuideOrder[]; operators: Operator[]; onClose: () => void; onDone: () => void }) {
  const [operatorId, setOperatorId] = useState(operators.length === 1 ? operators[0].id : '');
  const operator = operators.find((op) => op.id === operatorId);
  const stores = operator?.logigho?.stores ?? [];
  const fallback = Boolean(operator?.logigho?.document);
  const [storeId, setStoreId] = useState('');
  const [docs, setDocs] = useState<Record<string, string>>(() => Object.fromEntries(orders.map((o) => [o.id, o.customerDocument ?? ''])));
  const [results, setResults] = useState<Record<string, GuideOutcome>>({});
  const [busy, setBusy] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const pending = orders.filter((o) => !results[o.id]?.ok);
  const ready = pending;
  const withLine = orders.some((o) => storeForLine(operator?.logigho, o.storeName));
  const cash = (n: number) => `$${Number(n ?? 0).toLocaleString('es-CO')}`;

  async function run() {
    setBusy(true);
    for (const o of ready) {
      setCurrent(o.id);
      try {
        const res = await api<{ state: string; guide: string; message: string }>('POST', `/api/hermes/orders/${o.id}/guide`, { operatorId, document: docs[o.id]?.trim() || undefined, storeId: storeId && !storeForLine(operator?.logigho, o.storeName) ? Number(storeId) : undefined });
        setResults((r) => ({ ...r, [o.id]: { ok: true, text: res.guide ? `Guía ${res.guide}` : res.message } }));
      } catch (err) {
        setResults((r) => ({ ...r, [o.id]: { ok: false, text: (err as Error).message } }));
      }
    }
    setCurrent(null);
    setBusy(false);
    onDone();
  }
  const done = Object.values(results).filter((r) => r.ok).length;

  return (
    <Modal title="Generar guías en LogiGho" onClose={busy ? () => {} : onClose} wide>
      <div className="modal-body">
        {done > 0 && !busy && <div className="alert ok" role="status"><strong>{done} guía(s) pedidas.</strong> Cada cliente recibe la suya en cuanto queda creada.</div>}
        <div className="row">
          {operators.length > 1 && (
            <div className="grow">
              <Field label="Operador">
                <select value={operatorId} disabled={busy} onChange={(e) => { setOperatorId(e.target.value); setStoreId(''); }}>
                  <option value="">Elegir…</option>
                  {operators.map((op) => <option key={op.id} value={op.id}>{op.name}</option>)}
                </select>
              </Field>
            </div>
          )}
          {stores.length > 1 && (
            <div className="grow">
              <Field label={withLine ? 'Tienda para los pedidos sin línea' : 'Tienda de LogiGho'} hint={withLine ? 'Los pedidos que traen su línea salen por la tienda de esa línea.' : 'Todas las guías de este lote salen por esta tienda.'}>
                <select value={storeId || String(operator!.logigho!.storeId)} disabled={busy} onChange={(e) => setStoreId(e.target.value)}>
                  {stores.map((s) => <option key={s.id} value={s.id}>{s.name || `n.º ${s.id}`}{s.id === operator!.logigho!.storeId ? ' (la de siempre)' : ''}</option>)}
                </select>
              </Field>
            </div>
          )}
        </div>
        <div className="table-wrap" style={{ maxHeight: '50vh', overflowY: 'auto' }}>
          <table>
            <thead><tr><th>Pedido</th><th>Cliente y dirección</th><th>Cobra</th><th>Cédula (opcional)</th><th>Resultado</th></tr></thead>
            <tbody>
              {orders.map((o) => {
                const r = results[o.id];
                return (
                  <tr key={o.id}>
                    <td className="nowrap"><strong>{o.code}</strong>{o.storeName && <span className="sub" style={storeForLine(operator?.logigho, o.storeName) ? undefined : { color: 'var(--color-danger)' }}>{o.storeName}</span>}{o.wantedCarrier && <span className="sub" style={CARRIER_NAME[o.wantedCarrier] ? undefined : { color: 'var(--color-danger)' }}>{carrierLabel(o.wantedCarrier)}</span>}</td>
                    <td style={{ maxWidth: 300 }}>{o.customerName}<span className="sub">{o.address} · {o.city}</span></td>
                    <td className="nowrap">{o.payment === 'pagado' ? 'Ya pagado' : cash(o.total)}</td>
                    <td><input aria-label={`Cédula del pedido ${o.code}`} inputMode="numeric" maxLength={20} style={{ width: 140 }} disabled={busy || r?.ok} value={docs[o.id] ?? ''} placeholder={fallback ? 'La del operador' : 'Su celular'} onChange={(e) => setDocs({ ...docs, [o.id]: e.target.value })} /></td>
                    <td style={{ maxWidth: 320 }}>{current === o.id ? <span className="muted">Creando…</span> : r ? (r.ok ? <Badge tone="ok">{r.text}</Badge> : <><Badge tone="danger">No se creó</Badge><div className="small muted">{r.text}</div></>) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="small muted" style={{ margin: 0 }}>Cada guía es un envío real y cuesta. Revisa direcciones y valores antes de generar. {fallback ? 'Los pedidos sin cédula salen con el documento por defecto del operador.' : 'Los pedidos sin cédula salen con el celular del cliente como identificación.'}</p>
        <div className="actions">
          <button className="btn" disabled={busy} onClick={onClose}>{done > 0 ? 'Listo' : 'Cancelar'}</button>
          <button className="btn primary" disabled={busy || !operatorId || ready.length === 0} onClick={() => void run()}>{busy ? 'Generando…' : `Generar ${ready.length} guía(s)`}</button>
        </div>
      </div>
    </Modal>
  );
}

// ───────── Guías en lote ─────────
type Row = Record<string, string>;
interface PdfMiss { page: number; guide: string; name: string; city: string; value: number | null; detail: string; candidates: string[] }

/** Texto de cada página de un PDF, con la misma librería que usa la hoja de etiquetas. */
async function pdfPages(file: File): Promise<string[]> {
  const url = '/api/hermes/pdfjs/pdf.mjs';
  const lib = await import(/* @vite-ignore */ url);
  lib.GlobalWorkerOptions.workerSrc = '/api/hermes/pdfjs/pdf.worker.mjs';
  const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), verbosity: 0 }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((x: { str?: string }) => x.str ?? '').join(' | '));
  }
  return pages;
}

interface GuidePreview { index: number; ok: boolean; phone: string; trackingNumber: string; customerName: string; code: string | null; detail: string; carrier: string }

const GUIDE_COLUMNS: Record<string, string[]> = {
  phone: ['telefono', 'celular', 'whatsapp', 'tel', 'movil', 'telefono destinatario', 'celular destinatario', 'telefono cliente', 'telefono del cliente'],
  trackingNumber: ['guia', 'numero de guia', 'numero guia', 'no guia', 'n guia', 'guia transportadora', 'tracking', 'numero de rastreo', 'rastreo'],
  operatorRef: ['pedido', 'numero de pedido', 'id', 'id pedido', 'orden', 'numero de orden', 'referencia', 'ref'],
  carrier: ['transportadora', 'empresa de envio', 'operador de transporte'],
  customerName: ['nombre', 'cliente', 'destinatario', 'nombre cliente', 'nombre del cliente', 'nombre destinatario'],
};

/** Sube el archivo de guías de un operador: cruza cada fila con un pedido confirmado por el teléfono y lo despacha. */
export function GuidesModal({ operators, onClose, onDone }: { operators: Operator[]; onClose: () => void; onDone: () => void }) {
  const active = operators.filter((op) => op.active);
  const [operatorId, setOperatorId] = useState(active.length === 1 ? active[0].id : '');
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [preview, setPreview] = useState<{ total: number; valid: number; rows: GuidePreview[] } | null>(null);
  const [result, setResult] = useState<{ dispatched: { index: number; code: string }[]; skipped: { index: number; phone: string; code: string | null; detail: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pdf, setPdf] = useState<{ labels: number; misses: PdfMiss[]; pageOf: number[]; pages: string[]; replacing: number } | null>(null);
  const operator = active.find((op) => op.id === operatorId);

  async function review(source = text) {
    setError(null);
    if (!operatorId) return setError('Elige primero de qué operador son las guías.');
    const parsed = parseColumns(source, GUIDE_COLUMNS, ['phone', 'trackingNumber'], 2);
    const clean = parsed.rows.filter((r) => (r.phone ?? '').trim() || (r.trackingNumber ?? '').trim());
    if (!clean.length) return setError('No hay filas para revisar. Pega las filas desde Excel o elige el archivo del operador.');
    if (clean.length > 500) return setError(`Son ${clean.length} filas; el máximo por lote es 500. Divide el archivo.`);
    setBusy(true);
    try {
      setRows(clean);
      setPreview(await api('POST', '/api/hermes/guides/preview', { operatorId, rows: clean }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function loadFile(file: File | undefined) {
    if (!file) return;
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') return loadPdf(file);
    try {
      const content = await sheetFileText(file);
      setText(content);
      await review(content);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  /** PDF de guías de Interrapidísimo: se lee aquí, el servidor casa cada etiqueta con su pedido y sigue la revisión normal. */
  async function loadPdf(file: File) {
    setError(null);
    if (!operatorId) return setError('Elige primero de qué operador son las guías.');
    setBusy(true);
    try {
      const pages = await pdfPages(file);
      if (pages.length > 500) throw new Error(`El PDF tiene ${pages.length} páginas; el máximo es 500. Divídelo.`);
      type PdfRow = { page: number; phone: string; trackingNumber: string; customerName: string; code: string; how: string; replace: boolean; previous: string };
      const found = await api<{ labels: number; rows: PdfRow[]; misses: PdfMiss[] }>('POST', '/api/hermes/guides/pdf/match', { pages });
      if (!found.labels) throw new Error('No se encontró ninguna guía en ese PDF. ¿Es el PDF de etiquetas de Interrapidísimo, con texto (no escaneado)?');
      setPdf({ labels: found.labels, misses: found.misses, pageOf: found.rows.map((r) => r.page), pages, replacing: found.rows.filter((r) => r.replace).length });
      // La revisión sale del propio casado: los despachados por Hoko con «HK…» no pasan por la revisión de guías nuevas.
      setPreview({
        total: found.rows.length, valid: found.rows.length,
        rows: found.rows.map((r, index) => ({ index, ok: true, phone: r.phone, trackingNumber: r.trackingNumber, customerName: r.customerName, code: r.code, carrier: 'Interrapidísimo', detail: r.replace ? `Cambia ${r.previous} por la guía de Inter (por ${r.how})` : `Se despacha (por ${r.how})` })),
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(pdf ? await api('POST', '/api/hermes/guides/pdf', { operatorId, pages: pdf.pages }) : await api('POST', '/api/hermes/guides', { operatorId, rows }));
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const template = () => downloadCsv('plantilla-guias-hermes.csv', ['Teléfono', 'Guía', 'Pedido', 'Transportadora'], [['3001234567', '240012345678', '', '']]);

  return (
    <Modal title="Subir guías en lote" onClose={onClose} wide>
      <div className="modal-body">
        <ErrorNote error={error} />
        {result ? (
          <>
            <div className={`alert ${result.dispatched.length ? 'ok' : 'warn'}`} role="status">
              <strong>{result.dispatched.length} pedido(s) despachados.</strong> {result.dispatched.length > 0 && 'Hermes ya le envía la guía a cada cliente.'}
              {result.skipped.length > 0 && ` ${result.skipped.length} fila(s) se omitieron.`}
            </div>
            {result.skipped.length > 0 && (
              <table>
                <thead><tr><th>Fila</th><th>Teléfono</th><th>Pedido</th><th>Por qué no se despachó</th></tr></thead>
                <tbody>{result.skipped.map((s) => <tr key={s.index}><td>{s.index + 1}</td><td>{s.phone || '—'}</td><td>{s.code ?? '—'}</td><td>{s.detail}</td></tr>)}</tbody>
              </table>
            )}
            <div className="actions"><button className="btn primary" onClick={onClose}>Listo</button></div>
          </>
        ) : !preview ? (
          <>
            <Field label="Operador logístico" hint="De qué plataforma descargaste este archivo.">
              <select value={operatorId} onChange={(e) => setOperatorId(e.target.value)}>
                <option value="">Elegir…</option>
                {active.map((op) => <option key={op.id} value={op.id}>{op.name}</option>)}
              </select>
            </Field>
            <p className="small muted">
              Pega las filas del archivo de guías o súbelo tal como lo descargas. Hacen falta dos columnas: <strong>Teléfono</strong> del cliente y <strong>Guía</strong>.
              Opcionales: Pedido (el número en el operador) y Transportadora. Cada guía se cruza con el pedido confirmado de ese teléfono.
            </p>
            <p className="small muted">
              También sirve el <strong>PDF de etiquetas de Interrapidísimo</strong> tal como lo descargas: Hermes lee cada página y la casa con su pedido
              confirmado por nombre, ciudad y valor a cobrar (o por el código H-… si lo escribieron en las observaciones de la guía).
            </p>
            <textarea aria-label="Filas de guías" value={text} onChange={(e) => setText(e.target.value)} placeholder={'Teléfono\tGuía\n3001234567\t240012345678'} className="mono" style={{ minHeight: 170 }} />
            <div className="actions">
              <button className="btn primary" disabled={busy || !text.trim()} onClick={() => void review()}>{busy ? 'Revisando…' : 'Revisar antes de despachar'}</button>
              <label className="btn" style={{ cursor: 'pointer' }}>
                Elegir archivo
                <input type="file" accept=".xlsx,.xlsm,.csv,.txt,.tsv,.pdf,text/csv,text/plain,application/pdf" className="sr-only" onChange={(e) => void loadFile(e.target.files?.[0])} />
              </label>
              <button className="btn ghost" onClick={template}>Descargar plantilla</button>
            </div>
            <p className="xs muted">Nada se despacha todavía: primero verás qué guías encontraron su pedido. Máximo 500 filas por lote.</p>
          </>
        ) : (
          <>
            <div className="row">
              <div className="grow">
                <strong style={{ fontSize: 'var(--text-lg)' }}>{pdf ? `${preview.valid} de ${pdf.labels} guías del PDF encontraron su pedido` : `${preview.valid} de ${preview.total} guías encontraron su pedido`}</strong>
                <div className="small muted">{pdf ? `Cada cliente recibe su guía de Interrapidísimo para rastrear.${pdf.replacing ? ` ${pdf.replacing} ya estaban despachados por Hoko con «HK…»: solo cambia el número, siguen igual.` : ''}` : `Al despachar, cada cliente recibe su número de guía${operator ? ` y el pedido queda con ${operator.name}` : ''}. Las demás filas no cambian nada.`}</div>
              </div>
              <div className="actions">
                <button className="btn" disabled={busy} onClick={() => { setPreview(null); setPdf(null); }}>Volver a editar</button>
                <button className="btn primary" disabled={busy || preview.valid === 0} onClick={() => void run()}>{busy ? 'Enviando…' : pdf ? `Poner ${preview.valid} guía(s) y avisar` : `Despachar ${preview.valid} pedido(s)`}</button>
              </div>
            </div>
            <div className="table-wrap" style={{ maxHeight: '50vh', overflowY: 'auto' }}>
              <table>
                <thead><tr><th>Fila</th><th>Teléfono</th><th>Guía</th><th>Pedido</th><th>Resultado</th></tr></thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={r.index}>
                      <td>{pdf ? `Pág. ${pdf.pageOf[r.index] ?? '—'}` : r.index + 1}</td>
                      <td>{r.phone || '—'}<span className="sub">{r.customerName}</span></td>
                      <td><span className="mono">{r.trackingNumber || '—'}</span><span className="sub">{r.carrier}</span></td>
                      <td>{r.code ?? '—'}</td>
                      <td style={{ maxWidth: 380 }}>{r.ok ? <><Badge tone="ok">Lista</Badge>{pdf && <div className="small muted">{r.detail}</div>}</> : <><Badge tone="danger">No se despacha</Badge><div className="small muted">{r.detail}</div></>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pdf && pdf.misses.length > 0 && (
              <>
                <div className="alert warn" role="status"><strong>{pdf.misses.length} guía(s) del PDF no se despachan:</strong> no se pudo saber con seguridad de qué pedido son. Ponles la guía a mano desde cada pedido.</div>
                <div className="table-wrap" style={{ maxHeight: '35vh', overflowY: 'auto' }}>
                  <table>
                    <thead><tr><th>Página</th><th>Guía</th><th>En la etiqueta</th><th>Por qué</th></tr></thead>
                    <tbody>{pdf.misses.map((m) => (
                      <tr key={m.page}>
                        <td>{m.page}</td>
                        <td className="mono">{m.guide}</td>
                        <td>{m.name || '—'}<span className="sub">{m.city}{m.value !== null ? ` · $${m.value.toLocaleString('es-CO')}` : ''}</span></td>
                        <td style={{ maxWidth: 380 }} className="small">{m.detail}{m.candidates.length > 0 && <div className="muted">Posibles: {m.candidates.join(', ')}</div>}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
