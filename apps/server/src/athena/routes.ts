// Athena · rutas: ajustes, catálogo, preguntas frecuentes, conversaciones y simulador.
// Administrador y supervisor gestionan Athena; los ajustes de fondo los cambia solo el administrador.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { auditBy, badRequest, guard, notFound, parse } from '../core/http.ts';
import type { Ctx } from '../core/http.ts';
import { aiReady } from './brain.ts';
import { checkForms } from './form-orders.ts';
import { recentSales, sheetRefOf } from './sheet-check.ts';
import { FormError, isFormUrl, resolveFormId } from './gforms.ts';
import * as engine from './engine.ts';
import * as shadow from './shadow.ts';
import { healthOf, speedOf } from './health.ts';
import * as alerts from './alerts.ts';
import * as followups from './followups.ts';
import * as grading from './grading.ts';
import * as learning from './learning.ts';
import { badHabit } from './lesson-filter.ts';
import { auditSales, reviewSale, searchFormSales } from './audit.ts';
import * as pancake from '../hermes/pancake.ts';
import { assignAd } from './ads.ts';
import * as metaAds from './meta-ads.ts';
import { encryptSecret } from '../core/secrets.ts';
import { newToken } from '../core/security.ts';
import { publicUrl } from '../argos/extension.routes.ts';

const idParam = z.object({ id: z.uuid() });
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;

const productBody = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(4000).default(''),
  price: z.number().int().min(0).max(100_000_000),
  offers: z.string().trim().max(600).default(''),
  /** Categoría del formulario de ventas a la que pertenece. */
  category: z.string().trim().max(80).default(''),
  active: z.boolean().default(true),
  /** Enlaces de los anuncios de este producto («fb.me/abc»): un chat que llega por uno de ellos pregunta por este producto. */
  adLinks: z.array(z.string().trim().max(300)).max(1000).default([]),
  /** Opción de «Página» del formulario con la que se registran las ventas de este producto. También define en qué líneas se ofrece: en las que atienden esa página. */
  formPage: z.string().trim().max(80).default(''),
  /** Otras páginas desde las que también se vende este producto, cada una con sus enlaces de anuncio: la venta se registra con la página del anuncio por el que llegó el cliente. */
  extraPages: z.array(z.object({ page: z.string().trim().min(1).max(80), adLinks: z.array(z.string().trim().max(300)).max(1000).default([]) })).max(20).default([]),
  /** Mensaje de bienvenida de este producto: lo primero que Athena dice al presentarlo. */
  welcomeMessage: z.string().trim().max(1500).default(''),
});
const cleanLinks = (raw: string[]): string[] => [...new Set(raw.map((l) => pancake.adLinkOf(l)).filter(Boolean))];
/** Los enlaces de un producto listos para guardar: todos juntos en ad_links, y los de cada página adicional en extra_pages. Un enlace es de una sola página. */
function linksOf(b: { adLinks: string[]; formPage: string; extraPages: { page: string; adLinks: string[] }[] }): { adLinks: string; extraPages: string } {
  const taken = new Set<string>();
  const extras: { page: string; links: string[] }[] = [];
  for (const x of b.extraPages) {
    if (x.page.toLowerCase() === b.formPage.toLowerCase() || extras.some((e) => e.page.toLowerCase() === x.page.toLowerCase())) continue;
    const links = cleanLinks(x.adLinks).filter((l) => !taken.has(l));
    for (const l of links) taken.add(l);
    extras.push({ page: x.page, links });
  }
  return { adLinks: JSON.stringify([...cleanLinks(b.adLinks).filter((l) => !taken.has(l)), ...taken]), extraPages: JSON.stringify(extras) };
}
const faqBody = z.object({ question: z.string().trim().min(3).max(300), answer: z.string().trim().min(2).max(1500), active: z.boolean().default(true) });

