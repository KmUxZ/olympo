// Conexión con Claude y Codex · claves: crearlas, comprobarlas y anotar su uso.
import { db } from '../db/db.ts';
import { PRODUCTS } from '../core/http.ts';
import { hashToken, newToken } from '../core/security.ts';

export const KEY_PREFIX = 'olympo_mcp_';
export const MAX_KEYS = 5;
export const EXPIRY_DAYS = [30, 90, 180] as const;
/** Días que se conserva el registro de uso. */
const LOG_DAYS = 90;

/** Apagado general: con OLYMPO_MCP=off en el servidor, la conexión no existe para nadie. */
export const mcpOn = (): boolean => !/^(off|no|0|false)$/i.test((process.env.OLYMPO_MCP ?? '').trim());

/** Qué ve una clave: «general» = cantidades y motivos, sin datos de clientes; «novedades» = solo las novedades, con esos datos, y puede anotar cuáles ya se gestionaron. */
export const SCOPES = ['general', 'novedades'] as const;
export type Scope = (typeof SCOPES)[number];

export interface McpAccess {
  scope: Scope;
  keyId: string;
  /** El nombre que se le puso a la clave: queda como autor de lo que se anota con ella. */
  keyName: string;
  companyId: string;
  companyName: string;
  timezone: string;
  products: string[];
}

export async function createKey(companyId: string, userId: string, name: string, days: number, scope: Scope): Promise<{ id: string; key: string; hint: string }> {
  const key = KEY_PREFIX + newToken();
  const hint = `…${key.slice(-4)}`;
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO core_mcp_keys (company_id, created_by, name, token_hash, hint, expires_at, scope) VALUES ($1, $2, $3, $4, $5, now() + ($6 || ' days')::interval, $7) RETURNING id`,
    [companyId, userId, name, hashToken(key), hint, String(days), scope],
  );
  return { id: rows[0].id, key, hint };
}

/**
 * A quién pertenece la clave, o nulo si no sirve. Se comprueba en cada petición: borrarla, apagar la conexión, suspender
 * la empresa o quitarle el rol a quien la creó la corta al instante.
 */
export async function accessOf(key: string): Promise<McpAccess | null> {
  if (!key.startsWith(KEY_PREFIX) || key.length > 100) return null;
  const { rows } = await db.query(
    `SELECT k.id, k.name AS key_name, k.scope, c.id AS company_id, c.name, c.timezone, c.products
       FROM core_mcp_keys k
       JOIN core_companies c ON c.id = k.company_id
       JOIN core_users u ON u.id = k.created_by AND u.company_id = k.company_id
      WHERE k.token_hash = $1 AND k.revoked_at IS NULL AND k.expires_at > now()
        AND c.mcp_enabled AND c.status = 'active' AND u.status = 'active' AND u.role = 'admin'`,
    [hashToken(key)],
  );
  const r = rows[0];
  if (!r) return null;
  await db.query(`UPDATE core_mcp_keys SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`, [r.id]);
  return { scope: r.scope === 'novedades' ? 'novedades' : 'general', keyId: r.id, keyName: r.key_name, companyId: r.company_id, companyName: r.name, timezone: r.timezone, products: PRODUCTS.filter((p) => Array.isArray(r.products) && r.products.includes(p)) };
}

export async function logCall(a: McpAccess, tool: string, ok: boolean, ms: number): Promise<void> {
  await db.query(`INSERT INTO core_mcp_calls (company_id, key_id, tool, ok, ms) VALUES ($1, $2, $3, $4, $5)`, [a.companyId, a.keyId, tool, ok, Math.round(ms)]);
}

export async function purgeMcpCalls(): Promise<void> {
  await db.query(`DELETE FROM core_mcp_calls WHERE at < now() - interval '${LOG_DAYS} days'`);
}
