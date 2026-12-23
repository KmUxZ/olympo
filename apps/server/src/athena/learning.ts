// Athena · aprendizajes: lee los chats que atendió el vendedor (los que Athena ve en sombra o que una persona tomó)
// y propone lecciones de cómo atiende. Nada se aplica solo: un administrador aprueba cada lección.
// Para que no aprenda mañas:
//  - Solo lee chats que terminaron en venta y sin reclamo después, y donde el vendedor no cometió un error grave.
//  - Una lección espera «en observación» hasta que el mismo patrón se ve en MIN_CHATS chats distintos.
//  - Precios, descuentos, tiempos de entrega y políticas no se aprenden nunca (lesson-filter.ts).
import { aiFor } from '../core/ai-keys.ts';
import { db } from '../db/db.ts';
import { aiReady, extractLessons } from './brain.ts';
import { SELLER_CLOSED, settingsOf } from './engine.ts';
import { gradeLine } from './grading.ts';
import { costUsd, spendOf } from './health.ts';
import { badHabit } from './lesson-filter.ts';

/** Chats por análisis: suficientes para ver patrones sin que una sola consulta salga cara. */
const CHATS_PER_RUN = 12;
/** En cuántos chats con venta se tiene que ver un patrón para proponerlo. */
export const MIN_CHATS = 3;
/** Lecciones aprobadas por línea. Todas entran en cada respuesta: más que esto la confunden y la encarecen. */
export const MAX_APPROVED = 100;
/** Un chat se estudia cuando ya lleva este tiempo quieto: antes puede seguir abierto. */
const quietMs = () => Math.max(0, Number(process.env.ATHENA_LEARN_QUIET_MS ?? 3 * 3_600_000) || 0);
/** Cada cuánto se analiza sola cada línea. */
const EVERY_MS = 24 * 3_600_000;
/** Con menos chats nuevos que estos no vale la pena un análisis automático. */
const MIN_AUTO = 3;

/** Quita lo que identifica al cliente antes de que el texto salga del chat: números largos (teléfonos, cédulas) y correos. */
export const scrub = (text: string): string => text.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[correo]').replace(/\+?\d[\d\s.-]{6,}\d/g, '[número]');

interface Candidate { id: string; seller: string }
async function candidates(companyId: string, lineId: string): Promise<Candidate[]> {
  const { rows } = await db.query<Candidate>(
    `SELECT c.id,
            coalesce((SELECT m.sender FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'persona' GROUP BY m.sender ORDER BY count(*) DESC, m.sender LIMIT 1), '') AS seller
       FROM athena_conversations c
      WHERE c.company_id = $1 AND c.line_id = $2 AND NOT c.is_test AND c.learned_at IS NULL
        AND c.last_message_at <= now() - ($3::bigint * interval '1 millisecond') AND c.last_message_at >= now() - interval '30 days'
        AND (SELECT count(*) FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'persona') >= 2
        AND (SELECT count(*) FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'cliente') >= 2
        -- Con venta: tiene la etiqueta de venta, quedó con pedido de verdad o el vendedor le confirmó el pedido al cliente.
        AND (c.quiet_at IS NOT NULL OR c.order_code NOT IN ('', 'SOMBRA', 'PRUEBA')
             OR EXISTS (SELECT 1 FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'persona' AND m.body ~* $5))
        -- Una venta que terminó en reclamo, o donde el vendedor inventó algo, no es ejemplo de nada.
        AND c.handoff_reason NOT ILIKE 'Reclamo%'
        AND NOT EXISTS (SELECT 1 FROM athena_shadow_grades g WHERE g.conversation_id = c.id AND g.seller_grave)
      ORDER BY c.last_message_at DESC LIMIT $4`,
    [companyId, lineId, quietMs(), CHATS_PER_RUN, SELLER_CLOSED.source],
  );
  return rows;
}

