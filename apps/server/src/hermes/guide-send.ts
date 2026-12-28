// Hermes · enviar guías que se cargaron por fuera: con el PDF de etiquetas y el Excel de la carga, a cada cliente le llega
// la foto de su guía por la línea de la empresa. No crea pedidos ni enciende el envío automático de Hermes. Solo administradores.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { auditBy, badRequest, guard, parse } from '../core/http.ts';
import * as bot from './bot.ts';
import { matchLabel, parseInterLabel, type LabelData, type OpenOrder } from './guide-pdf.ts';
import { publicUrl } from '../argos/extension.routes.ts';

export interface SheetRow { phone: string; name: string; city: string; total: number }
export interface Found { page: number; guide: string; name: string; phone: string }
export interface Miss { page: number; guide: string; name: string; detail: string }

const mobile = (s: string) => { const d = s.replace(/\D/g, '').slice(-10); return /^3\d{9}$/.test(d) ? d : ''; };

/**
 * Casa cada etiqueta con su fila del Excel: el nombre y el valor a cobrar tienen que coincidir. Nunca adivina entre dos clientes;
 * si las filas posibles son del mismo celular, da igual cuál sea. Cada fila se usa una sola vez.
 */
export function pairGuides(pages: string[], rows: SheetRow[]): { found: Found[]; misses: Miss[] } {
  const open: OpenOrder[] = rows.map((r, i) => ({ id: String(i), code: String(i), customer_name: r.name, city: r.city.replace(/^\d+\s*\/\s*/, ''), total: r.total, phone: mobile(r.phone) }));
  const found: Found[] = [], misses: Miss[] = [], seen = new Set<string>();
  const labels = pages.map((t, i) => parseInterLabel(t, i + 1)).filter((l): l is LabelData => Boolean(l));
  for (const l of labels) {
    const miss = (detail: string) => misses.push({ page: l.page, guide: l.guide, name: l.name, detail });
    if (seen.has(l.guide)) { miss('Esa guía está repetida en el PDF.'); continue; }
    seen.add(l.guide);
    // El código «H-…» es de pedidos de Hermes: aquí las filas son del Excel.
    const m = matchLabel({ ...l, code: '' }, open);
    let row = m.order;
    if (!m.order && m.candidates.length > 1) {
      const same = m.candidates.map((c) => open.find((o) => o.code === c)!).filter((o) => o.total === l.value);
      if (same.length && new Set(same.map((o) => o.phone)).size === 1) row = same[0];
    }
    if (!row) { miss(!m.order && m.candidates.length > 1 ? 'Hay más de un cliente con ese nombre y valor.' : 'No está en el Excel con ese nombre y valor.'); continue; }
    if (row.total !== l.value) { miss('El nombre está en el Excel, pero con otro valor a cobrar.'); continue; }
    if (!row.phone) { miss('En el Excel no trae un celular válido.'); continue; }
    open.splice(open.indexOf(row), 1);
    found.push({ page: l.page, guide: l.guide, name: row.customer_name, phone: `57${row.phone}` });
  }
  return { found, misses };
}

/** Guías que el cliente ya recibió o tiene en cola: por este envío, por su pedido de Hermes, o escritas en el chat (Athena las ve). */
async function alreadySent(companyId: string, guides: string[]): Promise<Set<string>> {
  if (!guides.length) return new Set();
  const { rows } = await db.query<{ g: string }>(
    `SELECT delivery->>'guide' AS g FROM hermes_messages WHERE company_id = $1 AND status <> 'fallido' AND delivery->>'guide' = ANY($2::text[])
     UNION SELECT tracking_number FROM hermes_orders WHERE company_id = $1 AND tracking_number = ANY($2::text[])
     UNION SELECT x[1] FROM athena_messages m, regexp_matches(m.body, '\\d{9,15}', 'g') AS x
            WHERE m.company_id = $1 AND m.role IN ('athena', 'persona') AND m.created_at > now() - interval '30 days' AND x[1] = ANY($2::text[])`,
    [companyId, guides],
  );
  return new Set(rows.map((r) => r.g));
}

const sheetRow = z.object({ phone: z.string().max(40).default(''), name: z.string().max(200).default(''), city: z.string().max(200).default(''), total: z.number().min(0).max(1e9).default(0) });
const item = z.object({
  guide: z.string().regex(/^\d{9,15}$/),
  phone: z.string().regex(/^573\d{9}$/),
  image: z.string().max(700_000).regex(/^[A-Za-z0-9+/]+=*$/),
});

