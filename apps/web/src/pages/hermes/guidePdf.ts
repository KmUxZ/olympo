// Hermes · lectura de un PDF de etiquetas en el navegador: el texto de cada página y su foto.
/* eslint-disable @typescript-eslint/no-explicit-any */
const MAX_PHOTO = 480 * 1024;

export async function openPdf(file: File): Promise<any> {
  const url = '/api/hermes/pdfjs/pdf.mjs';
  const lib = await import(/* @vite-ignore */ url);
  lib.GlobalWorkerOptions.workerSrc = '/api/hermes/pdfjs/pdf.worker.mjs';
  return lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), standardFontDataUrl: '/api/hermes/pdfjs/standard_fonts/', verbosity: 0 }).promise;
}

/** Texto de cada página, con los pedazos separados por « | » como los espera el servidor. */
export async function pdfTexts(doc: any): Promise<string[]> {
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((x: { str?: string }) => x.str ?? '').join(' | '));
  }
  return pages;
}

/** Una página como JPG en base64, de menos de 480 KB. */
export async function pdfPhoto(doc: any, page: number): Promise<string> {
  const p = await doc.getPage(page);
  const base = p.getViewport({ scale: 1 });
  for (let side = 1400; side > 600; side = Math.round(side * 0.7)) {
    const viewport = p.getViewport({ scale: side / Math.max(base.width, base.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await p.render({ canvasContext: context, viewport, canvas }).promise;
    for (const quality of [0.85, 0.7, 0.55]) {
      const data = canvas.toDataURL('image/jpeg', quality).split(',')[1] ?? '';
      if (data && data.length * 0.75 <= MAX_PHOTO) return data;
    }
  }
  throw new Error(`No se pudo sacar la foto de la página ${page}.`);
}