/** El chat como lo lee la analista: cliente, vendedor y lo que Athena habría dicho, sin datos personales. */
async function transcript(conversationId: string): Promise<string> {
  const { rows } = await db.query<{ role: string; body: string; shadow: boolean }>(
    `SELECT role, body, coalesce((meta->>'shadow')::boolean, false) AS shadow FROM athena_messages
      WHERE conversation_id = $1 AND role IN ('cliente', 'persona', 'athena') ORDER BY created_at, id`,
    [conversationId],
  );
  return rows.slice(-60).map((m) => `${m.role === 'cliente' ? 'Cliente' : m.role === 'persona' ? 'Vendedor' : m.shadow ? 'Athena (no enviado)' : 'Athena'}: ${scrub(m.body).slice(0, 500)}`).join('\n');
}

/** Anota en qué chats se vio una lección. Si estaba en observación y ya se vio en suficientes, pasa a «por revisar». */
async function addEvidence(lessonId: string, chats: Candidate[]): Promise<boolean> {
  for (const c of chats) {
    await db.query(`INSERT INTO athena_lesson_evidence (lesson_id, conversation_id, seller) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [lessonId, c.id, c.seller]);
  }
  const { rows } = await db.query(
    `UPDATE athena_lessons SET status = 'propuesta' WHERE id = $1 AND status = 'observacion'
        AND (SELECT count(*) FROM athena_lesson_evidence e WHERE e.lesson_id = $1) >= $2 RETURNING id`,
    [lessonId, MIN_CHATS],
  );
  return rows.length > 0;
}

/** Por qué una lección no se puede aprobar todavía, o vacío si se puede. `text` es como quedaría escrita. */
export async function cannotApprove(companyId: string, id: string, text: string | undefined): Promise<string> {
  const l = (await db.query<{ lesson: string; status: string; line_id: string | null; needs_evidence: boolean; seen: number }>(
    `SELECT s.lesson, s.status, s.line_id, s.needs_evidence, (SELECT count(*)::int FROM athena_lesson_evidence e WHERE e.lesson_id = s.id) AS seen FROM athena_lessons s WHERE s.id = $1 AND s.company_id = $2`,
    [id, companyId],
  )).rows[0];
  if (!l) return '';
  const habit = badHabit(text ?? l.lesson);
  if (habit) return `Esta lección no se puede aprobar porque ${habit}. Quítale esa parte o escríbela en el catálogo o en los ajustes de Athena.`;
  if (l.needs_evidence && l.seen < MIN_CHATS) return `Esta lección solo se ha visto en ${l.seen} de ${MIN_CHATS} chats con venta. Pasa sola a «Por revisar» cuando se repita.`;
  if (l.status === 'aprobada') return '';
  const used = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM athena_lessons WHERE company_id = $1 AND status = 'aprobada' AND (line_id IS NULL OR line_id = $2)`, [companyId, l.line_id])).rows[0].n;
  return used >= MAX_APPROVED ? `Esta línea ya tiene ${MAX_APPROVED} lecciones aprobadas, el máximo. Quita una que ya no sirva antes de aprobar otra.` : '';
}

