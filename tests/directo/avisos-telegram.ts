// Avisos de Athena por Telegram: una línea que deja de leerse, la IA que falla varias veces seguidas, que no se
// repitan mientras sigan igual y que se avise cuando todo vuelve. Telegram es de mentira: un servidor local.
import { createServer } from 'node:http';

const sent: string[] = [];
let telegramUp = true;
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (!telegramUp) { res.writeHead(500); return res.end('{}'); }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { chat_id?: string; text?: string };
    sent.push(`${body.chat_id}|${body.text}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result: {} }));
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
Object.assign(process.env, { TELEGRAM_API_URL: base, TELEGRAM_TOKEN: '123456:tokenDePrueba', TELEGRAM_CHAT: '-100200', ATHENA_STALE_SECONDS: '60' });
delete process.env.TELEGRAM_ALERT_CHAT;

const { db } = await import('../../apps/server/src/db/db.ts');
const alerts = await import('../../apps/server/src/athena/alerts.ts');
const health = await import('../../apps/server/src/athena/health.ts');
const { encryptSecret } = await import('../../apps/server/src/core/secrets.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 500)}`); if (!c) f++; };

const companyId = (await db.query(`SELECT id FROM core_companies ORDER BY created_at LIMIT 1`)).rows[0].id as string;
const lineId = (await db.query(
  `INSERT INTO athena_lines (company_id, name, pancake_page_id, pancake_token, shadow_enabled, live_enabled, shadow_since, shadow_checked_at)
   VALUES ($1, 'Línea de prueba', 'pagina_avisos', $2, true, true, now(), now()) RETURNING id`,
  [companyId, encryptSecret('token-de-prueba')],
)).rows[0].id as string;
const readAgo = (minutes: number) => db.query(`UPDATE athena_lines SET shadow_checked_at = now() - ($2 || ' minutes')::interval WHERE id = $1`, [lineId, String(minutes)]);

// ── Todo bien: no hay nada que avisar ──
check('con todo funcionando no manda nada', (await alerts.checkCompany(companyId)) === 0 && sent.length === 0, sent);

// ── Una línea deja de leerse ──
await readAgo(10);
let n = await alerts.checkCompany(companyId);
check('una línea que deja de leerse avisa por Telegram, sin números de WhatsApp', n === 1 && sent.length === 1 && sent[0].startsWith('-100200|🚨 OLYMPO · Athena') && /Línea de prueba.*sin leerse/.test(sent[0]), sent);
n = await alerts.checkCompany(companyId);
check('no repite el aviso mientras siga igual', n === 0 && sent.length === 1, sent);

// ── La IA empieza a fallar ──
health.noteAI(false, { status: 529 });
health.noteAI(false, { status: 529 });
check('dos fallas seguidas de la IA todavía no son una caída', health.aiAlert() === null);
health.noteAI(false, { status: 529 });
n = await alerts.checkCompany(companyId);
check('a la tercera falla seguida avisa que la IA no responde', n === 1 && sent.length === 2 && /La IA lleva 3 respuestas seguidas fallando.*servicio de la IA/.test(sent[1]), sent);

// ── Vuelve una parte: todavía no es «todo bien» ──
health.noteAI(true);
check('una respuesta buena borra la caída de la IA', health.aiAlert() === null);
await alerts.checkCompany(companyId);
check('mientras la línea siga caída no dice que volvió', sent.length === 2, sent);

// ── Vuelve todo ──
await readAgo(0);
n = await alerts.checkCompany(companyId);
check('cuando todo vuelve, avisa una sola vez que ya está normal', n === 0 && sent.length === 3 && sent[2].startsWith('-100200|✅ OLYMPO · Athena') && /volvió a la normalidad/.test(sent[2]), sent);
await alerts.checkCompany(companyId);
check('y no lo repite', sent.length === 3, sent);

