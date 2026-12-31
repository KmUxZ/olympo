// Conexión con Claude y Codex (MCP): deja que el asistente de la empresa consulte Hermes y Athena, sin poder cambiar nada.
// - Se enciende por empresa desde el panel de plataforma. Apagada, la empresa no la ve y sus claves no sirven.
// - Se entra con una clave propia (Authorization: Bearer …), nunca con la sesión de la web.
// - El protocolo lo pone la librería oficial, que atiende la versión de 2026 y las anteriores.
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { config } from '../config.ts';
import { db } from '../db/db.ts';
import { auditBy, clientIp, forbidden, guard, HttpError, notFound, parse } from '../core/http.ts';
import type { Ctx } from '../core/http.ts';
import { accessOf, createKey, EXPIRY_DAYS, logCall, MAX_KEYS, mcpOn, SCOPES } from './keys.ts';
import type { McpAccess } from './keys.ts';
import { NOVELTY_INSTRUCTIONS, NOVELTY_TOOLS } from './novelties.ts';
import { scrub } from './privacy.ts';
import { TOOLS } from './queries.ts';

/** Peticiones por minuto que acepta cada clave, y consultas que puede tener corriendo a la vez. */
const PER_MINUTE = Math.max(1, Number(process.env.OLYMPO_MCP_PER_MINUTE) || 60);
const AT_ONCE = 2;
/** Intentos con una clave que no sirve que se aceptan por minuto desde una misma dirección. */
const BAD_PER_MINUTE = 30;
/** Páginas desde las que un navegador puede llamar. Claude y Codex llaman desde sus servidores, sin origen. */
const ORIGINS = ['https://claude.ai', 'https://claude.com', 'https://chatgpt.com'];

const hits = new Map<string, { n: number; until: number }>();
/** Cuenta una petición y dice si ya se pasó del límite del minuto. */
function over(id: string, max: number, count = true): boolean {
  const now = Date.now();
  if (hits.size > 5000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k);
  const h = hits.get(id);
  if (!h || h.until <= now) {
    if (count) hits.set(id, { n: 1, until: now + 60_000 });
    return false;
  }
  if (count) h.n++;
  return count ? h.n > max : h.n >= max;
}
const running = new Map<string, number>();

const INSTRUCTIONS = `Consultas de solo lectura de OLYMPO, la plataforma de pedidos (Hermes) y ventas por WhatsApp con IA (Athena) de esta empresa.
Responde en español claro. Los datos son del momento de la consulta: si preguntan «ahora» o «hoy», vuelve a consultar.
Solo hay cantidades, códigos de pedido y motivos: no hay nombres, celulares, direcciones ni textos de chats. Para ver un pedido, dale a la persona su código y que lo abra en Hermes.
No se puede crear, cambiar ni cancelar nada desde aquí. Si te lo piden, dilo y explica que se hace en OLYMPO.`;

/** Cada clave ve solo las consultas de su tipo: nunca las dos. */
const toolsOf = (scope: McpAccess['scope']) => (scope === 'novedades' ? NOVELTY_TOOLS : TOOLS);

function buildServer(a: McpAccess, log: FastifyBaseLogger): McpServer {
  const server = new McpServer({ name: 'olympo', title: `OLYMPO · ${a.companyName}`, version: '1.0.0' }, { capabilities: { tools: { listChanged: false } }, instructions: a.scope === 'novedades' ? NOVELTY_INSTRUCTIONS : INSTRUCTIONS });
  for (const t of toolsOf(a.scope)) {
    if (!a.products.includes(t.product)) continue; // solo lo que la empresa tiene contratado
    server.registerTool(
      t.name,
      { title: t.title, description: t.description, inputSchema: t.input, annotations: { title: t.title, readOnlyHint: !t.writes, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
      async (args: unknown) => {
        const fail = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });
        const busy = running.get(a.keyId) ?? 0;
        if (busy >= AT_ONCE) return fail('Hay varias consultas corriendo a la vez. Espera a que terminen y repite esta.');
        running.set(a.keyId, busy + 1);
        const start = Date.now();
        let ok = false;
        try {
          const found = await t.run(a, args);
          // Las novedades llevan a propósito los datos del cliente; todo lo demás pasa por el filtro.
          const out = a.scope === 'novedades' ? found : scrub(found);
          ok = true;
          return { content: [{ type: 'text' as const, text: JSON.stringify(out) }], structuredContent: out };
        } catch (err) {
          log.error(err, `consulta ${t.name} de la conexión MCP falló`);
          // El detalle queda solo en el servidor. 57014: la base la cortó por pasarse de tiempo.
          return fail((err as { code?: string }).code === '57014' ? 'La consulta es muy grande y se cortó. Pide menos días.' : 'No se pudo hacer la consulta. Inténtalo de nuevo en un momento.');
        } finally {
          const left = (running.get(a.keyId) ?? 1) - 1;
          if (left > 0) running.set(a.keyId, left);
          else running.delete(a.keyId);
          await logCall(a, t.name, ok, Date.now() - start).catch((err) => log.error(err, 'no se pudo anotar el uso de la conexión MCP'));
        }
      },
    );
  }
  return server;
}

