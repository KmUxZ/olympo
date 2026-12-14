// Athena · aprendizajes: lee los chats que atendió el vendedor (los que Athena ve en sombra o que una persona tomó)
// y propone lecciones de cómo vende. Nada se aplica solo: un administrador aprueba cada lección.
import { aiFor } from '../core/ai-keys.ts';
import { db } from '../db/db.ts';
import { aiReady, extractLessons } from './brain.ts';
import { settingsOf } from './engine.ts';
import { costUsd, spendOf } from './health.ts';

/** Chats por análisis: suficientes para ver patrones sin que una sola consulta salga cara. */
const CHATS_PER_RUN = 12;
/** Un chat se estudia cuando ya lleva este tiempo quieto: antes puede seguir abierto. */
const quietMs = () => Math.max(0, Number(process.env.ATHENA_LEARN_QUIET_MS ?? 3 * 3_600_000) || 0);
/** Cada cuánto se analiza sola cada línea. */
const EVERY_MS = 24 * 3_600_000;
/** Con menos chats nuevos que estos no vale la pena un análisis automático. */
const MIN_AUTO = 3;

/** Quita lo que identifica al cliente antes de que el texto salga del chat: números largos (teléfonos, cédulas) y correos. */
export const scrub = (text: string): string => text.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[correo]').replace(/\+?\d[\d\s.-]{6,}\d/g, '[número]');

interface Candidate { id: string; sold: boolean }
async function candidates(companyId: string, lineId: string): Promise<Candidate[]> {
  const { rows } = await db.query<Candidate>(
    `SELECT c.id,
            (c.quiet_at IS NOT NULL OR EXISTS (SELECT 1 FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'sistema' AND m.body LIKE 'Este chat tiene la etiqueta%')) AS sold
       FROM athena_conversations c
      WHERE c.company_id = $1 AND c.line_id = $2 AND NOT c.is_test AND c.learned_at IS NULL
        AND c.last_message_at <= now() - ($3::bigint * interval '1 millisecond') AND c.last_message_at >= now() - interval '30 days'
        AND (SELECT count(*) FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'persona') >= 2
        AND (SELECT count(*) FROM athena_messages m WHERE m.conversation_id = c.id AND m.role = 'cliente') >= 2
      ORDER BY sold DESC, c.last_message_at DESC LIMIT $4`,
    [companyId, lineId, quietMs(), CHATS_PER_RUN],
  );
  return rows;
}

/** El chat como lo lee la analista: cliente, vendedor y lo que Athena habría dicho, sin datos personales. */
async function transcript(conversationId: string, sold: boolean): Promise<string> {
  const { rows } = await db.query<{ role: string; body: string; shadow: boolean }>(
    `SELECT role, body, coalesce((meta->>'shadow')::boolean, false) AS shadow FROM athena_messages
      WHERE conversation_id = $1 AND role IN ('cliente', 'persona', 'athena') ORDER BY created_at, id`,
    [conversationId],
  );
  const lines = rows.slice(-60).map((m) => `${m.role === 'cliente' ? 'Cliente' : m.role === 'persona' ? 'Vendedor' : m.shadow ? 'Athena (no enviado)' : 'Athena'}: ${scrub(m.body).slice(0, 500)}`);
  return `${sold ? '(Este chat terminó en venta.)' : '(No se sabe si este chat terminó en venta.)'}\n${lines.join('\n')}`;
}

export interface StudyResult { ok: boolean; chats: number; lessons: number; status: string }

/** Analiza los chats nuevos de una línea y deja las lecciones como propuestas. `auto` = lo llama la tarea diaria. */
export async function studyLine(companyId: string, lineId: string, auto = false): Promise<StudyResult> {
  const done = async (ok: boolean, chats: number, lessons: number, status: string): Promise<StudyResult> => {
    await db.query(`UPDATE athena_lines SET learn_at = now(), learn_status = $3 WHERE id = $1 AND company_id = $2`, [lineId, companyId, status]);
    return { ok, chats, lessons, status };
  };
  if (!aiReady()) return done(false, 0, 0, 'La IA no está conectada: no se pudo analizar.');
  if ((await spendOf(companyId)).overBudget) return done(false, 0, 0, 'Se alcanzó el límite de gasto de hoy: el análisis queda para mañana.');
  const picked = await candidates(companyId, lineId);
  if (picked.length < (auto ? MIN_AUTO : 1)) return done(true, 0, 0, picked.length ? 'Todavía hay muy pocos chats nuevos del vendedor para analizar.' : 'No hay chats nuevos del vendedor para analizar.');
  const chats = await Promise.all(picked.map((c) => transcript(c.id, c.sold)));
  const known = (await db.query<{ lesson: string }>(`SELECT lesson FROM athena_lessons WHERE company_id = $1 AND (line_id IS NULL OR line_id = $2) ORDER BY created_at DESC LIMIT 80`, [companyId, lineId])).rows.map((r) => r.lesson);
  const model = (await settingsOf(companyId)).model;
  try {
    const out = await extractLessons(await aiFor(companyId), model, chats, known);
    const seen = new Set(known.map((k) => k.toLowerCase()));
    const fresh = out.lessons.filter((l) => !seen.has(l.lesson.toLowerCase()));
    for (const l of fresh) {
      await db.query(`INSERT INTO athena_lessons (company_id, line_id, situation, lesson, example) VALUES ($1, $2, $3, $4, $5)`, [companyId, lineId, l.situation, l.lesson, l.example]);
    }
    await db.query(`UPDATE athena_conversations SET learned_at = now() WHERE id = ANY($1::uuid[])`, [picked.map((c) => c.id)]);
    await db.query(`INSERT INTO athena_lesson_runs (company_id, line_id, chats, lessons, cost) VALUES ($1, $2, $3, $4, $5)`, [companyId, lineId, picked.length, fresh.length, costUsd(model, out.usage)]);
    const sold = picked.filter((c) => c.sold).length;
    return done(true, picked.length, fresh.length, `Leyó ${picked.length} ${picked.length === 1 ? 'chat' : 'chats'} del vendedor (${sold} con venta) y propuso ${fresh.length} ${fresh.length === 1 ? 'lección' : 'lecciones'}.`);
  } catch (err) {
    return done(false, 0, 0, `No se pudo analizar (${(err as Error).message.slice(0, 120)}).`);
  }
}

let running = false;
/** Tarea periódica: una vez al día por línea, si hay chats nuevos del vendedor. */
export async function learnTick(): Promise<void> {
  if (running || !aiReady()) return;
  running = true;
  try {
    const { rows } = await db.query<{ id: string; company_id: string }>(
      `SELECT l.id, l.company_id FROM athena_lines l
        WHERE (l.shadow_enabled OR l.live_enabled) AND l.pancake_token IS NOT NULL
          AND (l.learn_at IS NULL OR l.learn_at <= now() - ($1::bigint * interval '1 millisecond'))
        ORDER BY l.learn_at NULLS FIRST LIMIT 5`,
      [EVERY_MS],
    );
    for (const l of rows) await studyLine(l.company_id, l.id, true).catch(() => undefined);
  } finally {
    running = false;
  }
}
