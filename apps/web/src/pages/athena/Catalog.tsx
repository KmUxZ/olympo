// Athena · lo que Athena sabe: catálogo de productos, anuncios y preguntas frecuentes. No responde nada que no esté aquí o en los ajustes.
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi } from '../../lib/api';
import { ErrorNote, PageHero } from '../../components/ui';
import { AdsTab } from './catalog/AdsTab';
import { FaqTab } from './catalog/FaqTab';
import { ProductSheet } from './catalog/ProductSheet';
import { ProductsTab } from './catalog/ProductsTab';
import type { StateFilter } from './catalog/ProductsTab';
import type { Faq, LineOption, Product } from './catalog/types';
import { ViewSwitch, useAthenaView } from './view';

type Tab = 'productos' | 'anuncios' | 'respuestas';
const TABS: [Tab, string][] = [['productos', 'Productos'], ['anuncios', 'Anuncios'], ['respuestas', 'Respuestas frecuentes']];

export function AthenaCatalog() {
  const view = useAthenaView();
  // La pestaña y el producto de los anuncios viven en la dirección: se puede volver atrás, recargar o compartir el enlace.
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.some(([t]) => t === params.get('tab')) ? (params.get('tab') as Tab) : 'productos';
  const adProduct = params.get('producto') ?? '';
  const go = (next: Tab, producto = '') => setParams((prev) => {
    const p = new URLSearchParams(prev);
    if (next === 'productos') p.delete('tab'); else p.set('tab', next);
    if (producto) p.set('producto', producto); else p.delete('producto');
    return p;
  });
  // Cada pestaña se monta la primera vez que se abre y luego se conserva: así los anuncios no se piden hasta que se miran,
  // y al volver a una pestaña siguen su búsqueda y sus filtros.
  const [visited, setVisited] = useState<Set<Tab>>(new Set([tab]));
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));

  const products = useApi<{ products: Product[] }>('/api/athena/products');
  const faqs = useApi<{ items: Faq[] }>('/api/athena/knowledge');
  const lines = useApi<{ lines: LineOption[] }>('/api/athena/lines').data?.lines ?? [];
  const list = products.data?.products;
  const reloadProducts = async () => { await products.reload(); };

  // La búsqueda y el filtro viven aquí: abrir y cerrar la ficha no los toca, y la lista sigue donde estaba.
  const [search, setSearch] = useState('');
  const [state, setState] = useState<StateFilter>('');
  const [product, setProduct] = useState<Product | 'new' | null>(null);

  return (
    <>
      <PageHero
        tone="athena"
        title="Catálogo y respuestas"
        subtitle="Todo lo que Athena puede decirle a un cliente sale de aquí. Lo que no esté escrito, lo pasa a una persona."
        kpis={[{ label: 'Productos activos', value: (list ?? []).filter((p) => p.active).length }, { label: 'Preguntas frecuentes', value: (faqs.data?.items ?? []).filter((f) => f.active).length }]}
      >
        {view.isAdmin && <ViewSwitch full={view.full} setFull={view.setFull} />}
      </PageHero>
      <ErrorNote error={products.error} />
      <div className="tabs page-tabs" role="tablist" aria-label="Secciones del catálogo">
        {TABS.map(([t, label]) => <button key={t} type="button" role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls={`panel-${t}`} onClick={() => go(t)}>{label}</button>)}
      </div>

      <div role="tabpanel" id="panel-productos" aria-labelledby="tab-productos" hidden={tab !== 'productos'}>
        {visited.has('productos') && <ProductsTab products={list} lines={lines} full={view.full} search={search} setSearch={setSearch} state={state} setState={setState} onOpen={setProduct} onSeeAds={(id) => go('anuncios', id)} reload={reloadProducts} />}
      </div>
      <div role="tabpanel" id="panel-anuncios" aria-labelledby="tab-anuncios" hidden={tab !== 'anuncios'}>
        {visited.has('anuncios') && <AdsTab products={list ?? []} full={view.full} product={adProduct} setProduct={(id) => go('anuncios', id)} reloadProducts={reloadProducts} />}
      </div>
      <div role="tabpanel" id="panel-respuestas" aria-labelledby="tab-respuestas" hidden={tab !== 'respuestas'}>
        {visited.has('respuestas') && <FaqTab items={faqs.data?.items} error={faqs.error} reload={async () => { await faqs.reload(); }} />}
      </div>

      {product && (
        <ProductSheet
          key={product === 'new' ? 'new' : product.id}
          product={product === 'new' ? null : product}
          lines={lines}
          onClose={() => setProduct(null)}
          onSaved={async () => { setProduct(null); await reloadProducts(); }}
          onChanged={reloadProducts}
          onRemoved={async () => { setProduct(null); await reloadProducts(); }}
          onSeeAds={(id) => { setProduct(null); go('anuncios', id); }}
        />
      )}
    </>
  );
}
