import type { FastifyInstance } from 'fastify';
import { Alert } from '../models/Alert.js';
import { requirePermission } from '../middleware/auth.js';
import { clampInt } from '../lib/input.js';

export async function alertRoutes(app: FastifyInstance) {
  app.get('/alerts', { preHandler: requirePermission('telemetry:read') }, async (req, reply) => {
    const { status, severity, deviceId, limit, offset } = req.query as any;
    const filter: Record<string, unknown> = { orgId: req.user.orgId };
    if (status) filter.status = String(status);
    if (severity) filter.severity = String(severity);
    if (deviceId) filter.deviceId = String(deviceId);

    const [alerts, total] = await Promise.all([
      Alert.find(filter).sort({ createdAt: -1 }).limit(clampInt(limit, 50, 1, 500)).skip(clampInt(offset, 0, 0, 1_000_000)).lean(),
      Alert.countDocuments(filter),
    ]);
    return reply.send({ data: alerts, total });
  });

  app.post('/alerts/:id/acknowledge', { preHandler: requirePermission('commands:send') }, async (req, reply) => {
    const { id } = req.params as any;
    const alert = await Alert.findOneAndUpdate(
      { _id: id, orgId: req.user.orgId },
      { $set: { status: 'acknowledged', acknowledgedBy: req.user.sub, acknowledgedAt: new Date() } },
      { new: true }
    );
    if (!alert) return reply.code(404).send({ error: 'Alert not found' });
    return reply.send(alert);
  });

  app.post('/alerts/:id/resolve', { preHandler: requirePermission('commands:send') }, async (req, reply) => {
    const { id } = req.params as any;
    const alert = await Alert.findOneAndUpdate(
      { _id: id, orgId: req.user.orgId },
      { $set: { status: 'resolved', resolvedAt: new Date() } },
      { new: true }
    );
    if (!alert) return reply.code(404).send({ error: 'Alert not found' });
    return reply.send(alert);
  });
}
