// Athena · ajustes: cómo se presenta, qué políticas conoce, qué reglas sigue y qué puede hacer sola.
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useAuth } from '../../auth';
import { api, useApi } from '../../lib/api';
import { Badge, ErrorNote, Field, Loading, PageHero } from '../../components/ui';

interface S { enabled: boolean; assistantName: string; businessAbout: string; tone: string; shippingPolicy: string; paymentPolicy: string; extraRules: string; dataRequest: string; welcomeMessage: string; dailyBudgetUsd: number; replyWaitSeconds: number | null; shippingCost: number; shippingCostBogota: number | null; model: string; boostEnabled: boolean; boostDailyLimit: number; createOrders: boolean; orderDestination: 'hermes' | 'formulario'; formHomeUrl: string; formOfficeUrl: string; formSeller: string; formPage: string; formHomeSheetUrl: string; formOfficeSheetUrl: string }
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
  const lineList = useApi<{ lines: Line[] }>('/api/athena/lines', 60_000);
  const health = useApi<Health>('/api/athena/health', 60_000);
  const liveLines = lineList.data?.lines.filter((l) => l.liveEnabled).length ?? 0;
  const readLines = lineList.data?.lines.filter((l) => l.enabled).length ?? 0;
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
      {health.data?.warnings.map((w) => <div key={w} className="alert danger" role="alert"><strong>Atención.</strong> {w}</div>)}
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
          <div className="row"><h3 className="grow">WhatsApp</h3>{liveLines ? <Badge tone="ok">{liveLines} en vivo</Badge> : readLines ? <Badge tone="info">Solo lectura</Badge> : <Badge tone="warn">Sin conectar</Badge>}</div>
          <p className="small muted">
            {liveLines
              ? `Athena les responde a los clientes en ${liveLines} de ${lineList.data?.lines.length} línea(s). Se manejan aquí abajo.`
              : readLines
                ? 'Athena lee las líneas conectadas pero no le escribe a nadie (modo sombra). Para que responda, enciende «Responder en vivo» en la línea.'
                : 'Aún no hay líneas conectadas: Athena solo conversa en las pruebas. Agrégalas aquí abajo.'}
          </p>
        </div>
      </div>

      <SpeedCard />
      <FollowupsCard canEdit={canEdit} />
      <LinesSection canEdit={canEdit} pages={forms.data?.pages ?? []} />
      <AlertsCard canEdit={canEdit} lines={lineList.data?.lines ?? []} />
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
          <Field label="Costo de envío en Bogotá (opcional)" hint="Solo si en Bogotá se cobra distinto. Athena usa este valor cuando la ciudad del cliente es Bogotá y el de arriba para el resto del país. Vacío = el mismo valor para todas las ciudades.">
            <input type="number" min={0} max={500000} step={100} style={{ maxWidth: 200 }} placeholder="Igual al de arriba" value={f.shippingCostBogota ?? ''} onChange={(e) => set('shippingCostBogota', e.target.value === '' ? null : Math.max(0, Math.round(Number(e.target.value) || 0)))} />
          </Field>
          </div>
          <div hidden={tab !== 'voz'} className="stack">
          <h3 style={{ margin: 0 }}>Mensajes fijos</h3>
          <Field label="Mensaje de bienvenida general" hint="Es lo primero que Athena le manda a todo cliente, tal cual está aquí (con emojis y saltos de línea). Va primero que la bienvenida de cualquier producto del catálogo, así que no nombres aquí un producto ni un precio. Si lo dejas vacío, Athena usa la bienvenida de cada producto del catálogo y, si el producto no tiene, saluda a su manera.">
            <textarea rows={7} maxLength={1500} value={f.welcomeMessage ?? ''} onChange={(e) => set('welcomeMessage', e.target.value)} placeholder={'Hola, bienvenido 😊\nTenemos disponible una excelente promoción:\n…\n¿En qué ciudad te ubicas?'} />
          </Field>
          <Field label="Mensaje para pedir los datos" hint="Lo envía de una sola vez cuando el cliente decide comprar. Si lo dejas vacío usa uno por defecto: nombre, ciudad y departamento, dirección, barrio y, si aplica, domicilio u oficina.">
            <textarea rows={6} maxLength={1000} value={f.dataRequest} onChange={(e) => set('dataRequest', e.target.value)} placeholder={'Para dejar tu pedido listo, regálame estos datos:\n\n• Nombre completo\n• Ciudad y departamento\n• Dirección (calle o carrera y número)\n• Barrio y un punto de referencia'} />
          </Field>
          </div>
          <div hidden={tab !== 'ventas'} className="stack">
          <h3 style={{ margin: 0 }}>Gasto de la IA</h3>
          <Field label="Límite de gasto diario de la IA (en dólares)" hint="Cuando el gasto estimado del día llega a este valor, Athena deja de responder y pasa los chats a una persona hasta el otro día. Te avisa al llegar al 80 %. Pon 0 para no tener límite.">
            <input type="number" min={0} max={100000} step={1} style={{ maxWidth: 200 }} value={f.dailyBudgetUsd ?? 0} onChange={(e) => set('dailyBudgetUsd', Math.max(0, Number(e.target.value) || 0))} />
          </Field>
          {health.data && <p className="small" style={{ margin: 0 }}>Hoy va en <strong>US${health.data.spendTodayUsd.toFixed(2)}</strong>{health.data.budgetUsd > 0 ? ` de US$${health.data.budgetUsd.toFixed(2)}` : ' (sin límite)'}. <span className="muted">Es un estimado según lo que consumió cada respuesta; la cifra exacta es la de tu cuenta de Anthropic.</span></p>}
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
                  <div className="grow"><Field label="Hoja de respuestas de País y Bogotá (opcional)" hint="El enlace de la hoja de cálculo donde caen las ventas, copiado estando en la pestaña de respuestas. Antes de registrar, Athena mira si ese celular ya tiene un pedido de los últimos 7 días; si lo tiene, no sube otro y le pasa el chat a una persona. La hoja debe estar compartida como «Cualquier persona con el enlace: lector»."><input maxLength={300} value={f.formHomeSheetUrl} onChange={(e) => set('formHomeSheetUrl', e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" /></Field></div>
                  <div className="grow"><Field label="Hoja de respuestas de oficina (opcional)" hint="La misma comprobación para las ventas que se recogen en oficina."><input maxLength={300} value={f.formOfficeSheetUrl} onChange={(e) => set('formOfficeSheetUrl', e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" /></Field></div>
                </div>
                <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
                  <div className="grow"><Field label="Nombre en «Vendedor»" hint="Debe existir como opción en los formularios."><input required maxLength={60} value={f.formSeller} onChange={(e) => set('formSeller', e.target.value)} /></Field></div>
                  <div className="grow">
                    <Field label="Página para productos sin página" hint="Solo se usa cuando el producto vendido no tiene una página propia en el catálogo. Lo normal es que cada producto tenga la suya.">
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
              <Field label="Modelo de IA" hint="Es lo que más cambia el tiempo de respuesta: Sonnet contesta más rápido y cuesta la mitad; Opus sigue mejor las reglas."><select value={f.model} onChange={(e) => set('model', e.target.value)}>{data.data.models.map((m) => <option key={m} value={m}>{MODEL_LABEL[m] ?? m}</option>)}</select></Field>
              <label className="check">
                <input type="checkbox" checked={!!f.boostEnabled} disabled={f.model !== 'claude-haiku-5-5'} onChange={(e) => set('boostEnabled', e.target.checked)} /> Subir a Sonnet en los chats difíciles
              </label>
              <p className="xs muted" style={{ margin: 0 }}>Solo aplica si el modelo de arriba es Haiku. Cuando el cliente está molesto o Athena se enreda dos veces seguidas con los datos del pedido, ese mensaje lo responde Sonnet y el siguiente vuelve a Haiku. Cuesta más por mensaje, por eso tiene tope.</p>
              {!!f.boostEnabled && f.model === 'claude-haiku-5-5' && (
                <Field label="Máximo de mensajes al día con Sonnet">
                  <input type="number" min={1} max={5000} step={1} style={{ maxWidth: 200 }} value={f.boostDailyLimit ?? 50} onChange={(e) => set('boostDailyLimit', Math.max(1, Math.min(5000, Math.round(Number(e.target.value) || 1))))} />
                </Field>
              )}
              <Field label="Espera antes de responder (segundos)" hint="Athena espera este tiempo por si el cliente manda varios mensajes seguidos, y así contesta una sola vez. De 1 a 10. Vacío = 2,5. Aplica en las líneas que tienen pegada la dirección de avisos en Pancake.">
                <input type="number" min={1} max={10} step={0.5} style={{ maxWidth: 200 }} placeholder="2.5" value={f.replyWaitSeconds ?? ''} onChange={(e) => set('replyWaitSeconds', e.target.value === '' ? null : Math.max(1, Math.min(10, Number(e.target.value) || 1)))} />
              </Field>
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

interface Health { spendTodayUsd: number; budgetUsd: number; overBudget: boolean; lines: { id: string; name: string; problem: string }[]; warnings: string[] }
interface Line { id: string; name: string; pageId: string; hasToken: boolean; enabled: boolean; since: string | null; checkedAt: string | null; status: string; dailyLimit: number; today: number; total: number; liveEnabled: boolean; liveOverStaff: boolean; liveSince: string | null; liveFrom: string; liveTo: string; liveToday: number; liveTotal: number; welcomeMessage: string; formPage: string; formPages: string[]; skipHermes: boolean; quietTag: string; sweepTimes: string[]; sweepStatus: string; adsBackfill: string; onlyProducts: string[]; adsOnly: boolean; adChats: number; webhookUrl: string | null; webhookAt: string | null }

/** Las líneas de WhatsApp que atiende Athena: cada una con su conexión, su modo y su mensaje de bienvenida. */
function LinesSection({ canEdit, pages }: { canEdit: boolean; pages: string[] }) {
  const state = useApi<{ lines: Line[] }>('/api/athena/lines', 60_000);
  const problems = useApi<Health>('/api/athena/health', 60_000).data?.lines ?? [];
  const [adding, setAdding] = useState(false);
  const products = (useApi<{ products: { id: string; name: string; active: boolean }[] }>('/api/athena/products').data?.products ?? []).filter((p) => p.active);
  if (!state.data) return state.error ? <ErrorNote error={state.error} /> : <Loading />;
  const lines = state.data.lines;
  return (
    <div className="stack">
      <div className="card card-pad stack">
        <div className="row">
          <h3 className="grow">Líneas de WhatsApp</h3>
          {canEdit && !adding && <button type="button" className="btn primary sm" onClick={() => setAdding(true)}>Agregar línea</button>}
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Cada línea es un WhatsApp de Pancake. Primero se conecta en <strong>sombra</strong> (Athena lee y prepara respuestas sin enviarlas) y después se pasa a <strong>en vivo</strong> (les responde de verdad a los clientes).
          Cada una se prende y se apaga por separado, y vende solo los productos que le asignes en el catálogo.
        </p>
        {!lines.length && !adding && <div className="alert info" role="status">Aún no hay líneas conectadas. Pulsa «Agregar línea» y pega el identificador y el token de la página de Pancake.</div>}
      </div>
      {lines.map((l) => <LineCard key={l.id} line={l} problem={problems.find((p) => p.id === l.id)?.problem} canEdit={canEdit} pages={pages} products={products} open={lines.length === 1 || problems.some((p) => p.id === l.id)} onChanged={async () => { await state.reload(); }} />)}
      {adding && <LineCard line={null} canEdit={canEdit} pages={pages} products={products} open onChanged={async () => { setAdding(false); await state.reload(); }} onCancel={() => setAdding(false)} />}
    </div>
  );
}

function LineCard({ line, problem, canEdit, pages, products, open, onChanged, onCancel }: { problem?: string; line: Line | null; canEdit: boolean; pages: string[]; products: { id: string; name: string }[]; open: boolean; onChanged: () => Promise<void>; onCancel?: () => void }) {
  const [f, setF] = useState({
    name: line?.name ?? '', pageId: line?.pageId ?? '', token: '', dailyLimit: line?.dailyLimit ?? 50, enabled: line?.enabled ?? true, liveEnabled: line?.liveEnabled ?? false,
    from: line?.liveFrom ?? '', to: line?.liveTo ?? '', overStaff: line?.liveOverStaff ?? false, formPages: line?.formPages ?? [] as string[], skipHermes: line?.skipHermes ?? false, quietTag: line?.quietTag ?? '', adsOnly: line?.adsOnly ?? false, onlyProducts: line?.onlyProducts ?? [] as string[],
    sweep: (line?.sweepTimes ?? []).join(', '),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pageFilter, setPageFilter] = useState('');
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => { setF({ ...f, [k]: v }); setNotice(null); };

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setF((x) => ({ ...x, token: '' }));
      setNotice(done);
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  /** Las horas del barrido escritas a mano («6, 10:00, 14»), en formato 06:00. null = alguna no se entiende. */
  const sweepTimes = (() => {
    const out: string[] = [];
    for (const raw of f.sweep.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)) {
      const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(raw);
      if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) return null;
      out.push(`${m[1].padStart(2, '0')}:${m[2] ?? '00'}`);
    }
    return out;
  })();
  function save() {
    if (!sweepTimes) { setError('Escribe las horas del barrido así: 06:00, 10:00, 14:00'); return; }
    if (f.liveEnabled && !line?.liveEnabled && !window.confirm(`Athena va a responderles de verdad a los clientes de «${f.name || f.pageId}» por WhatsApp y a registrar las ventas. Toma los chats nuevos desde ahora y los de las últimas 2 horas que nadie ha respondido. ¿La enciendes?`)) return;
    const body = { name: f.name.trim(), pageId: f.pageId.trim(), ...(f.token.trim() ? { token: f.token.trim() } : {}), dailyLimit: f.dailyLimit, enabled: f.enabled || f.liveEnabled, liveEnabled: f.liveEnabled, from: f.from, to: f.to, overStaff: f.overStaff, formPages: f.formPages, skipHermes: f.skipHermes, quietTag: f.quietTag.trim(), adsOnly: f.adsOnly, onlyProducts: f.onlyProducts, sweepTimes };
    void run(() => (line ? api('PUT', `/api/athena/lines/${line.id}`, body) : api('POST', '/api/athena/lines', body)), line ? 'Cambios guardados.' : 'Línea conectada.');
  }
  function remove() {
    if (!line || !window.confirm(`¿Quitar la línea «${line.name || line.pageId}»? Athena deja de leerla y de responder ahí. Sus conversaciones se conservan.`)) return;
    void run(() => api('DELETE', `/api/athena/lines/${line.id}`), 'Línea quitada.');
  }
  const badge = problem ? <Badge tone="danger">Caída</Badge> : line?.liveEnabled ? <Badge tone="ok">En vivo</Badge> : line?.enabled ? <Badge tone="info">Sombra</Badge> : line?.adsOnly ? <Badge tone="info">Solo anuncios</Badge> : line ? <Badge tone="plain">Apagada</Badge> : <Badge tone="warn">Nueva</Badge>;

  return (
    <details className="card line-card" open={open}>
      <summary className="row">
        <strong className="grow">{line ? (line.name || line.pageId) : 'Nueva línea'}</strong>
        {line && <span className="xs muted">{line.pageId}</span>}
        {line?.liveEnabled && <span className="xs muted">hoy {line.liveToday} de {line.dailyLimit}</span>}
        {badge}
      </summary>
      <div className="card-pad stack">
        {problem && <div className="alert danger" role="alert"><strong>Esta línea no se está leyendo.</strong> {problem} Revisa que el token de Pancake siga vigente (pégalo de nuevo y guarda) o pulsa «Consultar ahora».</div>}
        <ErrorNote error={error} />
        {notice && <div className="alert ok" role="status">{notice}</div>}
        <fieldset disabled={!canEdit || busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div className="grow"><Field label="Nombre de la línea" hint="Para reconocerla: «Bóxer», «Zafiro», «Veluna»…"><input maxLength={60} value={f.name} onChange={(e) => set('name', e.target.value)} /></Field></div>
            <div className="grow"><Field label="Identificador de la página en Pancake" hint="Ej.: waba_1133695733166225."><input maxLength={80} value={f.pageId} onChange={(e) => set('pageId', e.target.value)} /></Field></div>
            <div className="grow"><Field label="Token de esa página" hint={line?.hasToken ? 'Ya hay uno guardado. Déjalo vacío para conservarlo.' : 'Se guarda cifrado y no se vuelve a mostrar.'}><input type="password" autoComplete="off" maxLength={500} value={f.token} onChange={(e) => set('token', e.target.value)} placeholder={line?.hasToken ? '••••••••' : ''} /></Field></div>
          </div>
          <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start', gap: 24 }}>
            <label className="switch" title="Athena solo anota desde qué anuncio llega cada cliente, para que los asignes en el catálogo. No prepara respuestas, así que no gasta IA, y no guarda las conversaciones.">
              <input type="checkbox" role="switch" checked={f.adsOnly} onChange={(e) => set('adsOnly', e.target.checked)} />
              <span className="switch-track" aria-hidden="true" /><span className="small"><strong>Solo leer anuncios</strong> (no gasta IA)</span>
            </label>
            <label className="switch" title="Athena lee la línea y prepara lo que respondería, sin enviarlo.">
              <input type="checkbox" role="switch" checked={f.enabled || f.liveEnabled} disabled={f.liveEnabled} onChange={(e) => set('enabled', e.target.checked)} />
              <span className="switch-track" aria-hidden="true" /><span className="small"><strong>Leer la línea</strong> (sombra)</span>
            </label>
            <label className="switch" title="Athena les responde de verdad a los clientes de esta línea.">
              <input type="checkbox" role="switch" checked={f.liveEnabled} onChange={(e) => set('liveEnabled', e.target.checked)} />
              <span className="switch-track" aria-hidden="true" /><span className="small"><strong>Responder en vivo</strong></span>
            </label>
            <label className="switch" title="Toma cualquier chat donde el cliente esté esperando, aunque haya empezado antes o lo llevara una vendedora, y sigue respondiendo aunque una vendedora escriba.">
              <input type="checkbox" role="switch" checked={f.overStaff} onChange={(e) => set('overStaff', e.target.checked)} />
              <span className="switch-track" aria-hidden="true" /><span className="small"><strong>Atender todos los chats</strong> de la línea</span>
            </label>
            <label className="switch" title="En esta línea Athena no atiende a quien tiene un pedido en curso en Hermes o recibió un mensaje de Hermes en los últimos 7 días: esos chats son de despachos, no de ventas. En la página por la que escribe Hermes esto aplica siempre.">
              <input type="checkbox" role="switch" checked={f.skipHermes} onChange={(e) => set('skipHermes', e.target.checked)} />
              <span className="switch-track" aria-hidden="true" /><span className="small"><strong>Línea de despachos</strong>: no tocar clientes con pedido en curso</span>
            </label>
          </div>
          <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <Field label="Toma chats nuevos desde" hint="Opcional. Ej.: 22:00"><input type="time" value={f.from} onChange={(e) => set('from', e.target.value)} /></Field>
            <Field label="Hasta" hint="Vacío = todo el día."><input type="time" value={f.to} onChange={(e) => set('to', e.target.value)} /></Field>
            <Field label="No responder a chats con la etiqueta" hint="Opcional. Ej.: venta. Athena no les escribe; si es un reclamo, lo deja en «Te toca».">
              <input value={f.quietTag} maxLength={60} placeholder="Etiqueta de Pancake" style={{ width: 200 }} onChange={(e) => set('quietTag', e.target.value)} />
            </Field>
            <Field label="Barrido de chats sin responder" hint="Horas en que Athena retoma los chats donde el cliente lleva más de 30 minutos esperando y nadie le contestó (hasta 23 horas atrás). Ej.: 06:00, 10:00, 14:00, 18:00, 22:00. Vacío = sin barrido.">
              <input value={f.sweep} maxLength={120} placeholder="06:00, 10:00, 14:00" style={{ width: 260 }} onChange={(e) => set('sweep', e.target.value)} />
            </Field>
            <Field label="Chats nuevos por día" hint="Tope para controlar el gasto."><input type="number" min={1} max={5000} style={{ width: 120 }} value={f.dailyLimit} onChange={(e) => set('dailyLimit', Math.max(1, Math.min(500, Math.round(Number(e.target.value) || 1))))} /></Field>
          </div>
          <div className="field" role="group" aria-label="Páginas que atiende esta línea">
            <span>Páginas que atiende esta línea (opcional){f.formPages.length ? ` · ${f.formPages.length} marcada${f.formPages.length === 1 ? '' : 's'}` : ''}</span>
            {pages.length ? (
              <>
                {pages.length > 12 && <input value={pageFilter} onChange={(e) => setPageFilter(e.target.value)} placeholder="Buscar una página…" aria-label="Buscar una página" style={{ maxWidth: 320 }} />}
                <div className="page-picker">
                  {[...new Set([...f.formPages, ...pages])].filter((p) => f.formPages.includes(p) || p.toLowerCase().includes(pageFilter.trim().toLowerCase())).map((p) => (
                    <label key={p} className={`page-chip${f.formPages.includes(p) ? ' on' : ''}`}>
                      <input type="checkbox" checked={f.formPages.includes(p)} onChange={(e) => set('formPages', e.target.checked ? [...f.formPages, p] : f.formPages.filter((x) => x !== p))} /> {p}
                    </label>
                  ))}
                </div>
              </>
            ) : <input value={f.formPages.join(', ')} onChange={(e) => set('formPages', e.target.value.split(',').map((x) => x.trim()).filter(Boolean))} placeholder="Opcional. Sin formularios, esta línea ofrece todo el catálogo" />}
            <span className="xs muted">
              Marca todas las páginas del formulario que se venden por este WhatsApp. Athena ofrece en esta línea <strong>solo los productos del catálogo que tengan una de esas páginas</strong>, y registra cada venta con la página de su producto.
              En el catálogo, a cada producto se le pone su página en «Página en el formulario de ventas».
            </span>
            {!f.formPages.length && <span className="xs" style={{ color: 'var(--color-warn, #b45309)' }}>Sin páginas marcadas, esta línea ofrece <strong>todo el catálogo</strong>. Marca las suyas antes de ponerla a responder.</span>}
          </div>
          {products.length > 0 && (
            <div className="field" role="group" aria-label="Productos que Athena responde en esta línea">
              <span>Athena responde solo estos productos (opcional){f.onlyProducts.length ? ` · ${f.onlyProducts.length} marcado${f.onlyProducts.length === 1 ? '' : 's'}` : ''}</span>
              <div className="page-picker">
                {products.map((p) => (
                  <label key={p.id} className={`page-chip${f.onlyProducts.includes(p.id) ? ' on' : ''}`}>
                    <input type="checkbox" checked={f.onlyProducts.includes(p.id)} onChange={(e) => set('onlyProducts', e.target.checked ? [...f.onlyProducts, p.id] : f.onlyProducts.filter((x) => x !== p.id))} /> {p.name}
                  </label>
                ))}
              </div>
              <span className="xs muted">
                Sin marcar ninguno, Athena responde todos los chats de la línea. Si marcas algunos, Athena responde <strong>solo los chats que llegan por el anuncio de esos productos</strong> y el resto se lo deja al vendedor en Pancake:
                los de otros productos, los que llegan sin anuncio y los de un anuncio que no esté asignado. Los anuncios se asignan en Catálogo y respuestas → Anuncios.
              </span>
            </div>
          )}
        </fieldset>
        {line?.webhookUrl && (
          <div className="field">
            <span>Avisos de Pancake (para que Athena responda al instante)</span>
            <div className="row" style={{ gap: 8 }}>
              <input readOnly value={line.webhookUrl} onFocus={(e) => e.target.select()} aria-label="Dirección de avisos de esta línea" style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }} />
              <button type="button" className="btn sm" onClick={() => { void navigator.clipboard?.writeText(line.webhookUrl!).then(() => setNotice('Dirección copiada.')); }}>Copiar</button>
            </div>
            <span className="xs muted">
              {line.webhookAt && Date.now() - new Date(line.webhookAt).getTime() < 10 * 60_000
                ? <><strong style={{ color: 'var(--color-ok)' }}>Pancake está avisando.</strong> Athena lee cada chat apenas llega el mensaje.</>
                : line.webhookAt
                  ? 'Hace rato no llega un aviso de Pancake: mientras tanto Athena consulta la línea cada 5 segundos.'
                  : 'Aún no ha llegado ningún aviso: Athena consulta la línea cada 5 segundos. Para que sea al instante, pega esta dirección en Pancake → configuración de esa página → Webhook. No la compartas: quien la tenga puede hacer que Athena lea la línea.'}
            </span>
          </div>
        )}
        {line?.adsOnly && !line.enabled && <p className="small" style={{ margin: 0 }}>Recolectando anuncios: <strong>{line.adChats}</strong> chat{line.adChats === 1 ? '' : 's'} llegaron por anuncio. Se asignan en Catálogo y respuestas → Anuncios. {line.status}</p>}
        {line && (line.enabled || line.liveEnabled) && <p className="small" style={{ margin: 0 }}>{line.liveEnabled ? <>En vivo hoy: <strong>{line.liveToday}</strong> de {line.dailyLimit} · {line.liveTotal} en total. </> : <>En sombra hoy: <strong>{line.today}</strong> de {line.dailyLimit} · {line.total} en total. </>}{line.status}</p>}
        {line?.adsBackfill && <p className="small" style={{ margin: 0 }}>{line.adsBackfill}</p>}
        {line?.liveEnabled && line.sweepStatus && <p className="small" style={{ margin: 0 }}>Último barrido · {line.sweepStatus}</p>}
        {canEdit ? (
          <div className="actions">
            <button type="button" className="btn primary" disabled={busy || !f.pageId.trim() || (!f.token.trim() && !line?.hasToken)} onClick={save}>{line ? 'Guardar cambios' : 'Conectar línea'}</button>
            {(line?.enabled || line?.adsOnly) && <button type="button" className="btn" disabled={busy} onClick={() => void run(() => api('POST', '/api/athena/shadow/poll', { lineId: line.id }), 'Línea consultada.')}>Consultar ahora</button>}
            {(line?.enabled || line?.adsOnly) && <button type="button" className="btn" disabled={busy || line.adsBackfill.startsWith('Leyendo')} title="Anota de qué anuncio llegó cada chat de esta línea en los últimos 7 días, para que esos anuncios salgan en el catálogo. No gasta IA." onClick={() => void run(() => api('POST', `/api/athena/lines/${line.id}/ads-backfill`), 'Leyendo los anuncios de los últimos 7 días: tarda uno o dos minutos.')}>Leer anuncios de 7 días</button>}
            {line?.liveEnabled && <button type="button" className="btn" disabled={busy} title="Athena retoma ya los chats de esta línea donde el cliente quedó esperando respuesta." onClick={() => void run(() => api('POST', `/api/athena/lines/${line.id}/sweep`), 'Barrido hecho: mira abajo qué retomó.')}>Barrer ahora</button>}
            {line && <button type="button" className="btn danger" disabled={busy} onClick={remove}>Quitar línea</button>}
            {!line && onCancel && <button type="button" className="btn" disabled={busy} onClick={onCancel}>Cancelar</button>}
          </div>
        ) : <div className="alert info" role="status">Solo el administrador puede cambiar las líneas.</div>}
      </div>
    </details>
  );
}

/** Avisos por WhatsApp: a quién se le escribe cuando una línea se cae o se alcanza el límite de gasto. */
interface SpeedSlice { replies: number; total: number; wait: number; ai: number; send: number; late: number }
interface SpeedRow { name: string; lineId: string | null; today: SpeedSlice; hour: SpeedSlice }
const secs = (n: number) => (n >= 90 ? `${Math.floor(n / 60)} min ${Math.round(n % 60)} s` : `${Math.round(n)} s`);

/** Cuánto tarda Athena en responderle al cliente en vivo, y en qué se va ese tiempo. */
interface Followups { enabled: boolean; from: string; to: string; steps: { minutes: number; text: string }[]; stats: { sent: number; answered: number } }

/** Retomas: mensajes fijos para el cliente que dejó de responder. */
function FollowupsCard({ canEdit }: { canEdit: boolean }) {
  const state = useApi<Followups>('/api/athena/followups');
  const [f, setF] = useState<Followups | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (state.data) setF(state.data); }, [state.data]);
  if (!f) return null;
  const change = (patch: Partial<Followups>) => { setF({ ...f, ...patch }); setSaved(false); };
  const step = (i: number, patch: Partial<{ minutes: number; text: string }>) => change({ steps: f.steps.map((s, n) => (n === i ? { ...s, ...patch } : s)) });
  const time = (m: number) => (m % 60 === 0 ? `${m / 60} hora${m === 60 ? '' : 's'}` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
  async function save() {
    if (!f) return;
    setBusy(true);
    setError(null);
    try {
      setF(await api<Followups>('PUT', '/api/athena/followups', { enabled: f.enabled, from: f.from, to: f.to, steps: f.steps.map((s) => ({ minutes: Math.round(Number(s.minutes) || 0), text: s.text.trim() })) }));
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card card-pad stack">
      <div className="row">
        <h3 className="grow">Retomas</h3>
        {f.stats.sent > 0 && <span className="xs muted">Últimas 24 horas: {f.stats.sent} enviada{f.stats.sent === 1 ? '' : 's'} · {f.stats.answered} respondida{f.stats.answered === 1 ? '' : 's'}</span>}
        <Badge tone={f.enabled ? 'ok' : 'plain'}>{f.enabled ? 'Encendidas' : 'Apagadas'}</Badge>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Cuando un cliente deja de responder, Athena le vuelve a escribir con el mensaje que pongas aquí. Solo en los chats en vivo que ella lleva, sin pedido registrado y donde ella fue la última en escribir.
        Si el cliente responde, Athena sigue la conversación normal y las retomas empiezan de cero. Después de 23 horas sin que el cliente escriba ya no se le retoma, porque WhatsApp no deja.
      </p>
      <ErrorNote error={error} />
      <fieldset disabled={!canEdit || busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start', gap: 24 }}>
          <label className="switch">
            <input type="checkbox" role="switch" checked={f.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
            <span className="switch-track" aria-hidden="true" /><span className="small"><strong>Enviar retomas</strong></span>
          </label>
          <Field label="Desde" hint="Hora en que puede empezar a retomar."><input type="time" value={f.from} onChange={(e) => change({ from: e.target.value })} /></Field>
          <Field label="Hasta" hint="Fuera de este horario espera al día siguiente."><input type="time" value={f.to} onChange={(e) => change({ to: e.target.value })} /></Field>
        </div>
        {f.steps.map((s, i) => (
          <div className="row" key={i} style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <Field label={`${i === 0 ? 'Primera' : 'Segunda'} retoma: minutos sin responder`} hint={`Ahora: ${time(Number(s.minutes) || 0)} después del último mensaje del cliente.`}>
              <input type="number" min={5} max={1380} style={{ width: 140 }} value={s.minutes} onChange={(e) => step(i, { minutes: Number(e.target.value) })} />
            </Field>
            <div className="grow">
              <Field label={`Mensaje de la ${i === 0 ? 'primera' : 'segunda'} retoma`} hint={i === 0 ? 'Se manda igual a todos los clientes.' : 'Déjalo vacío si solo quieres una retoma.'}>
                <textarea rows={2} maxLength={1000} value={s.text} onChange={(e) => step(i, { text: e.target.value })} placeholder={i === 0 ? 'Ej.: Hola 😊 ¿Te quedó alguna duda? Sigo por aquí para ayudarte con tu pedido.' : 'Ej.: Hola, te escribo por última vez para no molestarte. La oferta sigue disponible hoy, ¿te lo separo?'} />
              </Field>
            </div>
          </div>
        ))}
      </fieldset>
      {canEdit && <div className="actions"><button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? 'Guardando…' : 'Guardar retomas'}</button>{saved && <span className="small" style={{ color: 'var(--color-ok)' }}>Guardado.</span>}</div>}
    </div>
  );
}

function SpeedCard() {
  const speed = useApi<{ all: SpeedRow; lines: SpeedRow[] }>('/api/athena/speed', 60_000);
  if (!speed.data) return null;
  const { all, lines } = speed.data;
  const rows = lines.length > 1 ? [all, ...lines] : lines.length ? lines : [all];
  const cell = (s: SpeedSlice) => (s.replies ? <><strong>{secs(s.total)}</strong><span className="sub">{s.replies} respuesta(s){s.late ? ` · ${s.late} de más de 3 min` : ''}</span></> : <span className="muted">Sin respuestas</span>);
  return (
    <div className="card card-pad stack">
      <div className="row"><h3 className="grow">Tiempo de respuesta</h3>{all.hour.replies ? <Badge tone={all.hour.total <= 60 ? 'ok' : all.hour.total <= 120 ? 'info' : 'warn'}>{secs(all.hour.total)} en la última hora</Badge> : <Badge tone="info">Sin respuestas en la última hora</Badge>}</div>
      <p className="small muted" style={{ margin: 0 }}>Desde el último mensaje del cliente hasta que le llega la respuesta de Athena, en vivo. Es el tiempo típico: la mitad de las respuestas tarda eso o menos.</p>
      {all.today.replies ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Línea</th><th>Última hora</th><th>Hoy</th><th>Antes de empezar</th><th>La IA pensando</th><th>Enviar por WhatsApp</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.lineId ?? 'todas'}>
                  <td>{r.name}</td><td>{cell(r.hour)}</td><td>{cell(r.today)}</td>
                  <td>{secs(r.today.wait)}</td><td>{secs(r.today.ai)}</td><td>{secs(r.today.send)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="small" style={{ margin: 0 }}>Hoy Athena aún no ha respondido en vivo. Los tiempos aparecen aquí con la primera respuesta.</p>}
      <p className="small muted" style={{ margin: 0 }}>«Antes de empezar» es la espera por si el cliente manda varios mensajes seguidos, más la fila cuando llegan muchos chats a la vez. La espera y el modelo de IA se cambian en «Ventas y pedidos».</p>
    </div>
  );
}

function AlertsCard({ canEdit, lines }: { canEdit: boolean; lines: Line[] }) {
  const state = useApi<{ phones: string[]; lineId: string | null; templateId: string; status: string }>('/api/athena/alerts');
  const [phones, setPhones] = useState('');
  const [lineId, setLineId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const s = state.data;
  useEffect(() => {
    if (s) { setPhones(s.phones.join(', ')); setLineId(s.lineId ?? ''); setTemplateId(s.templateId); }
  }, [s]);
  if (!s) return state.error ? <ErrorNote error={state.error} /> : null;

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      await state.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const body = () => ({ phones: phones.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean), lineId: lineId || null, templateId: templateId.trim() });

  return (
    <div className="card card-pad stack">
      <div className="row"><h3 className="grow">Avisos por WhatsApp</h3>{s.phones.length ? <Badge tone="ok">{s.phones.length} número{s.phones.length === 1 ? '' : 's'}</Badge> : <Badge tone="plain">Sin configurar</Badge>}</div>
      <p className="small muted" style={{ margin: 0 }}>
        Athena te escribe cuando <strong>una línea deja de leerse</strong> o cuando se llega al <strong>límite de gasto</strong> de la IA (aviso al 80 % y al 100 %). Mientras el problema siga, lo repite cada 3 horas.
        Los números que pongas aquí son del equipo: si escriben a una línea, Athena no les responde como a un cliente.
      </p>
      <ErrorNote error={error} />
      {notice && <div className="alert ok" role="status">{notice}</div>}
      <fieldset disabled={!canEdit || busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="row" style={{ flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div className="grow"><Field label="Celulares que reciben los avisos" hint="Hasta 5, separados por coma. Ej.: 3001234567, 3109876543"><input value={phones} onChange={(e) => setPhones(e.target.value)} placeholder="3001234567" /></Field></div>
          <div className="grow">
            <Field label="Línea desde la que se envían" hint="Si esa línea es la que se cayó, Athena lo intenta por otra.">
              <select value={lineId} onChange={(e) => setLineId(e.target.value)}>
                <option value="">La primera que funcione</option>
                {lines.map((l) => <option key={l.id} value={l.id}>{l.name || l.pageId}</option>)}
              </select>
            </Field>
          </div>
          <div className="grow"><Field label="Plantilla aprobada (opcional)" hint="El identificador de una plantilla de esa línea con una variable llamada «mensaje»."><input maxLength={120} value={templateId} onChange={(e) => setTemplateId(e.target.value)} /></Field></div>
        </div>
      </fieldset>
      <div className="alert info" role="status">
        <strong>Regla de WhatsApp:</strong> una línea de empresa solo puede mandarte texto libre si tú le escribiste en las últimas 24 horas. Para que el aviso llegue siempre, hay dos caminos:
        crear en Pancake una plantilla aprobada con una variable <code>mensaje</code> y pegar aquí su identificador (lo seguro), o escribirle un «hola» a esa línea una vez al día desde tu celular.
      </div>
      {s.status && <p className="small" style={{ margin: 0 }}>{s.status}</p>}
      {canEdit ? (
        <div className="actions">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void run(() => api('PUT', '/api/athena/alerts', body()), 'Avisos guardados.')}>Guardar avisos</button>
          <button type="button" className="btn" disabled={busy || !s.phones.length} onClick={() => void run(() => api('POST', '/api/athena/alerts/test', {}), 'Mensaje de prueba enviado. Revisa tu WhatsApp.')}>Enviar una prueba</button>
        </div>
      ) : <div className="alert info" role="status">Solo el administrador puede cambiar los avisos.</div>}
    </div>
  );
}
