// Athena · qué mensajes del cliente son solo un agradecimiento o un cierre («gracias», «ok», un emoji): después de que
// Athena ya se despidió, esos no se responden otra vez. Lo que pregunta o pide algo sí se responde.
const { isAck, asSeen } = await import('../../apps/server/src/athena/engine.ts');
const { onlyAck } = await import('../../apps/server/src/athena/shadow.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

for (const t of ['gracias', 'Gracias!!', 'Muchas graciasss', 'ok', 'Okey', 'listo', 'Vale, gracias', 'Dios le pague', 'bendiciones', '👍', '🙏❤️', 'Mil gracias, feliz día', 'Igualmente']) check(`«${t}» es solo un cierre`, isAck(t), t);
for (const t of ['gracias, y cuánto vale el envío?', 'ok pero quiero otra talla', 'Listo, me mandas la foto', 'eran 3 buzos', '[Foto]', '[Audio]', 'cuánto demora']) check(`«${t}» pide algo: se responde`, !isAck(t), t);
// Un signo de pregunta suelto es un cliente que espera respuesta, no un agradecimiento (caso real del 26 de diciembre).
for (const t of ['?', '??', '???', '❓', '❔', '⁉️', '¿', '❓🙏', 'ok?', 'Listo?', 'gracias ?']) check(`«${t}» es una pregunta: se responde`, !isAck(t) && !onlyAck(t), t);
for (const t of ['👍', 'ok gracias']) check(`en el barrido, «${t}» sigue sin esperar respuesta`, onlyAck(t), t);

// Lo que el cliente escribió mientras Athena respondía a otra cosa se lee después de esa respuesta.
{
  const at = (s: number) => new Date(1_800_000_000_000 + s * 1000);
  const m = (role: string, body: string, s: number, blind = role === 'athena') => ({ role, body, at: at(s), blind });
  const order = (rows: ReturnType<typeof m>[], until: number) => asSeen(rows, at(until).getTime()).rows.map((r) => r.body).join('|');
  check('la pregunta que se cruzó con la despedida queda de última', order([m('cliente', 'todo perfecto', 0), m('cliente', 'vienen con medias', 9), m('athena', 'con gusto', 9.7)], 0) === 'todo perfecto|con gusto|vienen con medias');
  check('también si se cruzó con las fotos y el texto', order([m('cliente', 'hola', 0), m('cliente', 'envían 6?', 5), m('athena', '[fotos]', 6), m('athena', 'bienvenida', 7)], 0) === 'hola|[fotos]|bienvenida|envían 6?');
  check('un chat normal no cambia de orden', order([m('cliente', 'hola', 0), m('athena', 'bienvenida', 5), m('cliente', 'precio', 20)], 0) === 'hola|bienvenida|precio');
  check('lo que ya respondió una persona, o una indicación del equipo, no se mueve', order([m('cliente', 'hola', 0), m('cliente', 'precio', 5), m('persona', 'vale 10', 8), m('cliente', 'ok', 9)], 0) === 'hola|precio|vale 10|ok' && order([m('cliente', 'hola', 0), m('cliente', 'precio', 5), m('athena', 'por indicación', 8, false), m('cliente', 'ok', 9)], 0) === 'hola|precio|por indicación|ok');
}

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
