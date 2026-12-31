// Panel de plataforma: gestión de empresas cliente por parte de quien opera OLYMPO.
// Principio: aquí solo hay datos de gestión (cantidades, estado, uso). Los datos operativos de una empresa
// (turnos, actividad, novedades) solo son accesibles en modo soporte, que la propia empresa concede por tiempo limitado.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/db.ts';
import { audit, auditBy, badRequest, forbidden, guard, guardPlatform, notFound, parse, PRODUCTS } from './http.ts';
import type { Ctx } from './http.ts';
import { hashPassword, tempPassword } from './security.ts';
import { adminReady, costByWorkspace, createWorkspace, hintOf, looksLikeKey, testKey } from './ai-keys.ts';
import { balanceOf, forgetBalance } from './ai-balance.ts';
import { checkSignedToken, encryptSecret, signedToken } from './secrets.ts';

const idParam = z.object({ id: z.uuid() });
/** Productos que hoy existen y se pueden activar. */
const productsSchema = z.array(z.enum(['argos', 'hermes', 'athena', 'zeus'])).min(1, 'activa al menos un producto').transform((list) => PRODUCTS.filter((p) => (list as string[]).includes(p)) as string[]);
const limitsSchema = z.object({
  maxSellers: z.number().int().min(1).max(100000).nullable().optional(),
  maxLines: z.number().int().min(1).max(100000).nullable().optional(),
  /** Athena: cuántos chats de una misma línea atiende a la vez. Vacío = el valor por defecto del servidor. */
  athenaChats: z.number().int().min(5).max(20).nullable().optional(),
});

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Las acciones de plataforma quedan en la auditoría de la empresa afectada: el cliente puede verlas. */
function platformAudit(ctx: Ctx, companyId: string, action: string, summary: string, metadata: Record<string, unknown> = {}) {
  return audit(db, { companyId, actorId: ctx.userId, actorName: `Plataforma OLYMPO · ${ctx.name}`, action, entityType: 'empresa', entityId: companyId, summary, metadata, ip: ctx.ip });
}

async function getCompany(id: string) {
  const { rows } = await db.query(`SELECT id, name, status, plan_limits, support_access_until, products, mcp_enabled FROM core_companies WHERE id = $1`, [id]);
  if (!rows.length) throw notFound('Empresa no encontrada.');
  return rows[0];
}

/** Productos en pausa para el público: solo los usa la empresa que opera la plataforma. */
const INTERNAL_PRODUCTS = ['zeus'];


/** Gasto de la IA que OLYMPO midió por empresa desde una fecha (lo que costó cada respuesta, análisis y revisión). */
async function measuredSpend(from: Date): Promise<Map<string, number>> {
  const { rows } = await db.query<{ company_id: string; usd: string }>(
    `SELECT company_id, sum(usd)::text AS usd FROM (
       SELECT company_id, (meta->>'cost')::numeric AS usd FROM athena_messages WHERE created_at >= $1 AND meta ? 'cost'
       UNION ALL SELECT company_id, cost FROM athena_lesson_runs WHERE created_at >= $1
       UNION ALL SELECT company_id, cost FROM athena_ai_spend WHERE created_at >= $1) x GROUP BY company_id`,
    [from],
  );
  return new Map(rows.map((r) => [r.company_id, Number(r.usd) || 0]));
}

