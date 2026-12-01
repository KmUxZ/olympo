// Athena · rutas: ajustes, catálogo, preguntas frecuentes, conversaciones y simulador.
// Administrador y supervisor gestionan Athena; los ajustes de fondo los cambia solo el administrador.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { auditBy, badRequest, guard, notFound, parse } from '../core/http.ts';
import { aiReady } from './brain.ts';
import { checkForms } from './form-orders.ts';
import { FormError, isFormUrl, resolveFormId } from './gforms.ts';
import * as engine from './engine.ts';
import * as shadow from './shadow.ts';
import * as pancake from '../hermes/pancake.ts';
import { encryptSecret } from '../core/secrets.ts';

const idParam = z.object({ id: z.uuid() });
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;

const productBody = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).default(''),
  price: z.number().int().min(0).max(100_000_000),
  offers: z.string().trim().max(600).default(''),
  /** Categoría del formulario de ventas a la que pertenece. */
  category: z.string().trim().max(80).default(''),
  active: z.boolean().default(true),
  /** Enlaces de los anuncios de este producto («fb.me/abc»): un chat que llega por uno de ellos pregunta por este producto. */
  adLinks: z.array(z.string().trim().max(300)).max(40).default([]),
});
const adLinksOf = (raw: string[]): string => JSON.stringify([...new Set(raw.map((l) => pancake.adLinkOf(l)).filter(Boolean))]);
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
        extraRules: z.string().trim().max(3000),
        dataRequest: z.string().trim().max(1000).optional(),
        welcomeMessage: z.string().trim().max(1500).optional(),
        shippingCost: z.number().int().min(0).max(500_000).optional(),
        model: z.enum(MODELS),
        createOrders: z.boolean(),
        orderDestination: z.enum(['hermes', 'formulario']).optional(),
        formHomeUrl: z.string().trim().max(300).optional(),
        formOfficeUrl: z.string().trim().max(300).optional(),
        formSeller: z.string().trim().min(1).max(60).optional(),
        formPage: z.string().trim().max(80).optional(),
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
    if (dest === 'formulario' && !form.homeId) throw badRequest('Para enviar las ventas al formulario, pega primero el enlace del formulario de País y Bogotá.', 'falta_formulario');
    await db.query(
      `INSERT INTO athena_settings (company_id, enabled, assistant_name, business_about, tone, shipping_policy, payment_policy, extra_rules, model, create_orders)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (company_id) DO UPDATE SET enabled = $2, assistant_name = $3, business_about = $4, tone = $5, shipping_policy = $6, payment_policy = $7, extra_rules = $8, model = $9, create_orders = $10`,
      [req.ctx.companyId, b.enabled, b.assistantName, b.businessAbout, b.tone, b.shippingPolicy, b.paymentPolicy, b.extraRules, b.model, b.createOrders],
    );
    await db.query(
      `UPDATE athena_settings SET order_destination = $2, form_home_url = $3, form_home_id = $4, form_office_url = $5, form_office_id = $6, form_seller = $7, form_page = $8, data_request = $9, shipping_cost = $10, welcome_message = $11 WHERE company_id = $1`,
      [req.ctx.companyId, dest, form.homeUrl, form.homeId, form.officeUrl, form.officeId, b.formSeller ?? prev.formSeller, b.formPage ?? prev.formPage, b.dataRequest ?? prev.dataRequest, b.shippingCost ?? prev.shippingCost, b.welcomeMessage ?? prev.welcomeMessage],
    );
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
    if (count >= 20) throw badRequest('Cada producto admite hasta 20 fotos. Quita alguna para añadir otra.', 'demasiadas_fotos');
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

  // ───────── Catálogo ─────────
  app.get('/api/athena/products', guard('admin', 'supervisor'), async (req) => {
    const { rows } = await db.query(`SELECT p.id, p.name, p.description, p.price, p.offers, p.category, p.active, p.ad_links AS "adLinks", (SELECT coalesce(jsonb_agg(i.id ORDER BY i.created_at), '[]'::jsonb) FROM athena_images i WHERE i.product_id = p.id) AS images FROM athena_products p WHERE p.company_id = $1 ORDER BY p.active DESC, p.created_at`, [req.ctx.companyId]);
    return { products: rows };
  });
  app.post('/api/athena/products', guard('admin', 'supervisor'), async (req) => {
    const b = parse(productBody, req.body);
    const { rows } = await db.query(`INSERT INTO athena_products (company_id, name, description, price, offers, active, category, ad_links) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING id`, [req.ctx.companyId, b.name, b.description, b.price, b.offers, b.active, b.category, adLinksOf(b.adLinks)]);
    await auditBy(req.ctx, { action: 'athena.producto_creado', entityType: 'producto', entityId: rows[0].id, summary: `Añadió «${b.name}» al catálogo de Athena` });
    return { id: rows[0].id };
  });
  app.put('/api/athena/products/:id', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(productBody, req.body);
    const r = await db.query(`UPDATE athena_products SET name = $3, description = $4, price = $5, offers = $6, active = $7, category = $8, ad_links = $9::jsonb WHERE id = $1 AND company_id = $2 RETURNING id`, [id, req.ctx.companyId, b.name, b.description, b.price, b.offers, b.active, b.category, adLinksOf(b.adLinks)]);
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
    await auditBy(req.ctx, { action: 'athena.producto_eliminado', entityType: 'producto', entityId: id, summary: `Quitó «${r.rows[0].name}» del catálogo de Athena` });
    return { ok: true };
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
    const q = parse(z.object({ view: z.enum(['espera', 'persona', 'bot', 'venta', 'cerrada', 'prueba', 'sombra']).optional(), q: z.string().trim().max(80).optional() }), req.query);
    const params: unknown[] = [req.ctx.companyId];
    let where = '';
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
      if (q.view === 'venta') where += ` AND c.order_code <> ''`;
    }
    if (q.q) {
      params.push(`%${q.q.toLowerCase()}%`);
      where += ` AND (lower(c.customer_name) LIKE $2 OR c.phone LIKE $2)`;
    }
    const [list, counts] = await Promise.all([
      db.query(
        `SELECT c.id, c.phone, c.customer_name AS "customerName", c.is_test AS "isTest", c.is_shadow AS "isShadow", c.is_live AS "isLive", c.status, c.attention, c.handoff_reason AS "handoffReason", c.taken_by AS "takenBy",
                c.order_code AS "orderCode", c.last_message_at AS "lastMessageAt", c.draft->>'productos' AS "saleProducts", (c.draft->>'total')::numeric AS "saleTotal", c.draft->>'ciudad' AS "saleCity",
                (SELECT max(x.created_at) FROM athena_messages x WHERE x.conversation_id = c.id AND x.role = 'sistema' AND (x.body LIKE 'Athena registró la venta%' OR x.body LIKE 'Athena creó el pedido%')) AS "soldAt",
                m.body AS "lastBody", m.role AS "lastRole"
           FROM athena_conversations c
           LEFT JOIN LATERAL (SELECT body, role FROM athena_messages x WHERE x.conversation_id = c.id AND x.role <> 'sistema' ORDER BY x.created_at DESC, x.id DESC LIMIT 1) m ON true
          WHERE c.company_id = $1 ${where}
          ORDER BY ${q.view === 'venta' ? '"soldAt" DESC NULLS LAST,' : 'c.attention DESC,'} c.last_message_at DESC LIMIT ${q.view === 'venta' ? 500 : 200}`,
        params,
      ),
      db.query(
        `SELECT (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow AND status = 'humano'))::int AS persona,
                (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow AND attention))::int AS attention,
                (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow AND status = 'bot'))::int AS bot,
                (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow AND status = 'cerrada'))::int AS closed,
                (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow AND order_code <> ''))::int AS orders,
                (count(*) FILTER (WHERE NOT is_test AND NOT is_shadow))::int AS total,
                (count(*) FILTER (WHERE is_shadow))::int AS shadow,
                (count(*) FILTER (WHERE is_test))::int AS tests
           FROM athena_conversations WHERE company_id = $1`,
        [req.ctx.companyId],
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

  // ───────── Modo sombra ─────────
  const shadowState = async (companyId: string) => {
    const { rows } = await db.query(
      `SELECT pancake_page_id AS "pageId", (pancake_token IS NOT NULL) AS "hasToken", shadow_enabled AS enabled, shadow_since AS since, shadow_checked_at AS "checkedAt",
              shadow_status AS status, shadow_daily_limit AS "dailyLimit", live_enabled AS "liveEnabled", live_over_staff AS "liveOverStaff", live_since AS "liveSince", live_from AS "liveFrom", live_to AS "liveTo",
              (SELECT count(*)::int FROM athena_conversations c WHERE c.company_id = s.company_id AND c.is_live AND c.created_at >= date_trunc('day', now())) AS "liveToday",
              (SELECT count(*)::int FROM athena_conversations c WHERE c.company_id = s.company_id AND c.is_live) AS "liveTotal",
              (SELECT count(*)::int FROM athena_conversations c WHERE c.company_id = s.company_id AND c.is_shadow AND c.created_at >= date_trunc('day', now())) AS today,
              (SELECT count(*)::int FROM athena_conversations c WHERE c.company_id = s.company_id AND c.is_shadow) AS total
         FROM athena_settings s WHERE s.company_id = $1`,
      [companyId],
    );
    return rows[0] ?? { pageId: '', hasToken: false, enabled: false, since: null, checkedAt: null, status: '', dailyLimit: 50, today: 0, total: 0, liveEnabled: false, liveOverStaff: false, liveSince: null, liveFrom: '', liveTo: '', liveToday: 0, liveTotal: 0 };
  };
  app.get('/api/athena/shadow', guard('admin', 'supervisor'), async (req) => ({ ...(await shadowState(req.ctx.companyId)), aiReady: aiReady() }));

  /** Conecta la página (solo lectura) y enciende o apaga la sombra. El token se comprueba contra Pancake antes de guardarlo. */
  app.put('/api/athena/shadow', guard('admin'), async (req) => {
    const b = parse(z.object({ pageId: z.string().trim().min(3).max(80), token: z.string().trim().min(10).max(500).optional(), enabled: z.boolean(), dailyLimit: z.number().int().min(1).max(500).default(50) }), req.body);
    const prev = await db.query<{ pancake_page_id: string; pancake_token: string | null; shadow_enabled: boolean }>(`SELECT pancake_page_id, pancake_token, shadow_enabled FROM athena_settings WHERE company_id = $1`, [req.ctx.companyId]);
    const samePage = prev.rows[0]?.pancake_page_id === b.pageId;
    if (!b.token && !(samePage && prev.rows[0]?.pancake_token)) throw badRequest('Pega el token de esa página de Pancake.', 'falta_token');
    if (b.token) {
      const check = await pancake.checkConnection({ pageId: b.pageId, token: b.token });
      if (!check.ok) throw badRequest(check.error ?? 'Pancake no aceptó la conexión.', 'pancake_rechazo');
    }
    if (b.enabled && !aiReady()) throw badRequest('La IA no está conectada: sin ella Athena no puede preparar respuestas.', 'sin_ia');
    const turningOn = b.enabled && !(prev.rows[0]?.shadow_enabled && samePage);
    await db.query(
      `INSERT INTO athena_settings (company_id, pancake_page_id, pancake_token, shadow_enabled, shadow_daily_limit, shadow_since, shadow_cursor, shadow_status)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN now() END, CASE WHEN $6 THEN now() END, '')
       ON CONFLICT (company_id) DO UPDATE SET pancake_page_id = $2, pancake_token = COALESCE($3, athena_settings.pancake_token), shadow_enabled = $4, shadow_daily_limit = $5,
         shadow_since = CASE WHEN $6 THEN now() ELSE athena_settings.shadow_since END, shadow_cursor = CASE WHEN $6 THEN now() ELSE athena_settings.shadow_cursor END,
         shadow_status = CASE WHEN $6 THEN '' ELSE athena_settings.shadow_status END`,
      [req.ctx.companyId, b.pageId, b.token ? encryptSecret(b.token) : null, b.enabled, b.dailyLimit, turningOn],
    );
    await auditBy(req.ctx, { action: 'athena.sombra', entityType: 'empresa', entityId: req.ctx.companyId, summary: b.enabled ? `Encendió el modo sombra de Athena en la página ${b.pageId}` : 'Apagó el modo sombra de Athena' });
    return shadowState(req.ctx.companyId);
  });

  /**
   * Athena en vivo: responde de verdad por WhatsApp las conversaciones nuevas de la página conectada.
   * Necesita la lectura de la página encendida. Al apagarlo deja de responder de inmediato.
   */
  app.put('/api/athena/live', guard('admin'), async (req) => {
    const hhmm = z.string().trim().regex(/^$|^([01]?\d|2[0-3]):[0-5]\d$/, 'usa el formato 22:00');
    const b = parse(z.object({ enabled: z.boolean(), from: hhmm.default(''), to: hhmm.default(''), overStaff: z.boolean().optional() }), req.body);
    const prev = (await db.query<{ shadow_enabled: boolean; has_token: boolean; live_enabled: boolean }>(`SELECT shadow_enabled, (pancake_token IS NOT NULL AND pancake_page_id <> '') AS has_token, live_enabled FROM athena_settings WHERE company_id = $1`, [req.ctx.companyId])).rows[0];
    if (b.enabled) {
      if (!prev?.has_token || !prev.shadow_enabled) throw badRequest('Primero conecta la página de Pancake y enciende el modo sombra: de ahí lee Athena las conversaciones.', 'sin_pagina');
      if (!aiReady()) throw badRequest('La IA no está conectada: sin ella Athena no puede responder.', 'sin_ia');
      if (Boolean(b.from) !== Boolean(b.to)) throw badRequest('Pon las dos horas del horario, o deja las dos vacías para todo el día.', 'horario_incompleto');
    }
    if (!prev) throw badRequest('Primero conecta la página de Pancake.', 'sin_pagina');
    await db.query(
      // Al encender, la lectura retrocede dos horas para recoger los chats que estaban esperando respuesta.
      `UPDATE athena_settings SET live_enabled = $2, live_from = $3, live_to = $4, live_over_staff = coalesce($6, live_over_staff),
         shadow_cursor = CASE WHEN $2 AND NOT live_enabled THEN now() - ($5 || ' milliseconds')::interval ELSE shadow_cursor END,
         live_since = CASE WHEN $2 AND NOT live_enabled THEN now() ELSE live_since END WHERE company_id = $1`,
      [req.ctx.companyId, b.enabled, b.from, b.to, String(shadow.LIVE_BACKLOG_MS), b.overStaff ?? null],
    );
    // Al encender la opción, se repasan las últimas horas para retomar los chats de los que Athena se había apartado.
    if (b.enabled && b.overStaff) {
      await db.query(`UPDATE athena_settings SET shadow_cursor = LEAST(shadow_cursor, now() - ($2 || ' milliseconds')::interval) WHERE company_id = $1`, [req.ctx.companyId, String(shadow.LIVE_BACKLOG_MS)]);
      shadow.forgetSkipped(req.ctx.companyId);
    }
    if (b.enabled && !prev.live_enabled) shadow.forgetSkipped(req.ctx.companyId);
    if (b.enabled !== prev.live_enabled) await auditBy(req.ctx, { action: 'athena.en_vivo', entityType: 'empresa', entityId: req.ctx.companyId, summary: b.enabled ? `Encendió Athena en vivo${b.from ? ` (de ${b.from} a ${b.to})` : ''}: responde a los clientes por WhatsApp` : 'Apagó Athena en vivo' });
    return shadowState(req.ctx.companyId);
  });

  /** Pasarle a Athena un chat a mano, por el celular del cliente: lo toma en vivo aunque lo llevara una vendedora. */
  app.post('/api/athena/live/adopt', guard('admin', 'supervisor'), async (req) => {
    const b = parse(z.object({ chat: z.string().trim().min(7).max(120) }), req.body);
    const res = await shadow.adopt(req.ctx.companyId, b.chat, req.ctx.name);
    if (!res.ok) throw badRequest(res.error ?? 'No se pudo pasar el chat.', 'no_se_pudo');
    await auditBy(req.ctx, { action: 'athena.chat_pasado', entityType: 'conversacion', entityId: res.conversationId!, summary: 'Le pasó un chat de Pancake a Athena en vivo' });
    return res;
  });

  /** Lee la página ahora, sin esperar a la consulta de cada minuto. */
  app.post('/api/athena/shadow/poll', guard('admin', 'supervisor'), async (req) => ({ ...(await shadow.pollCompany(req.ctx.companyId)), state: await shadowState(req.ctx.companyId) }));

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
    await db.query(`UPDATE athena_conversations SET status = 'humano', attention = false, taken_by = $2 WHERE id = $1`, [id, req.ctx.name]);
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
      await db.query(`UPDATE athena_conversations SET status = 'humano', taken_by = $2 WHERE id = $1`, [id, req.ctx.name]);
      await engine.addMessage(c, 'sistema', `${req.ctx.name} tomó la conversación.`);
    } else {
      await db.query(`UPDATE athena_conversations SET status = 'bot', attention = false, handoff_reason = '', taken_by = '' WHERE id = $1`, [id]);
      await engine.addMessage(c, 'sistema', `${req.ctx.name} le devolvió la conversación a Athena.`);
      // En vivo: si el cliente quedó esperando, Athena le responde ya, sin esperar a que vuelva a escribir.
      if (c.is_live && c.external_id) void shadow.recheck(req.ctx.companyId, c.external_id).catch(() => undefined);
    }
    return { ok: true };
  });

  app.post('/api/athena/conversations/:id/close', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const c = await engine.getConversation(req.ctx.companyId, id);
    if (!c) throw notFound('Conversación no encontrada.');
    await db.query(`UPDATE athena_conversations SET status = 'cerrada', attention = false WHERE id = $1`, [id]);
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
}
