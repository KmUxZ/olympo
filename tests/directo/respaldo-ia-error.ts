// Un error que es culpa de la consulta (400) no se manda al respaldo; y sin clave de Bedrock no hay respaldo.
process.env.ANTHROPIC_API_KEY = 'sk-ant-prueba';
process.env.AWS_BEARER_TOKEN_BEDROCK = 'clave-bedrock-prueba';
process.env.BEDROCK_REGION = 'us-east-1';
let f = 0;
const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };
const hosts: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  hosts.push(url.host);
  return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'mala' } }), { status: 400, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;
const { looksLikeComplaint, backupStatus } = await import('../../apps/server/src/athena/brain.ts');
const { default: Anthropic } = await import('@anthropic-ai/sdk');
const ai = new Anthropic({ maxRetries: 1 });
let failed = false;
try { await looksLikeComplaint(ai, 'claude-haiku-5-5', [{ who: 'cliente', text: 'hola' }]); } catch { failed = true; }
check('un 400 de Anthropic no se manda a Bedrock', failed && hosts.every((h) => h === 'api.anthropic.com') && !backupStatus().active, hosts);
console.log(f ? `\n${f} FALLOS` : '\nTODO OK');
process.exit(f ? 1 : 0);
