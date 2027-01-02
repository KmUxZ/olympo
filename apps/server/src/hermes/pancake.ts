// Hermes · cliente de la API pública de Pancake (https://developer.pancake.biz). Solo habla con Pancake: no sabe nada de pedidos.
// La dirección se puede cambiar con PANCAKE_API_URL para probar contra un Pancake de mentira.
const base = () => (process.env.PANCAKE_API_URL ?? 'https://pages.fm/api/public_api/v1').replace(/\/+$/, '');
const baseV2 = () => base().replace(/\/v1$/, '/v2');

export interface Channel { pageId: string; token: string }
/** `retry`: el fallo es pasajero (límite de uso, red, caída de Pancake) y vale la pena intentarlo de nuevo más tarde. */
export interface SendResult { ok: boolean; id?: string; error?: string; retry?: boolean }

/** Conversación de WhatsApp de un teléfono. Pancake la identifica con la página y el número, exista ya o no. */
export const conversationId = (pageId: string, phone: string) => `${pageId}_${phone.replace(/\D/g, '')}`;
/** Teléfono a partir del identificador de conversación (waba_<página>_<teléfono>). */
export const phoneOf = (conversation: string) => /_(\d{8,15})$/.exec(conversation)?.[1] ?? '';
/** Las fechas de Pancake vienen en UTC y sin zona. */
export const parseDate = (value: unknown): Date | null => {
  if (typeof value !== 'string' || !value) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

// Pancake admite 5 llamadas por segundo por página. Todas las llamadas de una página pasan por una fila con una pausa entre ellas.
const SPACING_MS = 260;
const lanes = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * Pancake admite 5 llamadas por segundo por página. Las llamadas de una página salen separadas por SPACING_MS,
 * pero no esperan a que termine la anterior: así subir una foto (que tarda) no deja esperando a los demás chats.
 */
function inLane<T>(pageId: string, task: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const at = Math.max(now, lanes.get(pageId) ?? 0);
  lanes.set(pageId, at + SPACING_MS);
  if (lanes.size > 500) for (const [k, v] of lanes) if (v < now) lanes.delete(k);
  return at > now ? sleep(at - now).then(task) : task();
}

async function request(ch: Channel, method: 'GET' | 'POST', path: string, body?: unknown, root = base()): Promise<{ status: number; json: any }> {
  const url = `${root}/pages/${encodeURIComponent(ch.pageId)}${path}${path.includes('?') ? '&' : '?'}page_access_token=${encodeURIComponent(ch.token)}`;
  for (let attempt = 0; ; attempt++) {
    const res = await inLane(ch.pageId, () =>
      fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) }),
    );
    // Si Pancake pide esperar, se espera un poco y se repite (un par de veces; después decide quien llamó).
    if (res.status === 429 && attempt < 2) {
      await sleep(1500 * (attempt + 1));
      continue;
    }
    return { status: res.status, json: await res.json().catch(() => ({})) };
  }
}

/** Un 200 de Pancake no garantiza el envío: hay que mirar `success`. */
async function post(ch: Channel, conversation: string, body: unknown): Promise<SendResult> {
  try {
    const { status, json } = await request(ch, 'POST', `/conversations/${encodeURIComponent(conversation)}/messages`, body);
    if (status === 200 && json?.success === true) return { ok: true, id: typeof json.id === 'string' ? json.id : undefined };
    const reason = json?.message_code ?? json?.message ?? json?.error ?? '';
    if (status === 401 || status === 403) return { ok: false, error: 'Pancake rechazó el token de la página' };
    if (status === 429 || status >= 500) return { ok: false, retry: true, error: status === 429 ? 'Pancake limitó los envíos por un momento' : `Pancake tuvo un error (respuesta ${status})` };
    return { ok: false, error: `Pancake no envió el mensaje${reason ? ` (${String(reason).slice(0, 120)})` : ` (respuesta ${status})`}` };
  } catch (err) {
    return { ok: false, retry: true, error: `No se pudo conectar con Pancake (${(err as Error).name === 'TimeoutError' ? 'tardó demasiado' : 'error de red'})` };
  }
}

export const sendText = (ch: Channel, phone: string, message: string) => post(ch, conversationId(ch.pageId, phone), { action: 'reply_inbox', message });

