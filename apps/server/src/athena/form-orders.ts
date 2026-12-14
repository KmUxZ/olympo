// Athena · registrar la venta en el formulario de Google del equipo, en vez de crear el pedido en Hermes.
// Hay dos formularios: el de entrega a domicilio (País y Bogotá), con la dirección por casillas, y el de oficina,
// para quien recoge el paquete en una oficina de la transportadora. Lo decide el cliente.
import { joinAddress, splitAddress } from './address-parts.ts';
import { resolveCity } from './cities.ts';
import { officeLine, officesOf, pickOffice } from './offices.ts';
import { buildAnswers, FormError, mapRoles, pickOption, readForm, submitForm } from './gforms.ts';
import type { FormInfo, Role } from './gforms.ts';

/** homeSheet y officeSheet: enlaces de las hojas de respuestas, para no registrar dos veces la venta de un mismo celular. */
export interface FormConfig { homeId: string; officeId: string; seller: string; page: string; homeSheet?: string; officeSheet?: string }
export interface FormDraft {
  nombre?: string; direccion?: string; barrio?: string; ciudad?: string; departamento?: string; productos?: string; total?: number; indicaciones?: string;
  /** Nombre del producto del catálogo que compra: trae el equipo, la marca o la línea («Polo Millonarios»). */
  producto_catalogo?: string;
  /** Cómo lo recibe: en su dirección o en una oficina de la transportadora. */
  entrega?: 'domicilio' | 'oficina';
  /** Oficina donde lo recoge (solo con entrega en oficina). */
  oficina?: string;
  /** Categoría del producto, una de las opciones del formulario. */
  categoria?: string;
  celular2?: string;
}

// Los formularios cambian poco: se leen como mucho una vez cada cinco minutos, y siempre de nuevo justo antes de enviar.
const cache = new Map<string, { at: number; form: FormInfo }>();
const TTL = 5 * 60_000;
export async function formOf(id: string, fresh = false): Promise<FormInfo> {
  const hit = cache.get(id);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.form;
  const form = await readForm(id);
  cache.set(id, { at: Date.now(), form });
  return form;
}

/** Categorías de producto que acepta el formulario de domicilio (y, si existe, el de oficina). */
export async function categoriesOf(cfg: FormConfig): Promise<string[]> {
  const out: string[] = [];
  for (const id of [cfg.homeId, cfg.officeId]) {
    if (!id) continue;
    const q = mapRoles(await formOf(id)).producto;
    for (const o of q?.options ?? []) if (!out.some((x) => x.toLowerCase() === o.toLowerCase())) out.push(o);
  }
  return out;
}

/**
 * Lo que va en «Oficina dirección»: la dirección de la oficina si el cliente la dio; si solo sabe el barrio,
 * «OFICINA INTERRAPIDISIMO» y el barrio, que es como lo escribe el equipo.
 */
export function officeText(d: FormDraft): string {
  // Si la oficina está en la lista de Interrapidísimo, va su dirección real, no lo que el cliente recuerde.
  const city = d.ciudad?.trim() ? resolveCity(d.ciudad, d.departamento, { office: true }) : null;
  const known = city?.ok ? pickOffice(city.value, { oficina: d.oficina, barrio: d.barrio }) : null;
  if (known) return officeLine(known);
  const address = (d.oficina ?? '').trim();
  const barrio = (d.barrio ?? '').trim().replace(/^barrio\s+/i, '');
  if (address) {
    // Siempre con «OFICINA INTERRAPIDISIMO» adelante, como lo escribe el equipo, aunque el cliente solo diga la dirección.
    const line = /interrapid/i.test(address) ? address.toUpperCase() : `OFICINA INTERRAPIDISIMO ${address.replace(/^(la\s+)?oficinas?\s+(de\s+)?/i, '').toUpperCase()}`;
    return barrio && !line.toLowerCase().includes(barrio.toLowerCase()) ? `${line}, BARRIO ${barrio.toUpperCase()}` : line;
  }
  return barrio ? `OFICINA INTERRAPIDISIMO BARRIO ${barrio.toUpperCase()}` : '';
}

