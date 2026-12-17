// Cómo lee Hermes la respuesta escrita al mensaje de confirmación: un «No, todo está bien» confirma, no cancela.
import { confirmationIntent } from '../../apps/server/src/hermes/bot.ts';

let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { console.log(`${ok ? '✓' : '✗ FAIL'} ${name}`); if (!ok) { failures++; console.log('   ', detail); } };
const cases: [string, string][] = [
  ['No todo está en orden', 'CONFIRMAR'], ['No nada está bien gracias', 'CONFIRMAR'], ['No está BN', 'CONFIRMAR'], ['No hay nada q corregir', 'CONFIRMAR'], ['Sí', 'CONFIRMAR'],
  ['Cancelar', 'CANCELAR'], ['no', 'CANCELAR'], ['No lo quiero', 'CANCELAR'], ['cancelar por favor', 'CANCELAR'],
  ['no, ya no lo quiero', 'CANCELAR'], ['No gracias, ya no', 'CANCELAR'], ['no no lo necesito', 'CANCELAR'], ['No, no la quiero', 'CANCELAR'],
  ['No, ya no lo quiero en esa talla', ''], ['no gracias todo bien', 'CONFIRMAR'],
  ['No es atacó es Santiago perez', ''], ['No la quiero bco XL', ''], ['No agan el pedido porque no tengo para pagar', ''],
];
for (const [t, want] of cases) check(`«${t}» → ${want || 'una persona'}`, confirmationIntent(t) === want, confirmationIntent(t));
console.log(failures ? `\n${failures} FALLOS` : '\nTODO OK');
process.exit(failures ? 1 : 0);
