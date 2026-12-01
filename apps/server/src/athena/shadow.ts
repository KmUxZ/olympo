// Athena · modo sombra. Lee las conversaciones reales de una página de Pancake y, por cada mensaje del cliente,
// prepara la respuesta que Athena habría dado. NO envía nada: ni al cliente, ni a Pancake, ni al formulario.
// Sirve para comparar lo que diría Athena con lo que respondió la persona del equipo antes de soltarla.
import { db } from '../db/db.ts';
import { decryptSecret } from '../core/secrets.ts';
import * as pancake from '../hermes/pancake.ts';
import { aiReady } from './brain.ts';
import * as engine from './engine.ts';

const MAX_CONVERSATIONS_PER_RUN = 40;
/** En una sola pasada se preparan como mucho estas respuestas por conversación (la primera lectura puede traer varios turnos). */
const MAX_TURNS_PER_RUN = 3;

interface ShadowRow { company_id: string; pancake_page_id: string; pancake_token: string; shadow_since: Date; shadow_cursor: Date | null; shadow_daily_limit: number }

/** Conversaciones que ya se revisaron y no entran en la sombra (venían de antes de activarla). Se olvida al reiniciar. */
const skipped = new Set<string>();

const setStatus = (companyId: string, status: string, cursor?: Date) =>
  db.query(`UPDATE athena_settings SET shadow_status = $2, shadow_checked_at = now()${cursor ? ', shadow_cursor = $3' : ''} WHERE company_id = $1`, cursor ? [companyId, status.slice(0, 200), cursor] : [companyId, status.slice(0, 200)]);

/** Una pasada para una empresa. Devuelve cuántas respuestas preparó. */
export async function pollCompany(companyId: string): Promise<{ conversations: number; suggestions: number; status: string }> {
  const { rows } = await db.query<ShadowRow>(
    `SELECT s.company_id, s.pancake_page_id, s.pancake_token, s.shadow_since, s.shadow_cursor, s.shadow_daily_limit
       FROM athena_settings s JOIN core_companies c ON c.id = s.company_id
      WHERE s.company_id = $1 AND s.shadow_enabled AND s.pancake_token IS NOT NULL AND s.pancake_page_id <> '' AND c.status = 'active' AND c.products ? 'athena'`,
    [companyId],
  );
  const s = rows[0];
  if (!s) return { conversations: 0, suggestions: 0, status: 'apagado' };
  if (!aiReady()) {
    await setStatus(companyId, 'La IA no está conectada: sin ella no se pueden preparar respuestas.');
    return { conversations: 0, suggestions: 0, status: 'sin_ia' };
  }
  const ch: pancake.Channel = { pageId: s.pancake_page_id, token: decryptSecret(s.pancake_token) };
  const until = new Date();
  // Se retrocede un minuto: un mensaje pudo llegar justo cuando terminaba la consulta anterior.
  const since = new Date((s.shadow_cursor ?? s.shadow_since).getTime() - 60_000);
  const list = await pancake.listUpdatedConversations(ch, since, until);
  if (!list) {
    await setStatus(companyId, 'Pancake no entregó la lista de conversaciones. Se reintenta sola en un minuto.');
    return { conversations: 0, suggestions: 0, status: 'error' };
  }
  let conversations = 0, suggestions = 0;
  for (const item of list.slice(0, MAX_CONVERSATIONS_PER_RUN)) {
    if (skipped.has(`${companyId}|${item.id}`)) continue;
    const n = await ingest(s, ch, item.id);
    if (n === null) continue;
    conversations++;
    suggestions += n;
  }
  await setStatus(companyId, `Última lectura: ${conversations} conversación(es) con novedad, ${suggestions} respuesta(s) preparada(s).`, until);
  return { conversations, suggestions, status: 'ok' };
}

