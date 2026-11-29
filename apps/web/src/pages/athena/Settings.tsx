// Athena · ajustes: cómo se presenta, qué políticas conoce, qué reglas sigue y qué puede hacer sola.
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useAuth } from '../../auth';
import { api, useApi } from '../../lib/api';
import { Badge, ErrorNote, Field, Loading, PageHero } from '../../components/ui';

interface S { enabled: boolean; assistantName: string; businessAbout: string; tone: string; shippingPolicy: string; paymentPolicy: string; extraRules: string; dataRequest: string; shippingCost: number; model: string; createOrders: boolean; orderDestination: 'hermes' | 'formulario'; formHomeUrl: string; formOfficeUrl: string; formSeller: string; formPage: string }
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
          <div className="row"><h3 className="grow">Canal de WhatsApp</h3><Badge tone="warn">Simulado</Badge></div>
          <p className="small muted">Aún no hay un número conectado: Athena solo conversa en las pruebas de la plataforma y no le escribe a ningún cliente. El número se conecta al final, junto con los demás accesos.</p>
        </div>
      </div>

      <form className="card card-pad stack" onSubmit={save}>
        <ErrorNote error={error} />
        {!canEdit && <div className="alert info" role="status">Solo el administrador puede cambiar estos ajustes.</div>}
        <fieldset disabled={!canEdit || busy} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="row">
            <div className="grow"><Field label="Nombre con el que se presenta"><input required minLength={2} maxLength={40} value={f.assistantName} onChange={(e) => set('assistantName', e.target.value)} /></Field></div>
            <div className="grow" style={{ flex: 2 }}><Field label="Tono" hint="Ej.: cercano, de tú, sin emojis en exceso."><input maxLength={300} value={f.tone} onChange={(e) => set('tone', e.target.value)} /></Field></div>
          </div>
          <Field label="Sobre el negocio" hint="Qué vendes, a quién y qué te diferencia. Athena lo usa para presentarse y orientar al cliente.">
            <textarea rows={3} maxLength={2000} value={f.businessAbout} onChange={(e) => set('businessAbout', e.target.value)} />
          </Field>
          <div className="row">
            <div className="grow"><Field label="Envíos" hint="Cobertura, tiempos, costo y transportadora."><textarea rows={4} maxLength={2000} value={f.shippingPolicy} onChange={(e) => set('shippingPolicy', e.target.value)} /></Field></div>
            <div className="grow"><Field label="Pagos" hint="Contraentrega, otros medios, si se puede abrir el paquete."><textarea rows={4} maxLength={1500} value={f.paymentPolicy} onChange={(e) => set('paymentPolicy', e.target.value)} /></Field></div>
          </div>
          <Field label="Reglas" hint="Lo que no debe prometer, cuándo pasar a una persona, cambios y garantías.">
            <textarea rows={4} maxLength={3000} value={f.extraRules} onChange={(e) => set('extraRules', e.target.value)} placeholder="Ej.: No prometas resultados médicos. Si preguntan por ventas al por mayor, pasa a una persona." />
          </Field>
          <Field label="Costo de envío que paga el cliente" hint="Se suma al valor de los productos: es el total que Athena le dice al cliente y el que registra. Pon 0 si el envío va incluido en el precio.">
            <input type="number" min={0} max={500000} step={100} style={{ maxWidth: 200 }} value={f.shippingCost} onChange={(e) => set('shippingCost', Math.max(0, Math.round(Number(e.target.value) || 0)))} />
          </Field>
          <Field label="Mensaje para pedir los datos" hint="Lo envía de una sola vez cuando el cliente decide comprar. Si lo dejas vacío usa uno por defecto: nombre, ciudad y departamento, dirección, barrio y, si aplica, domicilio u oficina.">
            <textarea rows={6} maxLength={1000} value={f.dataRequest} onChange={(e) => set('dataRequest', e.target.value)} placeholder={'Para dejar tu pedido listo, regálame estos datos:\n\n• Nombre completo\n• Ciudad y departamento\n• Dirección (calle o carrera y número)\n• Barrio y un punto de referencia'} />
          </Field>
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
              <label className="check">
                <input type="checkbox" checked={f.enabled} onChange={(e) => set('enabled', e.target.checked)} /> Responder a clientes reales cuando el número esté conectado
              </label>
            </div>
          </div>
        </fieldset>
        {canEdit && <div className="actions"><button className="btn primary" disabled={busy}>{busy ? 'Guardando…' : 'Guardar ajustes'}</button>{saved && <span className="small" style={{ color: 'var(--color-ok)' }}>Guardado.</span>}</div>}
      </form>
    </>
  );
}
