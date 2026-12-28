// Athena · ajustes: las líneas de WhatsApp. Cada una con su conexión, su modo, sus horarios y sus herramientas.
import { useState } from 'react';
import { api, useApi } from '../../../lib/api';
import { Badge, ErrorNote, Field } from '../../../components/ui';
import type { Health, Line } from './types';

/** Las líneas de WhatsApp que atiende Athena: cada una con su conexión, su modo y su mensaje de bienvenida. */
export function LinesSection({ canEdit, pages, lines, problems, reload }: { canEdit: boolean; pages: string[]; lines: Line[]; problems: Health['lines']; reload: () => Promise<void> }) {
  const [adding, setAdding] = useState(false);
  // Los productos solo hacen falta aquí, así que se piden al abrir la sección.
  const products = (useApi<{ products: { id: string; name: string; active: boolean }[] }>('/api/athena/products').data?.products ?? []).filter((p) => p.active);
  return (
    <div className="stack">
      <div className="subsection">
        <div className="row">
          <h4 className="grow">Conexiones</h4>
          {canEdit && !adding && <button type="button" className="btn primary sm" onClick={() => setAdding(true)}>Agregar línea</button>}
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Cada línea es un WhatsApp de Pancake. Primero se conecta en <strong>sombra</strong> (Athena lee y prepara respuestas sin enviarlas) y después se pasa a <strong>en vivo</strong> (les responde de verdad a los clientes).
          Cada una se prende y se apaga por separado, y vende solo los productos que le asignes en el catálogo.
        </p>
        {!lines.length && !adding && <div className="alert info" role="status">Aún no hay líneas conectadas. Pulsa «Agregar línea» y pega el identificador y el token de la página de Pancake.</div>}
      </div>
      {lines.map((l) => <LineCard key={l.id} line={l} problem={problems.find((p) => p.id === l.id)?.problem} canEdit={canEdit} pages={pages} products={products} open={lines.length === 1 || problems.some((p) => p.id === l.id)} onChanged={reload} />)}
      {adding && <LineCard line={null} canEdit={canEdit} pages={pages} products={products} open onChanged={async () => { setAdding(false); await reload(); }} onCancel={() => setAdding(false)} />}
    </div>
  );
}