// ── Si Telegram no recibe el aviso, se vuelve a intentar ──
telegramUp = false;
await readAgo(10);
n = await alerts.checkCompany(companyId);
check('si Telegram falla, el aviso no se da por enviado', n === 0 && sent.length === 3, sent);
telegramUp = true;
n = await alerts.checkCompany(companyId);
check('y sale en la siguiente revisión', n === 1 && sent.length === 4, sent);

// ── El saldo de IA ──
{
  const { forgetBalance, balanceOf } = await import('../../apps/server/src/core/ai-balance.ts');
  await readAgo(0);
  await alerts.checkCompany(companyId);
  const review = async () => { forgetBalance(companyId); return alerts.checkCompany(companyId); };
  const spend = (usd: number, ago: string) => db.query(`INSERT INTO athena_ai_spend (company_id, kind, model, cost, usage, created_at) VALUES ($1, 'nota', 'x', $2, '{}'::jsonb, now() - $3::interval)`, [companyId, usd, ago]);
  await spend(100, '20 days');
  await db.query(`INSERT INTO core_ai_topups (company_id, amount_usd, paid_on) VALUES ($1, 50, (now() - interval '10 days')::date)`, [companyId]);
  await spend(14, '1 day');
  let before = sent.length;
  n = await review();
  const b = await balanceOf(companyId);
  check('el saldo cuenta solo lo gastado desde la recarga', b?.leftUsd === 36 && b.perDayUsd === 2 && b.daysLeft === 18, b);
  check('con saldo para muchos días no avisa', n === 0 && sent.length === before, sent.slice(before));
  await spend(21, '1 day');
  n = await review();
  check('cuando quedan 3 días o menos, avisa', n === 1 && /Quedan US\$15\.00 de saldo de IA.*unos 3 días/.test(sent.at(-1) ?? ''), sent.at(-1));
  await db.query(`UPDATE athena_settings SET alert_state = jsonb_set(alert_state, '{saldo:bajo}', to_jsonb((now() - interval '5 hours')::text)) WHERE company_id = $1`, [companyId]);
  check('el aviso de saldo no se repite a las pocas horas', (await review()) === 0);
  await spend(18, '1 hour');
  n = await review();
  check('cuando se acaba, avisa y dice cuánto va de más', n === 1 && /Se acabó el saldo de IA \(va US\$3\.00 por encima/.test(sent.at(-1) ?? ''), sent.at(-1));
  await db.query(`INSERT INTO core_ai_topups (company_id, amount_usd, paid_on) VALUES ($1, 200, now()::date)`, [companyId]);
  before = sent.length;
  n = await review();
  check('al recargar deja de avisar', n === 0 && sent.length === before, sent.slice(before));
  await db.query(`INSERT INTO core_ai_keys (company_id, api_key, status) VALUES ($1, 'cifrada', 'La cuenta de Anthropic de esta empresa se quedó sin créditos.') ON CONFLICT (company_id) DO UPDATE SET api_key = 'cifrada', status = EXCLUDED.status`, [companyId]);
  n = await review();
  check('si Anthropic rechaza la llave por falta de créditos, avisa de una', n === 1 && /sin créditos.*hay que recargar/.test(sent.at(-1) ?? ''), sent.at(-1));
}

// ── Un chat aparte para los avisos ──
process.env.TELEGRAM_ALERT_CHAT = '777888';
check('con TELEGRAM_ALERT_CHAT los avisos van a ese chat', alerts.telegramTarget()?.chat === '777888' && (await alerts.notifyTelegram('prueba')) && sent.at(-1) === '777888|prueba', sent.at(-1));
process.env.TELEGRAM_TOKEN = '';
check('sin el token de Telegram queda apagado sin romper nada', alerts.telegramTarget() === null && (await alerts.notifyTelegram('x')) === false && (await alerts.checkCompany(companyId)) === 0);

server.close();
console.log(f ? `\n${f} FALLOS` : '\nTODO OK');
process.exit(f ? 1 : 0);
