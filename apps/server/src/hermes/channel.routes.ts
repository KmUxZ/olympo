// Hermes · conexión del canal de WhatsApp (Pancake) y entrada de los mensajes de los clientes.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { auditBy, badRequest, guard, parse } from '../core/http.ts';
import { encryptSecret } from '../core/secrets.ts';
import { newToken } from '../core/security.ts';
import { publicUrl } from '../argos/extension.routes.ts';
import * as bot from './bot.ts';
import * as pancake from './pancake.ts';
import { ingestConversation, pollCompany } from './inbound.ts';
import { onPushForPage } from '../athena/shadow.ts';

const KNOWN = new Set(bot.TEMPLATES.map((t) => t.key));
/** Las de pedir confirmación solo hacen falta si la empresa la pide; si no, la necesaria es la que lleva los datos del pedido. */
const ASKS = new Set(['hermes_confirmacion', 'hermes_recordatorio']);
const catalogFor = (asks: boolean) => bot.TEMPLATES.map((t) => ({ ...t, required: ASKS.has(t.key) ? asks : t.key === 'hermes_pedido_recibido' ? !asks : t.required }));

async function view(companyId: string) {
  const { rows } = await db.query(`SELECT driver, pancake_page_id, pancake_token IS NOT NULL AS has_token, webhook_key, templates, poll_at, poll_status FROM hermes_settings WHERE company_id = $1`, [companyId]);
  const r = rows[0];
  const templates: Record<string, string> = r?.templates ?? {};
  const connected = Boolean(r?.pancake_page_id && r?.has_token);
  const catalog = catalogFor((await bot.settingsOf(companyId)).confirmationMode === 'obligatoria');
  const missing = [
    ...(r?.pancake_page_id && r?.has_token ? [] : ['Conectar la página de Pancake']),
    ...catalog.filter((t) => t.required).filter((t) => !templates[t.key]).map((t) => `Plantilla «${t.title}»`),
  ];
  return {
    driver: (r?.driver as string) ?? 'simulado',
    pageId: (r?.pancake_page_id as string) ?? '',
    hasToken: Boolean(r?.has_token),
    webhookUrl: r?.webhook_key ? `${publicUrl()}/api/hermes/webhook/pancake/${r.webhook_key}` : null,
    templates,
    missing,
    connected,
    poll: { at: (r?.poll_at as Date | null) ?? null, status: (r?.poll_status as string) ?? '' },
    queued: Number((await db.query(`SELECT count(*)::int AS n FROM hermes_messages WHERE company_id = $1 AND status = 'en_cola'`, [companyId])).rows[0].n),
    catalog: catalog.map(({ sample: _s, ...t }) => t),
  };
}

