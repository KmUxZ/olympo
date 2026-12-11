// Athena · catálogo: la ficha de un producto. Es el único formulario de producto: lo usan la vista compacta y la completa.
import { useState } from 'react';
import { api, useApi } from '../../../lib/api';
import { Field, FormModal } from '../../../components/ui';
import { ProductPhotos, ProductVideos } from './media';
import { linesOf, plural } from './types';
import type { LineOption, Product } from './types';

interface Props {
  product: Product | null;
  lines: LineOption[];
  onClose: () => void;
  /** Se guardó la ficha: se cierra y se recarga la lista. */
  onSaved: () => Promise<void>;
  /** Cambió algo que se guarda al instante (fotos, videos): se recarga la lista sin cerrar. */
  onChanged: () => Promise<void>;
  /** Se quitó el producto. */
  onRemoved: () => Promise<void>;
  /** Abrir la pestaña de anuncios ya filtrada por este producto. */
  onSeeAds: (productId: string) => void;
}

export function ProductSheet({ product, lines, onClose, onSaved, onChanged, onRemoved, onSeeAds }: Props) {
  // Los enlaces de las páginas adicionales se editan con su página; en el campo general quedan los de la principal.
  const extraLinks = new Set((product?.extraPages ?? []).flatMap((x) => x.links));
  const [f, setF] = useState({ name: product?.name ?? '', description: product?.description ?? '', price: product ? String(product.price) : '', offers: product?.offers ?? '', category: product?.category ?? '', active: product?.active ?? true, adLinks: (product?.adLinks ?? []).filter((l) => !extraLinks.has(l)).join('\n'), formPage: product?.formPage ?? '', welcomeMessage: product?.welcomeMessage ?? '' });
  const [extras, setExtras] = useState<{ page: string; adLinks: string }[]>((product?.extraPages ?? []).map((x) => ({ page: x.page, adLinks: x.links.join('\n') })));
  const [removing, setRemoving] = useState(false);
  const setExtra = (i: number, patch: Partial<{ page: string; adLinks: string }>) => setExtras(extras.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const splitLinks = (text: string) => text.split(/[\s,]+/).filter(Boolean);
  // Las categorías salen del formulario de ventas configurado en los ajustes; sin formulario, el campo es libre.
  const formInfo = useApi<{ categories: string[]; pages: string[] }>('/api/athena/forms').data;
  const categories = formInfo?.categories ?? [];
  const pages = formInfo?.pages ?? [];
  // Dónde saldría con las páginas que hay escritas ahora mismo en la ficha, aunque no se hayan guardado.
  const shownIn = linesOf({ ...(product ?? ({} as Product)), formPage: f.formPage, extraPages: extras.filter((x) => x.page.trim()).map((x) => ({ page: x.page.trim(), links: [] })) }, lines);

  async function save() {
    const body = { ...f, price: Math.max(0, Math.round(Number(f.price) || 0)), adLinks: splitLinks(f.adLinks), extraPages: extras.filter((x) => x.page.trim()).map((x) => ({ page: x.page.trim(), adLinks: splitLinks(x.adLinks) })) };
    await (product ? api('PUT', `/api/athena/products/${product.id}`, body) : api('POST', '/api/athena/products', body));
    await onSaved();
  }
  async function remove() {
    if (!product || !window.confirm(`¿Quitar el producto «${product.name}»? Athena dejará de ofrecerlo y se borran sus fotos y videos. No se puede deshacer.`)) return;
    setRemoving(true);
    try {
      await api('DELETE', `/api/athena/products/${product.id}`);
      await onRemoved();
    } catch (err) {
      window.alert((err as Error).message);
      setRemoving(false);
    }
  }

  return (
    <FormModal side title={product ? product.name : 'Añadir producto'} onClose={onClose} onSubmit={save}
      footerStart={product && <button type="button" className="btn danger" disabled={removing} onClick={() => void remove()}>{removing ? 'Quitando…' : 'Quitar producto'}</button>}>
      <label className="switch" title={f.active ? 'Encendido: Athena lo ofrece.' : 'Apagado: Athena no lo ofrece ni lo menciona.'}>
        <input type="checkbox" role="switch" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />
        <span className="switch-track" aria-hidden="true" /><span className="small"><strong>Athena puede ofrecerlo</strong></span>
      </label>
      <div className="row">
        <div className="grow" style={{ flex: 2 }}><Field label="Nombre"><input required minLength={2} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field></div>
        <div className="grow"><Field label="Precio"><input required type="number" min={0} value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field></div>
      </div>
      <Field label="Ofertas (opcional)" hint="Ej.: 2 por $170.000 · 3 por $240.000. Athena no ofrece descuentos que no estén aquí.">
        <input maxLength={600} value={f.offers} onChange={(e) => setF({ ...f, offers: e.target.value })} />
      </Field>
      <Field label="Descripción" hint="Para qué sirve, tallas, colores, qué incluye. Athena lo usa tal cual para responder.">
        <textarea maxLength={4000} rows={6} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </Field>

      <div className="sheet-group">
        <h3>Fotos y videos</h3>
        {product ? <><ProductPhotos product={product} onChanged={onChanged} /><ProductVideos product={product} onChanged={onChanged} /></> : <p className="xs muted" style={{ margin: 0 }}>Guarda el producto y ábrelo de nuevo para añadirle fotos y videos.</p>}
      </div>

      <div className="sheet-group">
        <h3>Dónde se vende</h3>
        <Field label={extras.length ? 'Página principal en el formulario de ventas' : 'Página en el formulario de ventas'} hint="Con esta página se registran las ventas de este producto, y es lo que decide en qué WhatsApp se ofrece: sale en las líneas que tengan marcada esta página (Ajustes → Líneas). Sin página, solo sale en las líneas que no tienen ninguna página marcada.">
          {pages.length ? (
            <select value={f.formPage} onChange={(e) => setF({ ...f, formPage: e.target.value })}>
              <option value="">Sin página</option>
              {[...new Set([f.formPage, ...pages].filter(Boolean))].map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          ) : <input maxLength={80} value={f.formPage} onChange={(e) => setF({ ...f, formPage: e.target.value })} placeholder="Ej.: Tienda 35" />}
        </Field>
        {lines.length > 0 && (shownIn.length
          ? <p className="small" style={{ margin: 0 }}>Líneas donde sale: <strong>{shownIn.join(', ')}</strong></p>
          : <p className="small warn-text" style={{ margin: 0 }}>Con esta página no sale en ninguna línea de WhatsApp.</p>)}
        <Field label="Categoría en el formulario de ventas (opcional)" hint="Solo si Athena registra las ventas en el formulario de Google: la opción de «Producto» que le corresponde.">
          {categories.length ? (
            <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
              <option value="">Sin categoría</option>
              {[...new Set([f.category, ...categories].filter(Boolean))].map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          ) : <input maxLength={80} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder="Ej.: Camisetas Basicas" />}
        </Field>
        {/* No es un <Field>: tiene varios controles y botones dentro. */}
        <div className="field" role="group" aria-label="Otras páginas que venden este producto">
          <span>Otras páginas que venden este mismo producto (opcional)</span>
          {extras.map((x, i) => (
            <div key={i} style={{ border: '1px solid var(--color-border, #e5e7eb)', borderRadius: 8, padding: 10, marginBottom: 8, display: 'grid', gap: 8 }}>
              <div className="row" style={{ alignItems: 'center' }}>
                <div className="grow">
                  {pages.length ? (
                    <select aria-label={`Página adicional ${i + 1}`} value={x.page} onChange={(e) => setExtra(i, { page: e.target.value })}>
                      <option value="">Elige la página</option>
                      {[...new Set([x.page, ...pages].filter(Boolean))].filter((p) => p === x.page || (p !== f.formPage && !extras.some((y) => y.page === p))).map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  ) : <input aria-label={`Página adicional ${i + 1}`} maxLength={80} value={x.page} onChange={(e) => setExtra(i, { page: e.target.value })} placeholder="Nombre de la página, igual que en el formulario" />}
                </div>
                <button type="button" className="btn sm ghost" onClick={() => setExtras(extras.filter((_, j) => j !== i))}>Quitar</button>
              </div>
              <textarea aria-label={`Enlaces de anuncio de ${x.page || 'esta página'}`} rows={2} value={x.adLinks} onChange={(e) => setExtra(i, { adLinks: e.target.value })} placeholder={`Enlaces de los anuncios de ${x.page || 'esta página'}, uno por línea`} />
            </div>
          ))}
          <div><button type="button" className="btn sm" onClick={() => setExtras([...extras, { page: '', adLinks: '' }])}>Añadir otra página</button></div>
          <span className="hint">Para cuando varias páginas con nombres distintos venden lo mismo. La venta se registra con la página del anuncio por el que llegó el cliente; si llegó sin anuncio, con la principal. Pon aquí los enlaces de los anuncios de cada página.</span>
        </div>
      </div>

      <div className="sheet-group">
        <h3>Anuncios</h3>
        {product && product.adLinks.length > 0 && (
          <p className="small" style={{ margin: 0 }}>
            Tiene {plural(product.adLinks.length, 'anuncio')} asociado{product.adLinks.length === 1 ? '' : 's'}.{' '}
            <button type="button" className="link-inline" onClick={() => onSeeAds(product.id)}>Verlos en la pestaña Anuncios</button>
          </p>
        )}
        <Field label={extras.length ? `Enlaces de anuncio de ${f.formPage || 'la página principal'} (opcional)` : 'Enlaces de anuncio (opcional)'} hint="Uno por línea, por ejemplo fb.me/abc123. Cuando un cliente escriba desde ese anuncio, Athena le habla de este producto de una vez, sin preguntarle cuál le interesa. El enlace sale en el chat de quien llegó por el anuncio.">
          <textarea rows={2} value={f.adLinks} onChange={(e) => setF({ ...f, adLinks: e.target.value })} placeholder="fb.me/abc123" />
        </Field>
      </div>

      <div className="sheet-group">
        <h3>Mensaje de bienvenida</h3>
        <Field label="Mensaje de bienvenida de este producto (opcional)" hint="Lo primero que Athena le manda al cliente cuando le presenta este producto, tal cual está aquí (con emojis y saltos de línea), junto con las fotos. Solo se usa si en los ajustes no hay un mensaje de bienvenida general: si lo hay, ese va primero y este no se manda.">
          <textarea maxLength={1500} rows={6} value={f.welcomeMessage} onChange={(e) => setF({ ...f, welcomeMessage: e.target.value })} placeholder={'Hola, bienvenido 😊\nTenemos disponible una excelente promoción:\n…\n¿En qué ciudad te ubicas?'} />
        </Field>
      </div>
    </FormModal>
  );
}
