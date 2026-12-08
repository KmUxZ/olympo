// Athena · qué mensajes del cliente son solo un agradecimiento o un cierre («gracias», «ok», un emoji): después de que
// Athena ya se despidió, esos no se responden otra vez. Lo que pregunta o pide algo sí se responde.
const { isAck } = await import('../../apps/server/src/athena/engine.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

for (const t of ['gracias', 'Gracias!!', 'Muchas graciasss', 'ok', 'Okey', 'listo', 'Vale, gracias', 'Dios le pague', 'bendiciones', '👍', '🙏❤️', 'Mil gracias, feliz día', 'Igualmente']) check(`«${t}» es solo un cierre`, isAck(t), t);
for (const t of ['gracias, y cuánto vale el envío?', 'ok pero quiero otra talla', 'Listo, me mandas la foto', 'eran 3 buzos', '[Foto]', '[Audio]', 'cuánto demora']) check(`«${t}» pide algo: se responde`, !isAck(t), t);

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