const local10 = (phone: string) => { const d = phone.replace(/\D/g, ''); return d.startsWith('57') && d.length === 12 ? d.slice(2) : d; };
/** Un celular de Colombia: 10 dígitos que empiezan por 3 (con o sin el 57 adelante). Una cédula o un fijo no lo son. */
export const isMobile = (phone: string) => /^3\d{9}$/.test(local10(phone ?? ''));
/** Si el celular que dio el cliente no sirve, el porqué en palabras para Athena; vacío si está bien o no dio ninguno. */
export function contactPhoneProblem(field: 'celular' | 'celular2', value: string | undefined): string {
  const v = (value ?? '').trim();
  if (!v || isMobile(v)) return '';
  return `${field === 'celular' ? 'el celular' : 'el segundo celular'}: «${v.slice(0, 20)}» no es un celular de Colombia (10 dígitos que empiezan por 3). Puede ser la cédula u otro número: pídele al cliente su número de celular y guárdalo en ${field}${field === 'celular2' ? ', o deja celular2 vacío si no tiene otro' : ''}. La cédula nunca va en los celulares`;
}
/** Nombre y apellido: Hermes y el equipo no aceptan un solo nombre. Vacío si está bien. */
export function nameProblem(name: string | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w));
  return words.length >= 2 ? '' : `nombre y apellido: el cliente dio solo «${(name ?? '').trim().slice(0, 40)}». Pídele también el apellido (un solo nombre no se acepta) y guarda el nombre completo`;
}

// En «Pedido» va solo lo que se despacha: cantidad, producto, talla y color. Una prenda «por confirmar» o una nota
// para el equipo («el cliente dijo…») quiere decir que la venta todavía no está lista para registrarse.
const DOUBT = /(por confirmar|sin confirmar|a confirmar|por definir|sin definir|pendiente|no (lo )?sabe|no ha (dicho|confirmado)|\bcliente\b|\?|\(|\))/i;
/** Si el texto de productos trae dudas o notas, el motivo; vacío si está limpio. */
export function productsProblem(text: string): string {
  return DOUBT.test(text) ? 'productos sin dudas ni notas: falta confirmar con el cliente la talla o el color de alguna prenda. Pregúntaselo y vuelve a guardar productos solo con cantidad, producto, talla y color de cada prenda (por ejemplo «1 polo blanco talla XL y 1 polo azul talla 3XL»), sin paréntesis, sin «por confirmar» y sin notas' : '';
}

// En «Barrio» va el barrio y, si los hay, el apartamento, la torre o el bloque. Nada de observaciones ni puntos de referencia.
const COMPLEMENT = /^(apto|apartamento|apt|ap|torre|piso|interior|int|bloque|bl|casa|local|oficina|of|conjunto|conj|edificio|edif|etapa|manzana|mz|lote|unidad|sector)\b\.?\s*#?\s*[a-z0-9]/i;
const noNotes = (s: string) => s.replace(/\([^)]*\)?/g, ' ').replace(/\s+/g, ' ').replace(/^[\s,.;-]+|[\s,.;-]+$/g, '').trim();
/** Lo que queda de la dirección después de la placa, solo si es apartamento, torre, bloque…; lo demás se descarta. */
export function addressExtra(resto: string): string {
  return noNotes(resto).split(/\s*[,;]\s*/).filter((p) => COMPLEMENT.test(p)).join(', ');
}

