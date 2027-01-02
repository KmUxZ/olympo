// Athena · copia liviana de las fotos del catálogo para que la IA las compare con la que mandó el cliente.
// Al cliente le sigue llegando la foto original: esto solo reduce lo que viaja a la IA en cada consulta.
import { db } from '../db/db.ts';
import type { CatalogPhoto } from './brain.ts';

const LONG_SIDE = 768;
const KEEP = 300;
// Una foto guardada no cambia (al reemplazarla queda con otro id), así que su copia sirve mientras el servidor esté encendido.
const light = new Map<string, { mime: string; data: string }>();

async function shrink(mime: string, data: string): Promise<{ mime: string; data: string }> {
  try {
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const img = await loadImage(Buffer.from(data, 'base64'));
    const scale = Math.min(1, LONG_SIDE / Math.max(img.width, img.height));
    const canvas = createCanvas(Math.max(1, Math.round(img.width * scale)), Math.max(1, Math.round(img.height * scale)));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const small = canvas.toBuffer('image/jpeg', 78).toString('base64');
    return small.length < data.length ? { mime: 'image/jpeg', data: small } : { mime, data };
  } catch {
    return { mime, data }; // si no se puede reducir, va la original
  }
}

export async function lightPhotos(companyId: string, photos: { id: string; name: string }[]): Promise<CatalogPhoto[]> {
  const out: CatalogPhoto[] = [];
  for (const p of photos) {
    let copy = light.get(p.id);
    if (!copy) {
      const row = (await db.query<{ mime: string; data: string }>(`SELECT mime, data FROM athena_images WHERE company_id = $1 AND id = $2`, [companyId, p.id])).rows[0];
      if (!row) continue;
      copy = await shrink(row.mime, row.data);
      if (light.size >= KEEP) light.delete(light.keys().next().value!);
      light.set(p.id, copy);
    }
    out.push({ name: p.name, ...copy });
  }
  return out;
}
