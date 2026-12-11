// Athena · catálogo: la lista de productos. Una sola lista para las dos vistas:
// la compacta deja lo que se usa a diario; la completa añade las columnas para comparar y diagnosticar.
import { Fragment, useState } from 'react';
import { api } from '../../../lib/api';
import { Badge, Empty, ErrorNote, Loading } from '../../../components/ui';
import { isDraft, linesOf, money, pagesOf, plural, problemsOf } from './types';
import type { LineOption, Product } from './types';

export type StateFilter = '' | 'on' | 'off' | 'draft' | 'problem';

interface Props {
  products: Product[] | undefined;
  lines: LineOption[];
  /** Vista completa: más columnas, detalle desplegable y filtro de problemas. */
  full: boolean;
  search: string;
  setSearch: (v: string) => void;
  state: StateFilter;
  setState: (v: StateFilter) => void;
  onOpen: (p: Product | 'new') => void;
  onSeeAds: (productId: string) => void;
  reload: () => Promise<void>;
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function ProductsTab({ products, lines, full, search, setSearch, state, setState, onOpen, onSeeAds, reload }: Props) {
  const [toggling, setToggling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  async function toggle(p: Product, active: boolean) {
    setToggling(p.id);
    setError(null);
    try {
      await api('PATCH', `/api/athena/products/${p.id}`, { active });
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setToggling(null);
    }
  }
  const flip = (id: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  const list = products ?? [];
  const needle = fold(search.trim());
  const shown = list.filter((p) =>
    (!needle || [p.name, p.offers, p.formPage, p.category, ...(full ? [p.description] : [])].some((x) => fold(x ?? '').includes(needle)))
    && (state === '' || (state === 'on' && p.active) || (state === 'off' && !p.active) || (state === 'draft' && isDraft(p)) || (state === 'problem' && problemsOf(p, lines).length > 0)));
  const drafts = list.filter(isDraft).length;
  const withProblems = list.filter((p) => problemsOf(p, lines).length > 0).length;
  const filtering = Boolean(needle || state);
  const columns = full ? 7 : 4;

  return (
    <div className="card">
      <div className="toolbar">
        <input type="search" aria-label="Buscar producto" placeholder="Buscar producto" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label="Filtrar por estado" value={state} onChange={(e) => setState(e.target.value as StateFilter)}>
          <option value="">Todos los estados</option>
          <option value="on">Encendidos</option>
          <option value="off">Apagados</option>
          {(drafts > 0 || state === 'draft') && <option value="draft">Borradores de un anuncio ({drafts})</option>}
          {(full || withProblems > 0 || state === 'problem') && <option value="problem">Con algo por revisar ({withProblems})</option>}
        </select>
        {filtering && <span className="small muted">{shown.length} de {list.length}</span>}
        <span className="spacer" />
        <button className="btn primary sm" onClick={() => onOpen('new')}>Añadir producto</button>
      </div>
      <ErrorNote error={error} />
      {!products ? <Loading /> : !list.length ? <Empty>Sin productos. Athena no puede ofrecer ni dar precios hasta que cargues al menos uno.</Empty> : !shown.length ? <Empty>Ningún producto coincide con la búsqueda. <button className="link-inline" onClick={() => { setSearch(''); setState(''); }}>Quitar filtros</button></Empty> : (
        <div className="table-wrap">
          <table className="catalog-table">
            <thead>
              <tr>
                <th>Producto</th><th>Precio</th><th className="hide-sm">Oferta</th>
                {full && <><th className="hide-sm">Página</th><th className="hide-sm">Sale en</th><th className="hide-sm">Contenido</th></>}
                <th>Athena lo ofrece</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const problems = problemsOf(p, lines);
                const where = linesOf(p, lines);
                const open = expanded.has(p.id);
                return (
                  <Fragment key={p.id}>
                    <tr>
                      <td style={{ maxWidth: full ? 300 : 420 }}>
                        <button type="button" className="link-name" onClick={() => onOpen(p)} aria-label={`Abrir ${p.name}`}>{p.name}</button>
                        {isDraft(p) && <> <Badge tone="warn">Borrador</Badge></>}
                        {p.offers && <span className="sub show-sm">{p.offers}</span>}
                        {problems.filter((x) => !full || !x.startsWith('Sin fotos')).map((x) => <span key={x} className="sub warn-text">{x}</span>)}
                        {!full && p.adLinks?.length > 0 && <span className="sub"><button type="button" className="link-inline" onClick={() => onSeeAds(p.id)}>{plural(p.adLinks.length, 'anuncio')}</button></span>}
                        {full && <span className="sub"><button type="button" className="link-inline" aria-expanded={open} onClick={() => flip(p.id)}>{open ? 'Ocultar detalle' : 'Ver detalle'}</button></span>}
                      </td>
                      <td className="nowrap">{money(p.price)}</td>
                      <td className="hide-sm" style={{ maxWidth: full ? 200 : 300 }}>{p.offers ? <span className="clip-1" title={p.offers}>{p.offers}</span> : <span className="muted">—</span>}</td>
                      {full && (
                        <>
                          <td className="hide-sm" style={{ maxWidth: 180 }}>{pagesOf(p).length ? <>{p.formPage || 'La general'}{pagesOf(p).length > 1 && <span className="sub">+ {plural(pagesOf(p).length - 1, 'página')} más</span>}</> : <span className="muted">Sin página</span>}</td>
                          <td className="hide-sm" style={{ maxWidth: 200 }}>{!lines.length ? <span className="muted">—</span> : where.length ? <span className="clip-1" title={where.join(', ')}>{where.length > 2 ? `${where.slice(0, 2).join(', ')} +${where.length - 2}` : where.join(', ')}</span> : <span className="warn-text">Ninguna línea</span>}</td>
                          <td className="nowrap hide-sm">
                            <span className={p.images.length ? '' : 'warn-text'}>{plural(p.images.length, 'foto')}</span>{p.videos?.length ? ` · ${plural(p.videos.length, 'video')}` : ''}
                            <span className="sub">{p.adLinks?.length ? <button type="button" className="link-inline" onClick={() => onSeeAds(p.id)}>{plural(p.adLinks.length, 'anuncio')}</button> : 'Sin anuncios'}</span>
                          </td>
                        </>
                      )}
                      <td>
                        <label className="switch" title={p.active ? 'Encendido: Athena lo ofrece. Toca para apagarlo.' : 'Apagado: Athena no lo ofrece ni lo menciona. Toca para encenderlo.'}>
                          <input type="checkbox" role="switch" checked={p.active} disabled={toggling === p.id} onChange={(e) => void toggle(p, e.target.checked)} aria-label={`Athena ofrece ${p.name}`} />
                          <span className="switch-track" aria-hidden="true" />
                          <span className="switch-label hide-sm">{p.active ? 'Encendido' : 'Apagado'}</span>
                        </label>
                      </td>
                    </tr>
                    {full && open && (
                      <tr className="detail">
                        <td colSpan={columns}>
                          <strong>Descripción.</strong> {p.description || 'Sin descripción'}
                          {p.offers && <>{'\n'}<strong>Ofertas.</strong> {p.offers}</>}
                          {'\n'}<strong>Páginas.</strong> {pagesOf(p).length ? `${pagesOf(p).join(', ')}${pagesOf(p).length > 1 ? ` (principal: ${p.formPage || 'la general'})` : ''}` : 'Sin página'}
                          {p.category && <>{'\n'}<strong>Categoría.</strong> {p.category}</>}
                          {where.length > 0 && <>{'\n'}<strong>Sale en.</strong> {where.join(', ')}</>}
                          {'\n'}<strong>Contenido.</strong> {plural(p.images.length, 'foto')}{p.videos?.length ? ` · ${plural(p.videos.length, 'video')}` : ''} · {plural(p.adLinks?.length ?? 0, 'anuncio')}
                          {'\n'}<strong>Bienvenida propia.</strong> {p.welcomeMessage ? p.welcomeMessage : 'No tiene'}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
