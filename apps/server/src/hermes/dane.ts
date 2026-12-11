// Código DANE de un municipio a partir del nombre que escribe la gente. Lo piden los operadores que crean
// la guía por API (LogiGho): 8 dígitos = municipio (5) + «000».
import { findCity } from './address.ts';
import { DANE_CENTROS } from './dane-centros.ts';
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
  // Apodos con que se conoce un municipio: «Armenia Mantequilla» es Armenia, Antioquia (no la de Quindío).
  'ARMENIA MANTEQUILLA': '05059',
};

const sameDepartment = (a: string, b: string) => a === b || a.includes(b) || b.includes(a) || (a.includes('SAN ANDRES') && b.includes('SAN ANDRES'));

/** Centros poblados (corregimientos, inspecciones, caseríos): no son municipios, pero tienen código DANE propio de 8 dígitos. */
interface Hamlet { name: string; code: string; municipality: Place }
const HAMLETS = new Map<string, Hamlet[]>();
const BY_CODE = new Map(PLACES.map((p) => [p.code, p]));
for (const [mun, list] of Object.entries(DANE_CENTROS)) {
  const municipality = BY_CODE.get(mun);
  if (!municipality) continue;
  for (const item of list.split('|')) {
    const cut = item.lastIndexOf(':');
    const name = item.slice(0, cut);
    HAMLETS.set(name, [...(HAMLETS.get(name) ?? []), { name, code: mun + item.slice(cut + 1), municipality }]);
  }
}
const DEPARTMENTS = [...new Set(PLACES.map((p) => p.department))];
/** «TOLIMA», «VALLE» → el departamento tal como lo nombra el DANE, o '' si el texto no es un departamento. */
function departmentOf(text: string): string {
  const t = norm(text).replace(/^BOGOTA.*$/, 'BOGOTA D C');
  if (!t) return '';
  if (DEPARTMENTS.includes(t)) return t;
  const close = DEPARTMENTS.filter((d) => sameDepartment(d, t));
  return close.length === 1 ? close[0] : '';
}

/**
 * Código DANE de 8 dígitos del municipio o del centro poblado, o null si no se reconoce o el nombre existe en
 * varios sitios y no se sabe cuál es. `department` es opcional: desempata los nombres repetidos. La ciudad puede
 * traerlo pegado, como en la lista del equipo: «CHICORAL/TOLIMA» o «GAITANIA/PLANADAS/TOLIMA» (con el municipio).
 */
export function daneCode(rawCity: string, rawDepartment = ''): string | null {
  const city = norm(rawCity.split(/[,\-/(]/)[0] ?? '') || norm(rawCity);
  if (!city) return null;
  const parts = rawCity.split(/[,/]/).map(norm).filter(Boolean);
  const tail = parts.length > 1 ? departmentOf(parts[parts.length - 1]) : '';
  let department = norm(rawDepartment).replace(/^BOGOTA.*$/, 'BOGOTA D C');
  if (!department) department = tail;
  if (!department) department = norm(findCity(rawCity)?.department ?? '').replace(/^BOGOTA.*$/, 'BOGOTA D C');
  const pick = (found: Place[]): Place | null => {
    if (found.length === 1) return found[0];
    if (!found.length || !department) return null;
    // El departamento exacto manda: «CAUCA» no es «VALLE DEL CAUCA», aunque uno contenga al otro.
    const exact = found.filter((p) => p.department === department);
    if (exact.length === 1) return exact[0];
    const mine = found.filter((p) => sameDepartment(p.department, department));
    return mine.length === 1 ? mine[0] : null;
  };
  const municipality = (name: string): Place | null => {
    const exact = BY_NAME.get(name) ?? [];
    // Un nombre exacto en otro departamento no sirve si la persona escribió el suyo: mejor no adivinar.
    if (exact.length) return pick(exact);
    if (ALIASES[name]) return BY_CODE.get(ALIASES[name]) ?? null;
    // «DON MATIAS» es «DONMATIAS» para el DANE, y «EL PEÑOL» a veces va pegado: se compara también sin espacios.
    const glued = PLACES.filter((p) => p.name.replace(/ /g, '') === name.replace(/ /g, ''));
    if (glued.length) return pick(glued);
    // «Cúcuta» → «San José de Cúcuta», «Buga» → «Guadalajara de Buga»: el nombre corto al final del oficial.
    const short = pick(PLACES.filter((p) => p.name.endsWith(` ${name}`) || p.name.startsWith(`${name} `)));
    if (short) return short;
    // La lista de ciudades del equipo recorta los nombres largos: «SAN PEDRO DE LOS MIL» es San Pedro de los Milagros.
    // Solo con dos palabras o más y la última de al menos tres letras, para no tomar «SAN» por cualquier San.
    const words = name.split(' ');
    if (words.length >= 2 && words[words.length - 1].length >= 3) {
      const cut = pick(PLACES.filter((p) => p.name.startsWith(name) && p.name.length > name.length));
      if (cut) return cut;
    }
    // «ARMENIA MANTEQUILLA», «ANDES ANTIOQUIA»: el nombre oficial seguido de un apodo o de otra palabra. Se toma el más largo que encaje.
    const longest = PLACES.filter((p) => name.startsWith(`${p.name} `)).sort((a, b) => b.name.length - a.name.length);
    return longest.length ? pick(longest.filter((p) => p.name.length === longest[0].name.length)) : null;
  };
  const found = municipality(city);
  // Si el municipio que se llama así queda en el departamento escrito (o no se escribió ninguno), es ese.
  if (found && (!department || sameDepartment(found.department, department))) return `${found.code}000`;
  // Si no, puede ser un corregimiento: «Chicoral» es de Espinal. Tiene que quedar uno solo; si no, no se adivina.
  // El DANE escribe algunos con guion o paréntesis («NARANJAL - LAS FONDAS»): se busca también el nombre entero.
  let hamlets = HAMLETS.get(city) ?? HAMLETS.get(parts[0] ?? '') ?? [];
  if (department) hamlets = hamlets.filter((h) => sameDepartment(h.municipality.department, department));
  if (hamlets.length > 1) {
    // «GAITANIA/PLANADAS/TOLIMA»: el del medio es el municipio.
    const middle = parts.slice(1, tail ? -1 : undefined).map((p) => municipality(p)?.code).filter(Boolean);
    if (middle.length) hamlets = hamlets.filter((h) => middle.includes(h.municipality.code));
  }
  if (hamlets.length === 1) return hamlets[0].code;
  return found ? `${found.code}000` : null;
}
