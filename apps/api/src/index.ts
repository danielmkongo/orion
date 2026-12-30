import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocketPlugin from '@fastify/websocket';
import { Server as SocketIOServer } from 'socket.io';
import { config } from './config/index.js';
import { connectMongoDB } from './db/mongoose.js';
import { realtimeService } from './services/realtime.service.js';
import { mqttService } from './services/mqtt.service.js';
import { registerDeviceWs } from './services/device-ws.service.js';
import { startTcpServer } from './services/tcp.service.js';
import { startOfflineMonitor } from './services/offline-monitor.service.js';
import { demoService } from './services/demo.service.js';
import { startUdpServer } from './services/udp.service.js';
import { authRoutes } from './routes/auth.routes.js';
import { deviceRoutes } from './routes/device.routes.js';
import { telemetryRoutes } from './routes/telemetry.routes.js';
import { commandRoutes } from './routes/command.routes.js';
import { alertRoutes } from './routes/alert.routes.js';
import { dashboardRoutes } from './routes/dashboard.routes.js';
import { rulesRoutes } from './routes/rules.routes.js';
import { usersRoutes } from './routes/users.routes.js';
import { otaRoutes, UPLOADS_DIR } from './routes/ota.routes.js';
import { orgRoutes } from './routes/org.routes.js';
import { geofenceRoutes } from './routes/geofence.routes.js';
import { viewRoutes } from './routes/view.routes.js';
import { shareRoutes } from './routes/share.routes.js';
import { pageRoutes } from './routes/page.routes.js';
import { exportRoutes } from './routes/export.routes.js';
import { aiRoutes } from './routes/ai.routes.js';
import { insightsRoutes } from './routes/insights.routes.js';
import { generatedCodeRoutes } from './routes/generated-code.routes.js';
import { platformRoutes } from './routes/platform.routes.js';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import mongoose from 'mongoose';
import { hasUnsafeKeys } from './lib/input.js';
import multipart from '@fastify/multipart';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'path';
import { createServer } from 'node:http';

const app = Fastify({
  logger: {
    transport: config.env === 'development' ? { target: 'pino-pretty' } : undefined,
    level: config.env === 'development' ? 'debug' : 'info',
    // Device keys travel in query strings; keep them out of the log.
    serializers: {
      req: (req: any) => ({ method: req.method, url: String(req.url).replace(/(apiKey|api_key|token)=[^&]+/gi, '$1=…'), ip: req.ip }),
    },
  },
  trustProxy: config.trustProxy,
  bodyLimit: 2 * 1024 * 1024,
});

