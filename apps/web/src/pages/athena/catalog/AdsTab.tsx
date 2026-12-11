// Athena · catálogo: los anuncios por los que llegan los clientes y de qué producto es cada uno.
// La lista se pide al entrar a la pestaña, no al abrir el catálogo.
import { useEffect, useState } from 'react';
import { api, useApi } from '../../../lib/api';
import { Empty, ErrorNote, Loading } from '../../../components/ui';
import { AdNote, MetaPanel } from './meta';
import { isDraft } from './types';
import type { Ad, Product } from './types';

interface Props {
  products: Product[];
  /** Vista completa: muestra la línea y el último chat de cada anuncio. */
  full: boolean;
  /** Producto por el que se abre filtrada (desde el contador de anuncios de un producto). */
  product: string;
  setProduct: (id: string) => void;
  reloadProducts: () => Promise<void>;
}

export function AdsTab({ products, full, product, setProduct, reloadProducts }: Props) {
  const ads = useApi<{ ads: Ad[] }>('/api/athena/ads');
  /** Lo que se acaba de escoger en cada anuncio: se muestra de una vez, sin esperar a que la lista vuelva del servidor. */
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [adSearch, setAdSearch] = useState('');
  const [adLine, setAdLine] = useState('');
  const [adPage, setAdPage] = useState('');
  // Búsqueda por un enlace de Facebook que no es el del clic (compartir el video, el reel, la publicación): la hace el servidor.
  const [found, setFound] = useState<{ url: string; reason: string; ads: Ad[] } | null>(null);
  const [finding, setFinding] = useState(false);
  // Al llegar con otro producto escogido se limpia la búsqueda por enlace, que mandaría sobre el filtro.
  useEffect(() => { if (product) setFound(null); }, [product]);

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
  /** Decirle a Athena de qué producto es un anuncio. */
  async function assignAd(link: string, productId: string, page = '') {
    setError(null);
    setPicked((p) => ({ ...p, [link]: productId }));
    try {
      await api('PUT', '/api/athena/ads', { link, productId: productId || null, page });
      await Promise.all([ads.reload(), reloadProducts(), found ? findFacebookAd(found.url) : null]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPicked((p) => { const { [link]: _, ...rest } = p; return rest; });
    }
  }

  const allAds = ads.data?.ads ?? [];
  const unassigned = allAds.filter((a) => !a.productId).length;
  const suggested = allAds.filter((a) => !a.productId && a.info?.decision === 'sugerido' && a.info.product).length;
  const adLinesOf = (a: Ad) => (a.lines?.length ? a.lines.map((l) => l.name) : a.lineName ? [a.lineName] : []);
  const adLineNames = [...new Set(allAds.flatMap(adLinesOf))].sort((x, y) => x.localeCompare(y));
  const adPageNames = [...new Set(allAds.map((a) => a.page).filter(Boolean))].sort((x, y) => x.localeCompare(y));
  const adFiltering = Boolean(adSearch.trim() || adLine || product || adPage);
  const needle = adSearch.trim().toLowerCase().replace(/^https?:\/\//, '');
  const matches = (a: Ad) => !needle || [a.link, a.info?.text, a.info?.pageName, a.productName].some((x) => (x ?? '').toLowerCase().includes(needle));
  const shownAds = found && found.url === adSearch.trim() ? found.ads : allAds.filter((a) =>
    (fbUrl ? true : matches(a))
    && (!adLine || adLinesOf(a).includes(adLine))
    && (!product || (product === '-' ? !a.productId : a.productId === product))
    && (!adPage || a.page === adPage));
  // El producto escogido sale en el filtro aunque todavía no tenga anuncios en la lista.
  const productOptions = products.filter((p) => p.id === product || allAds.some((a) => a.productId === p.id));

  return (
    <div className="card">
      <div className="card-head"><h3>Anuncios</h3><span className="small muted">{ads.data ? `${unassigned} sin asignar${suggested ? ` · ${suggested} con sugerencia` : ''}` : ''}</span></div>
      <p className="small muted" style={{ margin: '12px 16px' }}>
        Cuando un cliente escribe desde un anuncio de Meta, Athena guarda de cuál vino. Dile aquí de qué producto es cada anuncio y, desde el siguiente chat, arranca con ese producto aunque el cliente solo diga «hola».
        Abre el enlace para ver cuál anuncio es.
      </p>
      <ErrorNote error={error ?? ads.error} />
      <MetaPanel onReviewed={async () => { await Promise.all([ads.reload(), reloadProducts()]); }} />
      {(allAds.length > 0 || adFiltering) && (
        <div className="toolbar" style={{ paddingTop: 0 }}>
          <input type="search" aria-label="Buscar anuncio" placeholder="Enlace, texto o página del anuncio" title="Busca por el enlace del anuncio, su texto o su página. También puedes pegar el enlace de Facebook del video o la publicación (el de «Compartir»)." value={adSearch} onChange={(e) => { setAdSearch(e.target.value); setFound(null); }} onKeyDown={(e) => { if (e.key === 'Enter' && fbUrl) void findFacebookAd(); }} />
          {fbUrl && <button className="btn sm primary" disabled={finding} onClick={() => void findFacebookAd()}>{finding ? 'Buscando…' : 'Buscar este anuncio'}</button>}
          <select aria-label="Filtrar por producto" value={product} onChange={(e) => setProduct(e.target.value)}>
            <option value="">Todos los productos</option>
            <option value="-">Sin asignar</option>
            {productOptions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select aria-label="Filtrar por línea" value={adLine} onChange={(e) => setAdLine(e.target.value)}>
            <option value="">Todas las líneas</option>
            {adLineNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <select aria-label="Filtrar por página" value={adPage} onChange={(e) => setAdPage(e.target.value)}>
            <option value="">Todas las páginas</option>
            {adPageNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          {adFiltering && <button className="btn sm ghost" onClick={() => { setAdSearch(''); setAdLine(''); setProduct(''); setAdPage(''); setFound(null); }}>Quitar filtros</button>}
          {adFiltering && ads.data && <span className="small muted">{shownAds.length} de {allAds.length} anuncios · {shownAds.reduce((n, a) => n + a.chats, 0)} chats · {shownAds.reduce((n, a) => n + a.sales, 0)} ventas</span>}
        </div>
      )}
      {fbUrl && !found && !finding && <p className="small muted" style={{ margin: '0 16px 12px' }}>Es un enlace de Facebook: pulsa «Buscar este anuncio» para encontrar a qué anuncio del catálogo corresponde. Tarda unos segundos.</p>}
      {found && found.url === adSearch.trim() && (found.ads.length
        ? <div className="alert ok" role="status" style={{ margin: '0 16px 12px' }}>Ese enlace es de {found.ads.length === 1 ? 'este anuncio' : `estos ${found.ads.length} anuncios`} (los clientes entran por el enlace corto). Asígnale el producto correcto aquí abajo.</div>
        : <div className="alert info" role="status" style={{ margin: '0 16px 12px' }}>{found.reason || 'No encontré ese anuncio.'}</div>)}
      {!ads.data ? (ads.error ? null : <Loading />) : allAds.length && !shownAds.length ? (found ? null : <Empty>Ningún anuncio coincide con esos filtros.</Empty>) : allAds.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Anuncio</th>{full && <th>Línea</th>}<th>Chats</th><th>Ventas</th>{full && <th>Último chat</th>}<th>Producto</th><th className={full ? '' : 'hide-sm'}>Página</th></tr></thead>
            <tbody>
              {shownAds.map((a) => (
                <tr key={a.link}>
                  <td style={{ maxWidth: 320 }}>
                    <a href={`https://${a.link}`} target="_blank" rel="noreferrer noopener">{a.link}</a>
                    {a.info?.pageName && <span className="sub"><strong>{a.info.pageName}</strong></span>}
                    {a.info?.text && <span className="sub" title={a.info.text} style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{a.info.text}</span>}
                    {!full && adLinesOf(a).length > 0 && <span className="sub">{adLinesOf(a).join(', ')}</span>}
                  </td>
                  {full && <td>{(a.lines?.length ?? 0) > 1 ? a.lines!.map((l) => <span key={l.name} style={{ display: 'block' }}>{l.name} ({l.chats})</span>) : (a.lineName || <span className="muted">—</span>)}</td>}
                  <td>{a.chats}</td>
                  <td>{a.sales || <span className="muted">—</span>}</td>
                  {full && <td className="nowrap">{new Date(a.lastAt).toLocaleString('es-CO', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>}
                  <td>
                    <select aria-label={`Producto del anuncio ${a.link}`} value={picked[a.link] ?? a.productId ?? ''} onChange={(e) => void assignAd(a.link, e.target.value)} style={(picked[a.link] ?? a.productId) ? undefined : { borderColor: 'var(--color-danger)' }}>
                      <option value="">Sin asignar</option>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.name}{isDraft(p) ? ' (borrador)' : ''}</option>)}
                    </select>
                    <AdNote ad={a} onAccept={(id, page) => void assignAd(a.link, id, page)} />
                  </td>
                  <td className={full ? '' : 'hide-sm'}>{(() => {
                    // Solo hay que elegir página cuando el producto se vende desde varias.
                    const owner = products.find((p) => p.id === a.productId);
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
  );
}