/** Qué falta para poder registrar la venta, en palabras que entienda el cerebro. Vacío = está completo. */
export function missingForForm(d: FormDraft, categories: string[]): string[] {
  const out: string[] = [];
  if (!d.nombre?.trim()) out.push('nombre y apellido');
  else if (nameProblem(d.nombre)) out.push(nameProblem(d.nombre));
  for (const f of ['celular', 'celular2'] as const) if (contactPhoneProblem(f, (d as Record<string, string | undefined>)[f])) out.push(contactPhoneProblem(f, (d as Record<string, string | undefined>)[f]));
  if (!d.productos?.trim()) out.push('productos, cantidades y tallas');
  else if (productsProblem(d.productos)) out.push(productsProblem(d.productos));
  if (!d.total) out.push('valor total');
  if (!d.entrega) out.push('cómo lo recibe: pregúntale si se lo enviamos a su dirección (entrega: domicilio) o si lo recoge en una oficina de la transportadora (entrega: oficina)');
  if (!d.ciudad?.trim()) out.push('ciudad');
  else {
    const city = resolveCity(d.ciudad, d.departamento, { office: d.entrega === 'oficina' });
    if (!city.ok && city.reason === 'ambigua') out.push(`el departamento: hay más de un lugar llamado «${d.ciudad.trim()}» (${city.departments.slice(0, 8).join(', ')}). Pregúntale en cuál y guárdalo en departamento`);
    else if (!city.ok) out.push(`la ciudad: «${d.ciudad.trim()}» no está en la lista de envíos. Confirma con el cliente el nombre del municipio y el departamento; si sigue sin aparecer, pásalo a una persona`);
  }
  if (d.entrega === 'domicilio') {
    const parts = d.direccion?.trim() ? splitAddress(d.direccion) : null;
    if (!d.direccion?.trim()) out.push('dirección');
    else if (!parts) out.push('la dirección con nomenclatura completa: tipo de vía, número, y los dos números de la placa (por ejemplo «Carrera 15 # 20-19» o «Manzana 7 casa 8»)');
    if (!noNotes(d.barrio ?? '')) out.push('barrio (solo el nombre del barrio; los puntos de referencia y observaciones van en indicaciones)');
  }
  if (d.entrega === 'oficina' && !officeText(d)) {
    // Con varias oficinas en la ciudad, se le ofrecen las de la lista para que escoja.
    const city = d.ciudad?.trim() ? resolveCity(d.ciudad, d.departamento, { office: true }) : null;
    const options = city?.ok ? officesOf(city.value) : [];
    out.push(options.length > 1 && options.length <= 8
      ? `en cuál oficina lo recoge. En su ciudad están estas: ${options.map((o) => `${o.address} (barrio ${o.barrio || 'sin nombre'})`).join('; ')}. Díselas y guarda en oficina la dirección de la oficina que escoja, tal como está aquí`
      : 'en qué oficina lo recoge: la dirección de la oficina (guárdala en oficina) o, si no la sabe, el barrio donde queda (guárdalo en barrio)');
  }
  if (categories.length && !(d.categoria && categories.some((c) => c.toLowerCase() === d.categoria!.trim().toLowerCase()))) {
    out.push(`categoría del producto (categoria): exactamente una de ${categories.map((c) => `«${c}»`).join(', ')}`);
  }
  return out;
}

const SIZE = /\btallas?\s*:?\s*([a-z0-9]{1,5})\b/i;
/** Talla escrita sola, sin la palabra «talla»: «camiseta L roja», «polo xl». */
const BARE_SIZE = /(?:^|\s)(xxxl|xxl|xl|xs|2xl|3xl|4xl|l|m|s)(?=\s|$)/i;
const plainText = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** Quita lo que no dice nada en la hoja («par de», «color», «para») y deja el texto en mayúsculas. */
const tidy = (t: string) => t
  .replace(/\b(un )?par(es)? de\b/gi, ' ').replace(/\bde colou?r(es)?\b/gi, (m) => (/es$/i.test(m) ? ' colores' : ' ')).replace(/\bcolor\b/gi, ' ').replace(/\blogos?\b/gi, ' ')
  .replace(/\bpara (hombre|mujer|dama|caballero|nino|niño|niña|nina)s?\b/gi, ' $1').replace(/\s+/g, ' ').replace(/\s+([,.])/g, '$1').replace(/^[\s,.:-]+|[\s,.:-]+$/g, '').toUpperCase();

/**
 * El pedido como va en la hoja de ventas: corto, en mayúsculas y con la talla como «T:XL», al estilo de los vendedores.
 * Las prendas iguales de la misma talla se juntan en un renglón con la cantidad sumada y los colores o diseños seguidos:
 * «1 camiseta negra talla S, 1 camiseta roja talla S» → «2 CAMISETAS T:S NEGRA, ROJA».
 * No se pierde nada: si al juntar no cuadran las cantidades o las tallas, va el texto tal cual, solo abreviado.
 * Con el nombre del producto del catálogo se completa lo que Athena no escribió en el pedido: el equipo, la marca o la
 * línea («Polo Millonarios» + «3 polos talla M» → «3 POLOS MILLONARIOS T:M»).
 */
