import { useState } from 'react';
import { useAuth } from '../auth';
import { api, useApi, useNow } from '../lib/api';
import { ago, fmtDate, fmtDateTime } from '../lib/format';
import { Badge, Empty, ErrorNote, Field, FormModal, Freshness, Loading, Modal, PageHero } from '../components/ui';
import { balanceText, balanceTone } from './athena/settings/types';
import type { AiBalance } from './athena/settings/types';
import { PRODUCT_INFO } from '../components/brand';

/** Casillas de los productos que la empresa tiene contratados. */
function ProductFields({ value, onChange, own = false }: { value: string[]; onChange: (v: string[]) => void; /** es la propia empresa de la plataforma: puede tener también los productos en pausa */ own?: boolean }) {
  return (
    <fieldset className="stack" style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: 'var(--space-3)' }}>
      <legend className="small muted">Productos contratados</legend>
      <div className="checks">
        {Object.entries(PRODUCT_INFO).map(([key, p]) => (
          <label key={key} style={p.available && (!p.internal || own) ? undefined : { opacity: 0.55 }}>
            <input type="checkbox" disabled={!p.available || (Boolean(p.internal) && !own)} checked={value.includes(key)} onChange={(e) => onChange(e.target.checked ? [...value, key] : value.filter((x) => x !== key))} />
            {p.name} · {p.tagline}{!p.available ? ' (próximamente)' : p.internal ? (own ? ' (uso interno: solo tu empresa)' : ' (en pausa, uso interno)') : ''}
          </label>
        ))}
      </div>
      <span className="small muted">La empresa solo ve y puede usar lo que tenga marcado.</span>
    </fieldset>
  );
}

interface Company {
  id: string; name: string; timezone: string; isDemo: boolean; status: 'active' | 'suspended'; suspendedReason: string;
  limits: { maxSellers?: number | null; maxLines?: number | null; athenaChats?: number | null }; products: string[]; mcpEnabled: boolean; supportAccessUntil: string | null; createdAt: string;
  users: number; sellers: number; lines: number; activeShifts: number; lastUsedAt: string | null;
  admins: { id: string; name: string; email: string }[];
}

const quota = (used: number, max?: number | null) => (max ? `${used} de ${max}` : String(used));

