import { useState } from 'react';
import { api, useApi } from '../lib/api';
import { ago, fmtDate } from '../lib/format';
import { Badge, Empty, ErrorNote, Field, FormModal, Modal } from '../components/ui';

type Scope = 'general' | 'novedades';
interface Key { scope: Scope; id: string; name: string; hint: string; createdBy: string; expiresAt: string; lastUsedAt: string | null; expired: boolean; orphan: boolean; calls: number }
interface Data {
  canNovelties: boolean; enabled: boolean; canCreate: boolean; maxKeys: number; expiryDays: number[]; keys: Key[];
  use: { tool: string; title: string; calls: number; failed: number; lastAt: string }[]; tools: { name: string; title: string }[];
}

function Copy({ text, label = 'Copiar' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="btn sm" onClick={() => void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}>{done ? 'Copiado' : label}</button>;
}
const Line = ({ text }: { text: string }) => (
  <div className="row" style={{ gap: 'var(--space-2)' }}><code className="mono grow" style={{ overflowWrap: 'anywhere' }}>{text}</code><Copy text={text} /></div>
);

/** Conexión con Claude y Codex: solo aparece si quien opera OLYMPO la encendió para esta empresa. */
export function McpAccess() {
  const data = useApi<Data>('/api/settings/mcp');
  const [creating, setCreating] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const d = data.data;
  if (!d?.enabled) return null;
  const url = `${window.location.origin}/mcp`;
  const alive = d.keys.filter((k) => !k.expired);

  async function remove(k: Key) {
    if (!window.confirm(`¿Borrar la clave «${k.name}»? El asistente que la use dejará de ver los datos al instante.`)) return;
    setError(null);
    try {
      await api('DELETE', `/api/settings/mcp/keys/${k.id}`);
      await data.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="card">
      <div className="card-head">
        <h2>Conectar Claude o Codex</h2>
        {d.canCreate && <button className="btn primary sm" disabled={alive.length >= d.maxKeys} onClick={() => setCreating(true)}>Crear clave</button>}
      </div>
      <div className="card-pad stack">
        <ErrorNote error={error ?? data.error} />
        <p className="small muted">
          Tu asistente puede consultar pedidos y ventas de tu empresa. Solo lee: no puede crear, cambiar ni cancelar nada. No ve nombres,
          celulares, direcciones ni chats de tus clientes, salvo que crees una clave de novedades, que además puede anotar cuáles ya se gestionaron.
        </p>
        <p className="small muted">Puede consultar: {d.tools.map((t) => t.title).join(' · ')}.</p>
        <div><span className="small muted">Dirección de conexión</span><Line text={url} /></div>
        {!d.canCreate && <p className="small muted">En modo soporte no se pueden crear claves: las crea un administrador de la empresa.</p>}
      </div>
      {d.keys.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Clave</th><th>Vence</th><th>Último uso</th><th>Consultas (7 días)</th><th></th></tr></thead>
            <tbody>
              {d.keys.map((k) => (
                <tr key={k.id}>
                  <td><strong>{k.name}</strong> <span className="mono muted nowrap">{k.hint}</span><span className="sub">Creada por {k.createdBy}</span>{k.scope === 'novedades' && <Badge tone="warn">Novedades, con datos de clientes</Badge>}</td>
                  <td className="nowrap">{k.expired ? <Badge tone="danger">Vencida</Badge> : k.orphan ? <Badge tone="danger">Sin efecto</Badge> : fmtDate(k.expiresAt)}{k.orphan && !k.expired && <span className="sub">Quien la creó ya no es administrador</span>}</td>
                  <td className="nowrap">{k.lastUsedAt ? ago(k.lastUsedAt) : 'Nunca'}</td>
                  <td>{k.calls}</td>
                  <td><button className="btn sm danger" onClick={() => void remove(k)}>Borrar</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>Aún no hay claves. Crea una para cada persona o asistente que se vaya a conectar.</Empty>}
      {d.use.length > 0 && (
        <div className="card-pad small muted" style={{ borderTop: '1px solid var(--color-border)' }}>
          Lo más consultado en 7 días: {d.use.map((u) => `${u.title} (${u.calls}${u.failed ? `, ${u.failed} con falla` : ''})`).join(' · ')}.
        </div>
      )}
      {creating && <CreateModal novelties={d.canNovelties} days={d.expiryDays} onClose={() => setCreating(false)} onMade={async (key) => { setCreating(false); setMade(key); await data.reload(); }} />}
      {made && <KeyModal url={url} secret={made} onClose={() => setMade(null)} />}
    </div>
  );
}

function CreateModal({ novelties, days, onClose, onMade }: { novelties: boolean; days: number[]; onClose: () => void; onMade: (key: string) => Promise<void> }) {
  const [name, setName] = useState('');
  const [length, setLength] = useState(90);
  const [scope, setScope] = useState<Scope>('general');
  return (
    <FormModal title="Crear clave" submitLabel="Crear clave" onClose={onClose} onSubmit={async () => onMade((await api('POST', '/api/settings/mcp/keys', { name, days: length, scope })).key)}>
      <Field label="Nombre" hint="Para reconocerla después."><input required minLength={2} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej.: Claude de Javier" /></Field>
      {novelties && (
        <Field label="Qué puede ver" hint={scope === 'novedades' ? 'Ve nombre, celular, dirección y mensajes de los clientes con novedad, y de cualquier pedido que se busque por su guía o celular. No ve nada más, y solo puede anotar qué novedades ya se gestionaron. Dásela solo a quien gestiona las novedades.' : 'No ve datos de clientes.'}>
          <select value={scope} onChange={(e) => setScope(e.target.value as Scope)}><option value="general">Cantidades y motivos</option><option value="novedades">Solo novedades, con datos del cliente</option></select>
        </Field>
      )}
      <Field label="Cuánto dura" hint="Al vencer deja de servir y se crea otra.">
        <select value={length} onChange={(e) => setLength(Number(e.target.value))}>{days.map((n) => <option key={n} value={n}>{n} días</option>)}</select>
      </Field>
    </FormModal>
  );
}

function KeyModal({ url, secret, onClose }: { url: string; secret: string; onClose: () => void }) {
  return (
    <Modal title="Tu clave está lista" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Ya la guardé</button>}>
      <div className="modal-body">
        <div className="alert warn" role="status">Cópiala ahora: no se vuelve a mostrar. Quien la tenga puede consultar los datos de tu empresa, así que no la mandes por chat.</div>
        <Line text={secret} />
        <div>
          <strong>En Claude</strong>
          <ol className="small" style={{ margin: 'var(--space-2) 0 0', paddingLeft: '1.2em' }}>
            <li>Abre <a href="https://claude.ai/customize/connectors" target="_blank" rel="noopener noreferrer">claude.ai/customize/connectors</a> y agrega un conector personalizado.</li>
            <li>Pega esta dirección: <span className="mono">{url}</span></li>
            <li>En la forma de entrar elige «API key», pega la clave y conéctalo.</li>
          </ol>
          <p className="small muted" style={{ margin: 'var(--space-2) 0 0' }}>En un plan de equipo lo agrega el dueño de la cuenta, y todo el equipo usará esa misma clave.</p>
        </div>
        <div className="stack" style={{ gap: 'var(--space-2)' }}>
          <strong>En Codex</strong>
          <span className="small">Guarda la clave en una variable llamada <span className="mono">OLYMPO_MCP_KEY</span> y ejecuta:</span>
          <Line text={`codex mcp add olympo --url ${url} --bearer-token-env-var OLYMPO_MCP_KEY`} />
        </div>
      </div>
    </Modal>
  );
}
