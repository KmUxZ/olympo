// Athena · catálogo: de qué producto es cada anuncio, y la conexión con Meta que los asigna sola.
import { useEffect, useRef, useState } from 'react';
import { api, useApi } from '../../../lib/api';
import { useAuth } from '../../../auth';
import { ErrorNote, Field, FormModal } from '../../../components/ui';
import type { Ad, MetaStatus } from './types';

/** Debajo del producto de un anuncio: qué hizo Athena con él, o su sugerencia para aceptar con un clic. */
export function AdNote({ ad, onAccept }: { ad: Ad; onAccept: (productId: string, page: string) => void }) {
  const i = ad.info;
  if (!i) return null;
  const confidence: Record<string, string> = { alta: 'muy probable', media: 'probable', baja: 'poco seguro' };
  if (ad.productId && i.decision === 'auto' && i.product?.id === ad.productId) {
    // Con otro precio en el catálogo, Athena le cobraría al cliente algo distinto a lo que dice el anuncio: se muestra a la vista.
    const warning = /^Ojo: .*?precio correcto\./.exec(i.reason)?.[0];
    return (
      <span className="sub" title={i.reason}>
        Lo asignó Athena por {i.status === 'chat' ? 'el mensaje con el que llega el cliente' : 'el texto del anuncio'}
        {warning && <span style={{ display: 'block', color: 'var(--color-warn, #b45309)' }}>{warning}</span>}
      </span>
    );
  }
  if (ad.productId && i.decision === 'nuevo' && i.product?.id === ad.productId && i.product.active === false) return <span className="sub" style={{ color: 'var(--color-warn, #b45309)' }} title={i.reason}>Producto nuevo: Athena creó un borrador apagado. Revísalo en Productos.</span>;
  if (ad.productId && i.decision === 'nuevo' && i.product?.id === ad.productId) return <span className="sub" title={i.reason}>Producto nuevo que detectó Athena; ya está encendido</span>;
  if (ad.productId) return null;
  if (i.decision === 'sugerido' && i.product) {
    return (
      <span className="sub" title={i.reason}>
        Sugerencia: <strong>{i.product.name}</strong> ({confidence[i.product.confidence] ?? i.product.confidence}){' '}
        <button className="btn sm" onClick={() => onAccept(i.product!.id, i.product!.page)}>Aceptar</button>
        {i.reason && <span style={{ display: 'block' }}>{i.reason}</span>}
      </span>
    );
  }
  return i.reason ? <span className="sub muted">{i.reason}</span> : null;
}