/** Panel de plataforma. Muestra solo datos de gestión de cada empresa; nunca su actividad operativa. */
export function Platform() {
  const { refresh } = useAuth();
  const list = useApi<{ companies: Company[] }>('/api/platform/companies', 60_000);
  const now = useNow(30_000);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Company | null>(null);
  const [secret, setSecret] = useState<{ title: string; email: string; password: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function enter(c: Company) {
    setError(null);
    try {
      await api('POST', `/api/platform/companies/${c.id}/support`);
      await refresh();
      window.location.assign('/');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function resetAdmin(c: Company, admin: { id: string; name: string }) {
    if (!window.confirm(`¿Restablecer la contraseña de ${admin.name} (${c.name})? Se cerrarán sus sesiones y quedará registrado en la auditoría de esa empresa.`)) return;
    setError(null);
    try {
      const res = await api('POST', `/api/platform/companies/${c.id}/reset-admin`, { userId: admin.id });
      setSecret({ title: `Nueva contraseña temporal de ${res.name}`, email: res.email, password: res.tempPassword });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <PageHero kpis={[{ label: 'Empresas activas', value: (list.data?.companies ?? []).filter((c) => c.status === 'active').length }, { label: 'Suspendidas', value: (list.data?.companies ?? []).filter((c) => c.status === 'suspended').length }, { label: 'Vendedoras en total', value: (list.data?.companies ?? []).reduce((n, c) => n + c.sellers, 0) }]} title="Empresas" subtitle="Clientes de la plataforma. Aquí solo hay datos de gestión: la actividad de cada equipo pertenece a su empresa.">
        <Freshness updatedAt={list.updatedAt} error={list.error} staleAfterMs={150_000} />
        <button className="btn primary" onClick={() => setCreating(true)}>Nueva empresa</button>
      </PageHero>
      <ErrorNote error={error} />

      <div className="card">
        {!list.data ? (list.error ? <ErrorNote error={list.error} /> : <Loading />) : list.data.companies.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Empresa</th><th>Estado</th><th>Vendedoras</th><th>Líneas</th><th>En turno ahora</th><th>Último uso</th><th>Soporte</th><th></th></tr></thead>
              <tbody>
                {list.data.companies.map((c) => {
                  const supportOpen = c.supportAccessUntil && new Date(c.supportAccessUntil).getTime() > now;
                  return (
                    <tr key={c.id}>
                      <td>
                        <strong>{c.name}</strong> {c.isDemo && <Badge tone="warn">Demo</Badge>}
                        <span className="sub">Productos: {c.products.map((p) => PRODUCT_INFO[p]?.name ?? p).join(', ') || 'ninguno'}{c.mcpEnabled && ' · Claude y Codex conectables'}</span>
                        <span className="sub">Desde {fmtDate(c.createdAt)} · {c.timezone}</span>
                        <span className="sub">{c.admins.length ? `Admin: ${c.admins.map((a) => a.email).join(', ')}` : 'Sin administrador activo'}</span>
                      </td>
                      <td>
                        {c.status === 'active' ? <Badge tone="ok">Activa</Badge> : <Badge tone="danger">Suspendida</Badge>}
                        {c.suspendedReason && <span className="sub">{c.suspendedReason}</span>}
                      </td>
                      <td>{quota(c.sellers, c.limits.maxSellers)}<span className="sub">{c.users} cuentas en total</span></td>
                      <td>{quota(c.lines, c.limits.maxLines)}</td>
                      <td>{c.activeShifts}</td>
                      <td className="nowrap">{c.lastUsedAt ? ago(c.lastUsedAt, now) : 'Nunca'}</td>
                      <td>
                        {supportOpen ? (
                          <>
                            <button className="btn sm" onClick={() => void enter(c)}>Entrar</button>
                            <span className="sub">Hasta {fmtDateTime(c.supportAccessUntil)}</span>
                          </>
                        ) : <span className="muted" title="El administrador de la empresa lo concede en Configuración">No concedido</span>}
                      </td>
                      <td><button className="btn sm" onClick={() => setEditing(c)}>Gestionar</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>Aún no hay empresas.</Empty>
        )}
      </div>

      {creating && (
        <CreateModal
          onClose={() => setCreating(false)}
          onSaved={async (created) => {
            setCreating(false);
            setSecret({ title: 'Empresa creada · contraseña temporal del administrador', ...created });
            await list.reload();
          }}
        />
      )}
      {editing && (
        <ManageModal
          company={editing}
          onResetAdmin={(admin) => void resetAdmin(editing, admin)}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await list.reload();
          }}
        />
      )}
      <AiKeysCard />

      {secret && (
        <Modal title={secret.title} onClose={() => setSecret(null)} footer={<button className="btn primary" onClick={() => setSecret(null)}>Entendido</button>}>
          <div className="modal-body">
            <p>Entrégala por un canal seguro. Solo se muestra una vez y habrá que cambiarla en el primer inicio de sesión.</p>
            <div className="card card-pad stack" style={{ gap: 4 }}>
              <span className="small muted">Correo</span><span className="mono">{secret.email}</span>
              <span className="small muted">Contraseña temporal</span><span className="mono" style={{ fontSize: 'var(--text-lg)' }}>{secret.password}</span>
            </div>
            <button className="btn sm" style={{ alignSelf: 'start' }} onClick={() => void navigator.clipboard.writeText(secret.password)}>Copiar contraseña</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function LimitFields({ maxSellers, maxLines, athenaChats, onChange }: { maxSellers: string; maxLines: string; athenaChats: string; onChange: (k: 'maxSellers' | 'maxLines' | 'athenaChats', v: string) => void }) {
  return (
    <>
    <div className="row">
      <div className="grow">
        <Field label="Máximo de vendedoras activas" hint="Vacío = sin límite.">
          <input type="number" min={1} value={maxSellers} onChange={(e) => onChange('maxSellers', e.target.value)} />
        </Field>
      </div>
      <div className="grow">
        <Field label="Máximo de líneas activas" hint="Vacío = sin límite.">
          <input type="number" min={1} value={maxLines} onChange={(e) => onChange('maxLines', e.target.value)} />
        </Field>
      </div>
    </div>
    <Field label="Athena: chats en paralelo por línea" hint="Cuántos chats de una misma línea responde Athena al tiempo, de 5 a 20. Más = menos fila cuando llegan muchos juntos, pero más carga y gasto a la vez. Vacío = 10.">
      <input type="number" min={5} max={20} style={{ maxWidth: 200 }} value={athenaChats} onChange={(e) => onChange('athenaChats', e.target.value)} />
    </Field>
    </>
  );
}
const toLimits = (l: { maxSellers: string; maxLines: string; athenaChats: string }) => ({ maxSellers: l.maxSellers ? Number(l.maxSellers) : null, maxLines: l.maxLines ? Number(l.maxLines) : null, athenaChats: l.athenaChats ? Math.max(5, Math.min(20, Math.round(Number(l.athenaChats)))) : null });

function CreateModal({ onClose, onSaved }: { onClose: () => void; onSaved: (c: { email: string; password: string }) => Promise<void> }) {
  const [name, setName] = useState('');
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Bogota');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [limits, setLimits] = useState({ maxSellers: '', maxLines: '', athenaChats: '' });
  const [products, setProducts] = useState<string[]>(['argos']);
  async function save() {
    if (!products.length) throw new Error('Activa al menos un producto.');
    const res = await api('POST', '/api/platform/companies', { name, timezone, adminName, adminEmail, products, limits: toLimits(limits) });
    await onSaved({ email: res.adminEmail, password: res.tempPassword });
  }
  return (
    <FormModal title="Nueva empresa" submitLabel="Crear empresa" onClose={onClose} onSubmit={save}>
      <Field label="Nombre de la empresa"><input required minLength={2} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Zona horaria" hint="Ejemplo: America/Bogota.">
        <input required value={timezone} onChange={(e) => setTimezone(e.target.value)} className="mono" />
      </Field>
      <div className="row">
        <div className="grow"><Field label="Nombre del administrador"><input required minLength={2} value={adminName} onChange={(e) => setAdminName(e.target.value)} /></Field></div>
        <div className="grow"><Field label="Correo del administrador"><input required type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} /></Field></div>
      </div>
      <ProductFields value={products} onChange={setProducts} />
      <LimitFields {...limits} onChange={(k, v) => setLimits({ ...limits, [k]: v })} />
    </FormModal>
  );
}

function ManageModal({ company, onClose, onSaved, onResetAdmin }: { company: Company; onClose: () => void; onSaved: () => Promise<void>; onResetAdmin: (a: { id: string; name: string }) => void }) {
  const { me } = useAuth();
  const [name, setName] = useState(company.name);
  const [suspended, setSuspended] = useState(company.status === 'suspended');
  const [reason, setReason] = useState(company.suspendedReason);
  const [limits, setLimits] = useState({ maxSellers: String(company.limits.maxSellers ?? ''), maxLines: String(company.limits.maxLines ?? ''), athenaChats: String(company.limits.athenaChats ?? '') });
  const [products, setProducts] = useState<string[]>(company.products);
  const [mcp, setMcp] = useState(company.mcpEnabled);
  async function save() {
    if (!products.length) throw new Error('Activa al menos un producto.');
    await api('PATCH', `/api/platform/companies/${company.id}`, { name, status: suspended ? 'suspended' : 'active', suspendedReason: reason, products, limits: toLimits(limits), mcpEnabled: mcp });
    await onSaved();
  }
  return (
    <FormModal title={`Gestionar · ${company.name}`} onClose={onClose} onSubmit={save}>
      <Field label="Nombre de la empresa"><input required minLength={2} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <ProductFields value={products} onChange={setProducts} own={company.id === me?.company.id} />
      <LimitFields {...limits} onChange={(k, v) => setLimits({ ...limits, [k]: v })} />
      <fieldset className="stack" style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: 'var(--space-3)' }}>
        <legend className="small muted">Conexión con Claude y Codex</legend>
        <div className="checks">
          <label><input type="checkbox" checked={mcp} onChange={(e) => setMcp(e.target.checked)} /> Puede conectar su asistente (no cambia pedidos)</label>
        </div>
        <span className="small muted">Su administrador podrá crear claves en Configuración. Si lo apagas, las que tenga dejan de servir al instante.</span>
      </fieldset>
      <fieldset className="stack" style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: 'var(--space-3)' }}>
        <legend className="small muted">Estado</legend>
        <div className="checks">
          <label><input type="checkbox" checked={suspended} onChange={(e) => setSuspended(e.target.checked)} /> Empresa suspendida</label>
        </div>
        {suspended && (
          <>
            <Field label="Motivo (opcional)"><input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Ej.: pago pendiente" /></Field>
            <p className="small muted">Al suspender se cierran todas sus sesiones, nadie de la empresa puede entrar y sus extensiones dejan de registrar. Sus datos se conservan.</p>
          </>
        )}
      </fieldset>
      <fieldset className="stack" style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: 'var(--space-3)' }}>
        <legend className="small muted">Administradores</legend>
        {company.admins.length ? company.admins.map((a) => (
          <div className="row" key={a.id}>
            <div className="grow"><strong>{a.name}</strong><div className="small muted">{a.email}</div></div>
            <button type="button" className="btn sm" onClick={() => onResetAdmin(a)}>Restablecer contraseña</button>
          </div>
        )) : <span className="small muted">Sin administradores activos.</span>}
      </fieldset>
    </FormModal>
  );
}

interface AiKeyRow {
  id: string; name: string; products: string[]; keyHint: string | null; workspaceId: string | null; workspaceName: string | null;
  status: string | null; checkedAt: string | null; measuredTodayUsd: number; measuredMonthUsd: number; anthropicMonthUsd: number | null; balance: AiBalance | null;
}
const usd = (n: number | null) => (n === null ? '—' : `US$ ${n.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** Llaves de IA por empresa: cada cliente gasta en su propio espacio de Anthropic, y aquí se ve cuánto. */
function AiKeysCard() {
  const list = useApi<{ adminReady: boolean; generalKey: boolean; anthropicError: string; companies: AiKeyRow[] }>('/api/platform/ai-keys', 120_000);
  const [editing, setEditing] = useState<AiKeyRow | null>(null);
  const [topping, setTopping] = useState<AiKeyRow | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  async function run(id: string, fn: () => Promise<unknown>) {
    setBusy(id); setError('');
    try { await fn(); await list.reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  const rows = list.data?.companies ?? [];
  return (
    <div className="card" style={{ marginTop: 'var(--space-5)' }}>
      <div className="card-pad stack" style={{ gap: 6 }}>
        <h2 style={{ margin: 0 }}>Llaves de IA por empresa</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Cada empresa con llave propia gasta en su espacio de Anthropic, separado de las demás. Sin llave propia usa la llave general de OLYMPO.
          Si la llave propia falla o se queda sin créditos, su chatbot pasa los chats a una persona: nunca usa la general.
        </p>
        {list.data && !list.data.adminReady && <p className="small" style={{ margin: 0 }}>Para crear espacios y ver el gasto real desde Anthropic falta la llave de administrador en el servidor (variable <span className="mono">ANTHROPIC_ADMIN_KEY</span> en Render).</p>}
        {list.data?.anthropicError && <ErrorNote error={`No se pudo leer el gasto en Anthropic: ${list.data.anthropicError}`} />}
        {error && <ErrorNote error={error} />}
      </div>
      {!list.data ? (list.error ? <ErrorNote error={list.error} /> : <Loading />) : rows.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Empresa</th><th>Llave</th><th>Espacio en Anthropic</th><th>Gasto hoy</th><th>Gasto del mes</th><th>Saldo</th><th></th></tr></thead>
            <tbody>
              {rows.map((c) => {
                const bad = Boolean(c.keyHint) && c.status && c.status !== 'ok';
                return (
                  <tr key={c.id}>
                    <td><strong>{c.name}</strong>{!c.products.includes('athena') && <span className="sub muted">Sin Athena</span>}</td>
                    <td>
                      {c.keyHint ? <span className="mono">{c.keyHint}</span> : <span className="muted">Usa la general</span>}
                      <span className="sub">{c.keyHint ? <Badge tone={bad ? 'danger' : 'ok'}>{bad ? c.status : 'Funciona'}</Badge> : null}</span>
                    </td>
                    <td>
                      {c.workspaceId ? <><span>{c.workspaceName}</span><span className="sub"><a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener noreferrer">Abrir para crear la llave</a></span></>
                        : list.data!.adminReady ? <button className="btn sm" disabled={busy === c.id} onClick={() => void run(c.id, () => api('POST', `/api/platform/companies/${c.id}/ai-workspace`))}>Crear espacio</button>
                        : <span className="muted">—</span>}
                    </td>
                    <td className="nowrap">{usd(c.measuredTodayUsd)}</td>
                    <td className="nowrap">
                      {usd(c.measuredMonthUsd)}<span className="sub muted">medido por OLYMPO</span>
                      {c.anthropicMonthUsd !== null && <span className="sub">{usd(c.anthropicMonthUsd)} según Anthropic</span>}
                    </td>
                    <td className="nowrap">
                      {c.balance ? <>{usd(c.balance.leftUsd)}<span className="sub"><Badge tone={balanceTone(c.balance)}>{balanceText(c.balance)}</Badge></span></> : <span className="muted">Sin recargas anotadas</span>}
                      <span className="sub"><button className="btn sm" onClick={() => setTopping(c)}>Recargas</button></span>
                    </td>
                    <td className="nowrap">
                      <button className="btn sm primary" onClick={() => setEditing(c)}>{c.keyHint ? 'Cambiar llave' : 'Poner llave'}</button>{' '}
                      {c.keyHint && <button className="btn sm" disabled={busy === c.id} onClick={() => { if (confirm(`¿Quitar la llave propia de ${c.name}? Su chatbot volverá a gastar con la llave general.`)) void run(c.id, () => api('DELETE', `/api/platform/companies/${c.id}/ai-key`)); }}>Quitar</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <Empty>No hay empresas.</Empty>}
      {topping && <TopupsModal company={topping} onClose={() => setTopping(null)} onChanged={() => list.reload()} />}
      {editing && <AiKeyModal company={editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await list.reload(); }} />}
    </div>
  );
}

/** Recargas de saldo de una empresa: con ellas se calcula cuánto le queda. */
function TopupsModal({ company, onClose, onChanged }: { company: AiKeyRow; onClose: () => void; onChanged: () => Promise<void> }) {
  const path = `/api/platform/companies/${company.id}/ai-topups`;
  const list = useApi<{ topups: { id: string; amountUsd: number; paidOn: string; note: string }[] }>(path);
  const [amount, setAmount] = useState('');
  const [paidOn, setPaidOn] = useState(() => new Date().toLocaleDateString('en-CA'));
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  async function save() {
    await api('POST', path, { amountUsd: Number(amount), paidOn, note });
    await onChanged();
    onClose();
  }
  async function remove(id: string) {
    if (!confirm('¿Borrar esta recarga? El saldo se vuelve a calcular sin ella.')) return;
    setError('');
    try { await api('DELETE', `${path}/${id}`); await Promise.all([list.reload(), onChanged()]); } catch (e) { setError((e as Error).message); }
  }
  return (
    <FormModal title={`Recargas de IA · ${company.name}`} submitLabel="Anotar recarga" onClose={onClose} onSubmit={save}>
      <p className="small muted">El saldo es lo recargado menos lo que gastó su chatbot desde el día de la primera recarga. La empresa lo ve en Athena → Ajustes, y se avisa cuando alcance para 3 días o menos. Aquí solo se anota: la recarga se hace en Anthropic.</p>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <Field label="Valor en dólares" hint="Negativo para corregir."><input required type="number" step="0.01" min={-10000} max={10000} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Fecha"><input required type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
      </div>
      <Field label="Nota (opcional)"><input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {error && <ErrorNote error={error} />}
      {!list.data ? (list.error ? <ErrorNote error={list.error} /> : <Loading />) : list.data.topups.map((t) => (
        <div className="row" key={t.id}>
          <div className="grow"><strong>{usd(t.amountUsd)}</strong><div className="small muted">{fmtDate(`${t.paidOn}T12:00:00`)}{t.note && ` · ${t.note}`}</div></div>
          <button type="button" className="btn sm" onClick={() => void remove(t.id)}>Borrar</button>
        </div>
      ))}
    </FormModal>
  );
}

function AiKeyModal({ company, onClose, onSaved }: { company: AiKeyRow; onClose: () => void; onSaved: () => Promise<void> }) {
  const [key, setKey] = useState('');
  async function save() {
    await api('PUT', `/api/platform/companies/${company.id}/ai-key`, { key });
    await onSaved();
  }
  return (
    <FormModal title={`Llave de IA · ${company.name}`} submitLabel="Probar y guardar" onClose={onClose} onSubmit={save}>
      <p className="small muted">Créala en el espacio de esta empresa en Anthropic (API Keys → Create Key) y pégala aquí. Se prueba con Anthropic antes de guardarla y queda cifrada: después solo se ve el final.</p>
      <Field label="Llave de Anthropic"><input required type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…" className="mono" /></Field>
    </FormModal>
  );
}