/** Trae los mensajes nuevos de una conversación y prepara las respuestas. `null` = la conversación no entra en la sombra. */
async function ingest(s: ShadowRow, ch: pancake.Channel, externalId: string): Promise<number | null> {
  const messages = await pancake.listMessages(ch, externalId);
  if (!messages?.length) return null;
  // Pancake entrega primero lo más reciente; al ordenar por hora, los mensajes del mismo instante (una ráfaga de fotos)
  // quedarían al revés. Se devuelven a su orden y más abajo se les da una hora siempre creciente.
  const dated = messages.filter((m) => m.at);
  for (let i = 0; i < dated.length; ) {
    let j = i + 1;
    while (j < dated.length && dated[j].at!.getTime() === dated[i].at!.getTime()) j++;
    if (j - i > 1) dated.splice(i, j - i, ...dated.slice(i, j).reverse());
    i = j;
  }
  let conv = (await db.query<engine.Conversation>(`SELECT * FROM athena_conversations WHERE company_id = $1 AND external_id = $2`, [s.company_id, externalId])).rows[0];
  if (!conv) {
    // Solo conversaciones que empezaron con la sombra ya activa: en una a medias, Athena no tendría el contexto.
    const first = dated[0]?.at;
    if (!first || first.getTime() < s.shadow_since.getTime()) {
      skipped.add(`${s.company_id}|${externalId}`);
      return null;
    }
    const today = (await db.query(`SELECT count(*)::int AS n FROM athena_conversations WHERE company_id = $1 AND is_shadow AND created_at >= date_trunc('day', now())`, [s.company_id])).rows[0].n;
    if (today >= s.shadow_daily_limit) return null; // se reintenta mañana si sigue con actividad
    conv = (await db.query<engine.Conversation>(
      `INSERT INTO athena_conversations (company_id, phone, customer_name, is_shadow, external_id, status) VALUES ($1, $2, '', true, $3, 'bot')
       ON CONFLICT (company_id, external_id) WHERE external_id IS NOT NULL DO UPDATE SET external_id = EXCLUDED.external_id RETURNING *`,
      [s.company_id, pancake.phoneOf(externalId), externalId],
    )).rows[0];
  }

  // El anuncio desde el que escribió: con él Athena sabe por qué producto pregunta aunque solo diga «hola».
  const adLink = dated.find((m) => m.sender === 'cliente' && m.adLink)?.adLink;
  if (adLink && !conv.ad_link) {
    const set = await db.query(`UPDATE athena_conversations SET ad_link = $2 WHERE id = $1 AND ad_link = '' RETURNING id`, [conv.id, adLink]);
    conv.ad_link = adLink;
    if (set.rows.length) {
      const product = await engine.adProductOf(s.company_id, adLink);
      const first = dated.find((m) => m.adLink)?.at ?? new Date();
      await db.query(`INSERT INTO athena_messages (company_id, conversation_id, role, body, sender, meta, created_at) VALUES ($1, $2, 'sistema', $3, '', $4::jsonb, $5)`, [
        s.company_id, conv.id,
        product ? `Llegó desde el anuncio ${adLink}, que es de «${product}».` : `Llegó desde el anuncio ${adLink}, que no está asignado a ningún producto. Para que Athena sepa cuál es, pega ese enlace en el producto, en Catálogo y respuestas.`,
        JSON.stringify({ adLink }), new Date(first.getTime() - 1),
      ]);
    }
  }

  // Lo nuevo se guarda con su hora real, para que la conversación se lea en el orden en que pasó.
  const turns: Date[] = [];
  let lastWasCustomer = false;
  let clock = 0;
  for (const m of dated) {
    if (m.at!.getTime() < s.shadow_since.getTime()) continue;
    // Hora siempre creciente dentro de la conversación: dos mensajes no pueden quedar empatados.
    const at = new Date(Math.max(m.at!.getTime(), clock + 2));
    clock = at.getTime();
    const body = m.text || (m.sender === 'cliente' && m.photos?.length ? '[Foto]' : m.audio ? '[Audio]' : m.hasAttachment ? '[Foto o archivo]' : '');
    if (!body) continue;
    const role = m.sender === 'cliente' ? 'cliente' : 'persona';
    const fresh = await db.query(
      `INSERT INTO athena_messages (company_id, conversation_id, role, body, sender, meta, external_id, created_at) VALUES ($1, $2, $3, $4, $5, $8::jsonb, $6, $7)
       ON CONFLICT (company_id, external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id`,
      [s.company_id, conv.id, role, body.slice(0, 4000), role === 'persona' ? (m.staffName ?? 'Equipo') : '', m.id, at, JSON.stringify(role === 'cliente' && m.photos?.length ? { photos: m.photos } : {})],
    );
    // Un turno del cliente termina en su último mensaje seguido: ahí es donde Athena respondería.
    if (role === 'cliente' && fresh.rows.length) {
      if (lastWasCustomer && turns.length) turns[turns.length - 1] = at;
      else turns.push(at);
    }
    lastWasCustomer = role === 'cliente';
  }
  if (!turns.length) return 0;
  await db.query(`UPDATE athena_conversations SET last_message_at = now() WHERE id = $1`, [conv.id]);
  let made = 0;
  for (const at of turns.slice(-MAX_TURNS_PER_RUN)) {
    if (await engine.shadowReply(s.company_id, conv.id, at)) made++;
  }
  return made;
}

/** Tarea periódica: una pasada por cada empresa con la sombra encendida. */
export async function pollShadow(): Promise<void> {
  const { rows } = await db.query<{ company_id: string }>(`SELECT company_id FROM athena_settings WHERE shadow_enabled AND pancake_token IS NOT NULL`);
  for (const r of rows) {
    await pollCompany(r.company_id).catch(async (err) => {
      await setStatus(r.company_id, `Error al leer la página: ${(err as Error).message.slice(0, 120)}`).catch(() => undefined);
    });
  }
}
