// Athena · ciudad y departamento tal como se escriben en el formulario de ventas («copiar del Excel»).
// Bogotá y Soacha van con la forma de la lista de municipios; el resto del país, con la lista de ciudades
// de País (ciudades-pais.txt, una por línea, copiada del Excel del equipo). Nunca se inventa un valor:
// si la ciudad no está o hay varias con ese nombre, se devuelve qué preguntarle al cliente.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findCity } from '../hermes/address.ts';

export type CityResult =
  | { ok: true; value: string; saleType: 'Bogotá' | 'País' }
  | { ok: false; reason: 'vacia' | 'no_encontrada' }
  | { ok: false; reason: 'ambigua'; departments: string[] };

const plain = (s: string) => s.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9Ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Las ventas de Bogotá y Soacha llevan «Bogotá» como tipo de venta; sus alrededores cuentan como País. */
const BOGOTA: Record<string, string> = {
  BOGOTA: 'BOGOTÁ, D.C. - BOGOTA', 'BOGOTA D C': 'BOGOTÁ, D.C. - BOGOTA', 'BOGOTA DC': 'BOGOTÁ, D.C. - BOGOTA', 'BOGOTA DISTRITO CAPITAL': 'BOGOTÁ, D.C. - BOGOTA', 'SANTA FE DE BOGOTA': 'BOGOTÁ, D.C. - BOGOTA',
  SOACHA: 'SOACHA - CUNDINAMARCA',
};
const DEPARTMENT_ALIAS: Record<string, string> = { VALLE: 'VALLE DEL CAUCA', 'NORTE SANTANDER': 'NORTE DE SANTANDER', GUAJIRA: 'LA GUAJIRA', 'SAN ANDRES': 'ARCHIPIELAGO DE SAN ANDRES PROVIDENCIA Y SANTA CATALINA' };

/** Ciudades que el Excel del equipo tiene recortadas: el nombre completo que dice el cliente → el del Excel. */
const CITY_ALIAS: Record<string, string> = { 'PUERTO BOYACA': 'PUERTO', 'PTO BOYACA': 'PUERTO' };

interface Entry { value: string; name: string; department: string }
let index: Map<string, Entry[]> | null = null;

function load(): Map<string, Entry[]> {
  if (index) return index;
  index = new Map();
  const lines = readFileSync(fileURLToPath(new URL('./listas/ciudades-pais.txt', import.meta.url)), 'utf8').split(/\r?\n/);
  for (const value of lines) {
    // Solo se usan las líneas con la forma «CIUDAD/DEPARTAMENTO»; las pocas mal formadas del Excel se ignoran.
    const cut = value.lastIndexOf('/');
    if (cut <= 0 || cut === value.length - 1) continue;
    const name = plain(value.slice(0, cut));
    const department = plain(value.slice(cut + 1));
    if (!name || !department) continue;
    const entry = { value, name, department };
    // «LAS PLATAS (SANTAFE)» también se encuentra por «LAS PLATAS».
    const short = plain(value.slice(0, cut).split('(')[0]);
    // «SANTAFE DE ANTIOQUIA» también se encuentra por «Santa Fe de Antioquia»: se guarda además sin espacios.
    for (const key of new Set([name, short, name.replace(/ /g, '')])) if (key) (index.get(key) ?? index.set(key, []).get(key)!).push(entry);
  }
  return index;
}

/**
 * La opción exacta del Excel para una ciudad. Con `department` se desempata cuando el nombre existe en varios;
 * sin él, se prefiere la ciudad principal conocida (Cartagena es la de Bolívar) y, si no la hay, se pide el departamento.
 */
export function resolveCity(rawCity: string, rawDepartment = '', opts: { office?: boolean } = {}): CityResult {
  // «Cali, Valle» o «Cali - Valle»: la segunda parte es el departamento.
  const parts = rawCity.split(/[,/]| - /).map((s) => s.trim()).filter(Boolean);
  const city = plain(parts[0] ?? '');
  if (!city) return { ok: false, reason: 'vacia' };
  const typed = plain(rawDepartment || parts[1] || '');
  const department = DEPARTMENT_ALIAS[typed] ?? typed;

  // El formulario de oficina usa siempre la lista de País, también para Bogotá y Soacha.
  const bogota = opts.office ? undefined : (BOGOTA[city] ?? (parts.length > 1 ? BOGOTA[plain(rawCity)] : undefined));
  if (bogota) return { ok: true, value: bogota, saleType: 'Bogotá' };

  // «Copey» o «Bagre» sin el artículo: en la lista están como «EL COPEY» y «EL BAGRE». Y al revés, «La Dorada» escrita sin «LA» en la lista.
  const found = load().get(city) ?? load().get(city.replace(/ /g, '')) ?? ['EL ', 'LA ', 'LOS ', 'LAS '].map((a) => load().get(a + city)).find((x) => x?.length) ?? load().get(city.replace(/^(EL|LA|LOS|LAS) /, '')) ?? (CITY_ALIAS[city] ? (load().get(CITY_ALIAS[city]) ?? []).filter((e) => !department || e.department === department || city.endsWith(e.department)) : []);
  if (!found.length) return { ok: false, reason: 'no_encontrada' };
  // El mismo par ciudad/departamento puede venir repetido con otra escritura: basta el primero.
  const byDepartment = new Map<string, Entry>();
  for (const e of found) if (!byDepartment.has(e.department)) byDepartment.set(e.department, e);
  if (department) {
    const hit = byDepartment.get(department);
    return hit ? { ok: true, value: hit.value, saleType: 'País' } : { ok: false, reason: 'ambigua', departments: [...byDepartment.keys()] };
  }
  if (byDepartment.size === 1) return { ok: true, value: [...byDepartment.values()][0].value, saleType: 'País' };
  const main = findCity(parts[0]);
  const preferred = main ? byDepartment.get(DEPARTMENT_ALIAS[plain(main.department)] ?? plain(main.department)) : undefined;
  if (preferred && plain(main!.name) === city) return { ok: true, value: preferred.value, saleType: 'País' };
  return { ok: false, reason: 'ambigua', departments: [...byDepartment.keys()] };
}