/** Entrada pública. Todo lo que no sea una clave que sirve recibe la misma respuesta, sin decir por qué. */
function mcpEndpoint(app: FastifyInstance): void {
  const handler = createMcpHandler((ctx) => buildServer(ctx.authInfo!.extra!.access as McpAccess, app.log), {
    // Cada petición se responde completa: no se dejan conexiones abiertas.
    responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0,
    onerror: (err) => app.log.debug(err, 'conexión MCP'),
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: (...args: unknown[]) => app.log.error(args, 'conexión MCP') } as never,
  });
  const deny = (reply: FastifyReply, status: number, message: string) => reply.status(status).send({ jsonrpc: '2.0', id: null, error: { code: -32000, message } });

  app.route({
    method: ['GET', 'POST', 'DELETE'], url: '/mcp', bodyLimit: 65_536,
    handler: async (req: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', 'no-store');
      if (!mcpOn()) return deny(reply, 404, 'No encontrado.');
      const origin = req.headers.origin;
      if (origin && ![...ORIGINS, ...config.webOrigins, `${req.protocol}://${req.headers.host}`].includes(origin)) return deny(reply, 403, 'Origen no permitido.');

      const from = `ip:${clientIp(req)}`;
      if (over(from, BAD_PER_MINUTE, false)) return deny(reply.header('retry-after', '60'), 429, 'Demasiados intentos. Espera un minuto.');
      // Cada asistente manda la clave a su manera: con «Bearer», sola, o en x-api-key.
      const key = /^(?:Bearer\s+)?(\S+)$/i.exec(String(req.headers.authorization ?? req.headers['x-api-key'] ?? '').trim())?.[1];
      const access = key ? await accessOf(key) : null;
      if (!access) {
        over(from, BAD_PER_MINUTE);
        return deny(reply.header('www-authenticate', 'Bearer'), 401, 'La clave no sirve: falta, venció, se borró o la conexión está apagada.');
      }
      if (over(`k:${access.keyId}`, PER_MINUTE)) return deny(reply.header('retry-after', '60'), 429, 'Demasiadas consultas seguidas. Espera un minuto.');
      if (req.method !== 'POST') return deny(reply.header('allow', 'POST'), 405, 'Método no permitido.');
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return deny(reply, 400, 'Se espera una sola petición JSON-RPC.');

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && !['authorization', 'x-api-key', 'cookie', 'content-length', 'connection', 'transfer-encoding'].includes(k)) headers.set(k, v);
      const res = await handler.fetch(new Request(`${req.protocol}://${req.headers.host ?? 'localhost'}/mcp`, { method: 'POST', headers, body: JSON.stringify(req.body) }), {
        parsedBody: req.body, authInfo: { token: '', clientId: access.keyId, scopes: ['lectura'], extra: { access } },
      });
      reply.status(res.status);
      for (const name of ['content-type', 'mcp-protocol-version', 'allow']) if (res.headers.get(name)) reply.header(name, res.headers.get(name)!);
      return reply.send(await res.text());
    },
  });
}

async function enabledFor(companyId: string): Promise<boolean> {
  return mcpOn() && Boolean((await db.query(`SELECT mcp_enabled FROM core_companies WHERE id = $1`, [companyId])).rows[0]?.mcp_enabled);
}
async function assertEnabled(ctx: Ctx): Promise<void> {
  if (!(await enabledFor(ctx.companyId))) throw notFound('Ruta no encontrada.');
}