export function athenaRoutes(app: FastifyInstance): void {
  // ───────── Ajustes ─────────
  app.get('/api/athena/settings', guard('admin', 'supervisor'), async (req) => {
    const hermes = req.ctx.company.products.includes('hermes');
    return { settings: await engine.settingsOf(req.ctx.companyId), aiReady: aiReady(), hermesActive: hermes, models: MODELS };
  });

  app.put('/api/athena/settings', guard('admin'), async (req) => {
    const b = parse(
      z.object({
        enabled: z.boolean(),
        assistantName: z.string().trim().min(2).max(40),
        businessAbout: z.string().trim().max(2000),
        tone: z.string().trim().max(300),
        shippingPolicy: z.string().trim().max(2000),
        paymentPolicy: z.string().trim().max(1500),
        extraRules: z.string().trim().max(10000),
        dataRequest: z.string().trim().max(1000).optional(),
        welcomeMessage: z.string().trim().max(1500).optional(),
        /** Límite de gasto diario de la IA, en dólares. 0 = sin límite. */
        dailyBudgetUsd: z.number().min(0).max(100000).optional(),
        /** Segundos de espera antes de responder. null = el valor por defecto. */
        replyWaitSeconds: z.number().min(1).max(10).nullable().optional(),
        shippingCost: z.number().int().min(0).max(500_000).optional(),
        /** Envío para Bogotá, si es distinto. null = el mismo valor para todas las ciudades. */
        shippingCostBogota: z.number().int().min(0).max(500_000).nullable().optional(),
        /** Lugares sin cobertura y lugares solo a domicilio: uno por renglón o separados por comas. */
        noCoverage: z.string().trim().max(3000).optional(),
        homeOnly: z.string().trim().max(3000).optional(),
        /** El mensaje exacto para cada caso; {ciudad} se cambia por el lugar. */
        noCoverageMessage: z.string().trim().max(1000).optional(),
        homeOnlyMessage: z.string().trim().max(1000).optional(),
        /** Desde qué total el pedido se paga por adelantado. null = nunca. */
        prepayFrom: z.number().int().min(1000).max(100_000_000).nullable().optional(),
        model: z.enum(MODELS),
        /** Modelo dinámico: subir a un modelo más capaz en los turnos difíciles, y cuántos turnos al día como máximo. */
        boostEnabled: z.boolean().optional(),
        /** Pasar los audios de una a un asesor. */
        audioToHuman: z.boolean().optional(),
        boostDailyLimit: z.number().int().min(1).max(5000).optional(),
        createOrders: z.boolean(),
        orderDestination: z.enum(['hermes', 'formulario']).optional(),
        formHomeUrl: z.string().trim().max(300).optional(),
        formOfficeUrl: z.string().trim().max(300).optional(),
        formSeller: z.string().trim().min(1).max(60).optional(),
        formPage: z.string().trim().max(80).optional(),
        /** Hojas de respuestas de cada formulario: Athena las consulta para no registrar dos veces la venta de un celular. */
        formHomeSheetUrl: z.string().trim().max(300).optional(),
        formOfficeSheetUrl: z.string().trim().max(300).optional(),
      }),
      req.body,
    );
    // Destino de las ventas. Lo que no venga en la petición conserva su valor.
    const prev = await engine.settingsOf(req.ctx.companyId);
    const dest = b.orderDestination ?? prev.orderDestination;
    const form = { homeUrl: b.formHomeUrl ?? prev.formHomeUrl, officeUrl: b.formOfficeUrl ?? prev.formOfficeUrl, homeId: prev.formHomeId, officeId: prev.formOfficeId };
    for (const [urlKey, idKey, label] of [['homeUrl', 'homeId', 'de País y Bogotá'], ['officeUrl', 'officeId', 'de oficina']] as const) {
      const url = form[urlKey];
      if (!url) { form[idKey] = ''; continue; }
      if (url === (urlKey === 'homeUrl' ? prev.formHomeUrl : prev.formOfficeUrl) && form[idKey]) continue;
      if (!isFormUrl(url)) throw badRequest(`El enlace del formulario ${label} no es de un formulario de Google.`, 'enlace_no_valido');
      try {
        form[idKey] = await resolveFormId(url);
      } catch (err) {
        throw badRequest(err instanceof FormError ? `Formulario ${label}: ${err.message}` : `No se pudo abrir el formulario ${label}.`, 'formulario_no_disponible');
      }
    }
    // Las hojas de respuestas: se comprueba que el enlace sea de una hoja de Google y que se pueda leer con el enlace.
    const sheets = { home: b.formHomeSheetUrl ?? prev.formHomeSheetUrl, office: b.formOfficeSheetUrl ?? prev.formOfficeSheetUrl };
    for (const [key, label, before] of [['home', 'de País y Bogotá', prev.formHomeSheetUrl], ['office', 'de oficina', prev.formOfficeSheetUrl]] as const) {
      const url = sheets[key];
      if (!url || url === before) continue;
      const ref = sheetRefOf(url);
      if (!ref) throw badRequest(`El enlace de la hoja ${label} no es de una hoja de cálculo de Google.`, 'hoja_no_valida');
      try {
        await recentSales(ref, 1, true);
      } catch (err) {
        throw badRequest(err instanceof Error && err.message === 'hoja_sin_columnas'
          ? `La hoja ${label} se abrió, pero no tiene las columnas «Vendedor» y «Celular 1». Copia el enlace estando en la pestaña de las respuestas.`
          : `La hoja ${label} no se pudo leer. Compártela como «Cualquier persona con el enlace: lector» y copia el enlace estando en la pestaña de las respuestas.`, 'hoja_no_legible');
      }
    }
    if (dest === 'formulario' && !form.homeId) throw badRequest('Para enviar las ventas al formulario, pega primero el enlace del formulario de País y Bogotá.', 'falta_formulario');
    await db.query(
      `INSERT INTO athena_settings (company_id, enabled, assistant_name, business_about, tone, shipping_policy, payment_policy, extra_rules, model, create_orders)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (company_id) DO UPDATE SET enabled = $2, assistant_name = $3, business_about = $4, tone = $5, shipping_policy = $6, payment_policy = $7, extra_rules = $8, model = $9, create_orders = $10`,
      [req.ctx.companyId, b.enabled, b.assistantName, b.businessAbout, b.tone, b.shippingPolicy, b.paymentPolicy, b.extraRules, b.model, b.createOrders],
    );
    await db.query(
      `UPDATE athena_settings SET order_destination = $2, form_home_url = $3, form_home_id = $4, form_office_url = $5, form_office_id = $6, form_seller = $7, form_page = $8, data_request = $9, shipping_cost = $10, welcome_message = $11, daily_budget_usd = $12, reply_wait_seconds = $13 WHERE company_id = $1`,
      [req.ctx.companyId, dest, form.homeUrl, form.homeId, form.officeUrl, form.officeId, b.formSeller ?? prev.formSeller, b.formPage ?? prev.formPage, b.dataRequest ?? prev.dataRequest, b.shippingCost ?? prev.shippingCost, b.welcomeMessage ?? prev.welcomeMessage, b.dailyBudgetUsd ?? prev.dailyBudgetUsd, b.replyWaitSeconds === undefined ? prev.replyWaitSeconds : b.replyWaitSeconds],
    );
    await db.query(`UPDATE athena_settings SET form_home_sheet_url = $2, form_office_sheet_url = $3 WHERE company_id = $1`, [req.ctx.companyId, sheets.home, sheets.office]);
    await db.query(`UPDATE athena_settings SET boost_enabled = $2, boost_daily_limit = $3, shipping_cost_bogota = $4 WHERE company_id = $1`,
      [req.ctx.companyId, b.boostEnabled ?? prev.boostEnabled, b.boostDailyLimit ?? prev.boostDailyLimit, b.shippingCostBogota === undefined ? prev.shippingCostBogota : b.shippingCostBogota]);
    await db.query(`UPDATE athena_settings SET no_coverage = $2, home_only = $3, prepay_from = $4 WHERE company_id = $1`,
      [req.ctx.companyId, b.noCoverage ?? prev.noCoverage, b.homeOnly ?? prev.homeOnly, b.prepayFrom === undefined ? prev.prepayFrom : b.prepayFrom]);
    await db.query(`UPDATE athena_settings SET no_coverage_message = $2, home_only_message = $3 WHERE company_id = $1`,
      [req.ctx.companyId, b.noCoverageMessage ?? prev.noCoverageMessage, b.homeOnlyMessage ?? prev.homeOnlyMessage]);
    await db.query(`UPDATE athena_settings SET audio_to_human = $2 WHERE company_id = $1`, [req.ctx.companyId, b.audioToHuman ?? prev.audioToHuman]);
    shadow.forgetReplyWait();
    await auditBy(req.ctx, { action: 'athena.ajustes', entityType: 'empresa', entityId: req.ctx.companyId, summary: `Cambió los ajustes de Athena (las ventas van a ${dest === 'formulario' ? 'el formulario de Google' : 'Hermes'})` });
    return { ok: true };
  });

  /** Lee los formularios configurados y dice si Athena puede llenarlos, con las listas de páginas y categorías. */
  app.get('/api/athena/forms', guard('admin', 'supervisor'), async (req) => {
    const s = await engine.settingsOf(req.ctx.companyId);
    if (!s.formHomeId && !s.formOfficeId) return { forms: [], categories: [], pages: [] };
    return checkForms({ homeId: s.formHomeId, officeId: s.formOfficeId, seller: s.formSeller, page: s.formPage });
  });

  // ───────── Fotos de producto ─────────
  // Llegan ya reducidas desde el navegador. Solo las ve el equipo y, cuando haya canal, el cliente al que se le envían.
  app.post('/api/athena/products/:id/images', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ mime: z.enum(['image/jpeg', 'image/png', 'image/webp']), data: z.string().min(100).max(950_000).regex(/^[A-Za-z0-9+/]+=*$/, 'la imagen no es válida') }), req.body);
    const owner = await db.query(`SELECT 1 FROM athena_products WHERE id = $1 AND company_id = $2`, [id, req.ctx.companyId]);
    if (!owner.rows.length) throw notFound('Producto no encontrado.');
    const count = (await db.query(`SELECT count(*)::int AS n FROM athena_images WHERE product_id = $1`, [id])).rows[0].n;
    if (count >= 35) throw badRequest('Cada producto admite hasta 35 fotos. Quita alguna para añadir otra.', 'demasiadas_fotos');
    const { rows } = await db.query(`INSERT INTO athena_images (company_id, product_id, mime, data) VALUES ($1, $2, $3, $4) RETURNING id`, [req.ctx.companyId, id, b.mime, b.data]);
    return { id: rows[0].id };
  });
  app.get('/api/athena/images/:id', guard('admin', 'supervisor'), async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const { rows } = await db.query<{ mime: string; data: string }>(`SELECT mime, data FROM athena_images WHERE id = $1 AND company_id = $2`, [id, req.ctx.companyId]);
    if (!rows[0]) throw notFound('Imagen no encontrada.');
    return reply.header('content-type', rows[0].mime).header('cache-control', 'private, max-age=86400').send(Buffer.from(rows[0].data, 'base64'));
  });
  app.delete('/api/athena/images/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const r = await db.query(`DELETE FROM athena_images WHERE id = $1 AND company_id = $2 RETURNING id`, [id, req.ctx.companyId]);
    if (!r.rows.length) throw notFound('Imagen no encontrada.');
    return { ok: true };
  });

  // ───────── Videos de producto ─────────
  // Hasta 2 por producto, en MP4 y de 15 MB como mucho: es lo que Pancake recibe para mandarlo por WhatsApp.
  const VIDEO_MAX = 15 * 1024 * 1024;
  app.post('/api/athena/products/:id/videos', { ...guard('admin', 'supervisor'), bodyLimit: 21_500_000 }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ mime: z.enum(['video/mp4']), data: z.string().min(100).max(20_200_000).regex(/^[A-Za-z0-9+/]+=*$/, 'el video no es válido') }), req.body);
    const size = Math.floor((b.data.length * 3) / 4);
    if (size > VIDEO_MAX) throw badRequest('El video pesa más de 15 MB. Recórtalo o bájale la calidad y vuelve a subirlo.', 'video_muy_pesado');
    const owner = await db.query(`SELECT 1 FROM athena_products WHERE id = $1 AND company_id = $2`, [id, req.ctx.companyId]);
    if (!owner.rows.length) throw notFound('Producto no encontrado.');
    const count = (await db.query(`SELECT count(*)::int AS n FROM athena_videos WHERE product_id = $1`, [id])).rows[0].n;
    if (count >= 2) throw badRequest('Cada producto admite hasta 2 videos. Quita uno para añadir otro.', 'demasiados_videos');
    const { rows } = await db.query(`INSERT INTO athena_videos (company_id, product_id, mime, data, size) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [req.ctx.companyId, id, b.mime, b.data, size]);
    return { id: rows[0].id };
  });
  app.get('/api/athena/videos/:id', guard('admin', 'supervisor'), async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const { rows } = await db.query<{ mime: string; data: string }>(`SELECT mime, data FROM athena_videos WHERE id = $1 AND company_id = $2`, [id, req.ctx.companyId]);
    if (!rows[0]) throw notFound('Video no encontrado.');
    return reply.header('content-type', rows[0].mime).header('cache-control', 'private, max-age=86400').send(Buffer.from(rows[0].data, 'base64'));
  });
  app.delete('/api/athena/videos/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const r = await db.query(`DELETE FROM athena_videos WHERE id = $1 AND company_id = $2 RETURNING id`, [id, req.ctx.companyId]);
    if (!r.rows.length) throw notFound('Video no encontrado.');
    return { ok: true };
  });

  // ───────── Catálogo ─────────
  app.get('/api/athena/products', guard('admin', 'supervisor'), async (req) => {
    const { rows } = await db.query(`SELECT p.id, p.name, p.description, p.price, p.offers, p.category, p.active, p.ad_links AS "adLinks", p.form_page AS "formPage", p.extra_pages AS "extraPages", p.welcome_message AS "welcomeMessage", p.origin, (SELECT coalesce(jsonb_agg(i.id ORDER BY i.created_at), '[]'::jsonb) FROM athena_images i WHERE i.product_id = p.id) AS images, (SELECT coalesce(jsonb_agg(v.id ORDER BY v.created_at), '[]'::jsonb) FROM athena_videos v WHERE v.product_id = p.id) AS videos FROM athena_products p WHERE p.company_id = $1 ORDER BY p.active DESC, p.created_at`, [req.ctx.companyId]);
    return { products: rows };
  });
  app.post('/api/athena/products', guard('admin', 'supervisor'), async (req) => {
    const b = parse(productBody, req.body);
    const links = linksOf(b);
    const { rows } = await db.query(`INSERT INTO athena_products (company_id, name, description, price, offers, active, category, ad_links, line_ids, form_page, welcome_message, extra_pages) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12::jsonb) RETURNING id`, [req.ctx.companyId, b.name, b.description, b.price, b.offers, b.active, b.category, links.adLinks, '[]', b.formPage, b.welcomeMessage, links.extraPages]);
    await auditBy(req.ctx, { action: 'athena.producto_creado', entityType: 'producto', entityId: rows[0].id, summary: `Añadió «${b.name}» al catálogo de Athena` });
    return { id: rows[0].id };
  });
  app.put('/api/athena/products/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(productBody, req.body);
    const links = linksOf(b);
    const r = await db.query(`UPDATE athena_products SET name = $3, description = $4, price = $5, offers = $6, active = $7, category = $8, ad_links = $9::jsonb, line_ids = $10::jsonb, form_page = $11, welcome_message = $12, extra_pages = $13::jsonb WHERE id = $1 AND company_id = $2 RETURNING id`, [id, req.ctx.companyId, b.name, b.description, b.price, b.offers, b.active, b.category, links.adLinks, '[]', b.formPage, b.welcomeMessage, links.extraPages]);
    if (!r.rows.length) throw notFound('Producto no encontrado.');
    await auditBy(req.ctx, { action: 'athena.producto_editado', entityType: 'producto', entityId: id, summary: `Editó «${b.name}» en el catálogo de Athena (precio ${b.price})` });
    return { ok: true };
  });
  /** Encender o apagar un producto sin tocar el resto: apagado, Athena no lo ofrece ni lo menciona. */
  app.patch('/api/athena/products/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ active: z.boolean() }), req.body);
    const r = await db.query(`UPDATE athena_products SET active = $3 WHERE id = $1 AND company_id = $2 RETURNING name`, [id, req.ctx.companyId, b.active]);
    if (!r.rows.length) throw notFound('Producto no encontrado.');
    await auditBy(req.ctx, { action: 'athena.producto_estado', entityType: 'producto', entityId: id, summary: `${b.active ? 'Encendió' : 'Apagó'} el producto «${r.rows[0].name}» en Athena` });
    return { ok: true, active: b.active };
  });
  app.delete('/api/athena/products/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const r = await db.query(`DELETE FROM athena_products WHERE id = $1 AND company_id = $2 RETURNING name`, [id, req.ctx.companyId]);
    if (!r.rows.length) throw notFound('Producto no encontrado.');
    await db.query(`UPDATE athena_lines SET live_products = live_products - $2::text WHERE company_id = $1 AND live_products ? $2::text`, [req.ctx.companyId, id]);
    await auditBy(req.ctx, { action: 'athena.producto_eliminado', entityType: 'producto', entityId: id, summary: `Quitó «${r.rows[0].name}» del catálogo de Athena` });
    return { ok: true };
  });

  // ───────── Anuncios ─────────
  interface AdProduct { id: string; name: string; ad_links: string[]; form_page: string; extra_pages: { page: string; links: string[] }[] }
  // Los anuncios desde los que han llegado clientes, para decirle a Athena de qué producto es cada uno.
  app.get('/api/athena/ads', guard('admin', 'supervisor'), async (req) => {
    // Con `links` se traen esos anuncios aunque no estén entre los 300 más recientes (lo que encontró la búsqueda por enlace de Facebook).
    const { links } = parse(z.object({ links: z.string().max(4000).optional().transform((v) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 50) : [])) }), req.query);
    const [seen, products, perLine, infos, sold] = await Promise.all([
      db.query<{ link: string; chats: number; lastAt: Date; lineName: string | null }>(
        `SELECT a.link, count(DISTINCT a.chat_key)::int AS chats, max(a.seen_at) AS "lastAt", max(l.name) AS "lineName"
           FROM athena_ad_sightings a LEFT JOIN athena_lines l ON l.id = a.line_id
          WHERE a.company_id = $1 ${links.length ? 'AND a.link = ANY($2::text[])' : ''} GROUP BY a.link ORDER BY max(a.seen_at) DESC LIMIT 300`,
        links.length ? [req.ctx.companyId, links] : [req.ctx.companyId],
      ),
      db.query<AdProduct>(`SELECT id, name, ad_links, form_page, extra_pages FROM athena_products WHERE company_id = $1 ORDER BY created_at`, [req.ctx.companyId]),
      // Un mismo anuncio puede traer chats a más de un WhatsApp: se cuenta por línea, sin quedarse con una sola.
      db.query<{ link: string; name: string; chats: number }>(
        `SELECT a.link, coalesce(l.name, '') AS name, count(DISTINCT a.chat_key)::int AS chats
           FROM athena_ad_sightings a LEFT JOIN athena_lines l ON l.id = a.line_id
          WHERE a.company_id = $1 GROUP BY a.link, coalesce(l.name, '')`,
        [req.ctx.companyId],
      ),
      // Lo que se leyó de cada anuncio en Meta y lo que Athena decidió con él.
      db.query<{ link: string; page_name: string; body: string; status: string; decision: string; product_id: string | null; product_name: string | null; product_active: boolean | null; page: string; confidence: string; reason: string }>(
        `SELECT i.link, i.page_name, i.body, i.status, i.decision, i.product_id, p.name AS product_name, p.active AS product_active, i.page, i.confidence, i.reason
           FROM athena_ad_info i LEFT JOIN athena_products p ON p.id = i.product_id WHERE i.company_id = $1`,
        [req.ctx.companyId],
      ),
      // Las ventas de cada anuncio, en una sola pasada (antes era una consulta por anuncio y la pantalla tardaba).
      db.query<{ link: string; sales: number }>(
        `SELECT ad_link AS link, count(*)::int AS sales FROM athena_conversations
          WHERE company_id = $1 AND ad_link <> '' AND order_code <> '' AND NOT is_shadow AND NOT is_test GROUP BY ad_link`,
        [req.ctx.companyId],
      ),
    ]);
    const salesOf = new Map(sold.rows.map((r) => [r.link, r.sales]));
    const infoOf = new Map(infos.rows.map((i) => [i.link, {
      pageName: i.page_name, text: i.body.slice(0, 600), status: i.status, decision: i.decision, reason: i.reason,
      product: i.product_id ? { id: i.product_id, name: i.product_name ?? '', page: i.page, confidence: i.confidence, active: i.product_active !== false } : null,
    }]));
    const linesOf = new Map<string, { name: string; chats: number }[]>();
    for (const r of perLine.rows) if (r.name) linesOf.set(r.link, [...(linesOf.get(r.link) ?? []), { name: r.name, chats: r.chats }]);
    for (const list of linesOf.values()) list.sort((x, y) => y.chats - x.chats);
    const owner = new Map<string, { id: string; name: string; page: string }>();
    for (const p of products.rows) for (const link of p.ad_links ?? []) if (!owner.has(link)) owner.set(link, { id: p.id, name: p.name, page: (p.extra_pages ?? []).find((x) => x.links.includes(link))?.page ?? p.form_page });
    // «lineName» es la línea por la que más chats han entrado; «lines», todas, con su cuenta.
    return { ads: seen.rows.map((a) => ({ ...a, sales: salesOf.get(a.link) ?? 0, lineName: linesOf.get(a.link)?.[0]?.name ?? null, lines: linesOf.get(a.link) ?? [], productId: owner.get(a.link)?.id ?? null, productName: owner.get(a.link)?.name ?? null, page: owner.get(a.link)?.page ?? '', info: infoOf.get(a.link) ?? null })) };
  });
  /** Encuentra el anuncio de un enlace de Facebook que no es el del clic (compartir un video, el reel, la publicación). */
  app.get('/api/athena/ads/find', guard('admin', 'supervisor'), async (req) => {
    const { url } = parse(z.object({ url: z.string().trim().min(8).max(600) }), req.query);
    return metaAds.findAdLinks(req.ctx.companyId, url);
  });
  /** Asigna un anuncio a un producto (o lo deja sin asignar). Un anuncio es de un solo producto y, si el producto se vende desde varias páginas, de una sola de ellas. */
  app.put('/api/athena/ads', guard('admin', 'supervisor'), async (req) => {
    const b = parse(z.object({ link: z.string().trim().min(4).max(300), productId: z.uuid().nullable(), page: z.string().trim().max(80).optional() }), req.body);
    const link = pancake.adLinkOf(b.link);
    if (!link) throw badRequest('Ese enlace de anuncio no es válido.', 'enlace_no_valido');
    const done = await assignAd(req.ctx.companyId, link, b.productId, b.page ?? '');
    if (!done) throw notFound('Producto no encontrado.');
    // Quien lo asigna a mano manda: la sugerencia de Athena para ese anuncio queda resuelta.
    await db.query(`UPDATE athena_ad_info SET decision = 'manual' WHERE company_id = $1 AND link = $2`, [req.ctx.companyId, link]);
    return { ok: true, link, productId: done.product?.id ?? null, productName: done.product?.name ?? null, page: done.page };
  });

  // ───────── Meta: leer los anuncios para saber solos de qué producto son ─────────
  const actor = (ctx: Ctx) => ({ id: ctx.userId, name: ctx.name, ip: ctx.ip });
  app.get('/api/athena/meta', guard('admin', 'supervisor'), async (req) => ({ meta: await metaAds.statusOf(req.ctx.companyId) }));
  /** Conecta (o cambia) el permiso de Meta. Solo lectura de las cuentas publicitarias; el permiso se guarda cifrado y nunca se devuelve. */
  app.put('/api/athena/meta', guard('admin'), async (req) => {
    const b = parse(z.object({ token: z.string().trim().min(20).max(1000).regex(/^[A-Za-z0-9_|.-]+$/, 'El permiso de Meta es una sola línea de letras y números.') }), req.body);
    try {
      return { meta: await metaAds.connect(req.ctx.companyId, b.token, actor(req.ctx)) };
    } catch (err) {
      if (err instanceof metaAds.MetaError) throw badRequest(err.message, 'meta_rechazo');
      throw err;
    }
  });
  app.patch('/api/athena/meta', guard('admin'), async (req) => {
    const b = parse(z.object({ autoAssign: z.boolean().optional(), sure: z.boolean().optional() }), req.body);
    if (b.sure !== undefined) {
      await metaAds.setSure(req.ctx.companyId, b.sure);
      await auditBy(req.ctx, { action: 'athena.meta_ajuste', entityType: 'meta', entityId: req.ctx.companyId, summary: b.sure ? 'Encendió que Athena asigne los anuncios sin dudar, por producto y precio' : 'Apagó que Athena asigne los anuncios sin dudar' });
    }
    if (b.autoAssign !== undefined) await metaAds.setAutoAssign(req.ctx.companyId, b.autoAssign);
    if (b.autoAssign !== undefined) await auditBy(req.ctx, { action: 'athena.meta_ajuste', entityType: 'meta', entityId: req.ctx.companyId, summary: b.autoAssign ? 'Encendió que Athena asigne sola los anuncios nuevos' : 'Apagó que Athena asigne sola los anuncios nuevos' });
    return { meta: await metaAds.statusOf(req.ctx.companyId) };
  });
  app.delete('/api/athena/meta', guard('admin'), async (req) => {
    await metaAds.disconnect(req.ctx.companyId, actor(req.ctx));
    return { ok: true };
  });
  /** Vuelve a leer los anuncios y revisa los que siguen sin producto. Corre en segundo plano: el avance se ve en el estado. */
  app.post('/api/athena/meta/review', guard('admin', 'supervisor'), async (req) => {
    const st = await metaAds.statusOf(req.ctx.companyId);
    if (!st.connected && !st.sure) throw badRequest('Primero conecta Meta.', 'meta_sin_conectar');
    if (st.reviewing) return { started: false, meta: st };
    void metaAds.reviewAll(req.ctx.companyId).catch(() => undefined);
    return { started: true, meta: await metaAds.statusOf(req.ctx.companyId) };
  });

  // ───────── Preguntas frecuentes ─────────
  app.get('/api/athena/knowledge', guard('admin', 'supervisor'), async (req) => {
    const { rows } = await db.query(`SELECT id, question, answer, active FROM athena_knowledge WHERE company_id = $1 ORDER BY active DESC, created_at`, [req.ctx.companyId]);
    return { items: rows };
  });
  app.post('/api/athena/knowledge', guard('admin', 'supervisor'), async (req) => {
    const b = parse(faqBody, req.body);
    const { rows } = await db.query(`INSERT INTO athena_knowledge (company_id, question, answer, active) VALUES ($1, $2, $3, $4) RETURNING id`, [req.ctx.companyId, b.question, b.answer, b.active]);
    return { id: rows[0].id };
  });
  app.put('/api/athena/knowledge/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(faqBody, req.body);
    const r = await db.query(`UPDATE athena_knowledge SET question = $3, answer = $4, active = $5 WHERE id = $1 AND company_id = $2 RETURNING id`, [id, req.ctx.companyId, b.question, b.answer, b.active]);
    if (!r.rows.length) throw notFound('Pregunta no encontrada.');
    return { ok: true };
  });
  app.delete('/api/athena/knowledge/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const r = await db.query(`DELETE FROM athena_knowledge WHERE id = $1 AND company_id = $2 RETURNING id`, [id, req.ctx.companyId]);
    if (!r.rows.length) throw notFound('Pregunta no encontrada.');
    return { ok: true };
  });

  // ───────── Conversaciones ─────────
  app.get('/api/athena/conversations', guard('admin', 'supervisor'), async (req) => {
    const q = parse(z.object({ view: z.enum(['espera', 'persona', 'bot', 'venta', 'cerrada', 'prueba', 'sombra']).optional(), q: z.string().trim().max(80).optional(),
      /** Una o varias líneas, separadas por coma. Vacío = todas. */
      line: z.string().trim().max(1200).optional().transform((v) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : [])).pipe(z.array(z.uuid()).max(30)) }), req.query);
    const params: unknown[] = [req.ctx.companyId];
    let where = '';
    // Las pruebas no son de ninguna línea: se ven siempre.
    if (q.line.length && q.view !== 'prueba') {
      params.push(q.line);
      where += ` AND c.line_id = ANY($${params.length}::uuid[])`;
    }
    if (q.view === 'prueba') where += ' AND c.is_test';
    else if (q.view === 'sombra') where += ' AND c.is_shadow';
    else {
      // Las conversaciones en sombra las lleva el equipo en Pancake: no entran en las bandejas de Athena.
      where += ' AND NOT c.is_test AND NOT c.is_shadow';
      if (q.view === 'espera') where += ` AND c.attention`;
      if (q.view === 'persona') where += ` AND c.status = 'humano'`;
      if (q.view === 'bot') where += ` AND c.status = 'bot'`;
      if (q.view === 'cerrada') where += ` AND c.status = 'cerrada'`;
      // Ventas: las conversaciones reales en las que Athena dejó un pedido registrado.
      // Las que el auditor marcó como repetidas no cuentan como venta.
      if (q.view === 'venta') where += ` AND c.order_code <> '' AND NOT EXISTS (SELECT 1 FROM athena_sale_reviews rv WHERE rv.conversation_id = c.id AND rv.verdict = 'repetida')`;
    }
    if (q.q) {
      params.push(`%${q.q.toLowerCase()}%`);
      where += ` AND (lower(c.customer_name) LIKE $${params.length} OR c.phone LIKE $${params.length})`;
    }
    const [list, counts] = await Promise.all([
      db.query(
        `SELECT c.id, c.phone, c.customer_name AS "customerName", c.is_test AS "isTest", c.is_shadow AS "isShadow", c.is_live AS "isLive", c.line_id AS "lineId", (SELECT l.name FROM athena_lines l WHERE l.id = c.line_id) AS "lineName", c.status, c.attention, c.seen_at AS "seenAt", c.handoff_reason AS "handoffReason", c.taken_by AS "takenBy",
                c.order_code AS "orderCode", c.last_message_at AS "lastMessageAt", c.draft->>'productos' AS "saleProducts", (c.draft->>'total')::numeric AS "saleTotal", c.draft->>'ciudad' AS "saleCity",
                (SELECT max(x.created_at) FROM athena_messages x WHERE x.conversation_id = c.id AND x.role = 'sistema' AND (x.body LIKE 'Athena registró la venta%' OR x.body LIKE 'Athena creó el pedido%')) AS "soldAt",
                m.body AS "lastBody", m.role AS "lastRole"
           FROM ${
             // Primero se escogen las 200 de la lista y solo a esas se les busca el último mensaje:
             // buscarlo para todas las conversaciones de la empresa tardaba varios segundos y dejaba sin conexiones al resto.
             q.view === 'venta'
               ? 'athena_conversations c'
               : `(SELECT c.id AS pick FROM athena_conversations c WHERE c.company_id = $1 ${where} ORDER BY c.attention DESC, c.last_message_at DESC LIMIT 200) p JOIN athena_conversations c ON c.id = p.pick`
           }
           LEFT JOIN LATERAL (SELECT body, role FROM athena_messages x WHERE x.conversation_id = c.id AND x.role <> 'sistema' ORDER BY x.created_at DESC, x.id DESC LIMIT 1) m ON true
          WHERE c.company_id = $1 ${q.view === 'venta' ? where : ''}
          ORDER BY ${q.view === 'venta' ? '"soldAt" DESC NULLS LAST,' : 'c.attention DESC,'} c.last_message_at DESC LIMIT ${q.view === 'venta' ? 500 : 200}`,
        params,
      ),
      db.query(
        `SELECT (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow AND status = 'humano'))::int AS persona,
                (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow AND attention))::int AS attention,
                (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow AND status = 'bot'))::int AS bot,
                (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow AND status = 'cerrada'))::int AS closed,
                (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow AND order_code <> '' AND NOT EXISTS (SELECT 1 FROM athena_sale_reviews rv WHERE rv.conversation_id = athena_conversations.id AND rv.verdict = 'repetida')))::int AS orders,
                (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow))::int AS total,
                (count(*) FILTER (WHERE is_shadow))::int AS shadow,
                (count(*) FILTER (WHERE is_test))::int AS tests
           FROM athena_conversations WHERE company_id = $1 AND (is_test OR $2::uuid[] IS NULL OR line_id = ANY($2::uuid[]))`,
        // Los totales son de las líneas escogidas, igual que la lista.
        [req.ctx.companyId, q.line.length ? q.line : null],
      ),
    ]);
    return { conversations: list.rows, counts: counts.rows[0], aiReady: aiReady() };
  });

  app.get('/api/athena/conversations/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const c = await engine.getConversation(req.ctx.companyId, id);
    if (!c) throw notFound('Conversación no encontrada.');
    const messages = await db.query(`SELECT id, role, body, sender, meta, created_at AS "createdAt" FROM athena_messages WHERE conversation_id = $1 ORDER BY created_at, id`, [id]);
    await db.query(`UPDATE athena_conversations SET seen_at = now() WHERE id = $1`, [id]);
    const raw = c as unknown as Record<string, unknown>;
    return {
      conversation: {
        id: c.id, phone: c.phone, customerName: c.customer_name, isTest: c.is_test, isShadow: c.is_shadow, isLive: c.is_live, status: c.status, attention: c.attention, handoffReason: raw.handoff_reason, takenBy: raw.taken_by,
        draft: c.draft, orderId: c.order_id, orderCode: c.order_code,
      },
      messages: messages.rows,
    };
  });

  // ───────── Auditor de ventas ─────────
  /** Las ventas que Athena registró en los últimos días, con las señales de las que hay que revisar. */
  app.get('/api/athena/audit', guard('admin', 'supervisor'), async (req) => {
    const q = parse(z.object({ days: z.coerce.number().int().min(1).max(14).default(2) }), req.query);
    return auditSales(req.ctx.companyId, q.days);
  });
  /** Buscar un cliente en las ventas del formulario (las dos hojas), por celular o por nombre. */
  app.get('/api/athena/audit/search', guard('admin', 'supervisor'), async (req) => {
    const q = parse(z.object({ q: z.string().trim().min(3).max(60), days: z.coerce.number().int().min(1).max(90).default(30) }), req.query);
    return searchFormSales(req.ctx.companyId, q.q, q.days);
  });
  /** Quien revisa deja dicho si la venta está bien o es repetida. */
  app.put('/api/athena/audit/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ verdict: z.enum(['', 'ok', 'repetida']) }), req.body);
    if (!(await reviewSale(req.ctx.companyId, id, b.verdict, req.ctx.name))) throw notFound('Venta no encontrada.');
    return { ok: true };
  });

  // ───────── Salud: gasto de la IA y líneas caídas ─────────
  app.get('/api/athena/health', guard('admin', 'supervisor'), async (req) => healthOf(req.ctx.companyId));
  /** Cuánto está tardando Athena en responder en vivo. */
  app.get('/api/athena/speed', guard('admin', 'supervisor'), async (req) => speedOf(req.ctx.companyId));

  // ───────── Avisos por WhatsApp ─────────
  const alertsState = async (companyId: string) => { const c = await alerts.alertConfig(companyId); return { phones: c.phones, lineId: c.lineId, templateId: c.templateId, status: c.status }; };
  app.get('/api/athena/alerts', guard('admin', 'supervisor'), async (req) => alertsState(req.ctx.companyId));
  app.put('/api/athena/alerts', guard('admin'), async (req) => {
    const b = parse(z.object({
      phones: z.array(z.string().trim().regex(/^\+?[\d\s-]{10,18}$/, 'escribe el celular con 10 dígitos')).max(5),
      lineId: z.uuid().nullable().default(null),
      templateId: z.string().trim().max(120).default(''),
    }), req.body);
    const phones = [...new Set(b.phones.map((p) => p.replace(/\D/g, '')).filter((p) => p.length >= 10))];
    if (b.lineId && !(await db.query(`SELECT 1 FROM athena_lines WHERE id = $1 AND company_id = $2`, [b.lineId, req.ctx.companyId])).rows.length) throw badRequest('Esa línea ya no existe.', 'linea_no_existe');
    await db.query(
      `INSERT INTO athena_settings (company_id, alert_phones, alert_line_id, alert_template_id) VALUES ($1, $2::jsonb, $3, $4)
       ON CONFLICT (company_id) DO UPDATE SET alert_phones = $2::jsonb, alert_line_id = $3, alert_template_id = $4, alert_state = '{}'::jsonb`,
      [req.ctx.companyId, JSON.stringify(phones), b.lineId, b.templateId],
    );
    shadow.forgetTeamPhones(req.ctx.companyId);
    await auditBy(req.ctx, { action: 'athena.avisos', entityType: 'empresa', entityId: req.ctx.companyId, summary: phones.length ? `Dejó ${phones.length} número(s) para los avisos de Athena por WhatsApp` : 'Quitó los avisos de Athena por WhatsApp' });
    return alertsState(req.ctx.companyId);
  });
  /** Manda un mensaje de prueba a los números de aviso, para confirmar que llega. */
  app.post('/api/athena/alerts/test', guard('admin'), async (req) => {
    const cfg = await alerts.alertConfig(req.ctx.companyId);
    if (!cfg.phones.length) throw badRequest('Primero guarda al menos un número.', 'sin_numeros');
    const res = await alerts.notify(req.ctx.companyId, 'Mensaje de prueba: así te van a llegar los avisos cuando una línea se caiga o se alcance el límite de gasto.', cfg);
    if (!res.sent) throw badRequest(`No llegó a ningún número. ${res.error} Si nadie le ha escrito a esa línea en las últimas 24 horas, WhatsApp solo deja enviar con una plantilla aprobada.`, 'no_llego');
    return res;
  });
  // ───────── Retomas ─────────
  // Mensajes fijos para el cliente que dejó de responder: la empresa escribe los textos y pone los tiempos y el horario.
  const followState = async (companyId: string) => ({ ...(await followups.configFor(companyId)), stats: await followups.statsFor(companyId) });
  app.get('/api/athena/followups', guard('admin', 'supervisor'), async (req) => followState(req.ctx.companyId));
  app.put('/api/athena/followups', guard('admin'), async (req) => {
    const hour = z.string().trim().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'usa el formato 08:00');
    const step = z.object({ minutes: z.number().int().min(5).max(1380), text: z.string().trim().max(1000) });
    const b = parse(z.object({ enabled: z.boolean(), from: hour, to: hour, steps: z.tuple([step, step]) }), req.body);
    if (b.enabled && !b.steps[0].text) throw badRequest('Escribe el mensaje de la primera retoma.', 'falta_mensaje');
    if (b.steps[1].text && b.steps[1].minutes <= b.steps[0].minutes) throw badRequest('La segunda retoma tiene que ir después de la primera.', 'orden_retomas');
    const prev = await followups.configFor(req.ctx.companyId);
    await followups.saveConfig(req.ctx.companyId, b);
    if (prev.enabled !== b.enabled) await auditBy(req.ctx, { action: 'athena.retomas', entityType: 'empresa', entityId: req.ctx.companyId, summary: b.enabled ? 'Encendió las retomas de Athena' : 'Apagó las retomas de Athena' });
    return followState(req.ctx.companyId);
  });
  /** Envía ahora las retomas que ya tocan, sin esperar al minuto. */
  app.post('/api/athena/followups/run', guard('admin'), async (req) => {
    const tz = (await db.query<{ timezone: string }>(`SELECT timezone FROM core_companies WHERE id = $1`, [req.ctx.companyId])).rows[0]?.timezone || 'America/Bogota';
    return { sent: await followups.sweepCompany(req.ctx.companyId, await followups.configFor(req.ctx.companyId), tz) };
  });

  /** Revisa ahora si hay algo que avisar, sin esperar al minuto. */
  app.post('/api/athena/alerts/check', guard('admin'), async (req) => ({ sent: await alerts.checkCompany(req.ctx.companyId), ...(await alertsState(req.ctx.companyId)) }));

  // ───────── Líneas de WhatsApp ─────────
  // Cada línea es una página de Pancake con su conexión, su modo (sombra o en vivo) y lo que vende.
  // «Hoy» es el día de la empresa (Colombia), no el del servidor: el tope de chats se reinicia a medianoche local.
  const LINE_STATE = `SELECT l.id, l.name, l.pancake_page_id AS "pageId", (l.pancake_token IS NOT NULL) AS "hasToken", l.shadow_enabled AS enabled, l.shadow_since AS since, l.shadow_checked_at AS "checkedAt",
              l.shadow_status AS status, l.shadow_daily_limit AS "dailyLimit", l.live_enabled AS "liveEnabled", l.live_over_staff AS "liveOverStaff", l.live_since AS "liveSince", l.live_from AS "liveFrom", l.live_to AS "liveTo",
              l.welcome_message AS "welcomeMessage", l.form_page AS "formPage", l.form_pages AS "formPages", l.skip_hermes AS "skipHermes", l.quiet_tag AS "quietTag", l.handoff_tag AS "handoffTag", l.sweep_times AS "sweepTimes", l.sweep_status AS "sweepStatus", l.ads_backfill_status AS "adsBackfill", l.live_products AS "onlyProducts", l.ads_only AS "adsOnly", (SELECT count(DISTINCT a.chat_key)::int FROM athena_ad_sightings a WHERE a.line_id = l.id) AS "adChats", l.webhook_key AS "webhookKey", l.webhook_at AS "webhookAt",
              (SELECT count(*)::int FROM athena_conversations c WHERE c.line_id = l.id AND c.is_live AND c.created_at >= ${shadow.todayStartSql('l.company_id')}) AS "liveToday",
              (SELECT count(*)::int FROM athena_conversations c WHERE c.line_id = l.id AND c.is_live) AS "liveTotal",
              (SELECT count(*)::int FROM athena_conversations c WHERE c.line_id = l.id AND c.is_shadow AND c.created_at >= ${shadow.todayStartSql('l.company_id')}) AS today,
              (SELECT count(*)::int FROM athena_conversations c WHERE c.line_id = l.id AND c.is_shadow) AS total
         FROM athena_lines l`;
  const EMPTY_LINE = { id: null, name: '', pageId: '', hasToken: false, enabled: false, since: null, checkedAt: null, status: '', dailyLimit: 50, today: 0, total: 0, liveEnabled: false, liveOverStaff: false, liveSince: null, liveFrom: '', liveTo: '', liveToday: 0, liveTotal: 0, welcomeMessage: '', formPage: '', formPages: [], skipHermes: false, quietTag: '', handoffTag: '', sweepTimes: [], sweepStatus: '', adsBackfill: '', onlyProducts: [], adsOnly: false, adChats: 0 };
  /** La clave no sale: se entrega la dirección completa de avisos, y solo al administrador. */
  const publish = (rows: Record<string, unknown>[], admin = false) => rows.map(({ webhookKey, ...l }) => ({ ...l, webhookUrl: admin && webhookKey ? `${publicUrl()}/api/athena/webhook/pancake/${webhookKey}` : null }));
  const lineStates = async (companyId: string, admin = false) => publish((await db.query(`${LINE_STATE} WHERE l.company_id = $1 ORDER BY l.created_at`, [companyId])).rows, admin);
  const lineState = async (companyId: string, lineId: string, admin = false) => publish((await db.query(`${LINE_STATE} WHERE l.company_id = $1 AND l.id = $2`, [companyId, lineId])).rows, admin)[0];
  /** La primera línea de la empresa: la que usan las pantallas y pruebas de cuando solo había una. */
  const firstLineId = async (companyId: string): Promise<string | null> => (await db.query<{ id: string }>(`SELECT id FROM athena_lines WHERE company_id = $1 ORDER BY created_at LIMIT 1`, [companyId])).rows[0]?.id ?? null;
  const shadowState = async (companyId: string) => (await lineStates(companyId))[0] ?? EMPTY_LINE;

  const hhmm = z.string().trim().regex(/^$|^([01]?\d|2[0-3]):[0-5]\d$/, 'usa el formato 22:00');
  const lineBody = z.object({
    name: z.string().trim().max(60).optional(),
    pageId: z.string().trim().min(3).max(80).optional(),
    token: z.string().trim().min(10).max(500).optional(),
    /** Leer la línea (modo sombra). */
    enabled: z.boolean().optional(),
    dailyLimit: z.number().int().min(1).max(5000).optional(),
    /** Responderles de verdad a los clientes. */
    liveEnabled: z.boolean().optional(),
    from: hhmm.optional(),
    to: hhmm.optional(),
    overStaff: z.boolean().optional(),
    /** Páginas del formulario que atiende esta línea: definen qué productos ofrece. */
    formPages: z.array(z.string().trim().min(1).max(80)).max(80).optional(),
    /** Línea de despachos: no atender a quien tiene un pedido en curso en Hermes. */
    skipHermes: z.boolean().optional(),
    /** Etiqueta de Pancake con la que Athena no responde (los chats que ya son venta). Vacío = apagado. */
    quietTag: z.string().trim().max(60).optional(),
    handoffTag: z.string().trim().max(60).optional(),
    /** Solo leer anuncios: anota de qué anuncio llega cada cliente, sin IA y sin guardar conversaciones. */
    adsOnly: z.boolean().optional(),
    /** Productos que Athena atiende en esta línea (por el anuncio del chat). Vacío = todos. */
    onlyProducts: z.array(z.string().uuid()).max(300).optional(),
    /** Horas del barrido por turnos: Athena retoma los chats que quedaron esperando respuesta. Vacío = sin barrido. */
    sweepTimes: z.array(z.string().trim().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'usa el formato 14:00')).max(12).optional(),
  });
  interface LineRow { id: string; name: string; pancake_page_id: string; pancake_token: string | null; shadow_enabled: boolean; shadow_daily_limit: number; live_enabled: boolean; live_from: string; live_to: string; live_over_staff: boolean; welcome_message: string; form_page: string; skip_hermes: boolean; ads_only: boolean; form_pages: string[] }

  /** Crea o cambia una línea. Lo que no venga se deja como estaba. El token se comprueba contra Pancake antes de guardarlo. */
  async function saveLine(ctx: Ctx, lineId: string | null, b: z.infer<typeof lineBody>): Promise<string> {
    const prev = lineId ? (await db.query<LineRow>(`SELECT * FROM athena_lines WHERE id = $1 AND company_id = $2`, [lineId, ctx.companyId])).rows[0] : undefined;
    if (lineId && !prev) throw notFound('Línea no encontrada.');
    const pageId = b.pageId ?? prev?.pancake_page_id ?? '';
    if (!pageId) throw badRequest('Escribe el identificador de la página de Pancake.', 'falta_pagina');
    const samePage = prev?.pancake_page_id === pageId;
    if (!b.token && !(samePage && prev?.pancake_token)) throw badRequest('Pega el token de esa página de Pancake.', 'falta_token');
    const other = await db.query(`SELECT 1 FROM athena_lines WHERE company_id = $1 AND pancake_page_id = $2 AND id <> coalesce($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`, [ctx.companyId, pageId, lineId]);
    if (other.rows.length) throw badRequest('Esa página de Pancake ya está conectada en otra línea.', 'pagina_repetida');
    if (b.token) {
      const check = await pancake.checkConnection({ pageId, token: b.token });
      if (!check.ok) throw badRequest(check.error ?? 'Pancake no aceptó la conexión.', 'pancake_rechazo');
    }
    const enabled = b.enabled ?? prev?.shadow_enabled ?? false;
    const live = b.liveEnabled ?? prev?.live_enabled ?? false;
    const from = b.from ?? prev?.live_from ?? '';
    const to = b.to ?? prev?.live_to ?? '';
    const overStaff = b.overStaff ?? prev?.live_over_staff ?? false;
    if ((enabled || live) && !aiReady()) throw badRequest(live ? 'La IA no está conectada: sin ella Athena no puede responder.' : 'La IA no está conectada: sin ella Athena no puede preparar respuestas.', 'sin_ia');
    if (live && !enabled) throw badRequest('Primero conecta la página de Pancake y enciende el modo sombra: de ahí lee Athena las conversaciones.', 'sin_pagina');
    if (live && Boolean(from) !== Boolean(to)) throw badRequest('Pon las dos horas del horario, o deja las dos vacías para todo el día.', 'horario_incompleto');
    const adsOnly = b.adsOnly ?? prev?.ads_only ?? false;
    const formPages = b.formPages ? [...new Set(b.formPages)] : (prev?.form_pages ?? []);
    // La lectura arranca de cero al encender la sombra, o al empezar a leer anuncios una línea que no se estaba leyendo.
    const turningOn = (enabled && !(prev?.shadow_enabled && samePage)) || (adsOnly && !enabled && !((prev?.shadow_enabled || prev?.ads_only) && samePage));
    const liveOn = live && !(prev?.live_enabled && samePage);
    const params = [ctx.companyId, b.name ?? prev?.name ?? '', pageId, b.token ? encryptSecret(b.token) : null, enabled, b.dailyLimit ?? prev?.shadow_daily_limit ?? 50, turningOn, live, from, to, overStaff,
      '', '', liveOn, String(shadow.LIVE_BACKLOG_MS), Boolean(live && b.overStaff), b.skipHermes ?? prev?.skip_hermes ?? false, adsOnly, JSON.stringify(formPages)];
    let id = lineId;
    if (prev) {
      await db.query(
        // Al encender en vivo (o la opción de atender todos los chats), la lectura retrocede dos horas para recoger a quien estaba esperando.
        `UPDATE athena_lines SET name = $2, pancake_page_id = $3, pancake_token = COALESCE($4, pancake_token), shadow_enabled = $5, shadow_daily_limit = $6,
           shadow_since = CASE WHEN $7 THEN now() ELSE shadow_since END,
           shadow_cursor = CASE WHEN $14 OR $16 THEN LEAST(CASE WHEN $7 THEN now() ELSE shadow_cursor END, now() - ($15 || ' milliseconds')::interval) WHEN $7 THEN now() ELSE shadow_cursor END,
           shadow_status = CASE WHEN $7 THEN '' ELSE shadow_status END,
           live_enabled = $8, live_from = $9, live_to = $10, live_over_staff = $11, welcome_message = $12, form_page = $13, skip_hermes = $17, ads_only = $18, form_pages = $19::jsonb,
           live_since = CASE WHEN $14 THEN now() ELSE live_since END
         WHERE id = $20 AND company_id = $1`,
        [...params, prev.id],
      );
    } else {
      id = (await db.query<{ id: string }>(
        `INSERT INTO athena_lines (company_id, name, pancake_page_id, pancake_token, shadow_enabled, shadow_daily_limit, shadow_since, shadow_cursor, live_enabled, live_from, live_to, live_over_staff, welcome_message, form_page, live_since, skip_hermes, ads_only, form_pages, webhook_key)
         VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7 THEN now() END, CASE WHEN $14 OR $16 THEN now() - ($15 || ' milliseconds')::interval WHEN $7 THEN now() END, $8, $9, $10, $11, $12, $13, CASE WHEN $14 THEN now() END, $17, $18, $19::jsonb, $20) RETURNING id`,
        [...params, newToken()],
      )).rows[0].id;
    }
    if (b.quietTag !== undefined) await db.query(`UPDATE athena_lines SET quiet_tag = $3 WHERE id = $1 AND company_id = $2`, [id, ctx.companyId, b.quietTag]);
    if (b.handoffTag !== undefined) await db.query(`UPDATE athena_lines SET handoff_tag = $3 WHERE id = $1 AND company_id = $2`, [id, ctx.companyId, b.handoffTag]);
    if (b.sweepTimes !== undefined) {
      const times = [...new Set(b.sweepTimes.map((t) => t.padStart(5, '0')))].sort();
      // Cuenta desde ahora: una hora de hoy que ya pasó no dispara un barrido al guardar.
      await db.query(`UPDATE athena_lines SET sweep_times = $3::text[], sweep_done_at = now() WHERE id = $1 AND company_id = $2 AND sweep_times IS DISTINCT FROM $3::text[]`, [id, ctx.companyId, times]);
    }
    if (b.onlyProducts !== undefined) {
      await db.query(`UPDATE athena_lines SET live_products = (SELECT coalesce(jsonb_agg(p.id::text), '[]'::jsonb) FROM athena_products p WHERE p.company_id = $2 AND p.id::text = ANY($3::text[])) WHERE id = $1 AND company_id = $2`, [id, ctx.companyId, b.onlyProducts]);
    }
    if (liveOn || (live && b.overStaff)) shadow.forgetSkipped(ctx.companyId);
    // Al empezar a leer una línea, sus anuncios de los últimos 7 días aparecen de una en el catálogo.
    if (turningOn) await shadow.backfillAds(ctx.companyId, id!);
    shadow.forgetSeen(ctx.companyId);
    const label = (b.name ?? prev?.name) || pageId;
    if (!prev) await auditBy(ctx, { action: 'athena.linea', entityType: 'empresa', entityId: ctx.companyId, summary: `Conectó la línea «${label}» en Athena` });
    if (prev && enabled !== prev.shadow_enabled) await auditBy(ctx, { action: 'athena.sombra', entityType: 'empresa', entityId: ctx.companyId, summary: enabled ? `Encendió el modo sombra de Athena en la línea «${label}»` : `Apagó el modo sombra de Athena en la línea «${label}»` });
    if (live !== Boolean(prev?.live_enabled)) await auditBy(ctx, { action: 'athena.en_vivo', entityType: 'empresa', entityId: ctx.companyId, summary: live ? `Encendió Athena en vivo en la línea «${label}»${from ? ` (de ${from} a ${to})` : ''}: responde a los clientes por WhatsApp` : `Apagó Athena en vivo en la línea «${label}»` });
    return id!;
  }

  app.get('/api/athena/lines', guard('admin', 'supervisor'), async (req) => ({ lines: await lineStates(req.ctx.companyId, req.ctx.role === 'admin'), aiReady: aiReady() }));
  app.post('/api/athena/lines', guard('admin'), async (req) => {
    const b = parse(lineBody, req.body);
    const n = (await db.query(`SELECT count(*)::int AS n FROM athena_lines WHERE company_id = $1`, [req.ctx.companyId])).rows[0].n;
    if (n >= 30) throw badRequest('Ya hay 30 líneas conectadas.', 'demasiadas_lineas');
    const id = await saveLine(req.ctx, null, b);
    return lineState(req.ctx.companyId, id, true);
  });
  app.put('/api/athena/lines/:id', guard('admin'), async (req) => {
    const { id } = parse(idParam, req.params);
    await saveLine(req.ctx, id, parse(lineBody, req.body));
    return lineState(req.ctx.companyId, id, true);
  });
  /** Quitar una línea: Athena deja de leerla. Sus conversaciones se conservan. */
  app.delete('/api/athena/lines/:id', guard('admin'), async (req) => {
    const { id } = parse(idParam, req.params);
    const line = (await db.query<{ name: string; pancake_page_id: string }>(`SELECT name, pancake_page_id FROM athena_lines WHERE id = $1 AND company_id = $2`, [id, req.ctx.companyId])).rows[0];
    if (!line) throw notFound('Línea no encontrada.');
    await db.query(`UPDATE athena_conversations SET line_id = NULL WHERE line_id = $1`, [id]);
    await db.query(`DELETE FROM athena_lines WHERE id = $1`, [id]);
    await auditBy(req.ctx, { action: 'athena.linea', entityType: 'empresa', entityId: req.ctx.companyId, summary: `Quitó la línea «${line.name || line.pancake_page_id}» de Athena` });
    return { ok: true };
  });

  // ───────── Avisos de Pancake (mensajes que llegan) ─────────
  // Pancake no firma sus avisos: la dirección lleva una clave secreta por línea, y del aviso solo se usa de qué conversación es.
  async function lineOfKey(key: string) {
    if (!/^[A-Za-z0-9_-]{30,80}$/.test(key)) return null;
    return (await db.query<{ id: string; pancake_page_id: string }>(
      `SELECT l.id, l.pancake_page_id FROM athena_lines l JOIN core_companies c ON c.id = l.company_id WHERE l.webhook_key = $1 AND c.status = 'active' AND c.products ? 'athena'`, [key])).rows[0] ?? null;
  }
  // Pancake comprueba la dirección al configurarla.
  app.get('/api/athena/webhook/pancake/:key', async (req, reply) => ((await lineOfKey(String((req.params as { key?: string }).key ?? ''))) ? { ok: true } : reply.status(404).send({ error: { code: 'no_encontrado', message: 'No encontrado.' } })));
  app.post('/api/athena/webhook/pancake/:key', async (req, reply) => {
    const line = await lineOfKey(String((req.params as { key?: string }).key ?? ''));
    if (!line) return reply.status(404).send({ error: { code: 'no_encontrado', message: 'No encontrado.' } });
    const event = req.body as any;
    // Se responde de inmediato (Pancake suspende el aviso si tardamos o fallamos) y se procesa después.
    setImmediate(() => {
      const msg = event?.data?.message, conv = event?.data?.conversation;
      const externalId = String(msg?.conversation_id ?? conv?.id ?? '');
      if (event?.event_type !== 'messaging' || (msg?.type ?? conv?.type ?? 'INBOX') !== 'INBOX') return;
      if (String(event.page_id ?? msg?.page_id ?? '') !== line.pancake_page_id || !externalId.startsWith(`${line.pancake_page_id}_`)) return;
      void shadow.onPush(line.id, externalId).catch((err) => req.log.error(err, 'aviso de Pancake para Athena no procesado'));
    });
    return { ok: true };
  });

  // Las rutas de cuando había una sola línea siguen funcionando sobre la primera.
  app.get('/api/athena/shadow', guard('admin', 'supervisor'), async (req) => ({ ...(await shadowState(req.ctx.companyId)), aiReady: aiReady() }));

  /** Conecta la página (solo lectura) y enciende o apaga la sombra. */
  app.put('/api/athena/shadow', guard('admin'), async (req) => {
    const b = parse(z.object({ pageId: z.string().trim().min(3).max(80), token: z.string().trim().min(10).max(500).optional(), enabled: z.boolean(), dailyLimit: z.number().int().min(1).max(5000).default(50) }), req.body);
    const first = await firstLineId(req.ctx.companyId);
    // Apagar la sombra apaga también el en vivo: sin lectura no hay a quién responder.
    await saveLine(req.ctx, first, { ...b, ...(first ? {} : { name: 'Línea principal' }), ...(b.enabled ? {} : { liveEnabled: false }) });
    return shadowState(req.ctx.companyId);
  });

  /**
   * Athena en vivo: responde de verdad por WhatsApp las conversaciones nuevas de la página conectada.
   * Necesita la lectura de la página encendida. Al apagarlo deja de responder de inmediato.
   */
  app.put('/api/athena/live', guard('admin'), async (req) => {
    const b = parse(z.object({ enabled: z.boolean(), from: hhmm.default(''), to: hhmm.default(''), overStaff: z.boolean().optional() }), req.body);
    const first = await firstLineId(req.ctx.companyId);
    if (!first) throw badRequest('Primero conecta la página de Pancake y enciende el modo sombra: de ahí lee Athena las conversaciones.', 'sin_pagina');
    await saveLine(req.ctx, first, { liveEnabled: b.enabled, from: b.from, to: b.to, ...(b.overStaff === undefined ? {} : { overStaff: b.overStaff }) });
    return shadowState(req.ctx.companyId);
  });

  /** Pasarle a Athena un chat a mano, por el celular del cliente: lo toma en vivo aunque lo llevara una vendedora. */
  app.post('/api/athena/live/adopt', guard('admin', 'supervisor'), async (req) => {
    const b = parse(z.object({ chat: z.string().trim().min(7).max(120), lineId: z.uuid().optional() }), req.body);
    const res = await shadow.adopt(req.ctx.companyId, b.chat, req.ctx.name, b.lineId);
    if (!res.ok) throw badRequest(res.error ?? 'No se pudo pasar el chat.', 'no_se_pudo');
    await auditBy(req.ctx, { action: 'athena.chat_pasado', entityType: 'conversacion', entityId: res.conversationId!, summary: 'Le pasó un chat de Pancake a Athena en vivo' });
    return res;
  });

  /** Lee los anuncios de los chats de los últimos 7 días de una línea (para las que se conectaron antes de que existiera esto). */
  app.post('/api/athena/lines/:id/ads-backfill', guard('admin'), async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    if (!(await shadow.backfillAds(req.ctx.companyId, id))) throw badRequest('Esa línea ya se está leyendo o no está conectada.', 'no_se_pudo');
    return { started: true };
  });

  /** Barrido ya, sin esperar a la hora: Athena retoma los chats de esa línea que quedaron esperando respuesta. */
  app.post('/api/athena/lines/:id/sweep', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const res = await shadow.sweepNow(req.ctx.companyId, id);
    if (!res.ok) throw badRequest(res.error ?? 'No se pudo hacer el barrido.', 'no_se_pudo');
    await auditBy(req.ctx, { action: 'athena.barrido', entityType: 'empresa', entityId: req.ctx.companyId, summary: `Hizo un barrido de chats sin responder en Athena: ${res.taken} retomado(s)` });
    return res;
  });

  /** Lee la página ahora, sin esperar a la consulta de cada minuto. */
  app.post('/api/athena/shadow/poll', guard('admin', 'supervisor'), async (req) => {
    const b = parse(z.object({ lineId: z.uuid().optional(), overlap: z.boolean().optional() }), req.body ?? {});
    return { ...(await shadow.pollCompany(req.ctx.companyId, b.lineId, false, b.overlap === true)), state: await shadowState(req.ctx.companyId) };
  });

  /** Una persona escribe en la conversación. Al hacerlo la toma: Athena deja de responder ahí. */
  app.post('/api/athena/conversations/:id/message', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ body: z.string().trim().min(1).max(1500) }), req.body);
    const c = await engine.getConversation(req.ctx.companyId, id);
    if (!c) throw notFound('Conversación no encontrada.');
    if (c.is_shadow) throw badRequest('Esta conversación es de solo lectura: la atiende el equipo en Pancake.', 'solo_lectura');
    const { driver } = await engine.settingsOf(req.ctx.companyId);
    if (c.is_live) {
      // Conversación real: lo que escribe la persona sale por WhatsApp.
      const res = await engine.sendHuman(c, b.body);
      if (!res.ok) throw badRequest(`No se pudo enviar por WhatsApp: ${res.error ?? 'error'}. Respóndele desde Pancake.`, 'envio_fallido');
      await engine.addMessage(c, 'persona', b.body, req.ctx.name, { sent: true });
    } else
    // El envío real se conecta cuando se configure el número; hasta entonces queda registrado como simulado.
    await engine.addMessage(c, 'persona', b.body, req.ctx.name, { status: c.is_test || driver === 'simulado' ? 'simulado' : 'pendiente_de_canal' });
    await db.query(`UPDATE athena_conversations SET status = 'humano', attention = false, taken_by = $2, taken_by_user = $3 WHERE id = $1`, [id, req.ctx.name, req.ctx.userId]);
    return { ok: true };
  });

  /** Darle una indicación a Athena en una conversación: la cumple ya y le escribe al cliente. */
  app.post('/api/athena/conversations/:id/instruct', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ text: z.string().trim().min(5).max(600) }), req.body);
    const res = await engine.instruct(req.ctx.companyId, id, b.text, req.ctx.name);
    if (!res.ok) throw badRequest(res.error ?? 'No se pudo.', 'indicacion_fallida');
    return res;
  });

  /** Tomar la conversación (Athena se calla) o devolvérsela a Athena. */
  app.post('/api/athena/conversations/:id/takeover', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ human: z.boolean() }), req.body);
    const c = await engine.getConversation(req.ctx.companyId, id);
    if (!c) throw notFound('Conversación no encontrada.');
    if (c.is_shadow) throw badRequest('Esta conversación es de solo lectura: la atiende el equipo en Pancake.', 'solo_lectura');
    if (b.human) {
      await db.query(`UPDATE athena_conversations SET status = 'humano', taken_by = $2, taken_by_user = $3 WHERE id = $1`, [id, req.ctx.name, req.ctx.userId]);
      await engine.addMessage(c, 'sistema', `${req.ctx.name} tomó la conversación.`);
    } else {
      await db.query(`UPDATE athena_conversations SET status = 'bot', attention = false, handoff_reason = '', taken_by = '', taken_by_user = NULL WHERE id = $1`, [id]);
      await engine.addMessage(c, 'sistema', `${req.ctx.name} le devolvió la conversación a Athena.`);
      // En vivo: si el cliente quedó esperando, Athena le responde ya, sin esperar a que vuelva a escribir.
      if (c.is_live && c.external_id) void shadow.recheck(req.ctx.companyId, c.external_id).catch(() => undefined);
    }
    return { ok: true };
  });

  /** Alguien abrió el chat en la bandeja: queda visto para todos los que entran con la misma cuenta o empresa. */
  app.post('/api/athena/conversations/:id/seen', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    await db.query(`UPDATE athena_conversations SET seen_at = now() WHERE id = $1 AND company_id = $2`, [id, req.ctx.companyId]);
    return { ok: true };
  });

  app.post('/api/athena/conversations/:id/close', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const c = await engine.getConversation(req.ctx.companyId, id);
    if (!c) throw notFound('Conversación no encontrada.');
    await db.query(`UPDATE athena_conversations SET status = 'cerrada', attention = false, closed_at = now() WHERE id = $1`, [id]);
    await engine.addMessage(c, 'sistema', `${req.ctx.name} cerró la conversación.`);
    return { ok: true };
  });

  /**
   * Entrada de un mensaje real de cliente. Es el punto que usará el canal de WhatsApp cuando se conecte;
   * mientras el canal sea simulado, el administrador puede usarla para ensayar el recorrido completo
   * (aquí sí se crea el pedido en Hermes).
   */
  app.post('/api/athena/inbound', guard('admin'), async (req) => {
    const b = parse(z.object({ phone: z.string().trim().min(7).max(25), name: z.string().trim().max(120).default(''), text: z.string().trim().min(1).max(1000) }), req.body);
    const { driver } = await engine.settingsOf(req.ctx.companyId);
    if (driver !== 'simulado') throw badRequest('Con el canal conectado, los mensajes entran por WhatsApp.', 'canal_conectado');
    const c = await engine.openConversation(req.ctx.companyId, b.phone, b.name, false);
    const result = await engine.handleInbound(req.ctx.companyId, c.id, b.text);
    return { conversationId: c.id, ...result };
  });

  /**
   * Probar Athena: escribe como si fueras el cliente. Las conversaciones de prueba van aparte,
   * no crean pedidos reales en Hermes y no le escriben a nadie.
   */
  app.post('/api/athena/simulate', guard('admin', 'supervisor'), async (req) => {
    const b = parse(z.object({
      conversationId: z.uuid().optional(),
      text: z.string().trim().max(1000).default(''),
      /** Foto que «manda el cliente», ya reducida en el navegador. */
      photo: z.object({ mime: z.enum(['image/jpeg', 'image/png', 'image/webp']), data: z.string().min(100).max(950_000).regex(/^[A-Za-z0-9+/]+=*$/, 'la imagen no es válida') }).optional(),
    }), req.body);
    if (!b.text && !b.photo) throw badRequest('Escribe un mensaje o adjunta una foto.', 'mensaje_vacio');
    let c: engine.Conversation | null;
    if (b.conversationId) {
      c = await engine.getConversation(req.ctx.companyId, b.conversationId);
      if (!c) throw notFound('Conversación no encontrada.');
      if (!c.is_test) throw badRequest('Solo se puede simular al cliente en conversaciones de prueba.', 'no_es_prueba');
    } else {
      // Un número ficticio distinto por prueba, para que cada una empiece de cero.
      const n = (await db.query(`SELECT count(*)::int AS n FROM athena_conversations WHERE company_id = $1 AND is_test`, [req.ctx.companyId])).rows[0].n;
      c = await engine.openConversation(req.ctx.companyId, `57300000${String(1000 + n).slice(-4)}`, `Cliente de prueba ${n + 1}`, true);
    }
    const photoIds: string[] = [];
    if (b.photo) {
      const n = (await db.query(`SELECT count(*)::int AS n FROM athena_chat_images WHERE conversation_id = $1`, [c.id])).rows[0].n;
      if (n >= 20) throw badRequest('Esta prueba ya tiene 20 fotos. Empieza una prueba nueva para seguir.', 'demasiadas_fotos');
      photoIds.push((await db.query(`INSERT INTO athena_chat_images (company_id, conversation_id, mime, data) VALUES ($1, $2, $3, $4) RETURNING id`, [req.ctx.companyId, c.id, b.photo.mime, b.photo.data])).rows[0].id);
    }
    const result = await engine.handleInbound(req.ctx.companyId, c.id, b.text || '[Foto]', photoIds);
    return { conversationId: c.id, ...result };
  });
  app.get('/api/athena/chat-images/:id', guard('admin', 'supervisor'), async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const { rows } = await db.query<{ mime: string; data: string }>(`SELECT mime, data FROM athena_chat_images WHERE id = $1 AND company_id = $2`, [id, req.ctx.companyId]);
    if (!rows[0]) throw notFound('Imagen no encontrada.');
    return reply.header('content-type', rows[0].mime).header('cache-control', 'private, max-age=86400').send(Buffer.from(rows[0].data, 'base64'));
  });
  // ── Aprendizajes: lo que Athena saca de ver al vendedor. Nada se aplica hasta que un administrador lo aprueba. ──
  app.get('/api/athena/lessons', guard('admin', 'supervisor'), async (req) => {
    const [lessons, lines] = await Promise.all([
      db.query(
        `SELECT s.id, s.line_id AS "lineId", (SELECT l.name FROM athena_lines l WHERE l.id = s.line_id) AS "lineName", s.situation, s.lesson, s.example, s.status,
                s.decided_by AS "decidedBy", s.decided_at AS "decidedAt", s.created_at AS "createdAt", s.needs_evidence AS "needsEvidence", s.filter_reason AS "filterReason",
                (SELECT count(*)::int FROM athena_lesson_evidence e WHERE e.lesson_id = s.id) AS "seenIn",
                (SELECT coalesce(jsonb_agg(DISTINCT e.seller) FILTER (WHERE e.seller <> ''), '[]'::jsonb) FROM athena_lesson_evidence e WHERE e.lesson_id = s.id) AS sellers
           FROM athena_lessons s WHERE s.company_id = $1 ORDER BY array_position(ARRAY['propuesta', 'aprobada', 'observacion', 'descartada'], s.status), s.created_at DESC LIMIT 400`,
        [req.ctx.companyId],
      ),
      db.query(
        `SELECT l.id, l.name, l.learn_at AS "learnAt", l.learn_status AS "learnStatus", l.grade_at AS "gradeAt", l.grade_status AS "gradeStatus", l.shadow_enabled AND NOT l.live_enabled AS "inShadow",
                (SELECT count(*)::int FROM athena_conversations c WHERE c.line_id = l.id AND NOT c.is_test AND c.learned_at IS NOT NULL) AS studied
           FROM athena_lines l WHERE l.company_id = $1 ORDER BY l.created_at`,
        [req.ctx.companyId],
      ),
    ]);
    // Una aprobada antes de que existiera el filtro puede traer una maña: se avisa para que la quiten o la corrijan.
    const checked = lessons.rows.map((l) => ({ ...l, warning: l.status === 'aprobada' ? badHabit(l.lesson) : '' }));
    return { lessons: checked, lines: lines.rows, aiReady: aiReady(), minChats: learning.MIN_CHATS };
  });
  app.post('/api/athena/lessons/study', guard('admin'), async (req) => {
    const b = parse(z.object({ lineId: z.uuid() }), req.body);
    if (!(await db.query(`SELECT 1 FROM athena_lines WHERE id = $1 AND company_id = $2`, [b.lineId, req.ctx.companyId])).rows.length) throw badRequest('Esa línea ya no existe.', 'linea_no_existe');
    return learning.studyLine(req.ctx.companyId, b.lineId);
  });
  // ── Nota en sombra: qué tan bien habría respondido Athena frente al vendedor. ──
  app.get('/api/athena/grades', guard('admin', 'supervisor'), async (req) => {
    const { line } = parse(z.object({ line: z.uuid().optional() }), req.query);
    return grading.gradesOf(req.ctx.companyId, line ?? null);
  });
  app.post('/api/athena/grades/run', guard('admin'), async (req) => {
    const b = parse(z.object({ lineId: z.uuid() }), req.body);
    if (!(await db.query(`SELECT 1 FROM athena_lines WHERE id = $1 AND company_id = $2`, [b.lineId, req.ctx.companyId])).rows.length) throw badRequest('Esa línea ya no existe.', 'linea_no_existe');
    return grading.gradeLine(req.ctx.companyId, b.lineId);
  });
  app.put('/api/athena/lessons/:id', guard('admin'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ status: z.enum(['propuesta', 'aprobada', 'descartada']), situation: z.string().trim().max(200).optional(), lesson: z.string().trim().min(15).max(500).optional() }), req.body);
    if (b.status !== 'descartada') {
      const why = await learning.cannotApprove(req.ctx.companyId, id, b.lesson);
      if (why) throw badRequest(why, 'leccion_no_apta');
    }
    const { rows } = await db.query<{ lesson: string }>(
      `UPDATE athena_lessons SET status = $3, situation = coalesce($4, situation), lesson = coalesce($5, lesson),
              decided_by = CASE WHEN $3 = 'propuesta' THEN '' ELSE $6 END, decided_at = CASE WHEN $3 = 'propuesta' THEN NULL ELSE now() END
        WHERE id = $1 AND company_id = $2 RETURNING lesson`,
      [id, req.ctx.companyId, b.status, b.situation ?? null, b.lesson ?? null, req.ctx.name],
    );
    if (!rows[0]) throw notFound('Esa lección ya no existe.');
    await auditBy(req.ctx, { action: 'athena.leccion', entityType: 'leccion', entityId: id, summary: `${b.status === 'aprobada' ? 'Aprobó' : b.status === 'descartada' ? 'Descartó' : 'Dejó pendiente'} una lección de Athena: «${rows[0].lesson.slice(0, 120)}»` });
    return { ok: true };
  });
}
