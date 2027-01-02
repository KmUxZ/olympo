import { existsSync } from 'node:fs';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { config } from './config.ts';
import { asScreenRequest, db } from './db/db.ts';
import { clientIp, HttpError } from './core/http.ts';
import { authRoutes } from './core/auth.routes.ts';
import { adminRoutes } from './core/admin.routes.ts';
import { platformRoutes } from './core/platform.routes.ts';
import { catalogRoutes } from './argos/catalog.routes.ts';
import { shiftRoutes } from './argos/shifts.routes.ts';
import { dashboardRoutes } from './argos/dashboard.routes.ts';
import { incidentRoutes } from './argos/incidents.routes.ts';
import { alarmRoutes } from './argos/alarms.ts';
import { reportRoutes } from './argos/reports.routes.ts';
import { agendaRoutes } from './argos/agenda.routes.ts';
import { messageRoutes } from './argos/messages.routes.ts';
import { coachingRoutes } from './argos/coaching.routes.ts';
import { qualityRoutes } from './argos/quality.routes.ts';
import { notificationRoutes } from './argos/notifications.routes.ts';
import { rosterRoutes } from './argos/roster.ts';
import { extensionRoutes } from './argos/extension.routes.ts';
import { hermesRoutes } from './hermes/routes.ts';
import { noticeRoutes } from './hermes/notices.ts';
import { guideSendRoutes } from './hermes/guide-send.ts';
import { returnRoutes } from './hermes/returns.ts';
import { channelRoutes } from './hermes/channel.routes.ts';
import { operatorRoutes } from './hermes/operators.routes.ts';
import { trackRoutes } from './hermes/track.routes.ts';
import { logighoRoutes } from './hermes/logigho.routes.ts';
import { officeRoutes } from './hermes/office.routes.ts';
import { exportRoutes } from './hermes/export.routes.ts';
import { athenaRoutes } from './athena/routes.ts';
import { athenaInboxRoutes } from './athena/inbox.routes.ts';
import { zeusRoutes } from './zeus/routes.ts';
import { mcpRoutes } from './mcp/routes.ts';
import { MEDIA_ORIGIN } from './hermes/pancake.ts';
import { startJobs } from './argos/jobs.ts';

// En producción el servidor está detrás del proxy del hosting: se confía en él para conocer la IP y el protocolo reales.
// Las direcciones de los webhooks y de los enlaces de guía llevan una clave secreta: en los registros se oculta.
const hideKeys = (url: string) => url.replace(/(\/webhook\/[a-z]+\/|\/g\/)[^/?#]+/gi, '$1***');
const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL ?? 'info',
    serializers: {
      req: (req) => ({ method: req.method, url: hideKeys(req.url), host: req.headers?.host, remoteAddress: clientIp(req) }),
    },
  },
  bodyLimit: 1_048_576,
  trustProxy: config.cookieSecure,
});
await app.register(cookie);

// Cabeceras de seguridad en todas las respuestas.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  // Las fotos y audios de los chats de Hermes se abren directo de donde Pancake los guarda.
  `img-src 'self' data: blob: ${MEDIA_ORIGIN}`,
  `media-src 'self' blob: ${MEDIA_ORIGIN}`,
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
// Todo lo que pide una pantalla usa las conexiones reservadas para pantallas (ver db.ts).
// Los avisos que mandan Pancake y los operadores son trabajo de fondo: van por las conexiones generales.
app.addHook('onRequest', (req, _reply, done) => (req.url.includes('/webhook/') ? done() : asScreenRequest(done)));
app.addHook('onSend', async (req, reply) => {
  reply.header('x-content-type-options', 'nosniff');
  reply.header('x-frame-options', 'DENY');
  reply.header('referrer-policy', 'strict-origin-when-cross-origin');
  reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  reply.header('cross-origin-opener-policy', 'same-origin');
  reply.header('content-security-policy', CSP);
  if (config.cookieSecure) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
  // Las respuestas de la API llevan datos de personas: no se guardan en cachés.
  if (req.url.startsWith('/api/') && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
});

app.setErrorHandler((err, req, reply) => {
  if (err instanceof HttpError) return reply.status(err.status).send({ error: { code: err.code, message: err.message } });
  const status = (err as { statusCode?: number }).statusCode;
  if (status && status >= 400 && status < 500) return reply.status(status).send({ error: { code: 'solicitud_invalida', message: 'Solicitud no válida.' } });
  req.log.error(err);
  return reply.status(500).send({ error: { code: 'error_interno', message: 'Ocurrió un error inesperado. Inténtalo de nuevo.' } });
});

app.get('/api/health', async () => ({ ok: true, serverTime: new Date() }));

// Plataforma compartida (core) y módulos de producto. Zeus, Athena y Hermes se registrarán aquí como módulos hermanos.
authRoutes(app);
adminRoutes(app);
platformRoutes(app);
catalogRoutes(app);
shiftRoutes(app);
dashboardRoutes(app);
incidentRoutes(app);
alarmRoutes(app);
reportRoutes(app);
agendaRoutes(app);
messageRoutes(app);
coachingRoutes(app);
qualityRoutes(app);
notificationRoutes(app);
extensionRoutes(app);
rosterRoutes(app);
hermesRoutes(app);
noticeRoutes(app);
guideSendRoutes(app);
returnRoutes(app);
channelRoutes(app);
operatorRoutes(app);
trackRoutes(app);
logighoRoutes(app);
officeRoutes(app);
exportRoutes(app);
athenaRoutes(app);
athenaInboxRoutes(app);
zeusRoutes(app);
mcpRoutes(app);

// En producción el servidor entrega también la plataforma web ya compilada.
if (existsSync(config.webDist)) {
  const { default: fastifyStatic } = await import('@fastify/static');
  await app.register(fastifyStatic, { root: config.webDist });
  app.setNotFoundHandler((req, reply) => {
    // Claude y Codex buscan en /.well-known cómo entrar: sin esto recibirían la página web en vez de un «no existe».
    if (/^\/(api|mcp|\.well-known)(\/|\?|$)/.test(req.url)) return reply.status(404).send({ error: { code: 'no_encontrado', message: 'Ruta no encontrada.' } });
    return reply.sendFile('index.html');
  });
}

const stopJobs = startJobs(app.log);
await app.listen({ port: config.port, host: config.host });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    stopJobs();
    await app.close();
    await db.close();
    process.exit(0);
  });
}
