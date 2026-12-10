// Athena · lo que Athena sabe: catálogo de productos y preguntas frecuentes. No responde nada que no esté aquí o en los ajustes.
import { useEffect, useRef, useState } from 'react';
import { api, useApi } from '../../lib/api';
import { useAuth } from '../../auth';
import { Badge, Empty, ErrorNote, Field, FormModal, Loading, PageHero } from '../../components/ui';

interface Product { id: string; name: string; description: string; price: number; offers: string; category: string; active: boolean; images: string[]; videos?: string[]; adLinks: string[]; formPage: string; extraPages?: { page: string; links: string[] }[]; welcomeMessage: string; origin?: string }
interface LineOption { id: string; name: string; pageId: string; formPages: string[] }
/** Lo que se leyó del anuncio en Meta y lo que Athena decidió con él. */
interface AdInfo { pageName: string; text: string; status: string; decision: string; reason: string; product: { id: string; name: string; page: string; confidence: string; active?: boolean } | null }
interface Ad { link: string; chats: number; sales: number; lastAt: string; lineName: string | null; lines?: { name: string; chats: number }[]; productId: string | null; productName: string | null; page: string; info?: AdInfo | null }
interface MetaStatus { connected: boolean; userName: string; accounts: number; expiresAt: string | null; autoAssign: boolean; status: string; failing: boolean; syncedAt: string | null; ads: number; reviewing: boolean }
interface Faq { id: string; question: string; answer: string; active: boolean }
const money = (n: number) => `$${n.toLocaleString('es-CO')}`;