/** `image`: dirección pública de la imagen del encabezado, para las plantillas que llevan una. */
export const sendTemplate = (ch: Channel, phone: string, templateId: string, params: Record<string, string>, image = '') =>
  post(ch, conversationId(ch.pageId, phone), { action: 'reply_inbox', template_id: templateId, template_params: { ...(image ? { HEADER_PARAMS: { IMAGE: { url: image } } } : {}), ...(image && !Object.keys(params).length ? {} : { BODY_PARAMS: params }) } });

/** Responde con texto en una conversación, por su identificador de Pancake. */
export const replyText = (ch: Channel, conversation: string, message: string) => post(ch, conversation, { action: 'reply_inbox', message });

/** Sube un archivo a Pancake y lo envía en la conversación (en WhatsApp, un archivo por mensaje). */
async function replyFile(ch: Channel, conversation: string, mime: string, base64: string, name: string, what: string, timeout: number): Promise<SendResult> {
  try {
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(base64, 'base64')], { type: mime }), name);
    const url = `${base()}/pages/${encodeURIComponent(ch.pageId)}/upload_contents?page_access_token=${encodeURIComponent(ch.token)}`;
    const res = await inLane(ch.pageId, () => fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(timeout) }));
    const json: any = await res.json().catch(() => ({}));
    if (res.status !== 200 || !json?.id || json.success === false) return { ok: false, error: `Pancake no recibió ${what} (respuesta ${res.status})` };
    return post(ch, conversation, { action: 'reply_inbox', content_ids: [String(json.id)] });
  } catch {
    return { ok: false, retry: true, error: `No se pudo subir ${what} a Pancake` };
  }
}

const photoName = (mime: string) => `foto.${mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg'}`;

/** Archivo del catálogo. `load` lo lee (en base64) solo si de verdad hay que subirlo: así no ocupa memoria mientras espera. */
export interface MediaFile { id: string; mime: string; load: () => Promise<string | null> }

/**
 * Reutilizar lo ya subido a Pancake. ATHENA_MEDIA_REUSE: vacío = se sube en cada envío; «todos» = en todos los chats;
 * o una lista de celulares separados por comas, para probarlo solo con ellos.
 */
function reuses(conversation: string): boolean {
  const mode = (process.env.ATHENA_MEDIA_REUSE ?? '').trim().toLowerCase();
  if (!mode || mode === 'no') return false;
  if (mode === 'todos') return true;
  const phone = phoneOf(conversation).slice(-10);
  return phone.length === 10 && mode.split(',').some((x) => x.replace(/\D/g, '').slice(-10) === phone);
}
/** El identificador de un archivo subido vence (Pancake no dice cuándo): se renueva mucho antes de un día. */
const REUSE_MS = () => Number(process.env.ATHENA_MEDIA_REUSE_MS) || 3 * 3_600_000;
const uploadedMedia = new Map<string, { at: number; id: Promise<string | null> }>();

async function uploadMedia(ch: Channel, file: MediaFile, name: string, timeout: number, fail: (why: string) => void, what: string): Promise<string | null> {
  const url = `${base()}/pages/${encodeURIComponent(ch.pageId)}/upload_contents?page_access_token=${encodeURIComponent(ch.token)}`;
  try {
    for (let attempt = 0; ; attempt++) {
      const res = await inLane(ch.pageId, async () => {
        const data = await file.load();
        if (!data) return null;
        const form = new FormData();
        form.append('file', new Blob([Buffer.from(data, 'base64')], { type: file.mime }), name);
        return fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(timeout) });
      });
      if (!res) { fail(`El producto ya no tiene ${what}`); return null; }
      if (res.status === 429 && attempt < 2) { await sleep(1500 * (attempt + 1)); continue; }
      const json: any = await res.json().catch(() => ({}));
      if (res.status === 200 && json?.id && json.success !== false) return String(json.id);
      fail(`Pancake no recibió ${what} (respuesta ${res.status})`);
      return null;
    }
  } catch {
    fail(`No se pudo subir ${what} a Pancake`);
    return null;
  }
}