export function platformRoutes(app: FastifyInstance): void {
  // ---------- Llaves de IA por empresa: separan lo que gasta el chatbot de cada cliente ----------
  // ---------- Gasto de IA por día y empresa, para la hoja de cobro (Google Sheets lo lee con IMPORTDATA) ----------
  // Solo el dueño de la plataforma ve el enlace; el enlace lleva una clave fija derivada del secreto del servidor.
  app.get('/api/platform/ai-billing-link', guardPlatform(), async (req) => {
    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
    const proto = String(req.headers['x-forwarded-proto'] ?? 'https').split(',')[0];
    return { url: `${proto}://${host}/api/billing/ai.csv?t=${signedToken('ai-billing')}` };
  });
  app.get('/api/billing/ai.csv', async (req, reply) => {
    if (!checkSignedToken('ai-billing', (req.query as { t?: unknown }).t)) throw notFound('No encontrado.'); // como los webhooks: sin pistas
    const { rows } = await db.query<{ dia: string; empresa: string; llave: string; usd: string; respuestas: string }>(
      `WITH x AS (
         SELECT company_id, created_at, (meta->>'cost')::numeric AS usd, 1 AS n FROM athena_messages WHERE created_at >= now() - interval '180 days' AND meta ? 'cost'
         UNION ALL SELECT company_id, created_at, cost, 0 FROM athena_lesson_runs WHERE created_at >= now() - interval '180 days'
         UNION ALL SELECT company_id, created_at, cost, 0 FROM athena_ai_spend WHERE created_at >= now() - interval '180 days')
       SELECT to_char((x.created_at AT TIME ZONE 'America/Bogota')::date, 'YYYY-MM-DD') AS dia, c.name AS empresa,
              CASE WHEN k.key_hint IS NOT NULL AND x.created_at >= k.updated_at THEN 'propia' ELSE 'general' END AS llave,
              round(sum(x.usd), 4)::text AS usd, sum(x.n)::text AS respuestas
         FROM x JOIN core_companies c ON c.id = x.company_id LEFT JOIN core_ai_keys k ON k.company_id = c.id
        WHERE NOT c.is_demo GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
    );
    const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const csv = ['dia,empresa,llave,usd,respuestas', ...rows.map((r) => [r.dia, q(r.empresa), r.llave, r.usd, r.respuestas].join(','))].join('\n');
    reply.header('content-type', 'text/csv; charset=utf-8').header('cache-control', 'no-store');
    return csv;
  });

  app.get('/api/platform/ai-keys', guardPlatform(), async () => {
    const now = new Date();
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const [companies, today, thisMonth] = await Promise.all([
      db.query(
        `SELECT c.id, c.name, c.products, k.key_hint AS "keyHint", k.workspace_id AS "workspaceId", k.workspace_name AS "workspaceName",
                k.status, k.checked_at AS "checkedAt", k.updated_at AS "updatedAt"
           FROM core_companies c LEFT JOIN core_ai_keys k ON k.company_id = c.id
          WHERE NOT c.is_demo ORDER BY c.created_at`,
      ),
      measuredSpend(day),
      measuredSpend(month),
    ]);
    const balances = new Map(await Promise.all(companies.rows.map(async (c) => [c.id as string, await balanceOf(c.id)] as const)));
    let anthropic: Map<string, number> | null = null;
    let anthropicError = '';
    if (adminReady()) {
      try { anthropic = await costByWorkspace(month); } catch (e) { anthropicError = (e as Error).message.slice(0, 200); }
    }
    return {
      adminReady: adminReady(),
      generalKey: Boolean(process.env.ANTHROPIC_API_KEY?.startsWith('sk-ant-') || process.env.ANTHROPIC_AUTH_TOKEN),
      anthropicError,
      companies: companies.rows.map((c) => ({
        ...c,
        balance: balances.get(c.id) ?? null,
        measuredTodayUsd: Math.round((today.get(c.id) ?? 0) * 100) / 100,
        measuredMonthUsd: Math.round((thisMonth.get(c.id) ?? 0) * 100) / 100,
        anthropicMonthUsd: anthropic && c.workspaceId ? Math.round((anthropic.get(c.workspaceId) ?? 0) * 100) / 100 : null,
      })),
    };
  });

  /** Guarda la llave de una empresa, después de comprobar con Anthropic que sirve. */
  app.put('/api/platform/companies/:id/ai-key', guardPlatform(), async (req) => {
    const { id } = parse(idParam, req.params);
    const { key } = parse(z.object({ key: z.string().trim().min(20).max(300) }), req.body);
    const company = await getCompany(id);
    if (!looksLikeKey(key)) throw badRequest('Eso no parece una llave de Anthropic: debe empezar por «sk-ant-» (y no ser la de administrador).');
    const problem = await testKey(key);
    if (problem) throw badRequest(problem);
    await db.query(
      `INSERT INTO core_ai_keys (company_id, api_key, key_hint, status, checked_at, updated_at) VALUES ($1, $2, $3, 'ok', now(), now())
       ON CONFLICT (company_id) DO UPDATE SET api_key = EXCLUDED.api_key, key_hint = EXCLUDED.key_hint, status = 'ok', checked_at = now(), updated_at = now()`,
      [id, encryptSecret(key), hintOf(key)],
    );
    await platformAudit(req.ctx, id, 'ia.llave', `Se puso la llave de IA propia de ${company.name} (${hintOf(key)}): su chatbot gasta en su propio espacio de Anthropic.`);
    return { ok: true, keyHint: hintOf(key) };
  });

  /** Quita la llave propia: la empresa vuelve a usar la llave general. */
  app.delete('/api/platform/companies/:id/ai-key', guardPlatform(), async (req) => {
    const { id } = parse(idParam, req.params);
    const company = await getCompany(id);
    await db.query(`UPDATE core_ai_keys SET api_key = '', key_hint = '', status = '', updated_at = now() WHERE company_id = $1`, [id]);
    await platformAudit(req.ctx, id, 'ia.llave_quitada', `Se quitó la llave de IA propia de ${company.name}: vuelve a usar la llave general de OLYMPO.`);
    return { ok: true };
  });

  // ---------- Recargas de saldo de IA: con ellas se calcula cuánto le queda a cada empresa ----------
  app.get('/api/platform/companies/:id/ai-topups', guardPlatform(), async (req) => {
    const { id } = parse(idParam, req.params);
    await getCompany(id);
    const { rows } = await db.query(
      `SELECT id, amount_usd::float AS "amountUsd", to_char(paid_on, 'YYYY-MM-DD') AS "paidOn", note, created_by AS "createdBy" FROM core_ai_topups WHERE company_id = $1 ORDER BY paid_on DESC, created_at DESC`, [id]);
    return { topups: rows };
  });

  app.post('/api/platform/companies/:id/ai-topups', guardPlatform(), async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({
      amountUsd: z.number().min(-10000).max(10000).refine((n) => Math.abs(n) >= 0.01, 'escribe un valor distinto de cero'),
      paidOn: z.iso.date(),
      note: z.string().trim().max(200).default(''),
    }), req.body);
    const company = await getCompany(id);
    // Un día de margen por la zona horaria.
    if (new Date(`${body.paidOn}T00:00:00Z`).getTime() > Date.now() + 86_400_000) throw badRequest('La fecha de la recarga no puede ser futura.');
    await db.query(`INSERT INTO core_ai_topups (company_id, amount_usd, paid_on, note, created_by) VALUES ($1, $2, $3::date, $4, $5)`, [id, body.amountUsd, body.paidOn, body.note, req.ctx.name]);
    forgetBalance(id);
    await platformAudit(req.ctx, id, 'ia.recarga', `Se anotó ${body.amountUsd < 0 ? 'un ajuste' : 'una recarga'} de saldo de IA de US$${body.amountUsd.toFixed(2)} para ${company.name} (${body.paidOn}).`);
    return { ok: true, balance: await balanceOf(id) };
  });

  app.delete('/api/platform/companies/:id/ai-topups/:topupId', guardPlatform(), async (req) => {
    const { id, topupId } = parse(z.object({ id: z.uuid(), topupId: z.uuid() }), req.params);
    const company = await getCompany(id);
    const gone = (await db.query<{ amount: string; paid_on: string }>(`DELETE FROM core_ai_topups WHERE id = $1 AND company_id = $2 RETURNING amount_usd::text AS amount, to_char(paid_on, 'YYYY-MM-DD') AS paid_on`, [topupId, id])).rows[0];
    if (!gone) throw notFound('Esa recarga ya no existe.');
    forgetBalance(id);
    await platformAudit(req.ctx, id, 'ia.recarga_borrada', `Se borró la recarga de saldo de IA de US$${gone.amount} de ${company.name} (${gone.paid_on}).`);
    return { ok: true, balance: await balanceOf(id) };
  });

  /** Crea el espacio de Anthropic de la empresa en la cuenta de OLYMPO (para separar y ver su gasto). */
  app.post('/api/platform/companies/:id/ai-workspace', guardPlatform(), async (req) => {
    const { id } = parse(idParam, req.params);
    const company = await getCompany(id);
    if (!adminReady()) throw badRequest('Falta la llave de administrador de Anthropic en el servidor (ANTHROPIC_ADMIN_KEY).');
    const prev = (await db.query<{ workspace_id: string }>(`SELECT workspace_id FROM core_ai_keys WHERE company_id = $1`, [id])).rows[0];
    if (prev?.workspace_id) throw badRequest('Esta empresa ya tiene su espacio en Anthropic.');
    let w: { id: string; name: string };
    try { w = await createWorkspace(`OLYMPO · ${company.name}`); } catch (e) { throw badRequest((e as Error).message); }
    await db.query(
      `INSERT INTO core_ai_keys (company_id, workspace_id, workspace_name) VALUES ($1, $2, $3)
       ON CONFLICT (company_id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id, workspace_name = EXCLUDED.workspace_name`,
      [id, w.id, w.name],
    );
    await platformAudit(req.ctx, id, 'ia.espacio', `Se creó el espacio de Anthropic de ${company.name} (${w.name}).`);
    return { ok: true, workspaceId: w.id, workspaceName: w.name };
  });

  app.get('/api/platform/companies', guardPlatform(), async () => {
    const [companies, admins] = await Promise.all([
      db.query(
        `SELECT c.id, c.name, c.timezone, c.is_demo AS "isDemo", c.status, c.suspended_reason AS "suspendedReason",
                c.plan_limits AS limits, c.products, c.mcp_enabled AS "mcpEnabled", c.support_access_until AS "supportAccessUntil", c.created_at AS "createdAt",
                (SELECT count(*)::int FROM core_users u WHERE u.company_id = c.id AND u.status = 'active') AS users,
                (SELECT count(*)::int FROM core_users u WHERE u.company_id = c.id AND u.status = 'active' AND u.role = 'seller') AS sellers,
                (SELECT count(*)::int FROM argos_lines l WHERE l.company_id = c.id AND l.active) AS lines,
                (SELECT count(*)::int FROM argos_shifts s WHERE s.company_id = c.id AND s.status = 'active') AS "activeShifts",
                (SELECT max(s.last_used_at) FROM core_sessions s WHERE s.company_id = c.id) AS "lastUsedAt"
           FROM core_companies c ORDER BY c.created_at`,
      ),
      db.query(`SELECT id, company_id, name, email FROM core_users WHERE role = 'admin' AND status = 'active' ORDER BY created_at`),
    ]);
    return {
      companies: companies.rows.map((c) => ({
        ...c,
        admins: admins.rows.filter((a) => a.company_id === c.id).map((a) => ({ id: a.id, name: a.name, email: a.email })),
      })),
    };
  });

  app.post('/api/platform/companies', guardPlatform(), async (req) => {
    const body = parse(
      z.object({
        name: z.string().trim().min(2).max(120),
        timezone: z.string().trim().min(3).max(60),
        adminName: z.string().trim().min(2).max(120),
        adminEmail: z.email().max(200).transform((s) => s.trim().toLowerCase()),
        limits: limitsSchema.default({}),
        products: productsSchema.default(['argos']),
      }),
      req.body,
    );
    if (!validTimezone(body.timezone)) throw badRequest('La zona horaria no es válida (ejemplo: America/Bogota).');
    const taken = await db.query(`SELECT 1 FROM core_users WHERE lower(email) = $1`, [body.adminEmail]);
    if (taken.rows.length) throw badRequest('Ya existe una cuenta con ese correo.', 'correo_duplicado');

    body.products = body.products.filter((p) => !INTERNAL_PRODUCTS.includes(p));
    if (!body.products.length) throw badRequest('Activa al menos un producto disponible.');
    const password = tempPassword();
    const hash = await hashPassword(password);
    const companyId = await db.tx(async (q) => {
      const company = (await q.query(`INSERT INTO core_companies (name, timezone, plan_limits, products) VALUES ($1, $2, $3::jsonb, $4::jsonb) RETURNING id`, [body.name, body.timezone, JSON.stringify(body.limits), JSON.stringify(body.products)])).rows[0];
      await q.query(`INSERT INTO core_users (company_id, email, name, role, password_hash) VALUES ($1, $2, $3, 'admin', $4)`, [company.id, body.adminEmail, body.adminName, hash]);
      return company.id as string;
    });
    await platformAudit(req.ctx, companyId, 'plataforma.empresa_creada', `Se creó la empresa ${body.name} con ${body.adminName} como administrador`, { limits: body.limits, products: body.products });
    return { id: companyId, tempPassword: password, adminEmail: body.adminEmail };
  });

  app.patch('/api/platform/companies/:id', guardPlatform(), async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({
        name: z.string().trim().min(2).max(120).optional(),
        status: z.enum(['active', 'suspended']).optional(),
        suspendedReason: z.string().trim().max(300).optional(),
        limits: limitsSchema.optional(),
        products: productsSchema.optional(),
        /** Conexión con Claude y Codex (solo lectura). */
        mcpEnabled: z.boolean().optional(),
      }),
      req.body,
    );
    const company = await getCompany(id);
    if (body.status === 'suspended' && id === req.ctx.company.id && !req.ctx.support) throw badRequest('No puedes suspender tu propia empresa.');

    const name = body.name ?? company.name;
    const status = body.status ?? company.status;
    const limits = body.limits ?? company.plan_limits;
    const products = body.products ?? company.products;
    // Un producto en pausa solo se puede tener en la propia empresa de la plataforma; a las demás no se les puede activar.
    const added = products.filter((p: string) => INTERNAL_PRODUCTS.includes(p) && !company.products.includes(p));
    if (added.length && id !== req.ctx.companyId) throw badRequest('Zeus está en pausa: por ahora solo se usa en tu propia empresa.', 'producto_en_pausa');
    await db.query(`UPDATE core_companies SET name = $2, status = $3, suspended_reason = $4, plan_limits = $5::jsonb, products = $6::jsonb WHERE id = $1`, [
      id, name, status, status === 'suspended' ? (body.suspendedReason ?? '') : '', JSON.stringify(limits), JSON.stringify(products),
    ]);
    if (body.products && JSON.stringify(body.products) !== JSON.stringify(company.products)) {
      await platformAudit(req.ctx, id, 'plataforma.productos', `Productos activos: ${body.products.join(', ')}`, { antes: company.products, despues: body.products });
    }

    if (body.mcpEnabled !== undefined && body.mcpEnabled !== company.mcp_enabled) {
      await db.query(`UPDATE core_companies SET mcp_enabled = $2 WHERE id = $1`, [id, body.mcpEnabled]);
      await platformAudit(req.ctx, id, 'plataforma.mcp', body.mcpEnabled ? 'Se encendió la conexión con Claude y Codex (solo lectura)' : 'Se apagó la conexión con Claude y Codex: sus claves dejaron de servir');
    }

    if (status !== company.status) {
      if (status === 'suspended') {
        // Se cierran las sesiones de la empresa (web y extensiones) y se termina cualquier acceso de soporte.
        await db.query(`UPDATE core_sessions SET revoked_at = now() WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM core_users WHERE company_id = $1 AND NOT is_platform_admin)`, [id]);
        await db.query(`UPDATE core_companies SET support_access_until = NULL WHERE id = $1`, [id]);
        await platformAudit(req.ctx, id, 'plataforma.empresa_suspendida', `Se suspendió la empresa${body.suspendedReason ? `: ${body.suspendedReason}` : ''}`);
      } else {
        await platformAudit(req.ctx, id, 'plataforma.empresa_reactivada', 'Se reactivó la empresa');
      }
    }
    if (body.limits && JSON.stringify(body.limits) !== JSON.stringify(company.plan_limits)) {
      await platformAudit(req.ctx, id, 'plataforma.limites', 'Se cambiaron los límites del plan', { antes: company.plan_limits, despues: body.limits });
    }
    if (body.name && body.name !== company.name) await platformAudit(req.ctx, id, 'plataforma.empresa_renombrada', `La empresa pasó a llamarse ${body.name}`, { antes: company.name });
    return { ok: true };
  });

  /** Restablece el acceso de un administrador de la empresa cliente (p. ej. si perdió su contraseña). */
  app.post('/api/platform/companies/:id/reset-admin', guardPlatform(), async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ userId: z.uuid() }), req.body);
    const user = (await db.query(`SELECT id, name, email FROM core_users WHERE id = $1 AND company_id = $2 AND role = 'admin'`, [body.userId, id])).rows[0];
    if (!user) throw notFound('Administrador no encontrado en esa empresa.');
    const password = tempPassword();
    await db.query(`UPDATE core_users SET password_hash = $1, must_change_password = true, updated_at = now() WHERE id = $2`, [await hashPassword(password), user.id]);
    await db.query(`UPDATE core_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [user.id]);
    await platformAudit(req.ctx, id, 'plataforma.acceso_restablecido', `Se restableció la contraseña del administrador ${user.name}`);
    return { tempPassword: password, email: user.email, name: user.name };
  });

  // ───────── Modo soporte ─────────
  /** Entra en una empresa cliente. Solo funciona si su administrador concedió acceso y sigue vigente. */
  app.post('/api/platform/companies/:id/support', guardPlatform(), async (req) => {
    const { id } = parse(idParam, req.params);
    const company = await getCompany(id);
    if (req.ctx.client !== 'web') throw forbidden();
    if (!company.support_access_until || company.support_access_until.getTime() <= Date.now()) {
      throw forbidden('Esta empresa no ha concedido acceso de soporte. Su administrador puede activarlo en Configuración.');
    }
    await db.query(`UPDATE core_sessions SET support_company_id = $2 WHERE id = $1`, [req.ctx.sessionId, id]);
    await platformAudit(req.ctx, id, 'soporte.entrada', `${req.ctx.name} entró en modo soporte`);
    return { ok: true };
  });

  app.post('/api/platform/support/exit', guard(), async (req) => {
    if (req.ctx.support) {
      await db.query(`UPDATE core_sessions SET support_company_id = NULL WHERE id = $1`, [req.ctx.sessionId]);
      await auditBy(req.ctx, { action: 'soporte.salida', entityType: 'empresa', entityId: req.ctx.companyId, summary: 'Salió del modo soporte' });
    }
    return { ok: true };
  });

  // ───────── Del lado de la empresa: conceder o revocar el acceso de soporte ─────────
  app.get('/api/settings/support-access', guard('admin'), async (req) => ({ until: req.ctx.company.supportAccessUntil }));

  app.post('/api/settings/support-access', guard('admin'), async (req) => {
    if (req.ctx.support) throw forbidden('El acceso de soporte solo puede concederlo la propia empresa.');
    const body = parse(z.object({ hours: z.number().int().min(1).max(72) }), req.body);
    const { rows } = await db.query(`UPDATE core_companies SET support_access_until = now() + ($2 || ' hours')::interval WHERE id = $1 RETURNING support_access_until`, [req.ctx.companyId, String(body.hours)]);
    await auditBy(req.ctx, { action: 'soporte.acceso_concedido', entityType: 'empresa', entityId: req.ctx.companyId, summary: `Concedió acceso de soporte a OLYMPO durante ${body.hours} h` });
    return { until: rows[0].support_access_until };
  });

  app.delete('/api/settings/support-access', guard('admin'), async (req) => {
    if (req.ctx.support) throw forbidden('El acceso de soporte solo puede revocarlo la propia empresa.');
    await db.query(`UPDATE core_companies SET support_access_until = NULL WHERE id = $1`, [req.ctx.companyId]);
    await auditBy(req.ctx, { action: 'soporte.acceso_revocado', entityType: 'empresa', entityId: req.ctx.companyId, summary: 'Revocó el acceso de soporte de OLYMPO' });
    return { until: null };
  });
}
