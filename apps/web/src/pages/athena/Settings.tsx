// Athena · ajustes: cómo se presenta, qué políticas conoce, qué reglas sigue y qué puede hacer sola.
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useAuth } from '../../auth';
import { api, useApi } from '../../lib/api';
import { Badge, ErrorNote, Field, Loading, PageHero } from '../../components/ui';

interface S { enabled: boolean; assistantName: string; businessAbout: string; tone: string; shippingPolicy: string; paymentPolicy: string; extraRules: string; dataRequest: string; welcomeMessage: string; shippingCost: number; model: string; createOrders: boolean; orderDestination: 'hermes' | 'formulario'; formHomeUrl: string; formOfficeUrl: string; formSeller: string; formPage: string }
interface FormsCheck { forms: { kind: 'domicilio' | 'oficina'; ok: boolean; title: string; problems: string[] }[]; categories: string[]; pages: string[] }
const MODEL_LABEL: Record<string, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5 · el más capaz (recomendado)',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5 · más rápido y económico',
  'claude-haiku-5-5': 'Claude Haiku 5.5 · el más económico',
};

export function AthenaSettings() {
  const { me } = useAuth();
  const canEdit = me!.user.role === 'admin';
  const data = useApi<{ settings: S; aiReady: boolean; hermesActive: boolean; models: string[] }>('/api/athena/settings');
  const forms = useApi<FormsCheck>('/api/athena/forms');
  const line = useApi<Shadow>('/api/athena/shadow', 60_000);
  const [tab, setTab] = useState<'operacion' | 'voz' | 'ventas'>('operacion');
  const [f, setF] = useState<S | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (data.data && !f) setF(data.data.settings);
  }, [data.data, f]);
  if (!data.data || !f) return data.error ? <ErrorNote error={data.error} /> : <Loading />;
  const set = <K extends keyof S>(k: K, v: S[K]) => { setF({ ...f, [k]: v }); setSaved(false); };

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', '/api/athena/settings', f);
      setSaved(true);
      await forms.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHero tone="athena" title="Ajustes de Athena" subtitle="Cómo se presenta, qué sabe de tu operación y hasta dónde puede llegar sola." />
      <div className="chips settings-tabs" role="tablist" aria-label="Secciones de los ajustes">
        {([['operacion', 'En vivo y conexión'], ['voz', 'Qué dice Athena'], ['ventas', 'Ventas y pedidos']] as const).map(([v, label]) => (
          <button key={v} type="button" role="tab" aria-selected={tab === v} onClick={() => setTab(v)}>{label}</button>
        ))}
      </div>

      <div hidden={tab !== 'operacion'} className="stack">
      <div className="grid cols-2">
        <div className="card card-pad stack">
          <div className="row"><h3 className="grow">Inteligencia artificial</h3>{data.data.aiReady ? <Badge tone="ok">Conectada</Badge> : <Badge tone="warn">Sin conectar</Badge>}</div>
          <p className="small muted">
            {data.data.aiReady
              ? 'Athena responde con IA: entiende la pregunta, usa tu catálogo y reglas, y toma los datos del pedido.'
              : 'Mientras no se conecte, Athena funciona en modo básico: repite lo escrito en el catálogo y las políticas y pasa todo lo demás a una persona. La credencial la configura quien administra el servidor (variable ANTHROPIC_API_KEY); no se escribe en esta pantalla.'}
          </p>
        </div>
        <div className="card card-pad stack">
          <div className="row"><h3 className="grow">Línea de WhatsApp</h3>{line.data?.liveEnabled ? <Badge tone="ok">En vivo</Badge> : line.data?.enabled ? <Badge tone="info">Solo lectura</Badge> : <Badge tone="warn">Sin conectar</Badge>}</div>
          <p className="small muted">
            {line.data?.liveEnabled
              ? `Athena les responde a los clientes en la página ${line.data.pageId} de Pancake.`
              : line.data?.enabled
                ? `Athena lee la página ${line.data.pageId} de Pancake pero no le escribe a nadie (modo sombra). Para que responda, enciende «Athena en vivo» aquí abajo.`
                : 'Aún no hay una página de Pancake conectada: Athena solo conversa en las pruebas. Conéctala aquí abajo, en «Modo sombra».'}
          </p>
        </div>
      </div>

      <ShadowCard canEdit={canEdit} />
      </div>

      <form className="card card-pad stack" onSubmit={save} noValidate hidden={tab === 'operacion'}>
        <ErrorNote error={error} />
        {!canEdit && <div className="alert info" role="status">Solo el administrador puede cambiar estos ajustes.</div>}
        <fieldset disabled={!canEdit || busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <div hidden={tab !== 'voz'} className="stack">
          <h3 style={{ margin: 0 }}>Cómo se presenta</h3>
          <div className="row">
            <div className="grow"><Field label="Nombre con el que se presenta"><input required minLength={2} maxLength={40} value={f.assistantName} onChange={(e) => set('assistantName', e.target.value)} /></Field></div>
            <div className="grow" style={{ flex: 2 }}><Field label="Tono" hint="Ej.: cercano, de tú, sin emojis en exceso."><input maxLength={300} value={f.tone} onChange={(e) => set('tone', e.target.value)} /></Field></div>
          </div>
          <Field label="Sobre el negocio" hint="Qué vendes, a quién y qué te diferencia. Athena lo usa para presentarse y orientar al cliente.">
            <textarea rows={3} maxLength={2000} value={f.businessAbout} onChange={(e) => set('businessAbout', e.target.value)} />
          </Field>
          <h3 style={{ margin: 0 }}>Lo que sabe de tu operación</h3>
          <div className="row">
            <div className="grow"><Field label="Envíos" hint="Cobertura, tiempos, costo y transportadora."><textarea rows={4} maxLength={2000} value={f.shippingPolicy} onChange={(e) => set('shippingPolicy', e.target.value)} /></Field></div>
            <div className="grow"><Field label="Pagos" hint="Contraentrega, otros medios, si se puede abrir el paquete."><textarea rows={4} maxLength={1500} value={f.paymentPolicy} onChange={(e) => set('paymentPolicy', e.target.value)} /></Field></div>
          </div>
          <Field label="Reglas" hint="Lo que no debe prometer, cuándo pasar a una persona, cambios y garantías.">
            <textarea rows={4} maxLength={3000} value={f.extraRules} onChange={(e) => set('extraRules', e.target.value)} placeholder="Ej.: No prometas resultados médicos. Si preguntan por ventas al por mayor, pasa a una persona." />
          </Field>
          </div>
          <div hidden={tab !== 'ventas'} className="stack">
          <h3 style={{ margin: 0 }}>Valor del envío</h3>
          <Field label="Costo de envío que paga el cliente" hint="Se suma al valor de los productos: es el total que Athena le dice al cliente y el que registra. Pon 0 si el envío va incluido en el precio.">
            <input type="number" min={0} max={500000} step={100} style={{ maxWidth: 200 }} value={f.shippingCost} onChange={(e) => set('shippingCost', Math.max(0, Math.round(Number(e.target.value) || 0)))} />
          </Field>
          </div>
          <div hidden={tab !== 'voz'} className="stack">
          <h3 style={{ margin: 0 }}>Mensajes fijos</h3>
          <Field label="Mensaje de bienvenida" hint="Si lo escribes, es lo primero que Athena le manda a cada cliente, tal cual está aquí (con emojis y saltos de línea), junto con las fotos del producto. Si lo dejas vacío, saluda a su manera.">
            <textarea rows={7} maxLength={1500} value={f.welcomeMessage ?? ''} onChange={(e) => set('welcomeMessage', e.target.value)} placeholder={'Hola, bienvenido 😊\nTenemos disponible una excelente promoción:\n…\n¿En qué ciudad te ubicas?'} />
          </Field>
          <Field label="Mensaje para pedir los datos" hint="Lo envía de una sola vez cuando el cliente decide comprar. Si lo dejas vacío usa uno por defecto: nombre, ciudad y departamento, dirección, barrio y, si aplica, domicilio u oficina.">
            <textarea rows={6} maxLength={1000} value={f.dataRequest} onChange={(e) => set('dataRequest', e.target.value)} placeholder={'Para dejar tu pedido listo, regálame estos datos:\n\n• Nombre completo\n• Ciudad y departamento\n• Dirección (calle o carrera y número)\n• Barrio y un punto de referencia'} />
          </Field>
          </div>
          <div hidden={tab !== 'ventas'} className="stack">
          <div className="card card-pad stack">
            <h3>A dónde van los pedidos</h3>
            <Field label="Cuando Athena cierra una venta" hint={f.orderDestination === 'formulario' ? 'Llena el formulario de ventas del equipo, igual que una vendedora. El pedido sigue el camino de siempre desde la hoja.' : 'Crea el pedido directamente en Hermes.'}>
              <select value={f.orderDestination} onChange={(e) => set('orderDestination', e.target.value as S['orderDestination'])} style={{ maxWidth: 420 }}>
                <option value="hermes">Crear el pedido en Hermes</option>
                <option value="formulario">Llenar el formulario de Google</option>
              </select>
            </Field>
            {f.orderDestination === 'formulario' && (
              <>
                <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
                  <div className="grow"><Field label="Formulario de País y Bogotá" hint="El enlace que abren las vendedoras para ventas a domicilio."><input maxLength={300} value={f.formHomeUrl} onChange={(e) => set('formHomeUrl', e.target.value)} placeholder="https://forms.gle/…" /></Field></div>
                  <div className="grow"><Field label="Formulario de oficina (opcional)" hint="Para clientes que recogen en una oficina de la transportadora."><input maxLength={300} value={f.formOfficeUrl} onChange={(e) => set('formOfficeUrl', e.target.value)} placeholder="https://forms.gle/…" /></Field></div>
                </div>
                <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
                  <div className="grow"><Field label="Nombre en «Vendedor»" hint="Debe existir como opción en los formularios."><input required maxLength={60} value={f.formSeller} onChange={(e) => set('formSeller', e.target.value)} /></Field></div>
                  <div className="grow">
                    <Field label="Página de sus ventas" hint="La opción de «Página» con la que registra. Se elige de la lista del formulario.">
                      {forms.data?.pages.length ? (
                        <select value={f.formPage} onChange={(e) => set('formPage', e.target.value)}>
                          <option value="">Elegir…</option>
                          {[...new Set([f.formPage, ...forms.data.pages].filter(Boolean))].map((p) => <option key={p} value={p}>{p}</option>)}
                        </select>
                      ) : <input maxLength={80} value={f.formPage} onChange={(e) => set('formPage', e.target.value)} placeholder="Guarda primero el enlace para ver la lista" />}
                    </Field>
                  </div>
                </div>
                {forms.data?.forms.map((x) => (
                  <div key={x.kind} className={`alert ${x.ok ? 'ok' : 'warn'}`} role="status">
                    <strong>{x.kind === 'oficina' ? 'Formulario de oficina' : 'Formulario de País y Bogotá'}{x.title ? ` · ${x.title}` : ''}:</strong>{' '}
                    {x.ok ? 'Athena puede llenarlo.' : <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{x.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
                  </div>
                ))}
                <p className="xs muted" style={{ margin: 0 }}>Las conversaciones de prueba no escriben en el formulario: comprueban que la respuesta sería válida y muestran qué se enviaría.</p>
              </>
            )}
          </div>
          <div className="row">
            <div className="grow">
              <Field label="Modelo de IA"><select value={f.model} onChange={(e) => set('model', e.target.value)}>{data.data.models.map((m) => <option key={m} value={m}>{MODEL_LABEL[m] ?? m}</option>)}</select></Field>
            </div>
            <div className="grow stack" style={{ justifyContent: 'center' }}>
              <label className="check">
                <input type="checkbox" checked={f.createOrders} disabled={!data.data.hermesActive && f.orderDestination !== 'formulario'} onChange={(e) => set('createOrders', e.target.checked)} /> {f.orderDestination === 'formulario' ? 'Athena registra la venta en el formulario cuando el cliente confirma' : 'Athena crea el pedido en Hermes cuando el cliente confirma'}
              </label>
              <span className="xs muted">{data.data.hermesActive ? 'Si lo desmarcas, reúne los datos y le pasa la conversación a una persona para que lo registre.' : 'Tu empresa no tiene Hermes activo: Athena reúne los datos y una persona registra el pedido.'}</span>
            </div>
          </div>
          </div>
        </fieldset>
        {canEdit && <div className="actions"><button className="btn primary" disabled={busy}>{busy ? 'Guardando…' : 'Guardar ajustes'}</button>{saved && <span className="small" style={{ color: 'var(--color-ok)' }}>Guardado.</span>}</div>}
      </form>
    </>
  );
}

interface Shadow { pageId: string; hasToken: boolean; enabled: boolean; since: string | null; checkedAt: string | null; status: string; dailyLimit: number; today: number; total: number; aiReady?: boolean; liveEnabled: boolean; liveOverStaff: boolean; liveSince: string | null; liveFrom: string; liveTo: string; liveToday: number; liveTotal: number }

/** Modo sombra: Athena lee las conversaciones reales de una página y prepara lo que respondería, sin enviar nada. */
function ShadowCard({ canEdit }: { canEdit: boolean }) {
  const state = useApi<Shadow>('/api/athena/shadow', 60_000);
  const [pageId, setPageId] = useState('');
  const [token, setToken] = useState('');
  const [limit, setLimit] = useState(50);
  const [liveFrom, setLiveFrom] = useState('');
  const [liveTo, setLiveTo] = useState('');
  const [overStaff, setOverStaff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const s = state.data;
  useEffect(() => {
    if (s) { setPageId((v) => v || s.pageId); setLimit(s.dailyLimit); setLiveFrom((v) => v || s.liveFrom); setLiveTo((v) => v || s.liveTo); setOverStaff(s.liveOverStaff); }
  }, [s]);
  if (!s) return state.error ? <ErrorNote error={state.error} /> : null;

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setToken('');
      setNotice(done);
      await state.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const save = (enabled: boolean) => run(() => api('PUT', '/api/athena/shadow', { pageId: pageId.trim(), ...(token.trim() ? { token: token.trim() } : {}), enabled, dailyLimit: limit }), enabled ? 'Modo sombra encendido. Las conversaciones nuevas de esa página aparecerán en Conversaciones → Sombra.' : 'Modo sombra apagado.');

  const setLive = (enabled: boolean) => {
    if (enabled && !s.liveEnabled && !window.confirm('Athena va a responderles de verdad a los clientes por WhatsApp y a registrar las ventas en el formulario. Toma los chats nuevos desde ahora y los de las últimas 2 horas que nadie ha respondido. ¿La enciendes?')) return;
    void run(() => api('PUT', '/api/athena/live', { enabled, from: liveFrom, to: liveTo, overStaff }), enabled ? (s.liveEnabled ? 'Cambios guardados.' : 'Athena en vivo encendida. Las conversaciones nuevas aparecen en Conversaciones.') : 'Athena en vivo apagada: ya no responde.');
  };

  return (
    <>
    <div className="card card-pad stack">
      <div className="row"><h3 className="grow">Modo sombra</h3>{s.enabled ? <Badge tone="ok">Encendido</Badge> : <Badge tone="plain">Apagado</Badge>}</div>
      <p className="small muted" style={{ margin: 0 }}>
        Athena lee las conversaciones reales de una página de Pancake y prepara la respuesta que daría, <strong>sin enviarla</strong>: no le escribe al cliente, no toca Pancake y no registra ventas.
        Sirve para comparar lo que diría con lo que respondió tu equipo. Solo entran conversaciones que empiecen después de encenderlo.
      </p>
      <ErrorNote error={error} />
      {notice && <div className="alert ok" role="status">{notice}</div>}
      <fieldset disabled={!canEdit || busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div className="grow"><Field label="Identificador de la página en Pancake" hint="Ej.: waba_1133695733166225. Está en Pancake → Configuración de la página."><input maxLength={80} value={pageId} onChange={(e) => setPageId(e.target.value)} /></Field></div>
          <div className="grow"><Field label="Token de esa página" hint={s.hasToken ? 'Ya hay uno guardado. Déjalo vacío para conservarlo.' : 'Se guarda cifrado y no se vuelve a mostrar.'}><input type="password" autoComplete="off" maxLength={500} value={token} onChange={(e) => setToken(e.target.value)} placeholder={s.hasToken ? '••••••••' : ''} /></Field></div>
          <Field label="Conversaciones nuevas por día" hint="Tope para controlar el gasto de la IA."><input type="number" min={1} max={500} style={{ width: 120 }} value={limit} onChange={(e) => setLimit(Math.max(1, Math.min(500, Math.round(Number(e.target.value) || 1))))} /></Field>
        </div>
      </fieldset>
      {s.enabled && <p className="small" style={{ margin: 0 }}>Hoy: <strong>{s.today}</strong> de {s.dailyLimit} conversaciones · {s.total} en total. {s.status}</p>}
      {canEdit ? (
        <div className="actions">
          {s.enabled
            ? <><button type="button" className="btn" disabled={busy} onClick={() => void save(true)}>Guardar cambios</button><button type="button" className="btn danger" disabled={busy} onClick={() => void save(false)}>Apagar</button></>
            : <button type="button" className="btn primary" disabled={busy || !pageId.trim() || (!token.trim() && !s.hasToken)} onClick={() => void save(true)}>Encender modo sombra</button>}
          {s.enabled && <button type="button" className="btn" disabled={busy} onClick={() => void run(() => api('POST', '/api/athena/shadow/poll', {}), 'Página consultada.')}>Consultar ahora</button>}
        </div>
      ) : <div className="alert info" role="status">Solo el administrador puede encender o apagar el modo sombra.</div>}
    </div>

    <div className="card card-pad stack">
      <div className="row"><h3 className="grow">Athena en vivo</h3>{s.liveEnabled ? <Badge tone="ok">Respondiendo</Badge> : <Badge tone="plain">Apagada</Badge>}</div>
      <p className="small muted" style={{ margin: 0 }}>
        Athena <strong>les responde de verdad a los clientes</strong> por WhatsApp en la página conectada arriba, manda las fotos y registra las ventas. Toma las conversaciones que empiecen después de encenderla, las de las últimas 2 horas que nadie del equipo haya respondido, y a los clientes antiguos que vuelvan a escribir después de más de un día.
        Si alguien del equipo responde un chat desde Pancake, Athena se aparta de ese chat. Cuando pasa uno a una persona, lo deja como no leído en Pancake y en «Te esperan».
      </p>
      {!s.enabled && <div className="alert info" role="status">Primero conecta la página y enciende el modo sombra: de ahí lee Athena las conversaciones.</div>}
      <fieldset disabled={!canEdit || busy || !s.enabled} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <Field label="Toma chats nuevos desde" hint="Opcional. Ej.: 22:00"><input type="time" value={liveFrom} onChange={(e) => setLiveFrom(e.target.value)} /></Field>
          <Field label="Hasta" hint="Ej.: 06:00. Vacío = todo el día."><input type="time" value={liveTo} onChange={(e) => setLiveTo(e.target.value)} /></Field>
        </div>
      </fieldset>
      <label className="switch" style={{ alignItems: 'flex-start' }}>
        <input type="checkbox" role="switch" checked={overStaff} disabled={!canEdit || busy || !s.enabled} onChange={(e) => setOverStaff(e.target.checked)} />
        <span className="switch-track" aria-hidden="true" />
        <span className="small"><strong>Atender todos los chats de la línea</strong><br /><span className="muted">Apagado (lo normal): Athena solo toma chats nuevos y se aparta si una vendedora responde desde Pancake. Encendido: toma cualquier chat donde el cliente esté esperando respuesta, aunque haya empezado antes o lo llevara una vendedora, y sigue respondiendo aunque una vendedora escriba. Úsalo para pruebas: si una vendedora y Athena atienden el mismo chat, el cliente puede recibir dos respuestas. Guarda para aplicar.</span></span>
      </label>
      <p className="small muted" style={{ margin: 0 }}>Fuera de ese horario los chats nuevos siguen en sombra (Athena no les escribe); los que ya venía atendiendo los sigue atendiendo. El tope diario es el mismo de arriba.</p>
      {s.liveEnabled && <p className="small" style={{ margin: 0 }}>Hoy: <strong>{s.liveToday}</strong> de {s.dailyLimit} conversaciones en vivo · {s.liveTotal} en total.</p>}
      {canEdit ? (
        <div className="actions">
          {s.liveEnabled
            ? <><button type="button" className="btn" disabled={busy} onClick={() => setLive(true)}>Guardar cambios</button><button type="button" className="btn danger" disabled={busy} onClick={() => setLive(false)}>Apagar Athena en vivo</button></>
            : <button type="button" className="btn primary" disabled={busy || !s.enabled} onClick={() => setLive(true)}>Encender Athena en vivo</button>}
        </div>
      ) : <div className="alert info" role="status">Solo el administrador puede encender o apagar Athena en vivo.</div>}
    </div>
    </>
  );
}