/** Identificador del archivo en esa página: el que ya se subió, si se puede reutilizar, o uno nuevo. */
async function contentOf(ch: Channel, file: MediaFile, reuse: boolean, upload: () => Promise<string | null>): Promise<{ id: string | null; reused: boolean }> {
  if (!reuse) return { id: await upload(), reused: false };
  const key = `${ch.pageId}|${file.id}`;
  const now = Date.now();
  const known = uploadedMedia.get(key);
  if (known && now - known.at < REUSE_MS()) {
    const id = await known.id;
    if (id) return { id, reused: true };
  }
  if (uploadedMedia.size > 2000) for (const [k, v] of uploadedMedia) if (now - v.at >= REUSE_MS()) uploadedMedia.delete(k);
  const entry = { at: now, id: upload() };
  uploadedMedia.set(key, entry);
  const id = await entry.id;
  if (!id && uploadedMedia.get(key) === entry) uploadedMedia.delete(key);
  return { id, reused: false };
}

/** Envía un archivo ya subido. Si era reutilizado y Pancake lo rechaza (pudo vencer), se sube de nuevo y se intenta una vez más. */
async function sendContent(ch: Channel, conversation: string, file: MediaFile, got: { id: string; reused: boolean }, upload: () => Promise<string | null>): Promise<SendResult> {
  const first = await post(ch, conversation, { action: 'reply_inbox', content_ids: [got.id] });
  // «retry» es un corte o una demora: el mensaje pudo haber salido, y repetirlo lo mandaría doble.
  if (first.ok || first.retry || !got.reused) return first;
  const key = `${ch.pageId}|${file.id}`;
  const known = uploadedMedia.get(key);
  if (known && (await known.id) === got.id && uploadedMedia.get(key) === known) uploadedMedia.delete(key);
  const fresh = await contentOf(ch, file, true, upload);
  return fresh.id ? post(ch, conversation, { action: 'reply_inbox', content_ids: [fresh.id] }) : first;
}

/**
 * Responde con varias fotos: se preparan todas a la vez y se envían en orden, cada una en su mensaje.
 * Si Pancake no acepta el mensaje con varias, se envían una por una.
 */
export async function replyPhotos(ch: Channel, conversation: string, photos: MediaFile[]): Promise<SendResult & { sent: number; together: boolean }> {
  let error = 'Pancake no recibió las fotos';
  const reuse = reuses(conversation);
  const uploader = (p: MediaFile) => () => uploadMedia(ch, p, photoName(p.mime), 30_000, (why) => { error = why; }, 'la foto');
  // Se suben todas a la vez (la fila de la página las separa) y se conserva el orden del catálogo.
  const ready = (await Promise.all(photos.map(async (file) => ({ file, ...(await contentOf(ch, file, reuse, uploader(file))) })))).filter((x): x is { file: MediaFile; id: string; reused: boolean } => !!x.id);
  if (!ready.length) return { ok: false, error, sent: 0, together: false };
  // WhatsApp solo entrega la primera foto de un mensaje con varias (Pancake lo acepta, pero al cliente le llega una):
  // por eso cada foto va en su mensaje. Solo se mandan juntas si se pide expresamente, para otros canales.
  if (ready.length > 1 && process.env.ATHENA_PHOTOS_TOGETHER === '1') {
    const all = await post(ch, conversation, { action: 'reply_inbox', content_ids: ready.map((x) => x.id) });
    if (all.ok) return { ...all, sent: ready.length, together: true };
  }
  let sent = 0;
  let last: SendResult = { ok: false, error };
  for (const x of ready) {
    last = await sendContent(ch, conversation, x.file, x, uploader(x.file));
    if (last.ok) sent++;
  }
  return sent ? { ok: true, sent, together: false } : { ...last, sent: 0, together: false };
}

/** Responde con una foto: primero se sube a Pancake y después se envía. */
export const replyPhoto = (ch: Channel, conversation: string, mime: string, base64: string): Promise<SendResult> =>
  replyFile(ch, conversation, mime, base64, photoName(mime), 'la foto', 30_000);

// Un video completo en memoria son unos 30 MB entre copias: se carga y se sube uno a la vez, en todas las líneas.
let videoTurn: Promise<unknown> = Promise.resolve();
const oneVideo = <T>(task: () => Promise<T>): Promise<T> => {
  const run = videoTurn.then(task, task);
  videoTurn = run.catch(() => undefined);
  return run;
};

