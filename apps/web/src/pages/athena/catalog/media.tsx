// Athena · catálogo: fotos y videos de un producto. Se guardan al instante, sin pasar por el botón Guardar de la ficha.
import { useState } from 'react';
import { api } from '../../../lib/api';
import { ErrorNote } from '../../../components/ui';
import type { Product } from './types';

/** Reduce la foto en el navegador antes de subirla: lado mayor de 1280 px, JPEG. Así pesa poco y carga rápido en el chat. */
export async function shrink(file: File): Promise<{ mime: string; data: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  // Pancake recibe imágenes de hasta 500 KB: en base64 son unas 660.000 letras.
  for (const quality of [0.82, 0.7, 0.55, 0.4]) {
    const data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
    if (data.length <= 660_000) return { mime: 'image/jpeg', data };
  }
  throw new Error('La foto es demasiado grande incluso reducida. Prueba con otra.');
}

/** Lee un archivo y lo devuelve en base64, sin el encabezado «data:». */
const fileBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
  reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
  reader.readAsDataURL(file);
});

/** Videos que Athena le envía al cliente junto con las fotos del producto. */
export function ProductVideos({ product, onChanged }: { product: Product; onChanged: () => Promise<void> }) {
  const [ids, setIds] = useState(product.videos ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const MAX = 2, MAX_MB = 15;

  async function add(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.type !== 'video/mp4') return setError(`«${file.name}» no es un video MP4. Guárdalo o expórtalo como MP4 y vuelve a subirlo.`);
    if (file.size > MAX_MB * 1024 * 1024) return setError(`«${file.name}» pesa ${(file.size / 1024 / 1024).toFixed(1)} MB y el máximo es ${MAX_MB} MB. Recórtalo o bájale la calidad.`);
    setBusy(true);
    try {
      const res = await api<{ id: string }>('POST', `/api/athena/products/${product.id}/videos`, { mime: 'video/mp4', data: await fileBase64(file) });
      setIds([...ids, res.id]);
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function drop(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api('DELETE', `/api/athena/videos/${id}`);
      setIds(ids.filter((x) => x !== id));
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="field" role="group" aria-label="Videos del producto">
      <span>{`Videos (${ids.length} de ${MAX})`}</span>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 8 }}>
        {ids.map((id) => (
          <div key={id} style={{ position: 'relative' }}>
            <video src={`/api/athena/videos/${id}`} controls preload="metadata" aria-label="Video del producto" style={{ width: '100%', borderRadius: 8, display: 'block', background: '#000' }} />
            <button type="button" className="btn sm" disabled={busy} onClick={() => void drop(id)} aria-label="Quitar video" style={{ position: 'absolute', top: 4, right: 4, padding: '0 6px', lineHeight: '20px' }}>×</button>
          </div>
        ))}
      </div>
      {ids.length < MAX && (
        <label className="btn sm" style={{ marginTop: 8, display: 'inline-block', cursor: busy ? 'wait' : 'pointer' }}>
          {busy ? 'Subiendo…' : 'Añadir video'}
          <input type="file" accept="video/mp4" className="sr-only" disabled={busy} onChange={(e) => { void add(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      )}
      <span className="hint">En MP4 y de hasta {MAX_MB} MB cada uno. Athena los envía después de las fotos cuando el cliente pregunta por este producto. Se guardan al instante, sin necesidad de pulsar Guardar.</span>
      <ErrorNote error={error} />
    </div>
  );
}

/** Fotos que Athena le envía al cliente cuando pregunta por el producto. */
export function ProductPhotos({ product, onChanged }: { product: Product; onChanged: () => Promise<void> }) {
  const [ids, setIds] = useState(product.images);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const MAX = 35;

  async function add(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setError(null);
    try {
      let current = ids;
      for (const file of [...files].slice(0, MAX - ids.length)) {
        if (!file.type.startsWith('image/')) throw new Error(`«${file.name}» no es una imagen.`);
        const res = await api<{ id: string }>('POST', `/api/athena/products/${product.id}/images`, await shrink(file));
        current = [...current, res.id];
        setIds(current);
      }
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function drop(id: string) {
    setBusy(true);
    setError(null);
    try {
      await api('DELETE', `/api/athena/images/${id}`);
      setIds(ids.filter((x) => x !== id));
      await onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    // No es un <Field>: ese componente es una etiqueta, y un clic en cualquier parte activaría el primer botón de quitar.
    <div className="field" role="group" aria-label="Fotos del producto">
      <span>{`Fotos (${ids.length} de ${MAX})`}</span>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(88px, 1fr))', gap: 8 }}>
        {ids.map((id) => (
          <div key={id} style={{ position: 'relative' }}>
            <img src={`/api/athena/images/${id}`} alt="Foto del producto" style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 8, display: 'block' }} />
            <button type="button" className="btn sm" disabled={busy} onClick={() => void drop(id)} aria-label="Quitar foto" style={{ position: 'absolute', top: 4, right: 4, padding: '0 6px', lineHeight: '20px' }}>×</button>
          </div>
        ))}
      </div>
      {ids.length < MAX && (
        <label className="btn sm" style={{ marginTop: 8, display: 'inline-block', cursor: busy ? 'wait' : 'pointer' }}>
          {busy ? 'Subiendo…' : 'Añadir fotos'}
          <input type="file" accept="image/*" multiple className="sr-only" disabled={busy} onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />
        </label>
      )}
      <span className="hint">Athena las envía cuando el cliente pregunta por este producto. Se guardan al instante, sin necesidad de pulsar Guardar.</span>
      <ErrorNote error={error} />
    </div>
  );
}
