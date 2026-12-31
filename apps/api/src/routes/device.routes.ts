import type { FastifyInstance } from 'fastify';
import { forgetInsights } from '../services/insights.service.js';
import { deviceService } from '../services/device.service.js';
import type { JwtPayload } from '@orion/shared';
import { telemetryService } from '../services/telemetry.service.js';
import { can, requirePermission } from '../middleware/auth.js';

/** Device keys let anyone send data as that device, so only people who manage devices see them. */
function visible(device: any, user: JwtPayload) {
  if (!device || (can(user, 'devices:write') && !user.demo)) return device;
  const { apiKey: _key, ...rest } = device;
  return rest;
}

export async function deviceRoutes(app: FastifyInstance) {
  app.get('/devices', { preHandler: requirePermission('devices:read') }, async (req, reply) => {
    const { status, category, tags, search, limit, offset } = req.query as any;
    const result = await deviceService.list(req.user.orgId, {
      status,
      category,
      tags: tags ? (Array.isArray(tags) ? tags : [tags]) : undefined,
      search,
      limit, offset,
    });
    return reply.send({ ...result, devices: result.devices.map((d: any) => visible(d, req.user)) });
  });

  app.get('/devices/stats', { preHandler: requirePermission('devices:read') }, async (req, reply) => {
    const stats = await deviceService.getStats(req.user.orgId);
    return reply.send(stats);
  });

  app.get('/devices/:id', { preHandler: requirePermission('devices:read') }, async (req, reply) => {
    const { id } = req.params as any;
    const device = await deviceService.getById(id, req.user.orgId);
    if (!device) return reply.code(404).send({ error: 'Device not found' });
    return reply.send(visible(device, req.user));
  });

  app.post('/devices', { preHandler: requirePermission('devices:write') }, async (req, reply) => {
    const device = await deviceService.create(req.user.orgId, req.body as any);
    return reply.code(201).send(device);
  });

  app.patch('/devices/:id', { preHandler: requirePermission('devices:write') }, async (req, reply) => {
    const { id } = req.params as any;
    const device = await deviceService.update(id, req.user.orgId, req.body as any);
    if (!device) return reply.code(404).send({ error: 'Device not found' });
    if ((req.body as any)?.meta) forgetInsights(String(req.user.orgId));
    return reply.send(device);
  });

  app.delete('/devices/:id', { preHandler: requirePermission('devices:delete') }, async (req, reply) => {
    const { id } = req.params as any;
    const ok = await deviceService.delete(id, req.user.orgId);
    if (!ok) return reply.code(404).send({ error: 'Device not found' });
    return reply.send({ ok: true });
  });

  app.post('/devices/:id/regenerate-key', { preHandler: requirePermission('devices:write') }, async (req, reply) => {
    const { id } = req.params as any;
    const newKey = await deviceService.regenerateApiKey(id, req.user.orgId);
    if (!newKey) return reply.code(404).send({ error: 'Device not found' });
    return reply.send({ apiKey: newKey });
  });

  app.post('/devices/:id/rename-field', { preHandler: requirePermission('devices:write') }, async (req, reply) => {
    const { id } = req.params as any;
    const { oldKey, newKey } = req.body as any;
    if (!oldKey || !newKey) return reply.code(400).send({ error: 'oldKey and newKey required' });
    const device = await deviceService.getById(id, req.user.orgId);
    if (!device) return reply.code(404).send({ error: 'Device not found' });
    const modified = await telemetryService.renameField(id, req.user.orgId, oldKey, newKey);
    return reply.send({ ok: true, modified });
  });

  app.delete('/devices/:id/telemetry', { preHandler: requirePermission('devices:delete') }, async (req, reply) => {
    const { id } = req.params as any;
    const device = await deviceService.getById(id, req.user.orgId);
    if (!device) return reply.code(404).send({ error: 'Device not found' });
    const { Telemetry } = await import('../models/Telemetry.js');
    const result = await Telemetry.deleteMany({ deviceId: id, orgId: req.user.orgId });
    const { waveService } = await import('../services/wave.service.js');
    const blocks = await waveService.clear(id, req.user.orgId);
    return reply.send({ ok: true, deleted: result.deletedCount + blocks });
  });
}
