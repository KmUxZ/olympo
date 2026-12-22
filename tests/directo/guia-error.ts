// Una etiqueta que la transportadora guardó cuando estaba caída trae su página de «Service Unavailable» en vez de la guía.
// Hermes tiene que reconocerla para no imprimirla ni mandarla de foto, y pedir la etiqueta otra vez.
import { readFileSync } from 'node:fs';
import { isErrorPagePdf } from '../../apps/server/src/hermes/guide-image.ts';

let fails = 0;
const check = (what: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? '✓' : '✗ FAIL'} ${what}${ok || detail === undefined ? '' : ` → ${JSON.stringify(detail)}`}`);
  if (!ok) fails++;
};

const errorPage = readFileSync(new URL('../fixtures/guia-error-503.pdf', import.meta.url));
const guide = readFileSync(new URL('../fixtures/guia-prueba.pdf', import.meta.url));
check('la página «Service Unavailable / HTTP Error 503» guardada como PDF se reconoce como error', await isErrorPagePdf(errorPage));
check('una guía de verdad no se toma por error', !(await isErrorPagePdf(guide)));
check('algo que no abre como PDF no se toma por error (lo decide quien lo baja)', !(await isErrorPagePdf(Buffer.from('no es un pdf'))));

if (fails) { console.log(`\n${fails} comprobación(es) fallaron`); process.exit(1); }
console.log('\nTODO OK');