export function guideSendRoutes(app: FastifyInstance): void {
  /** Cruza el PDF con el Excel y dice a quiénes les falta la guía. No envía nada. */
  app.post('/api/hermes/notices/guides/preview', { ...guard('admin'), bodyLimit: 6_000_000 }, async (req) => {
    const b = parse(z.object({ pages: z.array(z.string().max(40_000)).min(1).max(500), rows: z.array(sheetRow).min(1).max(5000) }), req.body);
    const { found, misses } = pairGuides(b.pages, b.rows);
    const sent = await alreadySent(req.ctx.companyId, found.map((x) => x.guide));
    const failed = (await db.query<{ g: string; error: string }>(
      `SELECT DISTINCT ON (delivery->>'guide') delivery->>'guide' AS g, error FROM hermes_messages
        WHERE company_id = $1 AND status = 'fallido' AND delivery->>'guide' = ANY($2::text[]) ORDER BY delivery->>'guide', created_at DESC`,
      [req.ctx.companyId, found.map((x) => x.guide)],
    )).rows.filter((x) => !sent.has(x.g));
    const ch = await bot.channelOf(req.ctx.companyId);
    return {
      pages: b.pages.length, matched: found.length, misses, already: sent.size, pending: found.filter((x) => !sent.has(x.guide)),
      failed: failed.map((x) => ({ guide: x.g, error: x.error })),
      channel: Boolean(ch.channel), photo: Boolean(ch.templates.hermes_guia_foto), text: Boolean(ch.templates.hermes_guia),
    };
  });

  /** Pone en cola las guías con su foto. Sale aunque Hermes esté en modo simulado: es un envío que pidió una persona. */
  app.post('/api/hermes/notices/guides/send', { ...guard('admin'), bodyLimit: 7_500_000 }, async (req) => {
    const b = parse(z.object({ items: z.array(item).min(1).max(10) }), req.body);
    const { companyId } = req.ctx;
    const ch = await bot.channelOf(companyId);
    if (!ch.channel) throw badRequest('La línea de WhatsApp de Hermes no está conectada.');
    const photoId = ch.templates.hermes_guia_foto, textId = ch.templates.hermes_guia;
    if (!photoId && !textId) throw badRequest('Falta la plantilla de «Pedido despachado».');
    const images = b.items.map((x) => Buffer.from(x.image, 'base64'));
    if (images.some((i) => i.length > 500 * 1024 || i.subarray(0, 3).toString('hex') !== 'ffd8ff')) throw badRequest('Una de las fotos no es un JPG de menos de 500 KB.');
    const sent = await alreadySent(companyId, b.items.map((x) => x.guide));
    const company = (await db.query<{ name: string }>(`SELECT name FROM core_companies WHERE id = $1`, [companyId])).rows[0]?.name ?? '';
    await db.query(`DELETE FROM hermes_guide_photos WHERE created_at < now() - interval '15 days'`);
    let queued = 0;
    for (const [i, x] of b.items.entries()) {
      if (sent.has(x.guide)) continue;
      const params = { order_code: `de ${company}`.slice(0, 60), carrier: 'Interrapidísimo', tracking_number: x.guide };
      const text = bot.renderTemplate('hermes_guia', params);
      const token = randomBytes(18).toString('base64url');
      const delivery = photoId
        ? { mode: 'plantilla', templateId: photoId, params: {}, image: `${publicUrl()}/g/${token}/foto.jpg`, direct: true, guide: x.guide, ...(textId ? { fallback: { template: 'hermes_guia', templateId: textId, params } } : {}) }
        : { mode: 'plantilla', templateId: textId, params, direct: true, guide: x.guide };
      if (photoId) await db.query(`INSERT INTO hermes_guide_photos (token, company_id, guide, jpeg) VALUES ($1, $2, $3, $4)`, [token, companyId, x.guide, images[i]]);
      const { rows } = await db.query(
        `INSERT INTO hermes_messages (company_id, order_id, phone, direction, kind, template, body, buttons, status, sender, error, delivery)
         VALUES ($1, NULL, $2, 'out', 'plantilla', $3, $4, '[]'::jsonb, 'en_cola', $5, '', $6::jsonb)
         ON CONFLICT (company_id, (delivery->>'guide')) WHERE delivery->>'guide' IS NOT NULL AND status <> 'fallido' DO NOTHING RETURNING id`,
        [companyId, x.phone, photoId ? 'hermes_guia_foto' : 'hermes_guia', photoId ? `🖼️ Foto de la guía ${x.guide}\n\n${bot.renderTemplate('hermes_guia_foto', {})}` : text, `${req.ctx.name} (guías desde PDF)`, JSON.stringify(delivery)],
      );
      if (rows.length) queued++;
    }
    if (queued) await auditBy(req.ctx, { action: 'hermes.guias_enviadas', entityType: 'mensaje', summary: `Puso en cola ${queued} guía(s) desde el PDF de la carga`, metadata: { queued } });
    return { queued, skipped: b.items.length - queued };
  });
}
