import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { telemetryService } from '../services/telemetry.service.js';
import { deviceService } from '../services/device.service.js';
import { ingestFromDevice } from '../services/ingest.service.js';
import { commandService } from '../services/command.service.js';
import { authenticateDevice, deviceKey, requirePermission } from '../middleware/auth.js';
import { IngestLog } from '../models/IngestLog.js';
import { shortenSamples } from '../services/wave.service.js';
import { config } from '../config/index.js';
import { clampInt, isFieldKey, isObjectId, maskKey } from '../lib/input.js';

const LOG_BODY_LIMIT = 15_000;

/** Record what a known device sent, for the "Raw payloads" panel. Keys are masked before storage. */
async function logIngest(req: FastifyRequest, reply: FastifyReply) {
  const key = deviceKey(req);
  const device = (req as any).device ?? (key ? await deviceService.getByApiKey(key) : null);
  if (!device) return; // unknown senders would only fill the database

  const hide = (text: string) => (key ? text.split(key).join(maskKey(key)) : text);
  const raw = ((req as any).rawBody as string | undefined) ?? null;
  const parsed = req.body && typeof req.body === 'object' ? { ...(req.body as Record<string, unknown>) } : null;
  if (parsed && typeof parsed.api_key === 'string') parsed.api_key = maskKey(parsed.api_key);

  const shown = parsed && shortenSamples(parsed);

  await IngestLog.create({
    deviceId: device._id,
    orgId: device.orgId,
    apiKey: key ? maskKey(key) : null,
    status: reply.statusCode,
    contentType: req.headers['content-type'] ?? null,
    contentLength: Number(req.headers['content-length']) || null,
    rawBody: raw ? hide(raw.length > LOG_BODY_LIMIT ? `${raw.slice(0, LOG_BODY_LIMIT)}…[truncated ${raw.length - LOG_BODY_LIMIT}B]` : raw) : null,
    parsedBody: shown,
    parseError: reply.statusCode === 400 && !parsed && raw ? 'Body parse failed (malformed JSON)' : null,
    responseError: null,
    ip: req.ip,
    userAgent: req.headers['user-agent'] ?? null,
  });
}

export async function telemetryRoutes(app: FastifyInstance) {
  app.addHook('onResponse', async (req, reply) => {
    if (req.method !== 'POST' || !req.url.split('?')[0].endsWith('/telemetry/ingest')) return;
    // Logging must never break ingest itself.
    await logIngest(req, reply).catch(err => req.log.warn({ err }, 'IngestLog write failed'));
  });

  // Key accepted as: X-API-Key header, ?apiKey= query parameter, or api_key in the JSON body
  app.post('/telemetry/ingest', {
    config: { rateLimit: { max: config.rateLimit.ingest, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => deviceKey(req) ?? req.ip } },
  }, async (req, reply) => {
    const device = await authenticateDevice(req, reply);
    if (!device) return reply;
    (req as any).device = device;

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    const timestamp = await ingestFromDevice(device, body);
    if (!timestamp) await deviceService.markSeen(String(device._id)); // empty message = heartbeat

    const ts = timestamp ?? new Date().toISOString();
    if (device.meta?.channelConfig?.cmdMode === 'response') {
      const [command] = await commandService.getPending(String(device._id));
      if (command) return reply.send({ ok: true, ts, command });
    }
    return reply.send({ ok: true, ts });
  });

  const read = { preHandler: requirePermission('telemetry:read') };

  app.get('/telemetry', read, async (req, reply) => {
    const q = req.query as any;
    const docs = await telemetryService.query(req.user.orgId, {
      deviceId: q.deviceId, from: q.from, to: q.to, limit: q.limit, offset: q.offset,
    });
    return reply.send({ data: docs, count: docs.length });
  });

  /** Chart data: several fields at once, grouped to fit, with min/max per group and real-UTC times. */
  app.get('/telemetry/timeseries', read, async (req, reply) => {
    const q = req.query as any;
    const fields = String(q.fields ?? '').split(',').map(s => s.trim()).filter(isFieldKey);
    if (!isObjectId(q.deviceId) || !fields.length) return reply.code(400).send({ error: 'deviceId and fields required' });
    const result = await telemetryService.timeseries(q.deviceId, req.user.orgId, fields, { from: q.from, to: q.to, points: q.points });
    if (!result) return reply.code(404).send({ error: 'Device not found' });
    return reply.send(result);
  });

  /** For analysis: every reading, and fast samples at full speed. */
  app.get('/telemetry/raw', read, async (req, reply) => {
    const q = req.query as any;
    const fields = String(q.fields ?? '').split(',').map(s => s.trim()).filter(isFieldKey);
    if (!isObjectId(q.deviceId) || !fields.length) return reply.code(400).send({ error: 'deviceId and fields required' });
    const result = await telemetryService.raw(q.deviceId, req.user.orgId, fields, { from: q.from, to: q.to, max: q.max });
    return result ? reply.send(result) : reply.code(404).send({ error: 'Device not found' });
  });

  app.get('/telemetry/extent', read, async (req, reply) => {
    const q = req.query as any;
    if (!isObjectId(q.deviceId)) return reply.code(400).send({ error: 'deviceId required' });
    const found = await telemetryService.extent(q.deviceId, req.user.orgId, q.around);
    return found ? reply.send(found) : reply.code(404).send({ error: 'Device not found' });
  });

  app.get('/telemetry/series', read, async (req, reply) => {
    const { deviceId, field, from, to, limit } = req.query as any;
    if (!deviceId || !isFieldKey(field)) return reply.code(400).send({ error: 'deviceId and field required' });
    const data = await telemetryService.getSeries(deviceId, req.user.orgId, field, from, to, limit);
    return reply.send({ field, deviceId, data });
  });

  app.get('/telemetry/latest', read, async (req, reply) => {
    const { deviceId } = req.query as any;
    if (!deviceId) return reply.code(400).send({ error: 'deviceId required' });
    return reply.send(await telemetryService.getLatest(deviceId, req.user.orgId) ?? null);
  });

  app.get('/telemetry/location-history', read, async (req, reply) => {
    const { deviceId, from, to, limit } = req.query as any;
    if (!deviceId) return reply.code(400).send({ error: 'deviceId required' });
    return reply.send({ deviceId, data: await telemetryService.getLocationHistory(deviceId, req.user.orgId, from, to, limit) });
  });

  app.get('/telemetry/ingest-log', read, async (req, reply) => {
    const q = req.query as any;
    if (!isObjectId(q.deviceId)) return reply.code(400).send({ error: 'deviceId required' });
    const filter: Record<string, unknown> = { deviceId: q.deviceId, orgId: req.user.orgId };
    if (q.status) filter.status = clampInt(q.status, 200, 100, 599);
    const docs = await IngestLog.find(filter).sort({ createdAt: -1 }).limit(clampInt(q.limit, 100, 1, 500)).lean();
    // Entries written before keys were masked at the source
    const data = docs.map((d: any) => {
      const key = d.apiKey as string | null;
      if (!key || key.includes('…')) return d;
      const masked = maskKey(key);
      const parsedBody = d.parsedBody?.api_key ? { ...d.parsedBody, api_key: masked } : d.parsedBody;
      return { ...d, apiKey: masked, rawBody: d.rawBody?.split(key).join(masked) ?? null, parsedBody };
    });
    return reply.send({ data, count: data.length });
  });
}