/** Responde con un video (MP4 de hasta 15 MB, que es lo que Pancake recibe). Un video tarda más en subir que una foto. */
export async function replyVideo(ch: Channel, conversation: string, video: MediaFile): Promise<SendResult> {
  let error = 'Pancake no recibió el video';
  const upload = () => oneVideo(() => uploadMedia(ch, video, 'video.mp4', 120_000, (why) => { error = why; }, 'el video'));
  const got = await contentOf(ch, video, reuses(conversation), upload);
  return got.id ? sendContent(ch, conversation, video, { id: got.id, reused: got.reused }, upload) : { ok: false, error };
}

/** Deja como no leída una conversación, por su identificador de Pancake. */
export async function markUnreadId(ch: Channel, conversation: string): Promise<boolean> {
  try {
    const { status, json } = await request(ch, 'POST', `/conversations/${encodeURIComponent(conversation)}/unread`);
    return status === 200 && json?.success !== false;
  } catch {
    return false;
  }
}

/**
 * Le pone a una conversación la etiqueta de Pancake con ese nombre (sin distinguir mayúsculas ni tildes). La etiqueta
 * tiene que existir en la página: no se crea. `false` si no existe o Pancake no respondió.
 */
export async function addTagByName(ch: Channel, conversation: string, name: string): Promise<boolean> {
  const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  try {
    const list = await request(ch, 'GET', '/tags');
    const tags: { id?: unknown; text?: unknown }[] = Array.isArray(list.json?.tags) ? list.json.tags : [];
    const tag = tags.find((t) => typeof t?.text === 'string' && plain(t.text) === plain(name));
    if (list.status !== 200 || tag?.id == null) return false;
    const { status, json } = await request(ch, 'POST', `/conversations/${encodeURIComponent(conversation)}/tags`, { action: 'add', tag_id: String(tag.id) });
    return status === 200 && json?.success !== false;
  } catch {
    return false;
  }
}

/** Deja la conversación como no leída en Pancake, para que el equipo la vea resaltada en su bandeja. `false` si no se pudo. */
export async function markUnread(ch: Channel, phone: string): Promise<boolean> {
  try {
    const { status, json } = await request(ch, 'POST', `/conversations/${encodeURIComponent(conversationId(ch.pageId, phone))}/unread`);
    return status === 200 && json?.success !== false;
  } catch {
    return false;
  }
}

/** Comprueba que la página y el token sirven, sin enviar nada. */
export async function checkConnection(ch: Channel): Promise<{ ok: boolean; error?: string }> {
  try {
    const { status, json } = await request(ch, 'GET', '/users');
    if (status === 200 && json?.success !== false) return { ok: true };
    return { ok: false, error: status === 401 || status === 403 ? 'Pancake no aceptó el token para esa página. Revisa que el token sea de esa misma página.' : `Pancake respondió ${status}. Revisa el identificador de la página.` };
  } catch {
    return { ok: false, error: 'No se pudo conectar con Pancake. Inténtalo de nuevo en un momento.' };
  }
}

export interface RemoteMessage { id: string; text: string; at: Date | null; sender: 'cliente' | 'equipo'; staffName?: string; /** Lo escribió una persona del equipo (no una automatización ni un envío por la API). */ human?: boolean; hasAttachment: boolean; /** Fotos, audios y videos del mensaje, para verlos en el chat del pedido. */ media?: Media[]; /** El mensaje trae una nota de voz o un audio. */ audio?: boolean; /** Enlaces de las fotos que mandó el cliente en este mensaje. */ photos?: string[]; /** Enlace del anuncio desde el que escribió el cliente («fb.me/abc»), si el mensaje llegó por un anuncio. */ adLink?: string }

