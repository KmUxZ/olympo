// Lee las etiquetas de un PDF de guías de Interrapidísimo (el que se descarga de su plataforma) para casar cada
// guía con su pedido de Hermes. El navegador saca el texto de cada página con pdf.js y aquí se interpreta.
// La etiqueta no trae el celular del cliente: se casa por el código Hermes si viene en las observaciones, o por
// nombre + ciudad + valor a cobrar.
import { daneCode } from './dane.ts';

export interface LabelData {
  page: number;
  guide: string;
  name: string;
  address: string;
  city: string;
  value: number | null;
  /** Código Hermes («H-001834») si alguien lo escribió en las observaciones o la referencia de la guía. */
  code: string;
}

const norm = (s: string) => s.toUpperCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

/** Texto de una página (los pedazos que entrega pdf.js unidos con « | ») → datos de la etiqueta, o null si no es una. */
export function parseInterLabel(text: string, page: number): LabelData | null {
  const guide = /GU[IÍ]A:\s*(\d{9,15})/i.exec(text)?.[1] ?? '';
  if (!guide) return null;
  const parts = text.split('|').map((s) => s.trim()).filter(Boolean);
  // Después del código postal del remitente vienen el nombre, la dirección y la ciudad del destinatario.
  const firstPostal = parts.findIndex((s) => /^COD\.?\s*POSTAL:/i.test(s));
  const name = firstPostal >= 0 ? parts[firstPostal + 1] ?? '' : '';
  // La dirección puede venir partida en varios pedazos: la ciudad es el primero con «CIUDAD\\DEPTO\\PAÍS» después del nombre.
  const cityAt = firstPostal >= 0 ? parts.findIndex((seg, i) => i > firstPostal + 1 && /^[^\\]+\\[^\\]+\\/.test(seg)) : -1;
  const address = cityAt > 0 ? parts.slice(firstPostal + 2, cityAt).join(' ') : parts[firstPostal + 2] ?? '';
  const city = cityAt > 0 ? parts[cityAt].split('\\').slice(0, 2).join('/') : '';
  const after = text.slice(Math.max(0, text.search(/Valor a cobrar/i)));
  const money = /\$\s*([\d.]+)/.exec(after)?.[1];
  const value = money ? Number(money.replace(/\./g, '')) : null;
  // Solo «H-» y seis cifras, como los escribe Hermes: «Casa H 105» en una dirección no cuenta.
  const code = /\bH-(\d{6})\b/i.exec(text)?.[1];
  return { page, guide, name: /COD\.?\s*POSTAL/i.test(name) ? '' : name, address, city, value: Number.isFinite(value) ? value : null, code: code ? `H-${code}` : '' };
}

export interface OpenOrder { id: string; code: string; customer_name: string; city: string; total: number; phone: string }

const tokens = (s: string) => norm(s).split(' ').filter((t) => t.length > 1);
/** Mismo nombre aunque falte un apellido o venga en otro orden: todas las palabras del más corto están en el otro. */
export function sameName(a: string, b: string): boolean {
  const x = tokens(a), y = tokens(b);
  if (x.length === 0 || y.length === 0) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= Math.min(2, long.length) && short.every((t) => long.includes(t));
}
const sameCity = (a: string, b: string) => {
  const ca = daneCode(a), cb = daneCode(b);
  if (ca && cb) return ca.slice(0, 5) === cb.slice(0, 5);
  const x = norm(a.split(/[/\\,]/)[0] ?? ''), y = norm(b.split(/[/\\,]/)[0] ?? '');
  return Boolean(x) && x === y;
};

export type Match = { order: OpenOrder; how: string } | { order: null; detail: string; candidates: string[] };

/**
 * Busca el pedido de una etiqueta entre los confirmados sin guía. Primero el código Hermes; si no, el nombre tiene
 * que coincidir y, si hay más de uno, desempatan el valor a cobrar y la ciudad. Nunca adivina entre dos.
 */
export function matchLabel(label: LabelData, open: OpenOrder[]): Match {
  if (label.code) {
    const byCode = open.find((o) => o.code === label.code);
    if (byCode) return { order: byCode, how: 'código Hermes' };
  }
  let found = open.filter((o) => sameName(o.customer_name, label.name));
  if (!found.length) return { order: null, detail: 'Ningún pedido confirmado sin guía tiene ese nombre.', candidates: [] };
  const withValue = label.value !== null ? found.filter((o) => Math.round(o.total) === label.value) : [];
  const withCity = found.filter((o) => sameCity(o.city, label.city));
  const both = withValue.filter((o) => withCity.includes(o));
  if (both.length === 1) return { order: both[0], how: 'nombre, ciudad y valor' };
  if (both.length > 1) found = both;
  else if (found.length === 1 && (withValue.length === 1 || withCity.length === 1)) return { order: found[0], how: withValue.length ? 'nombre y valor' : 'nombre y ciudad' };
  else if (found.length > 1 && withValue.length === 1 && !withCity.length) found = withValue;
  if (found.length === 1 && !withValue.length && !withCity.length) return { order: null, detail: `El nombre coincide con ${found[0].code}, pero no la ciudad ni el valor: revísalo a mano.`, candidates: [found[0].code] };
  return { order: null, detail: `Coincide con ${found.length} pedidos: asígnala a mano.`, candidates: found.slice(0, 6).map((o) => o.code) };
}
