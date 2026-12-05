// Código DANE de un municipio a partir del nombre que escribe la gente. Lo piden los operadores que crean
// la guía por API (LogiGho): 8 dígitos = municipio (5) + «000».
import { findCity } from './address.ts';
import { DANE_MUNICIPALITIES } from './dane-codes.ts';

const norm = (s: string) => s.toUpperCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();

interface Place { name: string; department: string; code: string }
const PLACES: Place[] = [];
const BY_NAME = new Map<string, Place[]>();
for (const [dep, list] of Object.entries(DANE_MUNICIPALITIES)) {
  for (const item of list.split('|')) {
    const cut = item.lastIndexOf(':');
    const place = { name: norm(item.slice(0, cut)), department: norm(dep), code: item.slice(cut + 1) };
    PLACES.push(place);
    BY_NAME.set(place.name, [...(BY_NAME.get(place.name) ?? []), place]);
  }
}

/** Nombres de uso común que no son el nombre oficial del municipio. */
const ALIASES: Record<string, string> = {
  BOGOTA: '11001', 'BOGOTA D C': '11001', 'BOGOTA DC': '11001', 'SANTA FE DE BOGOTA': '11001',
  CALI: '76001', BUGA: '76111', CARTAGENA: '13001', TUMACO: '52835', MOMPOS: '13468', MOMPOX: '13468',
  'SAN ANDRES': '88001', 'SAN ANDRES ISLA': '88001', TOLU: '70820', 'SANTAFE DE ANTIOQUIA': '05042', 'SANTA FE DE ANTIOQUIA': '05042',
  'CARMEN DE BOLIVAR': '13244', UBATE: '25843', 'PUERTO INIRIDA': '94001', MARIQUITA: '73443',
};

const sameDepartment = (a: string, b: string) => a === b || a.includes(b) || b.includes(a) || (a.includes('SAN ANDRES') && b.includes('SAN ANDRES'));

/**
 * Código DANE de 8 dígitos del municipio, o null si no se reconoce o el nombre existe en varios departamentos
 * y no se sabe cuál es. `department` es opcional: desempata los nombres repetidos.
 */
export function daneCode(rawCity: string, rawDepartment = ''): string | null {
  const city = norm(rawCity.split(/[,\-/(]/)[0] ?? '') || norm(rawCity);
  if (!city) return null;
  let department = norm(rawDepartment).replace(/^BOGOTA.*$/, 'BOGOTA D C');
  if (!department) department = norm(findCity(rawCity)?.department ?? '').replace(/^BOGOTA.*$/, 'BOGOTA D C');
  const pick = (found: Place[]): string | null => {
    if (found.length === 1) return `${found[0].code}000`;
    if (!found.length || !department) return null;
    const mine = found.filter((p) => sameDepartment(p.department, department));
    return mine.length === 1 ? `${mine[0].code}000` : null;
  };
  const exact = BY_NAME.get(city) ?? [];
  // Un nombre exacto en otro departamento no sirve si la persona escribió el suyo: mejor no adivinar.
  if (exact.length) return pick(exact);
  if (ALIASES[city]) return `${ALIASES[city]}000`;
  // «Cúcuta» → «San José de Cúcuta», «Buga» → «Guadalajara de Buga»: el nombre corto al final del oficial.
  return pick(PLACES.filter((p) => p.name.endsWith(` ${city}`) || p.name.startsWith(`${city} `)));
}