/** Conexión con Meta: con ella Athena lee el texto y la página de cada anuncio y decide sola de qué producto es. */
export function MetaPanel({ onReviewed }: { onReviewed: () => Promise<void> }) {
  const { me } = useAuth();
  const isAdmin = me?.user.role === 'admin';
  const meta = useApi<{ meta: MetaStatus }>('/api/athena/meta', 6000);
  const m = meta.data?.meta;
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Cuando termina una revisión, se recargan los anuncios y los productos para ver lo que asignó.
  const wasReviewing = useRef(false);
  useEffect(() => {
    if (wasReviewing.current && m && !m.reviewing) void onReviewed();
    wasReviewing.current = Boolean(m?.reviewing);
  }, [m?.reviewing]); // eslint-disable-line react-hooks/exhaustive-deps
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await meta.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!m) return null;
  /** Va con Meta conectado o sin conectar: sin Meta, Athena se guía por el mensaje con el que llega el cliente. */
  const sureSwitch = (st: MetaStatus) => (
    <label className="switch" title="Cada anuncio queda con el producto que más se le parece por lo que vende y por el precio, sin esperar a que alguien acepte la sugerencia. Si Meta no deja leer el anuncio, Athena usa el mensaje con el que llega el cliente. Solo cambia esta empresa.">
      <input type="checkbox" role="switch" checked={st.sure} disabled={busy} onChange={(e) => void run(() => api('PATCH', '/api/athena/meta', { sure: e.target.checked }))} aria-label="Asignar los anuncios sin dudar, por producto y precio" />
      <span className="switch-track" aria-hidden="true" />
      <span className="switch-label">Asignar sin dudar (producto + precio)</span>
    </label>
  );
  const date = (d: string) => new Date(d).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <div style={{ margin: '0 16px 12px' }}>
      <ErrorNote error={error} />
      {!m.connected ? (
        <div className="alert" role="note" style={{ margin: 0 }}>
          <strong>Que Athena asigne sola los anuncios nuevos.</strong> Conecta Meta y Athena lee el texto y la página de cada anuncio para saber de qué producto es.
          Si está segura, lo asigna; si duda, te deja una sugerencia; y si es un producto que no está en el catálogo, crea un borrador apagado para que lo revises. Solo lee: no cambia nada en tus anuncios.
          <div className="actions" style={{ marginTop: 8 }}>
            {isAdmin ? <button className="btn primary sm" onClick={() => setConnecting(true)}>Conectar Meta</button> : <span className="small muted">Pídele al administrador que conecte Meta.</span>}
            {isAdmin && sureSwitch(m)}
          </div>
        </div>
      ) : (
        <div className={`alert ${m.failing ? 'danger' : ''}`} role="status" style={{ margin: 0 }}>
          <div>
            <strong>{m.failing ? 'Meta dejó de aceptar el permiso.' : 'Meta conectado.'}</strong>{' '}
            {m.userName && `A nombre de ${m.userName} · `}{m.accounts} cuenta(s) publicitaria(s) · {m.ads.toLocaleString('es-CO')} anuncio(s) leídos
            {m.expiresAt && ` · el permiso vence el ${date(m.expiresAt)}`}
          </div>
          {!m.failing && m.lostAccounts.length > 0 && (
            <div style={{ marginTop: 6 }}>
              <strong style={{ color: 'var(--color-warn, #b45309)' }}>Falta acceso a {m.lostAccounts.length === 1 ? 'una cuenta publicitaria' : `${m.lostAccounts.length} cuentas publicitarias`}.</strong>{' '}
              En los últimos 14 días llegaron clientes por anuncios que no se reconocen porque el permiso ya no las incluye. Toca «Cambiar el permiso», hazlo con un Facebook que tenga acceso a todas y, cuando pregunte, marca también:
              <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 20 }}>
                {m.lostAccounts.map((x) => <li key={x.id}><span className="mono">{x.id}</span> · {x.chats.toLocaleString('es-CO')} cliente(s)</li>)}
              </ul>
            </div>
          )}
          {m.status && <div className="small muted">{m.status}</div>}
          <div className="actions" style={{ marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button className="btn sm" disabled={busy || m.reviewing || m.failing} onClick={() => void run(() => api('POST', '/api/athena/meta/review'))}>{m.reviewing ? 'Revisando…' : 'Revisar los anuncios sin producto'}</button>
            {isAdmin && (
              <label className="switch" title="Con esto apagado, Athena solo deja sugerencias: no asigna ni crea borradores.">
                <input type="checkbox" role="switch" checked={m.autoAssign} disabled={busy} onChange={(e) => void run(() => api('PATCH', '/api/athena/meta', { autoAssign: e.target.checked }))} aria-label="Athena asigna sola los anuncios nuevos" />
                <span className="switch-track" aria-hidden="true" />
                <span className="switch-label">{m.autoAssign ? 'Asigna sola los anuncios nuevos' : 'Solo sugiere'}</span>
              </label>
            )}
            {isAdmin && sureSwitch(m)}
            {isAdmin && <button className="btn sm ghost" disabled={busy} onClick={() => setConnecting(true)}>{m.failing ? 'Volver a conectar' : 'Cambiar el permiso'}</button>}
            {isAdmin && <button className="btn sm ghost" disabled={busy} onClick={() => window.confirm('¿Desconectar Meta? Los anuncios nuevos dejarán de asignarse solos. Lo que ya se asignó se queda.') && void run(() => api('DELETE', '/api/athena/meta'))}>Desconectar</button>}
          </div>
        </div>
      )}
      {connecting && <MetaConnectModal onClose={() => setConnecting(false)} onSaved={async () => { setConnecting(false); await meta.reload(); }} />}
    </div>
  );
}

function MetaConnectModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => Promise<void> }) {
  const [token, setToken] = useState('');
  async function save() {
    await api('PUT', '/api/athena/meta', { token: token.trim() });
    await onSaved();
  }
  return (
    <FormModal title="Conectar Meta" submitLabel="Conectar" onClose={onClose} onSubmit={save} wide>
      <p className="small">Athena necesita permiso para <strong>leer</strong> tus anuncios (el texto y la página). No puede crear, pausar ni cambiar nada. Se hace una vez, con el Facebook que administra tus cuentas publicitarias:</p>
      <ol className="small" style={{ paddingLeft: 20, lineHeight: 1.6 }}>
        <li>Entra a <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer noopener">developers.facebook.com/apps</a> y toca <strong>Crear app</strong>. Elige <strong>Otro</strong> y luego <strong>Empresa</strong>. Nómbrala, por ejemplo, «OLYMPO».</li>
        <li>Abre el <a href="https://developers.facebook.com/tools/explorer/" target="_blank" rel="noreferrer noopener">Explorador de la API Graph</a>. Arriba a la derecha elige tu app. En <strong>Permisos</strong> agrega <strong>ads_read</strong>. Toca <strong>Generate Access Token</strong> y, cuando Facebook pregunte, marca <strong>todas</strong> tus cuentas publicitarias.</li>
        <li>Para que dure 60 días: toca el ícono <strong>ⓘ</strong> al lado del token → <strong>Abrir en la herramienta del token de acceso</strong> → <strong>Ampliar el token de acceso</strong>. Copia el token largo que aparece abajo.</li>
        <li>Pégalo aquí. Hermes lo guarda cifrado y te avisa una semana antes de que venza.</li>
      </ol>
      <Field label="Token de Meta" hint="Empieza por EAA. No lo compartas con nadie más: es como una llave para leer tus anuncios.">
        <textarea required rows={3} value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" spellCheck={false} className="mono" />
      </Field>
    </FormModal>
  );
}