export function shortOrder(text: string, catalog = ''): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const key = (n: string) => plainText(n).replace(/(es|s)$/, '');
  // Palabras del nombre del catálogo que dicen algo (no «combo», «promo», precios ni cantidades).
  const named = catalog.split(/\s+/).map((w) => w.replace(/[^\p{L}]/gu, '')).filter((w) => w.length > 1 && !/^(de|del|la|las|el|los|para|por|con|y|x|combo|combos|promo|promocion|oferta|pack|paquete|docena|par|pares|unidad|unidades)$/.test(plainText(w)));
  const has = (w: string) => plainText(clean).split(/[^a-z0-9]+/).some((x) => key(x) === key(w));
  const light0 = tidy(clean.replace(new RegExp(SIZE.source, 'gi'), 'T:$1'));
  const missingAll = named.slice(1, 5).filter((w) => !has(w));
  const light = missingAll.length ? `${light0} (${tidy(named.slice(0, 5).join(' '))})` : light0;
  const parts = clean.split(/\s*(?:[,;+\n]|\s+y\s+(?=\d))\s*/i).map((x) => x.trim()).filter(Boolean);
  const items: { qty: number; noun: string; size: string; desc: string }[] = [];
  for (const part of parts) {
    const m = /^(\d{1,3})\s+(.+)$/.exec(part);
    if (!m) return light;
    let qty = Number(m[1]);
    let rest = m[2];
    // «1 combo de 12 bóxers» son 12 bóxers.
    const combo = /^(?:combos?|paquetes?|docenas?) de (\d{1,3})\s+(.+)$/i.exec(rest);
    if (combo && qty === 1) { qty = Number(combo[1]); rest = combo[2]; }
    let size = SIZE.exec(rest)?.[1] ?? '';
    if (new RegExp(SIZE.source, 'gi').exec(rest.replace(SIZE, ''))) return light; // dos tallas en una misma prenda: no se toca
    rest = rest.replace(SIZE, ' ');
    if (!size) {
      // Sin «talla»: una talla suelta, si hay una sola.
      const bare = BARE_SIZE.exec(rest)?.[1] ?? '';
      if (bare && BARE_SIZE.exec(rest.replace(BARE_SIZE, ' '))) return light;
      if (bare) { size = bare; rest = rest.replace(BARE_SIZE, ' '); }
    }
    rest = tidy(rest);
    const [noun, ...more] = rest.split(' ');
    if (!noun) return light;
    items.push({ qty, noun, size: size.toUpperCase(), desc: more.join(' ') });
  }
  const groups: { qty: number; noun: string; size: string; descs: { qty: number; desc: string }[] }[] = [];
  for (const it of items) {
    const g = groups.find((x) => key(x.noun) === key(it.noun) && x.size === it.size);
    if (g) { g.qty += it.qty; g.descs.push({ qty: it.qty, desc: it.desc }); }
    else groups.push({ qty: it.qty, noun: it.noun, size: it.size, descs: [{ qty: it.qty, desc: it.desc }] });
  }
  // Las prendas con nombre en inglés que terminan en «r» (bóxer, jogger) se dejan como las escriben los vendedores: «12 BÓXER».
  const plural = (n: string, q: number) => (q > 1 && !/[SR]$/.test(n) ? `${n}${/[AEIOUÁÉÍÓÚ]$/.test(n) ? 'S' : 'ES'}` : n);
  /** Las palabras que están en todos los textos («PUMA», «AIR FORCE»), en el orden del primero. */
  const common = (texts: string[]) => {
    const lists = texts.map((t) => t.split(' ').filter(Boolean));
    if (lists.length < 2) return [] as string[];
    return lists[0].filter((w, i) => lists[0].indexOf(w) === i && lists.every((l) => l.includes(w)) && lists.every((l) => l.length > 1));
  };
  const without = (t: string, drop: string[]) => t.split(' ').filter((w) => w && !drop.includes(w)).join(' ');
  // El equipo, la marca o la línea del producto del catálogo, si Athena no lo escribió en ninguna prenda del pedido.
  const extraFor = (noun: string) => (named[0] && key(named[0]) === key(noun) ? named.slice(1, 5).filter((w) => !has(w)).join(' ').toUpperCase() : '');
  // Un renglón por prenda: si la misma prenda va en varias tallas, en el mismo renglón separadas con «+»
  // («1 pijama niña talla 8, 1 pijama niño talla 10» → «2 PIJAMAS NIÑA T:8 + NIÑO T:10»).
  const nouns: string[] = [];
  for (const g of groups) if (!nouns.includes(key(g.noun))) nouns.push(key(g.noun));
  const out = nouns.map((k) => {
    const gs = groups.filter((g) => key(g.noun) === k);
    const total = gs.reduce((n, g) => n + g.qty, 0);
    const allDescs = gs.flatMap((g) => g.descs.map((x) => x.desc));
    // Lo que todas las prendas del renglón tienen en común va junto al nombre, antes de lo que cambia.
    const head = common(allDescs);
    const parts = gs.map((g) => {
      const descs = g.descs.map((x) => ({ qty: x.qty, desc: without(x.desc, head) }));
      const list = descs.map((x) => (x.qty > 1 && x.desc && (descs.length > 1 || gs.length > 1) ? `${x.qty} ${x.desc}` : x.desc)).filter(Boolean).join(', ');
      const size = g.size ? `T:${g.size}` : '';
      // Con una sola talla, la talla va antes de los colores; con varias, cada grupo lleva la suya al final.
      return gs.length > 1 || descs.length === 1 ? [list, size].filter(Boolean).join(' ') : [size, list].filter(Boolean).join(' ');
    });
    return [String(total), plural(gs[0].noun, total), extraFor(gs[0].noun), head.join(' '), parts.join(' + ')].filter(Boolean).join(' ');
  }).join(' + ');
  // Varias prendas con una sola talla entre todas («12 bóxer talla M surtidos + 1 medias»): la talla va una sola vez,
  // al final, y después los colores o diseños («12 BÓXERES + MEDIAS T:M SURTIDOS»), como lo escriben los vendedores.
  const oneSize = [...new Set(items.map((x) => x.size).filter(Boolean))];
  if (nouns.length > 1 && oneSize.length === 1) {
    const names = nouns.map((k, i) => {
      const gs = groups.filter((g) => key(g.noun) === k);
      const total = gs.reduce((n, g) => n + g.qty, 0);
      return [i > 0 && total === 1 ? '' : String(total), plural(gs[0].noun, total), extraFor(gs[0].noun)].filter(Boolean).join(' ');
    });
    const descs = [...new Set(items.map((x) => x.desc).filter(Boolean))];
    const joined = [names.join(' + '), `T:${oneSize[0]}`, descs.join(', ')].filter(Boolean).join(' ');
    if (joined.length <= light.length + 40) return joined;
  }
  // Comprobación: las mismas tallas y la misma cantidad total que escribió Athena.
  const sizesIn = items.map((x) => x.size).filter(Boolean).sort().join();
  const sizesOut = groups.flatMap((g) => g.descs.map(() => g.size)).filter(Boolean).sort().join();
  const qtyIn = items.reduce((n, x) => n + x.qty, 0), qtyOut = groups.reduce((n, g) => n + g.qty, 0);
  return sizesIn === sizesOut && qtyIn === qtyOut && out.length <= light.length + 40 ? out : light;
}

