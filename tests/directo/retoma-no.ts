// Retomas: si el cliente ya dijo que no, no se le insiste.
const { declined } = await import('../../apps/server/src/athena/followups.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };
for (const no of ['A verdad. Entonces no gracias', 'No gracias', 'no me interesa', 'Por ahora no', 'ya no lo quiero', 'Mejor no 🙏', 'no estoy interesada', 'NO, GRACIAS!'])
  check(`«${no}» cuenta como un no`, declined(no));
for (const si of ['no sé, cuánto vale?', 'no tengo whatsapp en ese número', 'si gracias', 'gracias', 'no hay problema, mándamelo', 'cuanto vale el envio', ''])
  check(`«${si}» no cuenta como un no`, !declined(si));
console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
