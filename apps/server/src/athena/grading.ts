// Athena · nota en sombra: compara lo que Athena habría respondido con lo que respondió el vendedor al mismo mensaje.
// La IA las lee a ciegas (respuesta A y B, sin saber de quién es cada una) y contra los datos de la tienda.
// No le escribe a nadie ni cambia cómo responde Athena: solo deja la nota.
import { aiFor } from '../core/ai-keys.ts';
import { db } from '../db/db.ts';
import { aiReady, gradePairs, type GradePair } from './brain.ts';
import { knowledgeOf } from './engine.ts';
import { recordSpend, spendOf } from './health.ts';
import { scrub } from './learning.ts';

/** Respuestas que se comparan por vez en cada línea: una muestra, para que la nota no salga cara. */
const SAMPLE = 15;
/** De un mismo chat se miran máximo estas, para que uno largo no pese más que los demás. */
const PER_CHAT = 2;
/** Pares por consulta a la IA: con muchos a la vez califica peor. */
const PER_CALL = 5;
/** Con esta parte del límite diario ya gastada no se califica: lo que queda es para responderles a los clientes. */
const BUDGET_SHARE = 0.8;
/** La nota de la pantalla sale de los últimos días. */
export const GRADE_DAYS = 14;
/** Si el cliente no volvió a escribir, se espera este tiempo por si el vendedor sigue respondiendo. */
const settleMs = () => Math.min(30 * 60_000, Math.max(0, Number(process.env.ATHENA_LEARN_QUIET_MS ?? 30 * 60_000) || 0));

interface Row { id: string; conversation_id: string; turn: Date; athena: string; seller: string }
/** Respuestas de sombra de los últimos dos días, sin nota, a las que el vendedor también respondió. Al azar, no las primeras. */
async function sample(companyId: string, lineId: string): Promise<Row[]> {
  const { rows } = await db.query<Row>(
    `SELECT id, conversation_id, turn, athena, seller FROM (
       SELECT a.id, a.conversation_id, (a.meta->>'turn')::timestamptz AS turn, a.body AS athena, s.body AS seller,
              row_number() OVER (PARTITION BY a.conversation_id ORDER BY md5(a.id::text)) AS n
         FROM athena_conversations c
         JOIN athena_messages a ON a.conversation_id = c.id AND a.role = 'athena' AND a.meta->>'shadow' = 'true' AND a.meta ? 'turn'
         LEFT JOIN LATERAL (SELECT min(m.created_at) AS at FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'cliente' AND m.created_at > (a.meta->>'turn')::timestamptz) nx ON true
         JOIN LATERAL (SELECT string_agg(m.body, E'\\n' ORDER BY m.created_at, m.id) AS body, max(m.created_at) AS last_at FROM athena_messages m
                        WHERE m.conversation_id = c.id AND m.role = 'persona' AND m.created_at > (a.meta->>'turn')::timestamptz AND (nx.at IS NULL OR m.created_at < nx.at)
                          AND m.body NOT IN ('[Foto o archivo]', '[Audio]')) s ON s.body IS NOT NULL
        WHERE c.company_id = $1 AND c.line_id = $2 AND NOT c.is_test AND c.last_message_at >= now() - interval '2 days'
          AND a.created_at >= now() - interval '2 days'
          AND (nx.at IS NOT NULL OR s.last_at <= now() - ($3::bigint * interval '1 millisecond'))
          AND NOT EXISTS (SELECT 1 FROM athena_shadow_grades g WHERE g.message_id = a.id)
     ) x WHERE n <= ${PER_CHAT} ORDER BY md5(id::text) LIMIT ${SAMPLE}`,
    [companyId, lineId, settleMs()],
  );
  return rows;
}

/** Lo que se había hablado hasta el mensaje que se respondió, y ese último mensaje del cliente. */
async function contextOf(r: Row): Promise<{ chat: string; last: string }> {
  const rows = (await db.query<{ role: string; body: string }>(
    `SELECT role, body FROM athena_messages WHERE conversation_id = $1 AND role IN ('cliente', 'persona') AND created_at <= $2 ORDER BY created_at DESC, id DESC LIMIT 8`, [r.conversation_id, r.turn],
  )).rows.reverse();
  return {
    chat: rows.map((m) => `${m.role === 'cliente' ? 'Cliente' : 'Tienda'}: ${scrub(m.body).slice(0, 500)}`).join('\n'),
    last: scrub(rows.filter((m) => m.role === 'cliente').at(-1)?.body ?? ''),
  };
}