/** Los datos de la venta puestos en las casillas del formulario que corresponde. */
export function formValues(cfg: FormConfig, phone: string, d: FormDraft, shipping = 0): { form: 'domicilio' | 'oficina'; id: string; values: Partial<Record<Role, string>>; address: string; city: string } {
  const office = d.entrega === 'oficina';
  const id = office ? cfg.officeId : cfg.homeId;
  if (!id) throw new FormError('sin_formulario', office ? 'Falta configurar el formulario de ventas de oficina.' : 'Falta configurar el formulario de ventas a domicilio.');
  const city = resolveCity(d.ciudad ?? '', d.departamento, { office });
  if (!city.ok) throw new FormError('falta_dato', 'La ciudad no está resuelta contra la lista de envíos.');
  const common: Partial<Record<Role, string>> = {
    vendedor: cfg.seller, pagina: cfg.page, nombre: (d.nombre ?? '').trim(), ciudad: city.value, celular1: local10(phone), celular2: d.celular2 ? local10(d.celular2) : '',
    valor: d.total ? String(d.total + shipping) : '', pedido: shortOrder(d.productos ?? '', d.producto_catalogo ?? ''), producto: (d.categoria ?? '').trim(),
  };
  if (office) return { form: 'oficina', id, values: { ...common, direccionOficina: officeText(d) }, address: officeText(d), city: city.value };
  const parts = splitAddress(d.direccion ?? '');
  if (!parts) throw new FormError('falta_dato', 'La dirección no se pudo separar en las casillas del formulario.');
  // Las indicaciones (referencias, horarios, «es el negocio donde trabajo») se quedan en el chat: no van al formulario.
  const reference = [noNotes(d.barrio ?? ''), addressExtra(parts.resto)].filter(Boolean).join(', ');
  return {
    form: 'domicilio', id, city: city.value, address: `${joinAddress(parts)}, ${reference}`,
    values: { ...common, tipoVenta: city.saleType, viaTipo: parts.viaTipo, viaNumero: parts.viaNumero, placa1: parts.placa1, placa2: parts.placa2, barrio: reference },
  };
}