export function mcpRoutes(app: FastifyInstance): void {
  mcpEndpoint(app);

  app.get('/api/settings/mcp', guard('admin'), async (req) => {
    if (!(await enabledFor(req.ctx.companyId))) return { enabled: false };
    const [keys, use] = await Promise.all([
      db.query(
        `SELECT k.id, k.name, k.hint, k.scope, u.name AS "createdBy", k.created_at AS "createdAt", k.expires_at AS "expiresAt", k.last_used_at AS "lastUsedAt",
                k.expires_at <= now() AS expired, (u.status <> 'active' OR u.role <> 'admin') AS orphan,
                (SELECT count(*)::int FROM core_mcp_calls c WHERE c.key_id = k.id AND c.at > now() - interval '7 days') AS calls
           FROM core_mcp_keys k JOIN core_users u ON u.id = k.created_by WHERE k.company_id = $1 AND k.revoked_at IS NULL ORDER BY k.created_at DESC`, [req.ctx.companyId]),
      db.query(`SELECT tool, count(*)::int AS calls, (count(*) FILTER (WHERE NOT ok))::int AS failed, max(at) AS "lastAt" FROM core_mcp_calls WHERE company_id = $1 AND at > now() - interval '7 days' GROUP BY 1 ORDER BY 2 DESC`, [req.ctx.companyId]),
    ]);
    const title = (name: string) => [...TOOLS, ...NOVELTY_TOOLS].find((t) => t.name === name)?.title ?? name;
    return {
      enabled: true, canNovelties: req.ctx.company.products.includes('hermes'), canCreate: !req.ctx.support, maxKeys: MAX_KEYS, expiryDays: EXPIRY_DAYS, keys: keys.rows,
      use: use.rows.map((r) => ({ ...r, title: title(r.tool) })),
      tools: TOOLS.filter((t) => req.ctx.company.products.includes(t.product)).map((t) => ({ name: t.name, title: t.title })),
    };
  });

  app.post('/api/settings/mcp/keys', guard('admin'), async (req) => {
    await assertEnabled(req.ctx);
    // La clave duraría más que el permiso de soporte: solo la crea la propia empresa.
    if (req.ctx.support) throw forbidden('Las claves solo las puede crear un administrador de la empresa.');
    const b = parse(z.object({ name: z.string().trim().min(2).max(60), days: z.number().refine((d) => (EXPIRY_DAYS as readonly number[]).includes(d), 'elige 30, 90 o 180 días'), scope: z.enum(SCOPES).default('general') }), req.body);
    if (b.scope === 'novedades' && !req.ctx.company.products.includes('hermes')) throw notFound('La empresa no tiene Hermes.');
    const active = Number((await db.query(`SELECT count(*)::int AS n FROM core_mcp_keys WHERE company_id = $1 AND revoked_at IS NULL AND expires_at > now()`, [req.ctx.companyId])).rows[0].n);
    if (active >= MAX_KEYS) throw new HttpError(409, 'limite_de_claves', `Ya hay ${MAX_KEYS} claves activas. Borra una para crear otra.`);
    const made = await createKey(req.ctx.companyId, req.ctx.userId, b.name, b.days, b.scope);
    await auditBy(req.ctx, { action: 'mcp.clave_creada', entityType: 'empresa', entityId: req.ctx.companyId, summary: `Creó la clave «${b.name}» (${made.hint}) para conectar Claude o Codex, por ${b.days} días${b.scope === 'novedades' ? ': ve las novedades de entrega con nombre, celular, dirección y mensajes de los clientes' : ''}` });
    return made; // única vez que se ve completa
  });

  app.delete('/api/settings/mcp/keys/:id', guard('admin'), async (req) => {
    await assertEnabled(req.ctx);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    const { rows } = await db.query<{ name: string; hint: string }>(`UPDATE core_mcp_keys SET revoked_at = now() WHERE id = $1 AND company_id = $2 AND revoked_at IS NULL RETURNING name, hint`, [id, req.ctx.companyId]);
    if (!rows.length) throw notFound('Esa clave ya no existe.');
    await auditBy(req.ctx, { action: 'mcp.clave_borrada', entityType: 'empresa', entityId: req.ctx.companyId, summary: `Borró la clave «${rows[0].name}» (${rows[0].hint}): dejó de servir al instante` });
    return { ok: true };
  });
}
