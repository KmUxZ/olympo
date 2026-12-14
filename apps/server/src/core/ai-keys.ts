// Llaves de Anthropic por empresa. Cada empresa puede tener su propia llave (creada en su espacio de Anthropic),
// para que lo que gasta su chatbot quede separado. Una empresa sin llave propia usa la llave general del servidor.
// Si una empresa tiene llave propia y esa llave falla, NO se usa la general: así nunca se mezclan los gastos.
import Anthropic from '@anthropic-ai/sdk';
import { db } from '../db/db.ts';
import { decryptSecret, encryptSecret } from './secrets.ts';

const AI_TIMEOUT_MS = 60_000;
const ADMIN_BASE = 'https://api.anthropic.com/v1/organizations';

let general: Anthropic | null = null;
const perCompany = new Map<string, { stamp: string; client: Anthropic }>();

/** Las llaves reales de Anthropic empiezan por «sk-ant-»; las de administrador, por «sk-ant-admin». */
export const looksLikeKey = (k: string) => /^sk-ant-(?!admin)[A-Za-z0-9_-]{20,}$/.test(k.trim());
export const hintOf = (k: string) => `sk-ant-…${k.trim().slice(-4)}`;

/** El cliente de la IA para una empresa: su llave propia si la tiene; si no, la general del servidor. */
export async function aiFor(companyId: string): Promise<Anthropic> {
  const r = (await db.query<{ api_key: string; updated_at: Date }>(`SELECT api_key, updated_at FROM core_ai_keys WHERE company_id = $1 AND api_key <> ''`, [companyId])).rows[0];
  if (!r) {
    general ??= new Anthropic({ timeout: AI_TIMEOUT_MS, maxRetries: 1 });
    return general;
  }
  const stamp = new Date(r.updated_at).toISOString();
  const hit = perCompany.get(companyId);
  if (hit && hit.stamp === stamp) return hit.client;
  const client = new Anthropic({ apiKey: decryptSecret(r.api_key), timeout: AI_TIMEOUT_MS, maxRetries: 1 });
  perCompany.set(companyId, { stamp, client });
  return client;
}

/** ¿La empresa puede usar la IA? Con llave propia, o con la general del servidor. */
export async function aiReadyFor(companyId: string): Promise<boolean> {
  const own = (await db.query(`SELECT 1 FROM core_ai_keys WHERE company_id = $1 AND api_key <> ''`, [companyId])).rows.length > 0;
  return own || Boolean(process.env.ANTHROPIC_API_KEY?.startsWith('sk-ant-') || process.env.ANTHROPIC_AUTH_TOKEN);
}

/** Prueba una llave con una consulta que no gasta (lista los modelos). Devuelve el error en palabras, o null si sirve. */
export async function testKey(key: string): Promise<string | null> {
  try {
    await new Anthropic({ apiKey: key.trim(), timeout: 15_000, maxRetries: 0 }).models.list({ limit: 1 });
    return null;
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 401) return 'Anthropic no reconoce esa llave (puede estar mal copiada o archivada).';
    if (status === 403) return 'Esa llave no tiene permiso para usar la API.';
    return `No se pudo comprobar la llave: ${(e as Error).message.slice(0, 160)}`;
  }
}

/** Anota cómo le fue a la llave propia de una empresa en su última consulta (para mostrarlo en la tabla). */
export async function noteKeyStatus(companyId: string, status: string): Promise<void> {
  await db.query(`UPDATE core_ai_keys SET status = $2, checked_at = now() WHERE company_id = $1 AND api_key <> '' AND status IS DISTINCT FROM $2`, [companyId, status.slice(0, 200)]).catch(() => {});
}

// ---------- API de administración de Anthropic (con la llave de administrador de la cuenta de OLYMPO) ----------

export const adminReady = () => Boolean(process.env.ANTHROPIC_ADMIN_KEY?.startsWith('sk-ant-admin'));

async function admin<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(ADMIN_BASE + path, {
    method,
    headers: { 'x-api-key': process.env.ANTHROPIC_ADMIN_KEY ?? '', 'anthropic-version': '2023-06-01', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 200);
    try { msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? msg; } catch { /* texto plano */ }
    throw new Error(`Anthropic respondió ${res.status}: ${msg}`);
  }
  return JSON.parse(text) as T;
}

/** Crea el espacio de Anthropic de una empresa. Devuelve su id (wrkspc_…). */
export async function createWorkspace(name: string): Promise<{ id: string; name: string }> {
  const w = await admin<{ id: string; name: string }>('POST', '/workspaces', { name: name.slice(0, 255) });
  return { id: w.id, name: w.name };
}

/** Gasto en dólares por espacio, desde una fecha (UTC) hasta ahora, según el reporte de costos de Anthropic. */
export async function costByWorkspace(from: Date): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  let page: string | undefined;
  for (let i = 0; i < 10; i++) {
    const q = new URLSearchParams({ starting_at: from.toISOString(), ending_at: new Date().toISOString(), bucket_width: '1d', limit: '31' });
    q.append('group_by[]', 'workspace_id');
    if (page) q.set('page', page);
    const r = await admin<{ data?: { results?: { workspace_id?: string | null; amount?: string | number }[] }[]; has_more?: boolean; next_page?: string }>('GET', `/cost_report?${q}`);
    for (const b of r.data ?? []) for (const x of b.results ?? []) {
      // Los montos vienen en centavos de dólar, como texto decimal.
      const cents = Number(x.amount ?? 0);
      if (!Number.isFinite(cents)) continue;
      const k = x.workspace_id ?? '';
      out.set(k, (out.get(k) ?? 0) + cents / 100);
    }
    if (!r.has_more || !r.next_page) break;
    page = r.next_page;
  }
  return out;
}
