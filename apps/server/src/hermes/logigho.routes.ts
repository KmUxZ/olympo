// Hermes · LogiGho: conectar la cuenta en un operador y generar o anular la guía de un pedido.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { auditBy, badRequest, guard, notFound, parse } from '../core/http.ts';
import { decryptSecret, encryptSecret } from '../core/secrets.ts';
import * as api from './logigho-api.ts';
import { cancelGuide, createGuide, GuideError, validDocument, type LogighoConfig } from './logigho.ts';

const idParam = z.object({ id: z.uuid() });
const keys = z.object({ clientId: z.string().trim().min(5).max(200), clientSecret: z.string().trim().min(5).max(400), apiKey: z.string().trim().min(5).max(400) });
const config = z.object({
  storeId: z.number().int().min(1).max(2_147_483_647),
  storeName: z.string().trim().max(80).default(''),
  stores: z.array(z.object({ id: z.number().int().min(1).max(2_147_483_647), name: z.string().trim().max(80).default('') })).max(50).default([]),
  carrier: z.enum(api.CARRIERS),
  productId: z.number().int().min(1).max(2_147_483_647).nullable().default(null),
  weight: z.number().min(0.1).max(100).default(1),
  length: z.number().min(1).max(300).default(10),
  width: z.number().min(1).max(300).default(10),
  height: z.number().min(1).max(300).default(10),
  document: z.string().trim().max(15).default(''),
});

interface Row { id: string; name: string; driver: string; api_email: string | null; api_password: string | null; api_key: string | null }

async function operatorOf(companyId: string, id: string): Promise<Row> {
  const { rows } = await db.query<Row>(`SELECT id, name, driver, api_email, api_password, api_key FROM hermes_operators WHERE id = $1 AND company_id = $2`, [id, companyId]);
  if (!rows[0]) throw notFound('Operador no encontrado.');
  return rows[0];
}

/** Un fallo de LogiGho o de los datos del pedido se le muestra tal cual a quien lo pidió. */
function explain(err: unknown): never {
  if (err instanceof GuideError) throw badRequest(err.message, `guia_${err.code}`);
  if (err instanceof api.LogighoError) throw badRequest(err.message, err.code === 'credenciales' ? 'credenciales_no_validas' : 'operador_no_responde');
  throw err;
}