export interface GradeResult { ok: boolean; graded: number; status: string }
/** Califica una muestra de las respuestas de sombra de una línea. */
export async function gradeLine(companyId: string, lineId: string): Promise<GradeResult> {
  const done = async (ok: boolean, graded: number, status: string): Promise<GradeResult> => {
    await db.query(`UPDATE athena_lines SET grade_at = now(), grade_status = $3 WHERE id = $1 AND company_id = $2`, [lineId, companyId, status]);
    return { ok, graded, status };
  };
  const saving = async () => { const s = await spendOf(companyId); return s.budgetUsd > 0 && s.spendTodayUsd >= s.budgetUsd * BUDGET_SHARE; };
  if (!aiReady()) return done(false, 0, 'La IA no está conectada: no se pudo calificar.');
  if (await saving()) return done(false, 0, 'No se calificó para no gastar lo que queda del límite de hoy: eso es para responderles a los clientes.');
  const picked = await sample(companyId, lineId);
  if (!picked.length) return done(true, 0, 'No hay respuestas nuevas en sombra para comparar con el vendedor.');
  const { k, model } = await knowledgeOf(companyId, lineId);
  const client = await aiFor(companyId);
  let graded = 0, grave = 0;
  try {
    for (let i = 0; i < picked.length; i += PER_CALL) {
      if (i && (await saving())) break;
      const batch = await Promise.all(picked.slice(i, i + PER_CALL).map(async (r) => ({
        r, ...(await contextOf(r)), athena: scrub(r.athena).slice(0, 1200), seller: scrub(r.seller).slice(0, 1200),
        // Quién va de A cambia de un par a otro, y siempre igual para el mismo mensaje.
        athenaIsA: parseInt(r.id.slice(-1), 16) % 2 === 0,
      })));
      const pairs: GradePair[] = batch.map((b) => ({ chat: b.chat, a: b.athenaIsA ? b.athena : b.seller, b: b.athenaIsA ? b.seller : b.athena }));
      const out = await gradePairs(client, model, k, pairs);
      await recordSpend(companyId, 'nota', model, out.usage);
      for (const g of out.grades) {
        const b = batch[g.pair - 1];
        const own = b.athenaIsA ? 'a' : 'b';
        const athenaGrave = b.athenaIsA ? g.graveA : g.graveB, sellerGrave = b.athenaIsA ? g.graveB : g.graveA;
        const verdict = athenaGrave ? 'grave' : g.better === 'ninguna' ? 'sin_comparar' : g.better === 'igual' ? 'igual' : g.better === own ? 'mejor' : 'peor';
        // El motivo viene con «respuesta A / B»: se cambia por quién es cada una.
        const who = (letter: string) => (letter.toLowerCase() === own ? 'Athena' : 'el vendedor');
        const reason = g.reason.replace(/\b(?:la )?respuesta ([ab])\b/gi, (_, x: string) => who(x)).replace(/^el vendedor/, 'El vendedor');
        const saved = await db.query(
          `INSERT INTO athena_shadow_grades (company_id, line_id, conversation_id, message_id, topic, verdict, seller_grave, reason, customer_text, athena_text, seller_text)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (message_id) DO NOTHING RETURNING id`,
          [companyId, lineId, b.r.conversation_id, b.r.id, g.topic, verdict, sellerGrave, reason, b.last.slice(0, 600), b.athena, b.seller],
        );
        if (!saved.rows.length) continue;
        graded++;
        if (verdict === 'grave') grave++;
      }
    }
  } catch (err) {
    return done(false, graded, `No se pudo terminar la nota (${(err as Error).message.slice(0, 120)}).${graded ? ` Alcanzó a comparar ${graded}.` : ''}`);
  }
  return done(true, graded, `Comparó ${graded} ${graded === 1 ? 'respuesta' : 'respuestas'} con las del vendedor${grave ? `: ${grave} con error grave` : ''}.`);
}

/** Cuántas quedaron en cada resultado, sacadas de la base. La nota es la parte que salió igual o mejor que el vendedor. */
interface Tally { total: number; igual: number; mejor: number; peor: number; grave: number; score: number | null }
const COUNTS = `(count(*) FILTER (WHERE verdict <> 'sin_comparar'))::int AS total, (count(*) FILTER (WHERE verdict = 'igual'))::int AS igual,
  (count(*) FILTER (WHERE verdict = 'mejor'))::int AS mejor, (count(*) FILTER (WHERE verdict = 'peor'))::int AS peor, (count(*) FILTER (WHERE verdict = 'grave'))::int AS grave`;
const scored = <T extends Omit<Tally, 'score'>>(r: T): T & { score: number | null } => ({ ...r, score: r.total ? Math.round(((r.igual + r.mejor) / r.total) * 100) : null });

/** La nota de los últimos días: total, por tema, esta semana contra la anterior y las respuestas que hay que mirar. */
export async function gradesOf(companyId: string, lineId: string | null) {
  const where = `g.company_id = $1 AND ($2::uuid IS NULL OR g.line_id = $2) AND g.created_at >= now() - interval '${GRADE_DAYS} days'`;
  const args = [companyId, lineId];
  const [all, topics, weeks, review] = await Promise.all([
    db.query<Omit<Tally, 'score'>>(`SELECT ${COUNTS} FROM athena_shadow_grades g WHERE ${where}`, args),
    db.query<Omit<Tally, 'score'> & { topic: string }>(`SELECT topic, ${COUNTS} FROM athena_shadow_grades g WHERE ${where} AND verdict <> 'sin_comparar' GROUP BY topic ORDER BY count(*) DESC, topic`, args),
    db.query<Omit<Tally, 'score'> & { recent: boolean }>(`SELECT g.created_at >= now() - interval '7 days' AS recent, ${COUNTS} FROM athena_shadow_grades g WHERE ${where} GROUP BY 1`, args),
    db.query(
      `SELECT g.id, g.conversation_id AS "conversationId", (SELECT l.name FROM athena_lines l WHERE l.id = g.line_id) AS "lineName", g.topic, g.verdict, g.reason,
              g.customer_text AS customer, g.athena_text AS athena, g.seller_text AS seller, g.created_at AS "createdAt"
         FROM athena_shadow_grades g WHERE ${where} AND g.verdict IN ('grave', 'peor') ORDER BY (g.verdict = 'grave') DESC, g.created_at DESC LIMIT 20`, args),
  ]);
  const week = (recent: boolean) => { const r = weeks.rows.find((x) => x.recent === recent); return r?.total ? scored(r) : null; };
  return { sinceDays: GRADE_DAYS, all: scored(all.rows[0]), topics: topics.rows.map(scored), week: week(true), before: week(false), review: review.rows };
}
