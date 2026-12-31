// Athena · catálogo: los tipos y las cuentas que comparten la lista, la ficha del producto y los anuncios.
export interface Product { id: string; name: string; description: string; price: number; offers: string; category: string; active: boolean; images: string[]; videos?: string[]; adLinks: string[]; formPage: string; extraPages?: { page: string; links: string[] }[]; welcomeMessage: string; origin?: string }
export interface LineOption { id: string; name: string; pageId: string; formPages: string[] }
/** Lo que se leyó del anuncio en Meta y lo que Athena decidió con él. */
export interface AdInfo { pageName: string; text: string; status: string; decision: string; reason: string; product: { id: string; name: string; page: string; confidence: string; active?: boolean } | null }
export interface Ad { link: string; chats: number; sales: number; lastAt: string; lineName: string | null; lines?: { name: string; chats: number }[]; productId: string | null; productName: string | null; page: string; info?: AdInfo | null }
export interface MetaStatus { connected: boolean; userName: string; accounts: number; expiresAt: string | null; autoAssign: boolean; /** Asignar sin dudar: por producto y precio, sin dejar sugerencias. */ sure: boolean; status: string; failing: boolean; syncedAt: string | null; ads: number; reviewing: boolean; /** Cuentas que el permiso ya no alcanza y por las que siguen llegando clientes. */ lostAccounts: { id: string; chats: number }[] }
export interface Faq { id: string; question: string; answer: string; active: boolean }

export const money = (n: number) => `$${n.toLocaleString('es-CO')}`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Un borrador es un producto que Athena creó sola por un anuncio y que nadie ha encendido. */
export const isDraft = (p: Product) => p.origin === 'anuncio' && !p.active;
/** Todas las páginas de un producto: la principal y las demás. */
export const pagesOf = (p: Product) => [p.formPage, ...(p.extraPages ?? []).map((x) => x.page)].filter(Boolean);
/** En qué líneas se ofrece un producto: en las que atienden alguna de sus páginas, y en las que no tienen páginas marcadas (ofrecen todo). */
export const linesOf = (p: Product, lines: LineOption[]) => lines.filter((l) => !l.formPages?.length || pagesOf(p).some((page) => l.formPages.includes(page))).map((l) => l.name || l.pageId);

/** Por qué un producto encendido no se está ofreciendo o va a responder mal. Vacío = sin problemas. */
export function problemsOf(p: Product, lines: LineOption[]): string[] {
  const out: string[] = [];
  if (isDraft(p)) out.push('Borrador de un anuncio: revísalo y enciéndelo');
  if (!p.active) return out;
  if (lines.length && !linesOf(p, lines).length) out.push(pagesOf(p).length ? 'Ninguna línea atiende esta página: no se está ofreciendo' : 'Sin página: no se está ofreciendo en ninguna línea');
  if (!p.images.length) out.push('Sin fotos');
  if (!p.description.trim()) out.push('Sin descripción');
  return out;
}
