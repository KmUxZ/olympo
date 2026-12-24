// Athena · asignar un anuncio «sin dudar»: con el producto que reconoció la IA y el precio que dice el anuncio, se
// escoge uno solo. Aquí no se consulta nada: son las reglas, para poder probarlas con anuncios reales.

/** Lo que se necesita de un producto para compararlo con un anuncio. */
export interface Sellable { id: string; name: string; category?: string; price: number; offers: string; active: boolean; /** ¿Lo ofrece alguna de las líneas por las que llega el anuncio? */ inLine?: boolean }

/** Los precios (en pesos) que dice un texto: «$79.900», «99900», «69,900 COP». Sin medidas («10.000 mAh») ni celulares. */
export function pricesIn(text: string): number[] {
  // Los anuncios escriben a veces con cifras decoradas: NFKC las vuelve normales.
  const t = text.normalize('NFKC');
  const out = new Set<number>();
  for (const m of t.matchAll(/(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+|\d{5,7})(?!\d|[.,]\d)(?!\s*(?:mah|w|watts?|ml|mg|gr?|kg|btu|lumens?|rpm|hz|m2)\b)/gi)) {
    const n = Number(m[1].replace(/[.,]/g, ''));
    if (n >= 10_000 && n <= 5_000_000) out.add(n);
  }
  return [...out];
}

/**
 * Cuántos de los precios del anuncio son de este producto (el suyo o los de sus ofertas). Un redondeo no es otro precio:
 * el anuncio dice $99.900 y el catálogo $100.000.
 */
export function priceHits(adPrices: number[], p: { price: number; offers: string }): number {
  const own = [p.price, ...pricesIn(p.offers ?? '')].filter((n) => n > 0);
  return adPrices.filter((n) => own.some((o) => Math.abs(n - o) <= o * 0.01)).length;
}

export type PriceFit = 'igual' | 'distinto' | 'sin_precio';
export interface Picked<T> { product: T; fit: PriceFit; /** Solo uno era el mejor. Si es falso, otro producto quedaba igual de bien y mandó el orden de la IA. */ clear: boolean }

/**
 * El producto de un anuncio: el que reconoció la IA o, si otro que vende lo mismo tiene más precios del anuncio, ese.
 * Con los mismos precios gana el que está encendido, luego el que se ofrece en la línea por la que llega y luego el que dijo la IA.
 */
export function pickProduct<T extends Sellable>(text: string, main: T, others: T[] = []): Picked<T> {
  const prices = pricesIn(text);
  const rank = [main, ...others.filter((o) => o.id !== main.id)].map((product, i) => ({ product, i, key: [priceHits(prices, product), Number(product.active), Number(product.inLine !== false)] }));
  const diff = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] - a[i];
    return 0;
  };
  rank.sort((a, b) => diff(a.key, b.key) || a.i - b.i);
  const best = rank[0];
  const hasPrice = prices.length > 0 && (best.product.price > 0 || pricesIn(best.product.offers ?? '').length > 0);
  return { product: best.product, fit: best.key[0] > 0 ? 'igual' : hasPrice ? 'distinto' : 'sin_precio', clear: rank.length < 2 || diff(best.key, rank[1].key) !== 0 };
}

const pesos = (n: number) => `$${n.toLocaleString('es-CO')}`;
/** El aviso de que el anuncio y el catálogo no dicen el mismo precio. Empieza por «Ojo» para que la pantalla lo resalte. */
export function priceWarning(text: string, p: { name: string; price: number }): string {
  return `Ojo: el anuncio dice ${pricesIn(text).slice(0, 4).map(pesos).join(', ')} y «${p.name}» está en el catálogo a ${pesos(p.price)}. Revisa cuál es el precio correcto.`;
}

// ── El mensaje con el que llega el cliente ──
// Algunos anuncios le dejan escrito el primer mensaje al cliente («Quiero la PROMO DE 12 BOXER Y 12 MEDIAS POR 79.900»).
// Es la última opción, para cuando el texto del anuncio no se pudo leer en Meta.

const plain = (s: string) => s.normalize('NFKC').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** Palabras que están en los nombres de los productos pero no dicen qué se vende. */
const VAGUE = new Set(['promo', 'combo', 'oferta', 'para', 'hombre', 'mujer', 'dama', 'nino', 'nina', 'grati', 'media', 'par', 'nuevo', 'nueva', 'unidad', 'color', 'talla', 'equipo', 'diseno', 'tienda', 'producto', 'interior']);
const wordsOf = (s: string) => plain(s).split(' ').filter((w) => w.length >= 4 && !/^\d+$/.test(w)).map((w) => w.replace(/(es|s)$/, '')).filter((w) => w.length >= 3 && !VAGUE.has(w));

/** ¿El mensaje nombra algo que se vende en este catálogo? «Quiero más información» no dice nada: no vale la pena mirarlo. */
export function namesProduct(text: string, products: { name: string; category?: string }[]): boolean {
  const known = new Set(products.flatMap((p) => wordsOf(`${p.name} ${p.category ?? ''}`)));
  return wordsOf(text).some((w) => known.has(w));
}

/** Un número largo seguido es un celular o una cédula: ese mensaje es del cliente y no se guarda como texto del anuncio. */
const PERSONAL = /\d{7,}|3\d{2}[\s.-]\d{3}[\s.-]?\d{4}/;

/**
 * Entre los primeros mensajes de los clientes de un mismo anuncio (uno por chat), el que dejó escrito el anuncio y dice
 * qué vende. Vale si trae el producto y un precio del catálogo, o si llegó igual en dos chats o más: lo que escribe un solo
 * cliente por su cuenta («¿tienen bóxer?») no dice de qué es el anuncio. Vacío si ninguno sirve.
 */
export function adMessage(texts: string[], products: Sellable[]): string {
  const list = texts.map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 300)).filter((t) => t && !PERSONAL.test(t) && namesProduct(t, products));
  const keys = list.map(plain);
  let best = '';
  let most = 0;
  for (let i = 0; i < list.length; i++) {
    // El cliente puede completar lo que venía escrito («soy talla» → «soy talla 39»): cuenta como el mismo mensaje.
    const same = keys[i].length >= 15 ? keys.filter((k) => k.startsWith(keys[i])).length : 0;
    const prices = pricesIn(list[i]);
    const priced = products.some((p) => priceHits(prices, p) > 0 && namesProduct(list[i], [p]));
    if (!priced && same < 2) continue;
    const score = same + (priced ? 1000 : 0);
    if (score > most) {
      most = score;
      best = list[i];
    }
  }
  return best;
}
