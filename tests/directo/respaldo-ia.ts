// Respaldo de la IA: si Anthropic no responde, la misma consulta va a Claude por Amazon Bedrock.
// No sale nada a internet: se simulan las dos respuestas.
process.env.ANTHROPIC_API_KEY = 'sk-ant-prueba';
process.env.AWS_BEARER_TOKEN_BEDROCK = 'clave-bedrock-prueba';
process.env.BEDROCK_REGION = 'us-east-1';
let f = 0;
const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

type Call = { host: string; path: string; body: any; headers: Record<string, string> };
const calls: Call[] = [];
let anthropicStatus = 529;
const reply = (model: string) => ({ id: 'msg_1', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'NO' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  calls.push({ host: url.host, path: url.pathname, body, headers });
  if (url.host === 'api.anthropic.com') {
    if (anthropicStatus !== 200) return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }), { status: anthropicStatus, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(reply(body.model)), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.host === 'bedrock-mantle.us-east-1.api.aws') return new Response(JSON.stringify(reply(body.model)), { status: 200, headers: { 'content-type': 'application/json' } });
  throw new Error('destino inesperado ' + url.host);
}) as typeof fetch;

const { looksLikeComplaint, backupStatus, forBackup } = await import('../../apps/server/src/athena/brain.ts');
const { default: Anthropic } = await import('@anthropic-ai/sdk');
const ai = new Anthropic({ maxRetries: 1 });

// Lo que cambia para Bedrock: modelo con prefijo y sin el respaldo del servidor ni sus betas.
const p = forBackup({ model: 'claude-haiku-5-5', max_tokens: 10, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default', messages: [{ role: 'user', content: 'hola' }] } as never) as any;
check('para Bedrock el modelo lleva «anthropic.» y se quitan betas y fallbacks', p.model === 'anthropic.claude-haiku-5-5' && !('betas' in p) && !('fallbacks' in p) && p.max_tokens === 10, p);

check('el respaldo queda listo con la clave y la región', backupStatus().ready && !backupStatus().active);

// Anthropic sobrecargado (529): responde Bedrock.
let r = await looksLikeComplaint(ai, 'claude-haiku-5-5', [{ who: 'cliente', text: 'hola, ¿cuándo llega?' }]);
const bed = calls.filter((c) => c.host === 'bedrock-mantle.us-east-1.api.aws');
check('con Anthropic caído responde Bedrock', r.complaint === false && bed.length === 1 && calls.some((c) => c.host === 'api.anthropic.com'), calls.map((c) => c.host));
check('a Bedrock va su clave y nunca la de Anthropic', (bed[0]?.headers['x-api-key'] === 'clave-bedrock-prueba' || bed[0]?.headers.authorization === 'Bearer clave-bedrock-prueba') && !JSON.stringify(bed[0]?.headers).includes('sk-ant-prueba'), bed[0]?.headers);
check('a Bedrock va el modelo con prefijo, sin fallbacks, por /anthropic/v1/messages', bed[0]?.body.model === 'anthropic.claude-haiku-5-5' && !('fallbacks' in bed[0].body) && bed[0].path === '/anthropic/v1/messages', bed[0]);
check('el respaldo queda activo unos minutos', backupStatus().active && backupStatus().uses === 1);

// Mientras está activo, va directo a Bedrock sin esperar a Anthropic.
calls.length = 0;
anthropicStatus = 200;
await looksLikeComplaint(ai, 'claude-haiku-5-5', [{ who: 'cliente', text: 'gracias' }]);
check('mientras está activo no se espera a Anthropic', calls.length === 1 && calls[0].host === 'bedrock-mantle.us-east-1.api.aws', calls.map((c) => c.host));

console.log(f ? `\n${f} FALLOS` : '\nTODO OK');
process.exit(f ? 1 : 0);