/** Envía la venta al formulario. Lee el formulario de nuevo antes de enviar: si cambió, falla con el motivo y no manda nada. */
export async function sendSale(cfg: FormConfig, phone: string, d: FormDraft, dryRun = false, shipping = 0): Promise<{ form: 'domicilio' | 'oficina'; summary: string }> {
  const v = formValues(cfg, phone, d, shipping);
  const form = await formOf(v.id, true);
  const answers = buildAnswers(form, v.values);
  if (!dryRun) await submitForm(v.id, answers);
  const total = (d.total ?? 0) + shipping;
  const value = shipping > 0 ? `$${total.toLocaleString('es-CO')} (productos $${(d.total ?? 0).toLocaleString('es-CO')} + envío $${shipping.toLocaleString('es-CO')})` : `$${total.toLocaleString('es-CO')}`;
  return { form: v.form, summary: `${d.productos} · ${value} · ${v.address} · ${v.city}` };
}

/** Revisión para la pantalla de ajustes: qué formularios se leen bien y qué les falta para que Athena pueda llenarlos. */
export async function checkForms(cfg: FormConfig): Promise<{ forms: { kind: 'domicilio' | 'oficina'; ok: boolean; title: string; problems: string[] }[]; categories: string[]; pages: string[] }> {
  const NEED: Record<'domicilio' | 'oficina', Role[]> = {
    domicilio: ['vendedor', 'tipoVenta', 'pagina', 'nombre', 'viaTipo', 'viaNumero', 'placa1', 'placa2', 'barrio', 'ciudad', 'celular1', 'valor', 'pedido', 'producto'],
    oficina: ['vendedor', 'nombre', 'direccionOficina', 'pagina', 'ciudad', 'celular1', 'valor', 'pedido', 'producto'],
  };
  const LABEL: Partial<Record<Role, string>> = { vendedor: 'Vendedor', tipoVenta: 'Tipos de venta', pagina: 'Página', nombre: 'Nombre del cliente', viaTipo: 'Tipo de vía', viaNumero: 'Número de vía', placa1: 'la casilla después del #', placa2: 'la casilla después del guion', barrio: 'Barrio', direccionOficina: 'Oficina dirección', ciudad: 'Ciudad-departamento', celular1: 'Celular 1', valor: 'Valor de venta', pedido: 'Pedido', producto: 'Producto' };
  const forms = [];
  const categories: string[] = [];
  const pages: string[] = [];
  for (const [kind, id] of [['domicilio', cfg.homeId], ['oficina', cfg.officeId]] as const) {
    if (!id) continue;
    const problems: string[] = [];
    let title = '';
    try {
      const form = await formOf(id, true);
      title = form.title;
      const roles = mapRoles(form);
      for (const r of NEED[kind]) if (!roles[r]) problems.push(`No se encontró la pregunta «${LABEL[r]}».`);
      if (roles.vendedor && !pickOption(roles.vendedor, cfg.seller)) problems.push(`«${cfg.seller}» no está en la lista de Vendedor: agrégalo como opción en el formulario.`);
      if (roles.pagina && cfg.page && !pickOption(roles.pagina, cfg.page)) problems.push(`La página «${cfg.page}» no está en la lista de Página de este formulario.`);
      if (roles.pagina && !cfg.page) problems.push('Falta elegir la página con la que Athena registra las ventas.');
      const known = new Set(Object.values(roles).map((q) => q!.entry));
      for (const q of form.questions) if (q.required && !known.has(q.entry)) problems.push(`Hay una pregunta obligatoria que Athena no sabe llenar: «${q.title || 'sin título'}».`);
      for (const o of roles.producto?.options ?? []) if (!categories.some((x) => x.toLowerCase() === o.toLowerCase())) categories.push(o);
      for (const o of roles.pagina?.options ?? []) if (!pages.some((x) => x.toLowerCase() === o.toLowerCase())) pages.push(o);
    } catch (err) {
      problems.push(err instanceof FormError ? err.message : 'No se pudo leer el formulario.');
    }
    forms.push({ kind, ok: problems.length === 0, title, problems });
  }
  return { forms, categories, pages };
}