export function channelRoutes(app: FastifyInstance): void {
  app.get('/api/hermes/channel', guard('admin'), async (req) => view(req.ctx.companyId));

  /** Guarda la página, el token y las plantillas. No activa el envío: eso es un paso aparte. */
  app.put('/api/hermes/channel', guard('admin'), async (req) => {
    const ctx = req.ctx;
    const b = parse(
      z.object({
        pageId: z.string().trim().regex(/^[A-Za-z0-9_.-]{3,80}$/, 'el identificador de la página no es válido'),
        token: z.string().trim().min(10).max(600).optional(),
        templates: z.record(z.string(), z.string().trim().max(80)).default({}),
      }),
      req.body,
    );
    const current = await bot.channelOf(ctx.companyId);
    const token = b.token ?? (current.channel?.pageId === b.pageId ? current.channel.token : undefined);
    if (!token) throw badRequest('Pega el token de acceso de la página (Pancake → Configuración → Herramientas → Public API).', 'falta_token');
    const check = await pancake.checkConnection({ pageId: b.pageId, token });
    if (!check.ok) throw badRequest(check.error ?? 'No se pudo comprobar la conexión con Pancake.', 'pancake_rechazo');

    const templates = Object.fromEntries(Object.entries(b.templates).filter(([k, id]) => KNOWN.has(k) && id));
    await db.query(
      `INSERT INTO hermes_settings (company_id, pancake_page_id, pancake_token, webhook_key, templates) VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (company_id) DO UPDATE SET pancake_page_id = EXCLUDED.pancake_page_id, pancake_token = EXCLUDED.pancake_token,
         webhook_key = COALESCE(hermes_settings.webhook_key, EXCLUDED.webhook_key), templates = EXCLUDED.templates`,
      [ctx.companyId, b.pageId, encryptSecret(token), newToken(), JSON.stringify(templates)],
    );
    await auditBy(ctx, { action: 'hermes.canal_configurado', entityType: 'empresa', entityId: ctx.companyId, summary: `Configuró el canal de WhatsApp de Hermes (página ${b.pageId})`, metadata: { pageId: b.pageId, plantillas: Object.keys(templates), tokenCambiado: Boolean(b.token) } });
    return view(ctx.companyId);
  });

  /** Enciende o apaga el envío real. Encender exige la conexión y las plantillas obligatorias. */
  app.post('/api/hermes/channel/activate', guard('admin'), async (req) => {
    const ctx = req.ctx;
    const b = parse(z.object({ active: z.boolean() }), req.body);
    if (b.active) {
      const v = await view(ctx.companyId);
      // Solo se exige la página conectada: sin plantillas se escribe como texto a quien escribió en las últimas 24 horas.
      if (!v.connected) throw badRequest('Antes de activar falta: Conectar la página de Pancake.', 'canal_incompleto');
    }
    // Al activar se anota el momento: los mensajes anteriores son historia de esa conversación y no se procesan.
    await db.query(
      `INSERT INTO hermes_settings (company_id, driver) VALUES ($1, $2)
       ON CONFLICT (company_id) DO UPDATE SET driver = EXCLUDED.driver,
         channel_since = CASE WHEN $3 THEN now() ELSE hermes_settings.channel_since END,
         poll_cursor = CASE WHEN $3 THEN now() ELSE hermes_settings.poll_cursor END,
         poll_status = CASE WHEN $3 THEN '' ELSE hermes_settings.poll_status END`,
      [ctx.companyId, b.active ? 'pancake' : 'simulado', b.active],
    );
    await auditBy(ctx, { action: b.active ? 'hermes.canal_activado' : 'hermes.canal_desactivado', entityType: 'empresa', entityId: ctx.companyId, summary: b.active ? 'Activó el envío real por WhatsApp en Hermes' : 'Volvió Hermes al modo simulado' });
    return view(ctx.companyId);
  });

  /** Envía una plantilla de ejemplo a un número (normalmente el propio), para comprobar que quedó bien registrada. */
  app.post('/api/hermes/channel/test', guard('admin'), async (req) => {
    const ctx = req.ctx;
    const b = parse(z.object({ phone: z.string().trim().min(7).max(25), template: z.string() }), req.body);
    const t = bot.TEMPLATES.find((x) => x.key === b.template);
    if (!t) throw badRequest('Plantilla desconocida.');
    const ch = await bot.channelOf(ctx.companyId);
    if (!ch.channel) throw badRequest('Primero conecta la página de Pancake.', 'canal_incompleto');
    const id = ch.templates[t.key];
    if (!id) throw badRequest(`Primero guarda el identificador de la plantilla «${t.title}».`, 'sin_plantilla');
    const phone = bot.normalizePhone(b.phone);
    if (!/^\d{10,15}$/.test(phone)) throw badRequest('El número no es válido. Escríbelo con indicativo, por ejemplo 573001234567.');
    const res = await pancake.sendTemplate(ch.channel, phone, id, t.sample, t.key === 'hermes_guia_foto' ? `${publicUrl()}/g/muestra/foto.jpg` : '');
    await auditBy(ctx, { action: 'hermes.canal_prueba', entityType: 'empresa', entityId: ctx.companyId, summary: `Envió una prueba de la plantilla «${t.title}» (${res.ok ? 'enviada' : 'falló'})`, metadata: { plantilla: t.key, terminaEn: phone.slice(-4) } });
    if (!res.ok) throw badRequest(`${res.error}. Revisa que el identificador sea el de la plantilla aprobada y que sus variables se llamen igual que en el texto.`, 'prueba_fallida');
    return { ok: true, preview: bot.renderTemplate(t.key, t.sample) };
  });

  /** Consulta ahora mismo si hay mensajes nuevos, sin esperar a la tarea de cada minuto. */
  app.post('/api/hermes/channel/poll', guard('admin', 'supervisor'), async (req) => {
    const res = await pollCompany(req.ctx.companyId);
    if (!res.mode) throw badRequest(res.error, 'canal_inactivo');
    return res;
  });

  app.delete('/api/hermes/channel', guard('admin'), async (req) => {
    await db.query(`UPDATE hermes_settings SET driver = 'simulado', pancake_token = NULL, webhook_key = NULL WHERE company_id = $1`, [req.ctx.companyId]);
    await auditBy(req.ctx, { action: 'hermes.canal_desconectado', entityType: 'empresa', entityId: req.ctx.companyId, summary: 'Desconectó el canal de WhatsApp de Hermes' });
    return view(req.ctx.companyId);
  });

  // ───────── Avisos de Pancake (mensajes que llegan) ─────────
  // Pancake no firma sus avisos: la dirección lleva una clave secreta por empresa y cada mensaje se comprueba contra la API antes de actuar.
  async function companyOfKey(key: string) {
    if (!/^[A-Za-z0-9_-]{30,80}$/.test(key)) return null;
    const { rows } = await db.query(
      `SELECT s.company_id, s.driver, s.pancake_page_id FROM hermes_settings s JOIN core_companies c ON c.id = s.company_id
        WHERE s.webhook_key = $1 AND c.status = 'active' AND c.products ? 'hermes'`,
      [key],
    );
    return rows[0] ?? null;
  }

  // Pancake comprueba la dirección al configurarla.
  app.get('/api/hermes/webhook/pancake/:key', async (req, reply) => ((await companyOfKey(String((req.params as { key?: string }).key ?? ''))) ? { ok: true } : reply.status(404).send({ error: { code: 'no_encontrado', message: 'No encontrado.' } })));

  app.post('/api/hermes/webhook/pancake/:key', async (req, reply) => {
    const company = await companyOfKey(String((req.params as { key?: string }).key ?? ''));
    if (!company) return reply.status(404).send({ error: { code: 'no_encontrado', message: 'No encontrado.' } });
    const event = req.body as any;
    // Se responde de inmediato (Pancake suspende el aviso si tardamos o fallamos) y se procesa después.
    setImmediate(() => {
      void processEvent(company, event).catch((err) => req.log.error(err, 'aviso de Pancake no procesado'));
    });
    return { ok: true };
  });

  /** Del aviso solo se usa de qué conversación es: los mensajes se leen de la API de Pancake, que es la fuente de confianza. */
  async function processEvent(company: { company_id: string; driver: string; pancake_page_id: string }, event: any): Promise<void> {
    if (company.driver !== 'pancake' || event?.event_type !== 'messaging') return;
    const msg = event?.data?.message;
    const conv = event?.data?.conversation;
    if (String(event.page_id ?? msg?.page_id ?? '') !== company.pancake_page_id) return;
    if ((msg?.type ?? conv?.type ?? 'INBOX') !== 'INBOX') return;
    // La página de despachos puede ser también una línea de Athena: le llega el mismo aviso.
    void onPushForPage(company.company_id, company.pancake_page_id, String(msg?.conversation_id ?? conv?.id ?? '')).catch(() => undefined);
    const phone = pancake.phoneOf(String(msg?.conversation_id ?? conv?.id ?? ''));
    if (!phone) return;
    const ch = await bot.channelOf(company.company_id);
    const since = (await db.query(`SELECT channel_since FROM hermes_settings WHERE company_id = $1`, [company.company_id])).rows[0]?.channel_since as Date | null;
    if (ch.channel) await ingestConversation(company.company_id, ch.channel, phone, since ?? new Date());
  }
}