function LineCard({ line, problem, canEdit, pages, products, open, onChanged, onCancel }: { problem?: string; line: Line | null; canEdit: boolean; pages: string[]; products: { id: string; name: string }[]; open: boolean; onChanged: () => Promise<void>; onCancel?: () => void }) {
  const [f, setF] = useState({
    name: line?.name ?? '', pageId: line?.pageId ?? '', token: '', dailyLimit: line?.dailyLimit ?? 50, enabled: line?.enabled ?? true, liveEnabled: line?.liveEnabled ?? false,
    from: line?.liveFrom ?? '', to: line?.liveTo ?? '', overStaff: line?.liveOverStaff ?? false, formPages: line?.formPages ?? [] as string[], skipHermes: line?.skipHermes ?? false, quietTag: line?.quietTag ?? '', handoffTag: line?.handoffTag ?? '', adsOnly: line?.adsOnly ?? false, onlyProducts: line?.onlyProducts ?? [] as string[],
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
    const body = { name: f.name.trim(), pageId: f.pageId.trim(), ...(f.token.trim() ? { token: f.token.trim() } : {}), dailyLimit: f.dailyLimit, enabled: f.enabled || f.liveEnabled, liveEnabled: f.liveEnabled, from: f.from, to: f.to, overStaff: f.overStaff, formPages: f.formPages, skipHermes: f.skipHermes, quietTag: f.quietTag.trim(), handoffTag: f.handoffTag.trim(), adsOnly: f.adsOnly, onlyProducts: f.onlyProducts, sweepTimes };
    void run(() => (line ? api('PUT', `/api/athena/lines/${line.id}`, body) : api('POST', '/api/athena/lines', body)), line ? 'Cambios guardados.' : 'Línea conectada.');
  }
  function remove() {
    if (!line || !window.confirm(`¿Quitar la línea «${line.name || line.pageId}»? Athena deja de leerla y de responder ahí. Sus conversaciones se conservan.`)) return;
    void run(() => api('DELETE', `/api/athena/lines/${line.id}`), 'Línea quitada.');
  }
  const canPoll = Boolean(line?.enabled || line?.adsOnly);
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
            <Field label="Etiqueta al pasar a una persona" hint="Opcional. Ej.: Atención. Cuando Athena le pasa un chat al equipo, le pone esta etiqueta en Pancake para que lo encuentren filtrando por ella. Créala antes en Pancake.">
              <input value={f.handoffTag} maxLength={60} placeholder="Etiqueta de Pancake" style={{ width: 200 }} onChange={(e) => set('handoffTag', e.target.value)} />
            </Field>
            <Field label="Barrido de chats sin responder" hint="Horas en que Athena retoma los chats donde el cliente lleva más de 30 minutos esperando y nadie le contestó (hasta 23 horas atrás). Ej.: 06:00, 10:00, 14:00, 18:00, 22:00. Vacío = sin barrido.">
              <input value={f.sweep} maxLength={120} placeholder="06:00, 10:00, 14:00" style={{ width: 260 }} onChange={(e) => set('sweep', e.target.value)} />
            </Field>
            <Field label="Chats nuevos por día" hint="Tope para controlar el gasto."><input type="number" min={1} max={5000} style={{ width: 120 }} value={f.dailyLimit} onChange={(e) => set('dailyLimit', Math.max(1, Math.min(5000, Math.round(Number(e.target.value) || 1))))} /></Field>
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
        {line?.adsOnly && !line.enabled && <p className="small" style={{ margin: 0 }}>Recolectando anuncios: <strong>{line.adChats}</strong> chat{line.adChats === 1 ? '' : 's'} llegaron por anuncio. Se asignan en Catálogo y respuestas → Anuncios. {line.status}</p>}
        {line && (line.enabled || line.liveEnabled) && <p className="small" style={{ margin: 0 }}>{line.liveEnabled ? <>En vivo hoy: <strong>{line.liveToday}</strong> de {line.dailyLimit} · {line.liveTotal} en total. </> : <>En sombra hoy: <strong>{line.today}</strong> de {line.dailyLimit} · {line.total} en total. </>}{line.status}</p>}
        {line?.adsBackfill && <p className="small" style={{ margin: 0 }}>{line.adsBackfill}</p>}
        {line?.liveEnabled && line.sweepStatus && <p className="small" style={{ margin: 0 }}>Último barrido · {line.sweepStatus}</p>}
        {canEdit ? (
          <div className="actions">
            <button type="button" className="btn primary" disabled={busy || !f.pageId.trim() || (!f.token.trim() && !line?.hasToken)} onClick={save}>{line ? 'Guardar cambios' : 'Conectar línea'}</button>
            {!line && onCancel && <button type="button" className="btn" disabled={busy} onClick={onCancel}>Cancelar</button>}
          </div>
        ) : <div className="alert info" role="status">Solo el administrador puede cambiar las líneas.</div>}
        {line && (canEdit || canPoll || line.liveEnabled || line.webhookUrl) && (
          <details className="tools">
            <summary>Herramientas de la línea</summary>
            <div className="stack">
              <p className="xs muted" style={{ margin: 0 }}>Operaciones que se usan de vez en cuando. Ninguna cambia la configuración de la línea.</p>
              <div className="actions">
                {canPoll && <button type="button" className="btn" disabled={busy} title="Athena lee la línea ya, sin esperar a la siguiente consulta." onClick={() => void run(() => api('POST', '/api/athena/shadow/poll', { lineId: line.id }), 'Línea consultada.')}>Consultar ahora</button>}
                {canEdit && canPoll && <button type="button" className="btn" disabled={busy || line.adsBackfill.startsWith('Leyendo')} title="Anota de qué anuncio llegó cada chat de esta línea en los últimos 7 días, para que esos anuncios salgan en el catálogo. No gasta IA." onClick={() => void run(() => api('POST', `/api/athena/lines/${line.id}/ads-backfill`), 'Leyendo los anuncios de los últimos 7 días: tarda uno o dos minutos.')}>Leer anuncios de 7 días</button>}
                {line.liveEnabled && <button type="button" className="btn" disabled={busy} title="Athena retoma ya los chats de esta línea donde el cliente quedó esperando respuesta." onClick={() => void run(() => api('POST', `/api/athena/lines/${line.id}/sweep`), 'Barrido hecho: mira arriba qué retomó.')}>Barrer ahora</button>}
              </div>
              {line.webhookUrl && (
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
              {canEdit && <div><button type="button" className="btn danger" disabled={busy} onClick={remove}>Quitar línea</button></div>}
            </div>
          </details>
        )}
      </div>
    </details>
  );
}