/** Deja un enlace de anuncio en su forma corta y comparable: «https://fb.me/abc?x=1» → «fb.me/abc». Vacío si no es un enlace. */
export function adLinkOf(raw: unknown): string {
  const m = /(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(\/[^\s?#"'<>]*)?/i.exec(String(raw ?? '').trim());
  if (!m) return '';
  return `${m[1].toLowerCase()}${(m[2] ?? '').replace(/\/+$/, '')}`.slice(0, 200);
}
/** Enlaces de las fotos adjuntas a un mensaje (hasta 4). Solo enlaces https: son los que la IA puede abrir. */
function photosIn(attachments: unknown): string[] {
  if (!Array.isArray(attachments)) return [];
  const out: string[] = [];
  for (const a of attachments as Record<string, any>[]) {
    if (!a || typeof a !== 'object' || !/photo|image/i.test(String(a.type ?? a.mime_type ?? ''))) continue;
    const url = [a.url, a.image_data?.url, a.preview_url].find((u) => typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u));
    if (url && out.length < 4) out.push(String(url).slice(0, 600));
  }
  return out;
}
export interface Media { type: 'audio' | 'image' | 'video'; url?: string; id?: string }
/** Donde Pancake guarda los archivos de los chats. El navegador solo puede abrir los de aquí (ver la política de seguridad en index.ts). */
export const MEDIA_ORIGIN = 'https://content.pancake.vn';
function mediaIn(attachments: unknown): Media[] {
  if (!Array.isArray(attachments)) return [];
  const out: Media[] = [];
  for (const a of attachments as Record<string, any>[]) {
    const kind = String(a?.type ?? a?.mime_type ?? '');
    const type = /audio|voice/i.test(kind) ? 'audio' : /video/i.test(kind) ? 'video' : /photo|image|sticker/i.test(kind) ? 'image' : null;
    const url = [a?.url, a?.image_data?.url].find((u) => typeof u === 'string' && u.startsWith(`${MEDIA_ORIGIN}/`) && !/[\s"'<>]/.test(u));
    if (type && url && out.length < 10) out.push({ type, url: String(url).slice(0, 600) });
  }
  return out;
}
/** El enlace del anuncio entre los adjuntos de un mensaje: el adjunto de tipo anuncio o, si no dice el tipo, un enlace corto de Meta. */
function adLinkIn(attachments: unknown): string {
  if (!Array.isArray(attachments)) return '';
  for (const a of attachments) {
    if (!a || typeof a !== 'object') continue;
    const text = JSON.stringify(a);
    const isAd = /ad_click|referral/i.test(String((a as { type?: unknown }).type ?? ''));
    const short = /https?:\\?\/\\?\/fb\.me\\?\/[\w-]+/i.exec(text)?.[0].replace(/\\/g, '');
    if (short) return adLinkOf(short);
    if (isAd) {
      const url = (a as { url?: unknown; source_url?: unknown }).url ?? (a as { source_url?: unknown }).source_url;
      if (typeof url === 'string' && adLinkOf(url)) return adLinkOf(url);
    }
  }
  return '';
}

/** Un texto como lo deja la lectura de Pancake: sin etiquetas, en un solo renglón y recortado. */
export const flatText = (raw: string) => raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1000);

/** Últimos mensajes de una conversación (hasta 30), del más antiguo al más reciente. `null` si no se pudo consultar. */
export async function listMessages(ch: Channel, conversation: string): Promise<RemoteMessage[] | null> {
  try {
    const { status, json } = await request(ch, 'GET', `/conversations/${encodeURIComponent(conversation)}/messages`);
    if (status !== 200 || !Array.isArray(json?.messages)) return null;
    const out: RemoteMessage[] = [];
    for (const m of json.messages) {
      if (!m?.id) continue;
      const from = m.from ?? {};
      // Lo escribió alguien del equipo, una automatización o la propia página (por ejemplo, los envíos de Hermes).
      const staff = Boolean(from.admin_id || from.uid || from.admin_name || from.is_automated || from.ai_generated) || String(from.id ?? '') === ch.pageId;
      const raw = typeof m.original_message === 'string' && m.original_message ? m.original_message : typeof m.message === 'string' ? m.message : '';
      out.push({
        id: String(m.id).slice(0, 200),
        text: flatText(raw),
        at: parseDate(m.inserted_at),
        sender: staff ? 'equipo' : 'cliente',
        staffName: from.admin_name ? String(from.admin_name).slice(0, 80) : undefined,
        human: staff && Boolean(from.admin_id || from.uid || from.admin_name) && !from.is_automated && !from.ai_generated && !/^public api$/i.test(String(from.admin_name ?? '').trim()),
        hasAttachment: Array.isArray(m.attachments) && m.attachments.length > 0,
        media: mediaIn(m.attachments),
        ...(staff ? {} : { adLink: adLinkIn(m.attachments) || undefined, photos: photosIn(m.attachments) }),
        audio: Array.isArray(m.attachments) && m.attachments.some((a: any) => /audio|voice/i.test(String(a?.type ?? a?.mime_type ?? ''))),
      });
    }
    return out.sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  } catch {
    return null;
  }
}

/** Nombres de las etiquetas activas de un chat, tal como las entrega Pancake (puede traer huecos de etiquetas borradas). */
const tagNames = (tags: unknown): string[] =>
  (Array.isArray(tags) ? tags : []).filter((t: any) => t && typeof t.text === 'string' && !t.is_deactive).map((t: any) => String(t.text).slice(0, 80));

/**
 * Etiquetas que tiene puestas un chat en Pancake (sus nombres). Se busca entre los chats con actividad alrededor de `around`,
 * que es cuando llegó su último mensaje. `null` si Pancake no respondió o el chat no apareció: entonces no se sabe.
 */
export async function conversationTags(ch: Channel, conversation: string, around: Date): Promise<string[] | null> {
  try {
    let last = '';
    for (let page = 0; page < 4; page++) {
      const query = `/conversations?type=INBOX&order_by=updated_at&since=${Math.floor(around.getTime() / 1000) - 300}&until=${Math.ceil(Date.now() / 1000) + 300}${last ? `&last_conversation_id=${encodeURIComponent(last)}` : ''}`;
      const { status, json } = await request(ch, 'GET', query, undefined, baseV2());
      if (status !== 200 || !Array.isArray(json?.conversations)) return null;
      const found = json.conversations.find((c: { id?: unknown }) => String(c?.id ?? '') === conversation);
      if (found) return tagNames(found.tags);
      if (json.conversations.length < 60) break;
      last = String(json.conversations.at(-1)?.id ?? '');
      if (!last) break;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Conversaciones de la bandeja con actividad desde `since`. `null` si Pancake no respondió como se espera
 * (entonces quien llama consulta pedido a pedido).
 */
export async function listUpdatedConversations(ch: Channel, since: Date, until: Date, maxPages = 6): Promise<{ id: string; updatedAt: Date | null; /** Nombres de sus etiquetas, si Pancake las entregó. */ tags?: string[] }[] | null> {
  try {
    const out: { id: string; updatedAt: Date | null; tags?: string[] }[] = [];
    const known = new Set<string>();
    let last = '', top = until, stuck = false;
    for (let page = 0; page < maxPages; page++) {
      const query = `/conversations?type=INBOX&order_by=updated_at&since=${Math.floor(since.getTime() / 1000)}&until=${Math.ceil(top.getTime() / 1000)}${last ? `&last_conversation_id=${encodeURIComponent(last)}` : ''}`;
      const { status, json } = await request(ch, 'GET', query, undefined, baseV2());
      if (status !== 200 || !Array.isArray(json?.conversations)) return null;
      let fresh = 0;
      for (const c of json.conversations) {
        if (!c?.id || known.has(String(c.id))) continue;
        known.add(String(c.id));
        fresh++;
        out.push({ id: String(c.id), updatedAt: parseDate(c.updated_at), ...(Array.isArray(c.tags) ? { tags: tagNames(c.tags) } : {}) });
      }
      if (json.conversations.length < 60) break;
      // Pancake a veces repite la misma página en vez de pasar a la siguiente: entonces se sigue desde la hora del chat más viejo ya visto.
      if (!fresh) {
        const oldest = Math.min(...out.map((c) => c.updatedAt?.getTime() ?? Infinity));
        if (stuck || !Number.isFinite(oldest)) break;
        stuck = true; top = new Date(oldest); last = '';
        continue;
      }
      stuck = false;
      last = String(json.conversations.at(-1)?.id ?? '');
      if (!last) break;
    }
    return out;
  } catch {
    return null;
  }
}