export function logighoRoutes(app: FastifyInstance): void {
  /** Comprueba las llaves sin guardarlas: devuelve las transportadoras y las tiendas de la cuenta para elegir. */
  app.post('/api/hermes/operators/:id/logigho/check', guard('admin'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(keys.partial(), req.body ?? {});
    const op = await operatorOf(req.ctx.companyId, id);
    let creds: api.Credentials;
    if (b.clientId && b.clientSecret && b.apiKey) creds = { clientId: b.clientId, clientSecret: b.clientSecret, apiKey: b.apiKey };
    else if (op.driver === 'logigho' && op.api_email && op.api_password && op.api_key) creds = { clientId: op.api_email, clientSecret: decryptSecret(op.api_password), apiKey: decryptSecret(op.api_key) };
    else throw badRequest('Escribe las tres llaves de la aplicación de LogiGho.', 'faltan_llaves');
    try {
      const carriers = await api.carriers(creds);
      const stores = await api.stores(creds).catch(() => []);
      return { carriers, stores };
    } catch (err) {
      explain(err);
    }
  });

  /** Guarda la cuenta y con qué sale cada guía. Sin llaves nuevas se conservan las guardadas (solo cambia la configuración). */
  app.put('/api/hermes/operators/:id/logigho', guard('admin'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ ...keys.partial().shape, ...config.shape }), req.body);
    const op = await operatorOf(req.ctx.companyId, id);
    const fresh = Boolean(b.clientId && b.clientSecret && b.apiKey);
    const saved = op.driver === 'logigho' && op.api_email && op.api_password && op.api_key;
    if (!fresh && !saved) throw badRequest('Escribe las tres llaves de la aplicación de LogiGho.', 'faltan_llaves');
    if (b.document && !validDocument(b.document)) throw badRequest('El documento por defecto no es válido: solo números, entre 5 y 15 dígitos.', 'documento_no_valido');
    const creds: api.Credentials = fresh ? { clientId: b.clientId!, clientSecret: b.clientSecret!, apiKey: b.apiKey! } : { clientId: op.api_email!, clientSecret: decryptSecret(op.api_password!), apiKey: decryptSecret(op.api_key!) };
    let carriers: string[];
    try {
      carriers = await api.carriers(creds);
    } catch (err) {
      explain(err);
    }
    if (!carriers.includes(b.carrier)) throw badRequest(`La cuenta de LogiGho no tiene habilitada esa transportadora. Tiene: ${carriers.join(', ') || 'ninguna'}.`, 'transportadora_no_permitida');
    const cfg: LogighoConfig = { storeId: b.storeId, storeName: b.storeName, stores: b.stores, carrier: b.carrier, productId: b.productId, weight: b.weight, length: b.length, width: b.width, height: b.height, document: b.document };
    await db.query(
      `UPDATE hermes_operators SET driver = 'logigho', webhook_key = NULL, api_email = $2, api_password = $3, api_key = $4, api_token = NULL, api_config = $5::jsonb,
              api_store = $6, api_error = NULL, api_error_at = NULL WHERE id = $1`,
      [id, creds.clientId, fresh ? encryptSecret(creds.clientSecret) : op.api_password, fresh ? encryptSecret(creds.apiKey) : op.api_key, JSON.stringify(cfg), [cfg.storeName, `(n.º ${cfg.storeId})`].filter(Boolean).join(' ')],
    );
    await auditBy(req.ctx, { action: 'hermes.operador_cuenta', entityType: 'operador', entityId: id, summary: fresh ? `Conectó la cuenta de LogiGho en ${op.name}` : `Cambió la configuración de LogiGho en ${op.name}` });
    return { ok: true };
  });

  app.delete('/api/hermes/operators/:id/logigho', guard('admin'), async (req) => {
    const { id } = parse(idParam, req.params);
    const op = await operatorOf(req.ctx.companyId, id);
    if (op.driver !== 'logigho') return { ok: true };
    await db.query(`UPDATE hermes_operators SET driver = 'manual', api_email = NULL, api_password = NULL, api_key = NULL, api_token = NULL, api_config = NULL, api_store = NULL, api_error = NULL, api_error_at = NULL WHERE id = $1`, [id]);
    await auditBy(req.ctx, { action: 'hermes.operador_cuenta', entityType: 'operador', entityId: id, summary: `Quitó la cuenta de LogiGho de ${op.name}` });
    return { ok: true };
  });

  /** Genera en LogiGho la guía de un pedido confirmado. Es un envío real: cada llamada que sale bien cuesta. */
  app.post('/api/hermes/orders/:id/guide', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ operatorId: z.uuid().optional(), document: z.string().trim().max(20).optional(), storeId: z.number().int().min(1).optional(), carrier: z.enum(['INTERRAPIDISIMO', 'ENVIA', 'TCC', 'SERVIENTREGA']).optional() }), req.body ?? {});
    try {
      const res = await createGuide(req.ctx.companyId, id, req.ctx.name, b);
      await auditBy(req.ctx, { action: 'hermes.guia_generada', entityType: 'pedido', entityId: id, summary: res.guide ? `Generó la guía ${res.guide} en LogiGho` : 'Pidió una guía a LogiGho' });
      return res;
    } catch (err) {
      explain(err);
    }
  });

  app.post('/api/hermes/orders/:id/guide/cancel', guard('admin', 'supervisor'), async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ comment: z.string().trim().max(250).default('') }), req.body ?? {});
    try {
      const res = await cancelGuide(req.ctx.companyId, id, req.ctx.name, b.comment);
      await auditBy(req.ctx, { action: 'hermes.guia_anulada', entityType: 'pedido', entityId: id, summary: 'Anuló la guía del pedido en LogiGho' });
      return res;
    } catch (err) {
      explain(err);
    }
  });
}
