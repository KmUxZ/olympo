// Athena · ajustes: cómo responde, cómo cobra y registra, por qué líneas atiende y cuánto gasta.
// Cuatro secciones plegables; cerradas muestran un resumen y, si algo necesita atención, el aviso sigue a la vista.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useAuth } from '../../auth';
import { api, useApi } from '../../lib/api';
import { fmtDate } from '../../lib/format';
import { Badge, ErrorNote, Field, Loading, PageHero, Section } from '../../components/ui';
import { AlertsCard, FollowupsCard, SpeedCard } from './settings/cards';
import { LinesSection } from './settings/Lines';
import { MODEL_LABEL, balanceText, balanceTone, modelShort } from './settings/types';
import type { FormsCheck, Health, Line, S } from './settings/types';
import { ViewSwitch, useAthenaView } from './view';

type Key = 'como' | 'pedidos' | 'ia';
const TITLE: Record<Key, string> = { como: 'Cómo responde', pedidos: 'Pedidos y envíos', ia: 'Consumo de IA' };
/** Qué campos del guardado general pertenecen a cada sección: sirve para avisar qué hay pendiente en las demás. */
const FIELDS: Record<Key, (keyof S)[]> = {
  como: ['assistantName', 'tone', 'businessAbout', 'extraRules', 'welcomeMessage', 'dataRequest', 'replyWaitSeconds', 'audioToHuman'],
  pedidos: ['shippingCost', 'shippingCostBogota', 'noCoverage', 'homeOnly', 'noCoverageMessage', 'homeOnlyMessage', 'prepayFrom', 'shippingPolicy', 'paymentPolicy', 'orderDestination', 'formHomeUrl', 'formOfficeUrl', 'formHomeSheetUrl', 'formOfficeSheetUrl', 'formSeller', 'formPage', 'createOrders'],
  ia: ['model', 'boostEnabled', 'boostDailyLimit', 'dailyBudgetUsd'],
};
const money = (n: number) => `$${n.toLocaleString('es-CO')}`;
const usd = (n: number) => `${n < 0 ? '-' : ''}US$${Math.abs(n).toFixed(2)}`;
const same = (a: unknown, b: unknown) => (a ?? '') === (b ?? '');