async function bootstrap() {
  // Override JSON content-type parser to capture the raw body string on every request.
  // Lets us log the exact bytes the device sent — including malformed JSON that would otherwise be rejected
  // by Fastify before the route handler runs (used by /telemetry/ingest-log for device debugging).
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req: any, body: string, done) => {
    req.rawBody = body;
    if (!body) return done(null, {});
    try {
      const parsed = JSON.parse(body);
      done(null, parsed);
    } catch (err) {
      (err as any).statusCode = 400;
      done(err as Error, undefined);
    }
  });

  await app.register(helmet, {
    // This server only answers with data; pages come from the web container, which has its own policy.
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-site' },
    hsts: config.isProduction,
  });
  await app.register(rateLimit, { max: config.rateLimit.api, timeWindow: '1 minute' });

  // Stop MongoDB operators and prototype keys at the door, for every route.
  app.addHook('preValidation', async (req, reply) => {
    if (hasUnsafeKeys(req.body) || hasUnsafeKeys(req.query)) return reply.code(400).send({ error: 'Invalid field name' });
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof mongoose.Error.CastError || err instanceof mongoose.Error.ValidationError) {
      return reply.code(400).send({ error: err instanceof mongoose.Error.CastError ? `Invalid ${err.path}` : err.message });
    }
    if (err?.code === 11000) return reply.code(409).send({ error: 'That already exists' });
    const status = err.statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: err.message });
    req.log.error({ err }, 'Request failed');
    return reply.code(500).send({ error: 'Something went wrong on our side' });
  });

  // Multipart (OTA uploads)
  await app.register(multipart, { limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 20 }, throwFileSizeLimit: false });

  // Uploaded firmware. Always a download, never a page: a file must not run in a visitor's browser.
  app.get('/uploads/firmware/:file', async (req, reply) => {
    const { file } = req.params as { file: string };
    if (!/^[\w-]+\.\w{1,8}$/.test(file)) return reply.code(404).send({ error: 'Not found' });
    const full = path.join(UPLOADS_DIR, file);
    const info = await stat(full).catch(() => null);
    if (!info?.isFile()) return reply.code(404).send({ error: 'Not found' });
    return reply
      .headers({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment', 'Content-Length': info.size })
      .send(createReadStream(full));
  });

  // CORS — browsers must match allowed origins; device firmware (no Origin header) is always allowed
  await app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true); // firmware, curl, modem — no Origin header
      cb(null, config.corsOrigins.includes(origin.replace(/\/$/, '')));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  // The plugin claims every upgrade on the server it is given, which would cut off Socket.IO.
  // Hand it a private server object and pass on only device connections.
  const deviceUpgrades = createServer();
  app.server.on('upgrade', (req, socket, head) => {
    const path = req.url?.split('?')[0];
    if (path === '/ws') deviceUpgrades.emit('upgrade', req, socket, head);
    else if (!path?.startsWith('/socket.io')) socket.destroy();
  });
  await app.register(websocketPlugin, { options: { maxPayload: 2 * 1024 * 1024, server: deviceUpgrades } });

  // Device-facing WebSocket at /ws?apiKey=…
  await registerDeviceWs(app);

  // REST routes under /api/v1
  const prefix = '/api/v1';
  await app.register(async api => {
    await api.register(authRoutes);
    await api.register(deviceRoutes);
    await api.register(telemetryRoutes);
    await api.register(commandRoutes);
    await api.register(alertRoutes);
    await api.register(dashboardRoutes);
    await api.register(rulesRoutes);
    await api.register(usersRoutes);
    await api.register(otaRoutes);
    await api.register(orgRoutes);
    await api.register(geofenceRoutes);
    await api.register(viewRoutes);
    await api.register(shareRoutes);
    await api.register(pageRoutes);
    await api.register(exportRoutes);
    await api.register(aiRoutes);
    await api.register(insightsRoutes);
    await api.register(generatedCodeRoutes);
    await api.register(platformRoutes);
  }, { prefix });

  // Health check
  app.get('/health', async (_req, reply) => {
    const ok = mongoose.connection.readyState === 1;
    return reply.code(ok ? 200 : 503).send({ status: ok ? 'ok' : 'degraded', timestamp: new Date().toISOString(), service: 'orion-api' });
  });

  // Connect databases
  await connectMongoDB();

  // Attach Socket.IO for dashboard real-time updates
  const io = new SocketIOServer(app.server, {
    cors: {
      origin: [...config.corsOrigins],
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    path: '/socket.io',
  });
  realtimeService.setIO(io);

  await app.listen({ port: config.port, host: config.host });
  console.log(`\n🚀 Orion API running at http://${config.host}:${config.port}`);
  console.log(`📡 Socket.IO (dashboard) at ws://${config.host}:${config.port}/socket.io`);
  console.log(`🔗 Device WebSocket at ws://${config.host}:${config.port}/ws`);

  // MQTT bridge
  mqttService.start();

  if (config.enableRawProtocols) {
    startTcpServer();
    startUdpServer();
    try {
      const { startCoapServer } = await import('./services/coap.service.js');
      startCoapServer();
    } catch (err: any) {
      console.warn('⚠️  CoAP disabled:', err.message);
    }
  }

  startOfflineMonitor();
  demoService.start().catch(err => console.error('[demo] not started:', err.message));

  console.log(`🌍 Environment: ${config.env}\n`);
}

// Finish what is in flight when the container is replaced.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    demoService.stop();
    setTimeout(() => process.exit(1), 10_000).unref();
    app.close().then(() => mongoose.disconnect()).then(() => process.exit(0), () => process.exit(1));
  });
}

bootstrap().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
