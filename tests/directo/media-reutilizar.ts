// Fotos y videos del catálogo: se suben una vez y se reutilizan, se renuevan si Pancake los rechaza, y los videos van de a uno. Pancake es de mentira.
import { createServer } from 'node:http';

let uploads = 0, serial = 0, now = 0, most = 0, slow = 0, sendMode: 'ok' | 'vencido' | 'caido' = 'ok';
const sends: string[] = [], dead = new Set<string>();
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', async () => {
    const reply = (o: object, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url!.includes('/upload_contents')) {
      uploads++; const id = `c${++serial}`;
      now++; most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, slow));
      now--;
      return reply({ success: true, id });
    }
    const id = JSON.parse(Buffer.concat(chunks).toString()).content_ids[0];
    sends.push(id);
    if (sendMode === 'caido') return reply({}, 500);
    if (dead.has(id)) return reply({ success: false, message_code: 'invalid_upload' });
    reply({ success: true, id: `m${sends.length}` });
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
process.env.PANCAKE_API_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const pancake = await import('../../apps/server/src/hermes/pancake.ts');

let fails = 0;
const check = (name: string, ok: boolean, got?: unknown) => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ' ' + JSON.stringify(got)}`); if (!ok) fails++; };
const reset = () => { uploads = 0; sends.length = 0; most = 0; loads = 0; };
let loads = 0;
const file = (id: string, mime = 'image/jpeg') => ({ id, mime, load: async () => { loads++; return 'QUJD'; } });
const ch = { pageId: 'waba_1', token: 't' } as never, ch2 = { pageId: 'waba_2', token: 't' } as never;
const A = 'waba_1_573001112233', B = 'waba_1_573009998877';
const pics = [file('f1'), file('f2')];

await pancake.replyPhotos(ch, A, pics); await pancake.replyPhotos(ch, A, pics);
check('apagado, cada envío sube sus fotos como hasta ahora', uploads === 4 && sends.length === 4, { uploads, sends });

process.env.ATHENA_MEDIA_REUSE = '3001112233'; reset();
await pancake.replyPhotos(ch, A, pics); const again = await pancake.replyPhotos(ch, A, pics);
check('con el celular de prueba, las fotos se suben una vez y salen las dos veces en orden', uploads === 2 && loads === 2 && again.sent === 2 && sends[2] === sends[0] && sends[3] === sends[1], { uploads, loads, sends });
await pancake.replyPhotos(ch, B, pics);
check('los demás chats siguen subiendo las suyas', uploads === 4, uploads);

process.env.ATHENA_MEDIA_REUSE = 'todos'; reset();
await pancake.replyPhotos(ch2, 'waba_2_573001112233', pics);
check('cada línea tiene su propio archivo', uploads === 2, uploads);

reset(); await pancake.replyPhotos(ch, A, pics);
for (const id of sends) dead.add(id);
reset(); const revived = await pancake.replyPhotos(ch, A, pics);
check('si Pancake rechaza el reutilizado, se sube de nuevo y sale', revived.sent === 2 && uploads === 2 && sends.length === 4, { revived, uploads, sends });

reset(); sendMode = 'caido';
const down = await pancake.replyPhotos(ch, A, [pics[0]]);
check('si Pancake está caído no se repite el envío, para no mandarlo doble', !down.ok && sends.length === 1 && uploads === 0, { down, sends });
sendMode = 'ok';

process.env.ATHENA_MEDIA_REUSE_MS = '1'; await new Promise((r) => setTimeout(r, 5)); reset();
await pancake.replyPhotos(ch, A, [pics[0]]);
check('pasado el plazo se renueva', uploads === 1, uploads);
delete process.env.ATHENA_MEDIA_REUSE_MS;

reset(); slow = 60;
const many = await Promise.all([A, B, 'waba_1_573005556677'].map((c) => pancake.replyVideo(ch, c, file('v1', 'video/mp4'))));
check('tres clientes piden el mismo video a la vez: se sube una sola vez', uploads === 1 && many.every((x) => x.ok), { uploads, many });

process.env.ATHENA_MEDIA_REUSE = ''; reset();
await Promise.all([pancake.replyVideo(ch, A, file('v2', 'video/mp4')), pancake.replyVideo(ch2, B, file('v3', 'video/mp4')), pancake.replyVideo(ch, B, file('v2', 'video/mp4'))]);
check('los videos se cargan y suben de a uno, también entre líneas', uploads === 3 && most === 1, { uploads, most });
const gone = await pancake.replyVideo(ch, A, { id: 'v9', mime: 'video/mp4', load: async () => null });
check('un video borrado no frena la fila', !gone.ok && (await pancake.replyVideo(ch, A, file('v2', 'video/mp4'))).ok, gone);

server.close();
console.log(fails ? `FALLARON ${fails}` : 'TODO OK');
process.exit(fails ? 1 : 0);