export interface StudyResult { ok: boolean; chats: number; lessons: number; status: string }
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Analiza las ventas nuevas de una línea y guarda lo que se repite. `auto` = lo llama la tarea diaria. */
export async function studyLine(companyId: string, lineId: string, auto = false): Promise<StudyResult> {
  const done = async (ok: boolean, chats: number, lessons: number, status: string): Promise<StudyResult> => {
    await db.query(`UPDATE athena_lines SET learn_at = now(), learn_status = $3 WHERE id = $1 AND company_id = $2`, [lineId, companyId, status]);
    return { ok, chats, lessons, status };
  };
  if (!aiReady()) return done(false, 0, 0, 'La IA no está conectada: no se pudo analizar.');
  if ((await spendOf(companyId)).overBudget) return done(false, 0, 0, 'Se alcanzó el límite de gasto de hoy: el análisis queda para mañana.');
  const picked = await candidates(companyId, lineId);
  if (picked.length < (auto ? MIN_AUTO : 1)) return done(true, 0, 0, picked.length ? 'Todavía hay muy pocas ventas nuevas del vendedor para analizar.' : 'No hay ventas nuevas del vendedor para analizar.');
  const chats = await Promise.all(picked.map((c) => transcript(c.id)));
  // Las que esperan evidencia van primero: son las que interesa volver a encontrar.
  const known = (await db.query<{ id: string; situation: string; lesson: string }>(
    `SELECT id, situation, lesson FROM athena_lessons WHERE company_id = $1 AND (line_id IS NULL OR line_id = $2) ORDER BY (status = 'observacion') DESC, created_at DESC LIMIT 150`, [companyId, lineId],
  )).rows.map((r, i) => ({ ...r, key: `K${i + 1}` }));
  const model = (await settingsOf(companyId)).model;
  try {
    const out = await extractLessons(await aiFor(companyId), model, chats, known.map((k) => ({ key: k.key, text: `${k.situation ? `${k.situation}: ` : ''}${k.lesson}` })));
    const seenIn = (numbers: number[]) => numbers.map((n) => picked[n - 1]);
    let ready = 0, watching = 0, blocked = 0;
    for (const a of out.again) {
      const k = known.find((x) => x.key === a.key);
      if (k && (await addEvidence(k.id, seenIn(a.chats)))) ready++;
    }
    for (const l of out.lessons) {
      const same = known.find((k) => k.lesson.toLowerCase() === l.lesson.toLowerCase());
      if (same) {
        if (await addEvidence(same.id, seenIn(l.chats))) ready++;
        continue;
      }
      // Las que frena el filtro quedan descartadas con el motivo: así se ven y no se vuelven a proponer.
      const habit = badHabit(l.lesson);
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO athena_lessons (company_id, line_id, situation, lesson, example, status, needs_evidence, filter_reason, decided_by, decided_at)
         VALUES ($1, $2, $3, $4, $5, $6, true, $7, $8, CASE WHEN $7 = '' THEN NULL ELSE now() END) RETURNING id`,
        [companyId, lineId, l.situation, l.lesson, l.example, habit ? 'descartada' : 'observacion', habit, habit ? 'el filtro de Athena' : ''],
      );
      if (await addEvidence(rows[0].id, seenIn(l.chats))) ready++;
      else if (habit) blocked++;
      else watching++;
    }
    await db.query(`UPDATE athena_conversations SET learned_at = now() WHERE id = ANY($1::uuid[])`, [picked.map((c) => c.id)]);
    await db.query(`INSERT INTO athena_lesson_runs (company_id, line_id, chats, lessons, cost) VALUES ($1, $2, $3, $4, $5)`, [companyId, lineId, picked.length, ready, costUsd(model, out.usage)]);
    const parts = [`${plural(ready, 'lección lista', 'lecciones listas')} para revisar`, ...(watching ? [`${watching} en observación`] : []), ...(blocked ? [plural(blocked, 'frenada por el filtro', 'frenadas por el filtro')] : [])];
    return done(true, picked.length, ready, `Leyó ${plural(picked.length, 'venta', 'ventas')} del vendedor: ${parts.join(', ')}.`);
  } catch (err) {
    return done(false, 0, 0, `No se pudo analizar (${(err as Error).message.slice(0, 120)}).`);
  }
}

let running = false;
/** Tarea periódica: una vez al día por línea, la nota en sombra y después el análisis de las ventas del vendedor. */
export async function learnTick(): Promise<void> {
  if (running || !aiReady()) return;
  running = true;
  try {
    const due = async (column: 'grade_at' | 'learn_at', on: string) => (await db.query<{ id: string; company_id: string }>(
      `SELECT l.id, l.company_id FROM athena_lines l
        WHERE ${on} AND l.pancake_token IS NOT NULL
          AND (l.${column} IS NULL OR l.${column} <= now() - ($1::bigint * interval '1 millisecond'))
        ORDER BY l.${column} NULLS FIRST LIMIT 5`,
      [EVERY_MS],
    )).rows;
    // La nota va primero: así se sabe de qué chats no conviene aprender.
    for (const l of await due('grade_at', 'l.shadow_enabled')) await gradeLine(l.company_id, l.id).catch(() => undefined);
    for (const l of await due('learn_at', '(l.shadow_enabled OR l.live_enabled)')) await studyLine(l.company_id, l.id, true).catch(() => undefined);
  } finally {
    running = false;
  }
}
