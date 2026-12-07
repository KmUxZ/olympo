// Athena · de qué producto es cada anuncio. Lo usan la pantalla de Anuncios (a mano) y la lectura de Meta (sola).
import { db } from '../db/db.ts';

export interface AdProduct { id: string; name: string; active: boolean; ad_links: string[]; form_page: string; extra_pages: { page: string; links: string[] }[] }

/**
 * Asigna un anuncio a un producto (o lo deja sin asignar con `productId` null). Un anuncio es de un solo producto y, si el
 * producto se vende desde varias páginas, de una sola de ellas: la página solo cuenta si es una de las adicionales.
 * Devuelve el producto y la página con que quedó, o null si el producto no existe.
 */
export async function assignAd(companyId: string, link: string, productId: string | null, page = ''): Promise<{ product: AdProduct | null; page: string } | null> {
  const { rows } = await db.query<AdProduct>(`SELECT id, name, active, ad_links, form_page, extra_pages FROM athena_products WHERE company_id = $1`, [companyId]);
  const target = productId ? rows.find((p) => p.id === productId) ?? null : null;
  if (productId && !target) return null;
  const extra = target ? (target.extra_pages ?? []).find((x) => x.page === page) : undefined;
  for (const p of rows) {
    const before = p.ad_links ?? [], beforeExtras = p.extra_pages ?? [];
    const should = p.id === productId;
    const next = should ? (before.includes(link) ? before : [...before, link]) : before.filter((x) => x !== link);
    const extras = beforeExtras.map((x) => ({ page: x.page, links: should && x.page === extra?.page ? (x.links.includes(link) ? x.links : [...x.links, link]) : x.links.filter((l) => l !== link) }));
    if (JSON.stringify(next) === JSON.stringify(before) && JSON.stringify(extras) === JSON.stringify(beforeExtras)) continue;
    await db.query(`UPDATE athena_products SET ad_links = $2::jsonb, extra_pages = $3::jsonb WHERE id = $1`, [p.id, JSON.stringify(next), JSON.stringify(extras)]);
  }
  return { product: target, page: target ? (extra?.page ?? target.form_page) : '' };
}

/** ¿El anuncio ya tiene producto? */
export async function isAssigned(companyId: string, link: string): Promise<boolean> {
  return (await db.query(`SELECT 1 FROM athena_products WHERE company_id = $1 AND ad_links ? $2 LIMIT 1`, [companyId, link])).rows.length > 0;
}
