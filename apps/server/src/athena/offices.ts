// Athena · oficinas de Interrapidísimo donde el cliente puede reclamar su pedido (oficinas-inter.txt, una por línea:
// «DEPARTAMENTO|CIUDAD|DIRECCIÓN|BARRIO», copiadas del Excel del equipo). Con esto la venta de oficina se registra con la
// dirección real de la oficina y no con lo que el cliente recuerde. Nunca se adivina: si en la ciudad hay varias y lo que
// dijo el cliente no señala una sola, no se elige ninguna.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Office { department: string; city: string; address: string; barrio: string }

const plain = (s: string) => s.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9Ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
let index: Map<string, Office[]> | null = null;

function load(): Map<string, Office[]> {
  if (index) return index;
  index = new Map();
  const lines = readFileSync(fileURLToPath(new URL('./listas/oficinas-inter.txt', import.meta.url)), 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const [department = '', city = '', address = '', barrio = ''] = line.split('|');
    if (!city || !address) continue;
    const office = { department: plain(department), city, address, barrio };
    // «SOTOMAYOR(LOS ANDES)» también se encuentra por «SOTOMAYOR».
    for (const key of new Set([plain(city), plain(city.split('(')[0])])) if (key) (index.get(key) ?? index.set(key, []).get(key)!).push(office);
  }
  return index;
}

/** Las oficinas de una ciudad, dada como en el formulario («MAGANGUE/BOLIVAR»). */
export function officesOf(cityValue: string): Office[] {
  const cut = cityValue.lastIndexOf('/');
  const name = plain(cut > 0 ? cityValue.slice(0, cut) : cityValue);
  const department = cut > 0 ? plain(cityValue.slice(cut + 1)) : '';
  const found = load().get(name) ?? load().get(plain(name.split('(')[0])) ?? [];
  const same = found.filter((o) => !department || !o.department || o.department === department);
  return [...new Set(same)];
}

/** Los números de una dirección, en orden: «CLL 17 #3 - 64» → 17, 3, 64. */
const numbers = (s: string) => plain(s).match(/\d+/g) ?? [];

/**
 * La oficina de esa ciudad que corresponde a lo que dijo el cliente (la dirección o el barrio de la oficina).
 * Si en la ciudad solo hay una, es esa. Si hay varias y lo dicho no señala una sola, `null`.
 */
export function pickOffice(cityValue: string, said: { oficina?: string; barrio?: string } = {}): Office | null {
  const all = officesOf(cityValue);
  if (all.length <= 1) return all[0] ?? null;
  const text = plain(`${said.oficina ?? ''} ${said.barrio ?? ''}`);
  if (!text) return null;
  const saidNumbers = numbers(said.oficina ?? '');
  const byAddress = all.filter((o) => { const n = numbers(o.address).slice(0, 3); return n.length >= 2 && n.every((x, i) => saidNumbers[i] === x); });
  if (byAddress.length === 1) return byAddress[0];
  const byBarrio = all.filter((o) => { const b = plain(o.barrio); return b.length >= 4 && b !== 'CENTRO' && ` ${text} `.includes(` ${b} `); });
  if (byBarrio.length === 1) return byBarrio[0];
  const centro = / CENTRO /.test(` ${text} `) ? all.filter((o) => plain(o.barrio) === 'CENTRO') : [];
  return centro.length === 1 ? centro[0] : null;
}

/** Como queda escrita en el formulario. */
export const officeLine = (o: Office) => `OFICINA INTERRAPIDISIMO ${o.address}${o.barrio ? `, BARRIO ${o.barrio}` : ''}`;