export function AthenaSettings() {
  const { me } = useAuth();
  const view = useAthenaView();
  const canEdit = me!.user.role === 'admin';
  const data = useApi<{ settings: S; aiReady: boolean; hermesActive: boolean; models: string[] }>('/api/athena/settings');
  const forms = useApi<FormsCheck>('/api/athena/forms');
  const lineList = useApi<{ lines: Line[] }>('/api/athena/lines', 60_000);
  const health = useApi<Health>('/api/athena/health', 60_000);
  const [f, setF] = useState<S | null>(null);
  /** Lo último que quedó guardado en el servidor: contra esto se sabe qué está pendiente. */
  const [base, setBase] = useState<S | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Key | null>(null);
  const [failed, setFailed] = useState<{ at: Key; message: string } | null>(null);
  useEffect(() => {
    if (data.data && !f) { setF(data.data.settings); setBase(data.data.settings); }
  }, [data.data, f]);
  if (!data.data || !f || !base) return data.error ? <ErrorNote error={data.error} /> : <Loading />;
  const set = <K extends keyof S>(k: K, v: S[K]) => { setF({ ...f, [k]: v }); setDone(null); };
  const dirty = (k: Key) => FIELDS[k].some((x) => !same(f[x], base[x]));

  // Un solo guardado para las tres secciones: se envía todo lo que hay escrito, así que guardar en una
  // no descarta ni pisa lo que esté pendiente en otra. El servidor valida el conjunto.
  async function save(at: Key) {
    setBusy(true);
    setFailed(null);
    setDone(null);
    try {
      await api('PUT', '/api/athena/settings', f);
      setBase(f);
      setDone(at);
      await forms.reload();
    } catch (err) {
      setFailed({ at, message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const saveBar = (at: Key) => {
    const others = (Object.keys(TITLE) as Key[]).filter((k) => k !== at && dirty(k));
    return (
      <>
        {failed?.at === at && <ErrorNote error={failed.message} />}
        {canEdit && (
          <div className="save-bar">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void save(at)}>{busy ? 'Guardando…' : 'Guardar'}</button>
            {done === at && <span className="small" style={{ color: 'var(--color-ok)' }} role="status">Guardado.</span>}
            {done !== at && dirty(at) && <span className="small muted">Hay cambios sin guardar en esta sección.</span>}
            {others.length > 0 && <span className="small muted">También se guardan los cambios pendientes de {others.map((k) => `«${TITLE[k]}»`).join(' y ')}.</span>}
          </div>
        )}
      </>
    );
  };
  const fields = (children: ReactNode) => <fieldset disabled={!canEdit || busy} className="stack" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>{children}</fieldset>;
  const pending = (k: Key) => (dirty(k) ? <Badge tone="warn">Sin guardar</Badge> : null);

  const lines = lineList.data?.lines ?? [];
  const liveLines = lines.filter((l) => l.liveEnabled).length;
  const readLines = lines.filter((l) => l.enabled && !l.liveEnabled).length;
  const down = health.data?.lines ?? [];
  const badForms = f.orderDestination === 'formulario' ? (forms.data?.forms ?? []).filter((x) => !x.ok) : [];
  const spend = health.data;

  return (
    <>
      <PageHero tone="athena" title="Ajustes de Athena" subtitle="Cómo se presenta, qué sabe de tu operación y hasta dónde puede llegar sola.">
        {view.isAdmin && <ViewSwitch full={view.full} setFull={view.setFull} />}
      </PageHero>
      {health.data?.warnings.map((w) => <div key={w} className="alert danger" role="alert"><strong>Atención.</strong> {w}</div>)}
      {!canEdit && <div className="alert info" role="status">Aquí puedes consultar cómo está configurada Athena. Los cambios de estos ajustes los hace el administrador.</div>}

      <div className="stack" style={{ marginTop: 'var(--space-3)' }}>
        <Section id="como-responde" title={TITLE.como} badge={pending('como')}
          summary={`Se presenta como ${f.assistantName || 'Athena'} · ${f.welcomeMessage?.trim() ? 'con' : 'sin'} bienvenida general · espera ${String(f.replyWaitSeconds ?? 2.5).replace('.', ',')} s antes de responder`}>
          {fields(<>
            <div className="subsection">
              <h4>Identidad y tono</h4>
              <div className="row">
                <div className="grow"><Field label="Nombre con el que se presenta"><input required minLength={2} maxLength={40} value={f.assistantName} onChange={(e) => set('assistantName', e.target.value)} /></Field></div>
                <div className="grow" style={{ flex: 2 }}><Field label="Tono" hint="Ej.: cercano, de tú, sin emojis en exceso."><input maxLength={300} value={f.tone} onChange={(e) => set('tone', e.target.value)} /></Field></div>
              </div>
              <Field label="Sobre el negocio" hint="Qué vendes, a quién y qué te diferencia. Athena lo usa para presentarse y orientar al cliente.">
                <textarea rows={3} maxLength={2000} value={f.businessAbout} onChange={(e) => set('businessAbout', e.target.value)} />
              </Field>
            </div>
            <div className="subsection">
              <h4>Políticas de atención</h4>
              <Field label="Reglas" hint="Lo que no debe prometer, cuándo pasar a una persona, cambios y garantías.">
                <textarea rows={8} maxLength={10000} value={f.extraRules} onChange={(e) => set('extraRules', e.target.value)} placeholder="Ej.: No prometas resultados médicos. Si preguntan por ventas al por mayor, pasa a una persona." />
              </Field>
              <label className="check">
                <input type="checkbox" checked={!!f.audioToHuman} onChange={(e) => set('audioToHuman', e.target.checked)} /> Pasar los audios de una a un asesor
              </label>
              <p className="small muted" style={{ margin: 0 }}>Cuando el cliente mande un audio, Athena no le responde y el chat queda para una persona. Apagado, Athena le pide que lo escriba.</p>
            </div>
            <div className="subsection">
              <h4>Mensajes fijos</h4>
              <Field label="Mensaje de bienvenida general" hint="Es lo primero que Athena le manda a todo cliente, tal cual está aquí (con emojis y saltos de línea). Va primero que la bienvenida de cualquier producto del catálogo, así que no nombres aquí un producto ni un precio. Si lo dejas vacío, Athena usa la bienvenida de cada producto del catálogo y, si el producto no tiene, saluda a su manera.">
                <textarea rows={7} maxLength={1500} value={f.welcomeMessage ?? ''} onChange={(e) => set('welcomeMessage', e.target.value)} placeholder={'Hola, bienvenido 😊\nTenemos disponible una excelente promoción:\n…\n¿En qué ciudad te ubicas?'} />
              </Field>
              <Field label="Mensaje para pedir los datos" hint="Lo envía de una sola vez cuando el cliente decide comprar. Si lo dejas vacío usa uno por defecto: nombre, ciudad y departamento, dirección, barrio y, si aplica, domicilio u oficina.">
                <textarea rows={6} maxLength={1000} value={f.dataRequest} onChange={(e) => set('dataRequest', e.target.value)} placeholder={'Para dejar tu pedido listo, regálame estos datos:\n\n• Nombre completo\n• Ciudad y departamento\n• Dirección (calle o carrera y número)\n• Barrio y un punto de referencia'} />
              </Field>
            </div>
            <div className="subsection">
              <h4>Espera antes de responder</h4>
              <Field label="Espera antes de responder (segundos)" hint="Athena espera este tiempo por si el cliente manda varios mensajes seguidos, y así contesta una sola vez. De 1 a 10. Vacío = 2,5. Aplica en las líneas que tienen pegada la dirección de avisos en Pancake.">
                <input type="number" min={1} max={10} step={0.5} style={{ maxWidth: 200 }} placeholder="2.5" value={f.replyWaitSeconds ?? ''} onChange={(e) => set('replyWaitSeconds', e.target.value === '' ? null : Math.max(1, Math.min(10, Number(e.target.value) || 1)))} />
              </Field>
            </div>
          </>)}
          {saveBar('como')}
          <SpeedCard full={view.full} />
          <FollowupsCard canEdit={canEdit} />
        </Section>

        <Section id="pedidos-y-envios" title={TITLE.pedidos}
          badge={pending('pedidos') ?? (badForms.length ? <Badge tone="warn">Formulario con problemas</Badge> : null)}
          summary={`Envío ${money(f.shippingCost)}${f.shippingCostBogota != null ? ` · en Bogotá ${money(f.shippingCostBogota)}` : ''}${f.prepayFrom ? ` · anticipado desde ${money(f.prepayFrom)}` : ''} · ${!f.createOrders ? 'una persona registra el pedido' : f.orderDestination === 'formulario' ? 'registra en el formulario de Google' : 'crea el pedido en Hermes'}`}>
          {fields(<>
            <div className="subsection">
              <h4>Valor del envío</h4>
              <div className="row" style={{ alignItems: 'flex-start' }}>
                <div className="grow">
                  <Field label="Envío en Bogotá (opcional)" hint="Solo si en Bogotá se cobra distinto. Athena usa este valor cuando la ciudad del cliente es Bogotá. Vacío = el mismo valor del resto del país.">
                    <input type="number" min={0} max={500000} step={100} style={{ maxWidth: 200 }} placeholder="Igual al del resto del país" value={f.shippingCostBogota ?? ''} onChange={(e) => set('shippingCostBogota', e.target.value === '' ? null : Math.max(0, Math.round(Number(e.target.value) || 0)))} />
                  </Field>
                </div>
                <div className="grow">
                  <Field label="Envío en el resto de Colombia" hint="Se suma al valor de los productos: es el total que Athena le dice al cliente y el que registra. Pon 0 si el envío va incluido en el precio.">
                    <input type="number" min={0} max={500000} step={100} style={{ maxWidth: 200 }} value={f.shippingCost} onChange={(e) => set('shippingCost', Math.max(0, Math.round(Number(e.target.value) || 0)))} />
                  </Field>
                </div>
              </div>
            </div>
            <div className="subsection">
              <h4>Cobertura y pago por adelantado</h4>
              <p className="small muted" style={{ marginTop: 0 }}>Reglas fijas: Athena no registra una venta que no las cumpla, aunque se le pase en la conversación.</p>
              <div className="row" style={{ alignItems: 'flex-start' }}>
                <div className="grow">
                  <Field label="Lugares sin cobertura" hint="Uno por renglón o separados por comas. Athena le dice al cliente que no enviamos allá y no registra la venta. Se compara el nombre entero: «Ciénaga» no incluye «Ciénaga de Oro».">
                    <textarea rows={3} maxLength={3000} placeholder="Bahía Solano, Inírida, Barrancominas" value={f.noCoverage ?? ''} onChange={(e) => set('noCoverage', e.target.value)} />
                  </Field>
                  <Field label="Mensaje para esos lugares (opcional)" hint="Athena se lo manda al cliente tal cual. Donde escribas {ciudad} va el lugar. Vacío = Athena lo dice con sus palabras.">
                    <textarea rows={4} maxLength={1000} placeholder="Queremos disculparnos, pero actualmente no contamos con cobertura de entrega en {ciudad}…" value={f.noCoverageMessage ?? ''} onChange={(e) => set('noCoverageMessage', e.target.value)} />
                  </Field>
                </div>
                <div className="grow">
                  <Field label="Solo a domicilio (sin oficina)" hint="Ahí Athena no registra la venta para recoger en oficina: le pide al cliente la dirección de su casa.">
                    <textarea rows={3} maxLength={3000} placeholder="Medellín, Cali, Cartagena, Santa Marta, Quibdó" value={f.homeOnly ?? ''} onChange={(e) => set('homeOnly', e.target.value)} />
                  </Field>
                  <Field label="Mensaje para esos lugares (opcional)" hint="Athena se lo manda al cliente tal cual. Donde escribas {ciudad} va el lugar. Vacío = Athena lo dice con sus palabras.">
                    <textarea rows={4} maxLength={1000} placeholder="Para {ciudad}, actualmente contamos con envío únicamente con pago en casa…" value={f.homeOnlyMessage ?? ''} onChange={(e) => set('homeOnlyMessage', e.target.value)} />
                  </Field>
                </div>
              </div>
              <Field label="Pago por adelantado desde (opcional)" hint="Si el total con el envío pasa de este valor, Athena no lo registra contraentrega: pasa el chat a una persona para darle los datos del pago. Las compras al por mayor también se pasan. Vacío = todo contraentrega.">
                <input type="number" min={1000} max={100000000} step={1000} style={{ maxWidth: 200 }} placeholder="Sin tope" value={f.prepayFrom ?? ''} onChange={(e) => set('prepayFrom', e.target.value === '' ? null : Math.max(1000, Math.round(Number(e.target.value) || 0)))} />
              </Field>
            </div>
            <div className="subsection">
              <h4>Lo que Athena dice de envíos y pagos</h4>
              <div className="row" style={{ alignItems: 'flex-start' }}>
                <div className="grow"><Field label="Envíos" hint="Cobertura, tiempos, costo y transportadora."><textarea rows={4} maxLength={2000} value={f.shippingPolicy} onChange={(e) => set('shippingPolicy', e.target.value)} /></Field></div>
                <div className="grow"><Field label="Pagos" hint="Contraentrega, otros medios, si se puede abrir el paquete."><textarea rows={4} maxLength={1500} value={f.paymentPolicy} onChange={(e) => set('paymentPolicy', e.target.value)} /></Field></div>
              </div>
            </div>
            <div className="subsection">
              <h4>A dónde van los pedidos</h4>
              <label className="check">
                <input type="checkbox" checked={f.createOrders} disabled={!data.data.hermesActive && f.orderDestination !== 'formulario'} onChange={(e) => set('createOrders', e.target.checked)} /> {f.orderDestination === 'formulario' ? 'Athena registra la venta en el formulario cuando el cliente confirma' : 'Athena crea el pedido en Hermes cuando el cliente confirma'}
              </label>
              <span className="xs muted">{data.data.hermesActive ? 'Si lo desmarcas, reúne los datos y le pasa la conversación a una persona para que lo registre.' : 'Tu empresa no tiene Hermes activo: Athena reúne los datos y una persona registra el pedido.'}</span>
              <Field label="Cuando Athena cierra una venta" hint={f.orderDestination === 'formulario' ? 'Llena el formulario de ventas del equipo, igual que una vendedora. El pedido sigue el camino de siempre desde la hoja.' : 'Crea el pedido directamente en Hermes.'}>
                <select value={f.orderDestination} onChange={(e) => set('orderDestination', e.target.value as S['orderDestination'])} style={{ maxWidth: 420 }}>
                  <option value="hermes">Crear el pedido en Hermes</option>
                  <option value="formulario">Llenar el formulario de Google</option>
                </select>
              </Field>
            </div>
            {f.orderDestination === 'formulario' && (
              <div className="subsection">
                <h4>Formularios de ventas</h4>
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
              </div>
            )}
          </>)}
          {saveBar('pedidos')}
        </Section>

        <Section id="lineas" title="Líneas de WhatsApp" defaultOpen={view.full}
          badge={down.length ? <Badge tone="danger">{down.length === 1 ? `Caída: ${down[0].name}` : `${down.length} líneas caídas`}</Badge> : liveLines ? <Badge tone="ok">{liveLines} en vivo</Badge> : readLines ? <Badge tone="info">En sombra</Badge> : lines.some((l) => l.adsOnly) ? <Badge tone="info">Solo anuncios</Badge> : lines.length ? <Badge tone="plain">Apagadas</Badge> : <Badge tone="warn">Sin conectar</Badge>}
          summary={!lineList.data ? 'Cargando…' : lines.length ? `${lines.length} línea${lines.length === 1 ? '' : 's'} · ${liveLines} respondiendo en vivo${readLines ? ` · ${readLines} en sombra` : ''}` : 'Aún no hay líneas conectadas'}>
          <p className="small muted" style={{ margin: 0 }}>
            {liveLines
              ? `Athena les responde a los clientes en ${liveLines} de ${lines.length} línea(s).`
              : readLines
                ? 'Athena lee las líneas conectadas pero no le escribe a nadie (modo sombra). Para que responda, enciende «Responder en vivo» en la línea.'
                : lines.length
                  ? 'Hay líneas conectadas, pero ninguna está respondiendo ni preparando respuestas ahora. Cada una se enciende dentro de su tarjeta.'
                  : 'Aún no hay líneas conectadas: Athena solo conversa en las pruebas.'}
          </p>
          {!lineList.data ? (lineList.error ? <ErrorNote error={lineList.error} /> : <Loading />) : <LinesSection canEdit={canEdit} pages={forms.data?.pages ?? []} lines={lines} problems={down} reload={async () => { await Promise.all([lineList.reload(), health.reload()]); }} />}
          <AlertsCard canEdit={canEdit} lines={lines} />
        </Section>

        <Section id="consumo-de-ia" title={TITLE.ia}
          badge={pending('ia') ?? (!data.data.aiReady ? <Badge tone="warn">IA sin conectar</Badge> : spend?.overBudget ? <Badge tone="danger">Límite alcanzado</Badge> : spend?.balance && balanceTone(spend.balance) !== 'ok' ? <Badge tone={balanceTone(spend.balance)}>{spend.balance.leftUsd <= 0 ? 'Sin saldo' : 'Saldo bajo'}</Badge> : <Badge tone="ok">Conectada</Badge>)}
          summary={`${modelShort(f.model)}${spend?.balance ? ` · saldo ${usd(spend.balance.leftUsd)}` : ''} · ${spend ? `hoy US$${spend.spendTodayUsd.toFixed(2)}${spend.budgetUsd > 0 ? ` de US$${spend.budgetUsd.toFixed(2)}` : ' (sin límite)'}` : `límite diario ${f.dailyBudgetUsd ? `US$${f.dailyBudgetUsd}` : 'sin definir'}`}`}>
          <p className="small muted" style={{ margin: 0 }}>
            {data.data.aiReady
              ? 'Athena responde con IA: entiende la pregunta, usa tu catálogo y reglas, y toma los datos del pedido.'
              : 'Mientras no se conecte, Athena funciona en modo básico: repite lo escrito en el catálogo y las políticas y pasa todo lo demás a una persona. La credencial la configura quien administra el servidor (variable ANTHROPIC_API_KEY); no se escribe en esta pantalla.'}
          </p>
          {spend?.balance && (
            <div className="subsection">
              <h4>Saldo disponible</h4>
              <p style={{ margin: 0 }}><strong style={{ fontSize: '1.4em' }}>{usd(spend.balance.leftUsd)}</strong>{' '}<Badge tone={balanceTone(spend.balance)}>{balanceText(spend.balance)}</Badge></p>
              <p className="small muted" style={{ margin: 0 }}>Recargado {usd(spend.balance.loadedUsd)} desde el {fmtDate(`${spend.balance.since}T12:00:00`)} · gastado {usd(spend.balance.spentUsd)} · unos {usd(spend.balance.perDayUsd)} al día. Se calcula con lo que gasta Athena; si haces una recarga, avísale a quien administra OLYMPO para que la anote.</p>
            </div>
          )}
          {fields(<>
            <div className="subsection">
              <h4>Presupuesto</h4>
              <Field label="Límite de gasto diario de la IA (en dólares)" hint="Cuando el gasto estimado del día llega a este valor, Athena deja de responder y pasa los chats a una persona hasta el otro día. Te avisa al llegar al 80 %. Pon 0 para no tener límite.">
                <input type="number" min={0} max={100000} step={1} style={{ maxWidth: 200 }} value={f.dailyBudgetUsd ?? 0} onChange={(e) => set('dailyBudgetUsd', Math.max(0, Number(e.target.value) || 0))} />
              </Field>
              {spend && <p className="small" style={{ margin: 0 }}>Hoy va en <strong>US${spend.spendTodayUsd.toFixed(2)}</strong>{spend.budgetUsd > 0 ? ` de US$${spend.budgetUsd.toFixed(2)}` : ' (sin límite)'}. <span className="muted">Es un estimado según lo que consumió cada respuesta; la cifra exacta es la de tu cuenta de Anthropic.</span></p>}
            </div>
            <div className="subsection">
              <h4>Modelo</h4>
              <Field label="Modelo de IA" hint="Es lo que más cambia el tiempo de respuesta: Sonnet contesta más rápido y cuesta la mitad; Opus sigue mejor las reglas."><select style={{ maxWidth: 420 }} value={f.model} onChange={(e) => set('model', e.target.value)}>{data.data.models.map((m) => <option key={m} value={m}>{MODEL_LABEL[m] ?? m}</option>)}</select></Field>
              <label className="check">
                <input type="checkbox" checked={!!f.boostEnabled} disabled={f.model !== 'claude-haiku-5-5'} onChange={(e) => set('boostEnabled', e.target.checked)} /> Subir a Sonnet en los chats difíciles
              </label>
              <p className="xs muted" style={{ margin: 0 }}>Solo aplica si el modelo de arriba es Haiku. Cuando el cliente está molesto o Athena se enreda dos veces seguidas con los datos del pedido, ese mensaje lo responde Sonnet y el siguiente vuelve a Haiku. Cuesta más por mensaje, por eso tiene tope.</p>
              {!!f.boostEnabled && f.model === 'claude-haiku-5-5' && (
                <Field label="Máximo de mensajes al día con Sonnet">
                  <input type="number" min={1} max={5000} step={1} style={{ maxWidth: 200 }} value={f.boostDailyLimit ?? 50} onChange={(e) => set('boostDailyLimit', Math.max(1, Math.min(5000, Math.round(Number(e.target.value) || 1))))} />
                </Field>
              )}
            </div>
          </>)}
          {saveBar('ia')}
          <p className="xs muted" style={{ margin: 0 }}>El tope de chats nuevos por día de cada línea está en «Líneas de WhatsApp», dentro de cada línea.</p>
        </Section>
      </div>
    </>
  );
}