export function AthenaCatalog() {
  const products = useApi<{ products: Product[] }>('/api/athena/products');
  const faqs = useApi<{ items: Faq[] }>('/api/athena/knowledge');
  const ads = useApi<{ ads: Ad[] }>('/api/athena/ads');
  /** Lo que se acaba de escoger en cada anuncio: se muestra de una vez, sin esperar a que la lista vuelva del servidor. */
  const [picked, setPicked] = useState<Record<string, string>>({});
  const lines = useApi<{ lines: LineOption[] }>('/api/athena/lines').data?.lines ?? [];
  /** Todas las páginas de un producto: la principal y las demás. */
  const pagesOf = (p: Product) => [p.formPage, ...(p.extraPages ?? []).map((x) => x.page)].filter(Boolean);
  /** En qué líneas se ofrece un producto: en las que atienden alguna de sus páginas, y en las que no tienen páginas marcadas (ofrecen todo). */
  const linesOf = (p: Product) => lines.filter((l) => !l.formPages?.length || pagesOf(p).some((page) => l.formPages.includes(page))).map((l) => l.name || l.pageId);
  const [product, setProduct] = useState<Product | 'new' | null>(null);
  const [faq, setFaq] = useState<Faq | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = products.data?.products ?? [];
  // Filtros de la lista de anuncios.
  const [adSearch, setAdSearch] = useState('');
  const [adLine, setAdLine] = useState('');
  const [adProduct, setAdProduct] = useState('');
  const [adPage, setAdPage] = useState('');
  // Búsqueda por un enlace de Facebook que no es el del clic (compartir el video, el reel, la publicación): la hace el servidor.
  const [found, setFound] = useState<{ url: string; reason: string; ads: Ad[] } | null>(null);
  const [finding, setFinding] = useState(false);
  const fbUrl = /(facebook\.com|fb\.watch)\//i.test(adSearch) && !/fb\.me\//i.test(adSearch) ? adSearch.trim() : '';
  async function findFacebookAd(url = fbUrl) {
    if (!url) return;
    setFinding(true);
    setError(null);
    try {
      const r = await api<{ ok: boolean; reason: string; links: string[] }>('GET', `/api/athena/ads/find?url=${encodeURIComponent(url)}`);
      const list = r.links.length ? (await api<{ ads: Ad[] }>('GET', `/api/athena/ads?links=${encodeURIComponent(r.links.join(','))}`)).ads : [];
      setFound({ url, reason: r.reason, ads: list });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setFinding(false);
    }
  }
  const allAds = ads.data?.ads ?? [];
  const suggested = allAds.filter((a) => !a.productId && a.info?.decision === 'sugerido' && a.info.product).length;
  const adLinesOf = (a: Ad) => (a.lines?.length ? a.lines.map((l) => l.name) : a.lineName ? [a.lineName] : []);
  const adLineNames = [...new Set(allAds.flatMap(adLinesOf))].sort((x, y) => x.localeCompare(y));
  const adPageNames = [...new Set(allAds.map((a) => a.page).filter(Boolean))].sort((x, y) => x.localeCompare(y));
  const adFiltering = Boolean(adSearch.trim() || adLine || adProduct || adPage);
  const needle = adSearch.trim().toLowerCase().replace(/^https?:\/\//, '');
  const matches = (a: Ad) => !needle || [a.link, a.info?.text, a.info?.pageName, a.productName].some((x) => (x ?? '').toLowerCase().includes(needle));
  const shownAds = found && found.url === adSearch.trim() ? found.ads : allAds.filter((a) =>
    (fbUrl ? true : matches(a))
    && (!adLine || adLinesOf(a).includes(adLine))
    && (!adProduct || (adProduct === '-' ? !a.productId : a.productId === adProduct))
    && (!adPage || a.page === adPage));
  const items = faqs.data?.items ?? [];

  const [toggling, setToggling] = useState<string | null>(null);
  async function toggle(p: Product, active: boolean) {
    setToggling(p.id);
    setError(null);
    try {
      await api('PATCH', `/api/athena/products/${p.id}`, { active });
      await products.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setToggling(null);
    }
  }

  /** Decirle a Athena de qué producto es un anuncio. */
  async function assignAd(link: string, productId: string, page = '') {
    setError(null);
    setPicked((p) => ({ ...p, [link]: productId }));
    try {
      await api('PUT', '/api/athena/ads', { link, productId: productId || null, page });
      await Promise.all([ads.reload(), products.reload(), found ? findFacebookAd(found.url) : null]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPicked((p) => { const { [link]: _, ...rest } = p; return rest; });
    }
  }

  async function remove(path: string, label: string, reload: () => Promise<unknown>) {
    if (!window.confirm(`¿Quitar ${label}? Athena dejará de usarlo.`)) return;
    setError(null);
    try {
      await api('DELETE', path);
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <>
      <PageHero
        tone="athena"
        title="Catálogo y respuestas"
        subtitle="Todo lo que Athena puede decirle a un cliente sale de aquí. Lo que no esté escrito, lo pasa a una persona."
        kpis={[{ label: 'Productos activos', value: list.filter((p) => p.active).length }, { label: 'Preguntas frecuentes', value: items.filter((f) => f.active).length }]}
      />
      <ErrorNote error={error ?? products.error ?? faqs.error} />

      <div className="card">
        <div className="card-head"><h3>Productos</h3><button className="btn primary sm" onClick={() => setProduct('new')}>Añadir producto</button></div>
        {!products.data ? <Loading /> : list.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Producto</th><th>Precio</th><th>Ofertas</th><th>Estado</th><th></th></tr></thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id}>
                    <td style={{ maxWidth: 380 }}><strong>{p.name}</strong>{p.origin === 'anuncio' && !p.active && <> <Badge tone="warn">Borrador de un anuncio</Badge><span className="sub" style={{ color: 'var(--color-warn, #b45309)' }}>Athena lo creó porque llegó un anuncio de algo que no estaba en el catálogo. Revisa el nombre, el precio, las ofertas y las fotos, y enciéndelo.</span></>}<span className="sub">{p.description || 'Sin descripción'}</span><span className="sub">{p.images.length ? `${p.images.length} foto${p.images.length === 1 ? '' : 's'}` : 'Sin fotos'}{p.videos?.length ? ` · ${p.videos.length} video${p.videos.length === 1 ? '' : 's'}` : ''}{p.adLinks?.length ? ` · ${p.adLinks.length} anuncio${p.adLinks.length === 1 ? '' : 's'}` : ''}</span>{pagesOf(p).length > 0 && <span className="sub">{pagesOf(p).length > 1 ? `Páginas: ${pagesOf(p).join(', ')} (principal: ${p.formPage || 'la general'})` : `Página: ${pagesOf(p)[0]}`}</span>}{p.welcomeMessage && <span className="sub">Con bienvenida propia</span>}{lines.length > 0 && p.active && (linesOf(p).length
                      ? <span className="sub">Sale en: {linesOf(p).join(', ')}</span>
                      : <span className="sub" style={{ color: 'var(--color-warn, #b45309)' }}>{pagesOf(p).length ? 'Ninguna línea atiende esta página: no se está ofreciendo' : 'Sin página: no se está ofreciendo en ninguna línea'}</span>)}</td>
                    <td className="nowrap">{money(p.price)}</td>
                    <td style={{ maxWidth: 260 }}>{p.offers || <span className="muted">—</span>}</td>
                    <td>
                      <label className="switch" title={p.active ? 'Encendido: Athena lo ofrece. Toca para apagarlo.' : 'Apagado: Athena no lo ofrece ni lo menciona. Toca para encenderlo.'}>
                        <input type="checkbox" role="switch" checked={p.active} disabled={toggling === p.id} onChange={(e) => void toggle(p, e.target.checked)} aria-label={`Athena ofrece ${p.name}`} />
                        <span className="switch-track" aria-hidden="true" />
                        <span className="switch-label">{p.active ? 'Encendido' : 'Apagado'}</span>
                      </label>
                    </td>
                    <td className="nowrap"><button className="btn sm" onClick={() => setProduct(p)}>Editar</button> <button className="btn sm ghost" onClick={() => void remove(`/api/athena/products/${p.id}`, `«${p.name}»`, products.reload)}>Quitar</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Sin productos. Athena no puede ofrecer ni dar precios hasta que cargues al menos uno.</Empty>}
      </div>

      <div className="card">
        <div className="card-head"><h3>Anuncios</h3><span className="small muted">{ads.data ? `${ads.data.ads.filter((a) => !a.productId).length} sin asignar${suggested ? ` · ${suggested} con sugerencia` : ''}` : ''}</span></div>
        <p className="small muted" style={{ margin: '0 16px 12px' }}>
          Cuando un cliente escribe desde un anuncio de Meta, Athena guarda de cuál vino. Dile aquí de qué producto es cada anuncio y, desde el siguiente chat, arranca con ese producto aunque el cliente solo diga «hola».
          Abre el enlace para ver cuál anuncio es.
        </p>
        <MetaPanel onReviewed={async () => { await Promise.all([ads.reload(), products.reload()]); }} />
        {allAds.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', margin: '0 16px 12px' }}>
            <input aria-label="Buscar anuncio" placeholder="Enlace, texto o página del anuncio" title="Busca por el enlace del anuncio, su texto o su página. También puedes pegar el enlace de Facebook del video o la publicación (el de «Compartir»)." value={adSearch} onChange={(e) => { setAdSearch(e.target.value); setFound(null); }} onKeyDown={(e) => { if (e.key === 'Enter' && fbUrl) void findFacebookAd(); }} style={{ maxWidth: 260 }} />
            {fbUrl && <button className="btn sm primary" disabled={finding} onClick={() => void findFacebookAd()}>{finding ? 'Buscando…' : 'Buscar este anuncio'}</button>}
            <select aria-label="Filtrar por línea" value={adLine} onChange={(e) => setAdLine(e.target.value)}>
              <option value="">Todas las líneas</option>
              {adLineNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <select aria-label="Filtrar por producto" value={adProduct} onChange={(e) => setAdProduct(e.target.value)}>
              <option value="">Todos los productos</option>
              <option value="-">Sin asignar</option>
              {list.filter((p) => allAds.some((a) => a.productId === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select aria-label="Filtrar por página" value={adPage} onChange={(e) => setAdPage(e.target.value)}>
              <option value="">Todas las páginas</option>
              {adPageNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            {adFiltering && <button className="btn sm ghost" onClick={() => { setAdSearch(''); setAdLine(''); setAdProduct(''); setAdPage(''); setFound(null); }}>Quitar filtros</button>}
            {adFiltering && <span className="small muted">{shownAds.length} de {allAds.length} anuncios · {shownAds.reduce((n, a) => n + a.chats, 0)} chats · {shownAds.reduce((n, a) => n + a.sales, 0)} ventas</span>}
          </div>
        )}
        {fbUrl && !found && !finding && <p className="small muted" style={{ margin: '0 16px 12px' }}>Es un enlace de Facebook: pulsa «Buscar este anuncio» para encontrar a qué anuncio del catálogo corresponde. Tarda unos segundos.</p>}
        {found && found.url === adSearch.trim() && (found.ads.length
          ? <div className="alert ok" role="status" style={{ margin: '0 16px 12px' }}>Ese enlace es de {found.ads.length === 1 ? 'este anuncio' : `estos ${found.ads.length} anuncios`} (los clientes entran por el enlace corto). Asígnale el producto correcto aquí abajo.</div>
          : <div className="alert info" role="status" style={{ margin: '0 16px 12px' }}>{found.reason || 'No encontré ese anuncio.'}</div>)}
        {!ads.data ? <Loading /> : ads.data.ads.length && !shownAds.length ? (found ? null : <Empty>Ningún anuncio coincide con esos filtros.</Empty>) : ads.data.ads.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Anuncio</th><th>Línea</th><th>Chats</th><th>Ventas</th><th>Último chat</th><th>Producto</th><th>Página</th></tr></thead>
              <tbody>
                {shownAds.map((a) => (
                  <tr key={a.link}>
                    <td style={{ maxWidth: 320 }}>
                      <a href={`https://${a.link}`} target="_blank" rel="noreferrer noopener">{a.link}</a>
                      {a.info?.pageName && <span className="sub"><strong>{a.info.pageName}</strong></span>}
                      {a.info?.text && <span className="sub" title={a.info.text} style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{a.info.text}</span>}
                    </td>
                    <td>{(a.lines?.length ?? 0) > 1 ? a.lines!.map((l) => <span key={l.name} style={{ display: 'block' }}>{l.name} ({l.chats})</span>) : (a.lineName || <span className="muted">—</span>)}</td>
                    <td>{a.chats}</td>
                    <td>{a.sales || <span className="muted">—</span>}</td>
                    <td className="nowrap">{new Date(a.lastAt).toLocaleString('es-CO', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                    <td>
                      <select aria-label={`Producto del anuncio ${a.link}`} value={picked[a.link] ?? a.productId ?? ''} onChange={(e) => void assignAd(a.link, e.target.value)} style={(picked[a.link] ?? a.productId) ? undefined : { borderColor: 'var(--color-danger)' }}>
                        <option value="">Sin asignar</option>
                        {list.map((p) => <option key={p.id} value={p.id}>{p.name}{p.origin === 'anuncio' && !p.active ? ' (borrador)' : ''}</option>)}
                      </select>
                      <AdNote ad={a} onAccept={(id, page) => void assignAd(a.link, id, page)} />
                    </td>
                    <td>{(() => {
                      // Solo hay que elegir página cuando el producto se vende desde varias.
                      const owner = list.find((p) => p.id === a.productId);
                      if (!owner) return <span className="muted">—</span>;
                      if (!owner.extraPages?.length) return a.page || <span className="muted">—</span>;
                      return (
                        <select aria-label={`Página del anuncio ${a.link}`} value={owner.extraPages.some((x) => x.page === a.page) ? a.page : ''} onChange={(e) => void assignAd(a.link, owner.id, e.target.value)}>
                          <option value="">{owner.formPage || 'La general'} (principal)</option>
                          {owner.extraPages.map((x) => <option key={x.page} value={x.page}>{x.page}</option>)}
                        </select>
                      );
                    })()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Aún no ha llegado ningún cliente desde un anuncio en las líneas que lee Athena. Aparecerán aquí solos.</Empty>}
      </div>

      <div className="card">
        <div className="card-head"><h3>Preguntas frecuentes</h3><button className="btn primary sm" onClick={() => setFaq('new')}>Añadir pregunta</button></div>
        {!faqs.data ? <Loading /> : items.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Cuando pregunten</th><th>Athena responde</th><th>Estado</th><th></th></tr></thead>
              <tbody>
                {items.map((f) => (
                  <tr key={f.id}>
                    <td style={{ maxWidth: 300 }}><strong>{f.question}</strong></td>
                    <td style={{ maxWidth: 460 }}>{f.answer}</td>
                    <td>{f.active ? <Badge tone="ok">Activa</Badge> : <Badge>Oculta</Badge>}</td>
                    <td className="nowrap"><button className="btn sm" onClick={() => setFaq(f)}>Editar</button> <button className="btn sm ghost" onClick={() => void remove(`/api/athena/knowledge/${f.id}`, 'esta pregunta', faqs.reload)}>Quitar</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>Sin preguntas frecuentes. Añade las dudas que más se repiten: tallas, garantía, cómo se usa, tiempos.</Empty>}
      </div>

      {product && <ProductModal product={product === 'new' ? null : product} onClose={() => setProduct(null)} onSaved={async () => { setProduct(null); await products.reload(); }} onChanged={async () => { await products.reload(); }} />}
      {faq && <FaqModal faq={faq === 'new' ? null : faq} onClose={() => setFaq(null)} onSaved={async () => { setFaq(null); await faqs.reload(); }} />}
    </>
  );
}

/** Debajo del producto de un anuncio: qué hizo Athena con él, o su sugerencia para aceptar con un clic. */
function AdNote({ ad, onAccept }: { ad: Ad; onAccept: (productId: string, page: string) => void }) {
  const i = ad.info;
  if (!i) return null;
  const confidence: Record<string, string> = { alta: 'muy probable', media: 'probable', baja: 'poco seguro' };
  if (ad.productId && i.decision === 'auto' && i.product?.id === ad.productId) return <span className="sub" title={i.reason}>Lo asignó Athena por el texto del anuncio</span>;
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
function MetaPanel({ onReviewed }: { onReviewed: () => Promise<void> }) {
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
          </div>
        </div>
      ) : (
        <div className={`alert ${m.failing ? 'danger' : ''}`} role="status" style={{ margin: 0 }}>
          <div>
            <strong>{m.failing ? 'Meta dejó de aceptar el permiso.' : 'Meta conectado.'}</strong>{' '}
            {m.userName && `A nombre de ${m.userName} · `}{m.accounts} cuenta(s) publicitaria(s) · {m.ads.toLocaleString('es-CO')} anuncio(s) leídos
            {m.expiresAt && ` · el permiso vence el ${date(m.expiresAt)}`}
          </div>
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

function ProductModal({ product, onClose, onSaved, onChanged }: { product: Product | null; onClose: () => void; onSaved: () => Promise<void>; onChanged: () => Promise<void> }) {
  // Los enlaces de las páginas adicionales se editan con su página; en el campo general quedan los de la principal.
  const extraLinks = new Set((product?.extraPages ?? []).flatMap((x) => x.links));
  const [f, setF] = useState({ name: product?.name ?? '', description: product?.description ?? '', price: product ? String(product.price) : '', offers: product?.offers ?? '', category: product?.category ?? '', active: product?.active ?? true, adLinks: (product?.adLinks ?? []).filter((l) => !extraLinks.has(l)).join('\n'), formPage: product?.formPage ?? '', welcomeMessage: product?.welcomeMessage ?? '' });
  const [extras, setExtras] = useState<{ page: string; adLinks: string }[]>((product?.extraPages ?? []).map((x) => ({ page: x.page, adLinks: x.links.join('\n') })));
  const setExtra = (i: number, patch: Partial<{ page: string; adLinks: string }>) => setExtras(extras.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const splitLinks = (text: string) => text.split(/[\s,]+/).filter(Boolean);
  // Las categorías salen del formulario de ventas configurado en los ajustes; sin formulario, el campo es libre.
  const formInfo = useApi<{ categories: string[]; pages: string[] }>('/api/athena/forms').data;
  const categories = formInfo?.categories ?? [];
  const pages = formInfo?.pages ?? [];
  async function save() {
    const body = { ...f, price: Math.max(0, Math.round(Number(f.price) || 0)), adLinks: splitLinks(f.adLinks), extraPages: extras.filter((x) => x.page.trim()).map((x) => ({ page: x.page.trim(), adLinks: splitLinks(x.adLinks) })) };
    await (product ? api('PUT', `/api/athena/products/${product.id}`, body) : api('POST', '/api/athena/products', body));
    await onSaved();
  }
  return (
    <FormModal title={product ? 'Editar producto' : 'Añadir producto'} onClose={onClose} onSubmit={save}>
      <div className="row">
        <div className="grow" style={{ flex: 2 }}><Field label="Nombre"><input required minLength={2} maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field></div>
        <div className="grow"><Field label="Precio"><input required type="number" min={0} value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field></div>
      </div>
      <Field label="Descripción" hint="Para qué sirve, tallas, colores, qué incluye. Athena lo usa tal cual para responder.">
        <textarea maxLength={4000} rows={6} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </Field>
      <Field label="Mensaje de bienvenida de este producto (opcional)" hint="Lo primero que Athena le manda al cliente cuando le presenta este producto, tal cual está aquí (con emojis y saltos de línea), junto con las fotos. Solo se usa si en los ajustes no hay un mensaje de bienvenida general: si lo hay, ese va primero y este no se manda.">
        <textarea maxLength={1500} rows={6} value={f.welcomeMessage} onChange={(e) => setF({ ...f, welcomeMessage: e.target.value })} placeholder={'Hola, bienvenido 😊\nTenemos disponible una excelente promoción:\n…\n¿En qué ciudad te ubicas?'} />
      </Field>
      <Field label="Ofertas (opcional)" hint="Ej.: 2 por $170.000 · 3 por $240.000. Athena no ofrece descuentos que no estén aquí.">
        <input maxLength={600} value={f.offers} onChange={(e) => setF({ ...f, offers: e.target.value })} />
      </Field>
      <Field label="Categoría en el formulario de ventas (opcional)" hint="Solo si Athena registra las ventas en el formulario de Google: la opción de «Producto» que le corresponde.">
        {categories.length ? (
          <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            <option value="">Sin categoría</option>
            {[...new Set([f.category, ...categories].filter(Boolean))].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        ) : <input maxLength={80} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} placeholder="Ej.: Camisetas Basicas" />}
      </Field>
      <Field label={extras.length ? 'Página principal en el formulario de ventas' : 'Página en el formulario de ventas'} hint="Con esta página se registran las ventas de este producto, y es lo que decide en qué WhatsApp se ofrece: sale en las líneas que tengan marcada esta página (Ajustes → Líneas). Sin página, solo sale en las líneas que no tienen ninguna página marcada.">
        {pages.length ? (
          <select value={f.formPage} onChange={(e) => setF({ ...f, formPage: e.target.value })}>
            <option value="">Sin página</option>
            {[...new Set([f.formPage, ...pages].filter(Boolean))].map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        ) : <input maxLength={80} value={f.formPage} onChange={(e) => setF({ ...f, formPage: e.target.value })} placeholder="Ej.: Tienda 35" />}
      </Field>
      <Field label={extras.length ? `Enlaces de anuncio de ${f.formPage || 'la página principal'} (opcional)` : 'Enlaces de anuncio (opcional)'} hint="Uno por línea, por ejemplo fb.me/abc123. Cuando un cliente escriba desde ese anuncio, Athena le habla de este producto de una vez, sin preguntarle cuál le interesa. El enlace sale en el chat de quien llegó por el anuncio.">
        <textarea rows={2} value={f.adLinks} onChange={(e) => setF({ ...f, adLinks: e.target.value })} placeholder="fb.me/abc123" />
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
      <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Athena puede ofrecerlo</label>
      {product ? <><ProductPhotos product={product} onChanged={onChanged} /><ProductVideos product={product} onChanged={onChanged} /></> : <p className="xs muted">Guarda el producto y ábrelo de nuevo para añadirle fotos y videos.</p>}
    </FormModal>
  );
}

function FaqModal({ faq, onClose, onSaved }: { faq: Faq | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [f, setF] = useState({ question: faq?.question ?? '', answer: faq?.answer ?? '', active: faq?.active ?? true });
  async function save() {
    await (faq ? api('PUT', `/api/athena/knowledge/${faq.id}`, f) : api('POST', '/api/athena/knowledge', f));
    await onSaved();
  }
  return (
    <FormModal title={faq ? 'Editar pregunta' : 'Añadir pregunta'} onClose={onClose} onSubmit={save}>
      <Field label="Cuando pregunten"><input required minLength={3} maxLength={300} value={f.question} onChange={(e) => setF({ ...f, question: e.target.value })} placeholder="Ej.: ¿Tiene garantía?" /></Field>
      <Field label="Athena responde"><textarea required minLength={2} maxLength={1500} rows={4} value={f.answer} onChange={(e) => setF({ ...f, answer: e.target.value })} /></Field>
      <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Activa</label>
    </FormModal>
  );
}

/** Reduce la foto en el navegador antes de subirla: lado mayor de 1280 px, JPEG. Así pesa poco y carga rápido en el chat. */
export async function shrink(file: File): Promise<{ mime: string; data: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  // Pancake recibe imágenes de hasta 500 KB: en base64 son unas 660.000 letras.
  for (const quality of [0.82, 0.7, 0.55, 0.4]) {
    const data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
    if (data.length <= 660_000) return { mime: 'image/jpeg', data };
  }
  throw new Error('La foto es demasiado grande incluso reducida. Prueba con otra.');
}

/** Lee un archivo y lo devuelve en base64, sin el encabezado «data:». */
const fileBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
  reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
  reader.readAsDataURL(file);
});

/** Videos que Athena le envía al cliente junto con las fotos del producto. */
function ProductVideos({ product, onChanged }: { product: Product; onChanged: () => Promise<void> }) {
  const [ids, setIds] = useState(product.videos ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const MAX = 2, MAX_MB = 15;

  async function add(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.type !== 'video/mp4') return setError(`«${file.name}» no es un video MP4. Guárdalo o expórtalo como MP4 y vuelve a subirlo.`);
    if (file.size > MAX_MB * 1024 * 1024) return setError(`«${file.name}» pesa ${(file.size / 1024 / 1024).toFixed(1)} MB y el máximo es ${MAX_MB} MB. Recórtalo o bájale la calidad.`);
    setBusy(true);
    try {
      const res = await api<{ id: string }>('POST', `/api/athena/products/${product.id}/videos`, { mime: 'video/mp4', data: await fileBase64(file) });
      setIds([...ids, res.id]);
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function drop(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api('DELETE', `/api/athena/videos/${id}`);
      setIds(ids.filter((x) => x !== id));
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="field" role="group" aria-label="Videos del producto">
      <span>{`Videos (${ids.length} de ${MAX})`}</span>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 8 }}>
        {ids.map((id) => (
          <div key={id} style={{ position: 'relative' }}>
            <video src={`/api/athena/videos/${id}`} controls preload="metadata" aria-label="Video del producto" style={{ width: '100%', borderRadius: 8, display: 'block', background: '#000' }} />
            <button type="button" className="btn sm" disabled={busy} onClick={() => void drop(id)} aria-label="Quitar video" style={{ position: 'absolute', top: 4, right: 4, padding: '0 6px', lineHeight: '20px' }}>×</button>
          </div>
        ))}
      </div>
      {ids.length < MAX && (
        <label className="btn sm" style={{ marginTop: 8, display: 'inline-block', cursor: busy ? 'wait' : 'pointer' }}>
          {busy ? 'Subiendo…' : 'Añadir video'}
          <input type="file" accept="video/mp4" className="sr-only" disabled={busy} onChange={(e) => { void add(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      )}
      <span className="hint">En MP4 y de hasta {MAX_MB} MB cada uno. Athena los envía después de las fotos cuando el cliente pregunta por este producto. Se guardan al instante, sin necesidad de pulsar Guardar.</span>
      <ErrorNote error={error} />
    </div>
  );
}

/** Fotos que Athena le envía al cliente cuando pregunta por el producto. */
function ProductPhotos({ product, onChanged }: { product: Product; onChanged: () => Promise<void> }) {
  const [ids, setIds] = useState(product.images);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const MAX = 35;

  async function add(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setError(null);
    try {
      let current = ids;
      for (const file of [...files].slice(0, MAX - ids.length)) {
        if (!file.type.startsWith('image/')) throw new Error(`«${file.name}» no es una imagen.`);
        const res = await api<{ id: string }>('POST', `/api/athena/products/${product.id}/images`, await shrink(file));
        current = [...current, res.id];
        setIds(current);
      }
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function drop(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api('DELETE', `/api/athena/images/${id}`);
      setIds(ids.filter((x) => x !== id));
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    // No es un <Field>: ese componente es una etiqueta, y un clic en cualquier parte activaría el primer botón de quitar.
    <div className="field" role="group" aria-label="Fotos del producto">
      <span>{`Fotos (${ids.length} de ${MAX})`}</span>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(88px, 1fr))', gap: 8 }}>
        {ids.map((id) => (
          <div key={id} style={{ position: 'relative' }}>
            <img src={`/api/athena/images/${id}`} alt="Foto del producto" style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 8, display: 'block' }} />
            <button type="button" className="btn sm" disabled={busy} onClick={() => void drop(id)} aria-label="Quitar foto" style={{ position: 'absolute', top: 4, right: 4, padding: '0 6px', lineHeight: '20px' }}>×</button>
          </div>
        ))}
      </div>
      {ids.length < MAX && (
        <label className="btn sm" style={{ marginTop: 8, display: 'inline-block', cursor: busy ? 'wait' : 'pointer' }}>
          {busy ? 'Subiendo…' : 'Añadir fotos'}
          <input type="file" accept="image/*" multiple className="sr-only" disabled={busy} onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />
        </label>
      )}
      <span className="hint">Athena las envía cuando el cliente pregunta por este producto. Se guardan al instante, sin necesidad de pulsar Guardar.</span>
      <ErrorNote error={error} />
    </div>
  );
}
