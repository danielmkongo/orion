import type { FastifyInstance } from 'fastify';
import { requirePermission } from '../middleware/auth.js';
import { insightsService } from '../services/insights.service.js';
import { isFieldKey, isObjectId } from '../lib/input.js';

const list = (v: unknown, ok: (x: unknown) => boolean) => String(v ?? '').split(',').filter(ok).slice(0, 12);

export async function insightsRoutes(app: FastifyInstance) {
  const read = { preHandler: requirePermission('telemetry:read') };

  app.get('/insights/greeting', read, async (req, reply) =>
    reply.send(await insightsService.greeting(req.user, (req.query as any).tz)));

  app.get('/insights/story', read, async (req, reply) => {
    const q = req.query as any, deviceIds = list(q.deviceIds, isObjectId);
    if (!deviceIds.length) return reply.code(400).send({ error: 'Choose at least one device' });
    return reply.send(await insightsService.story(req.user.orgId, { deviceIds, from: q.from, to: q.to, tz: q.tz, fields: list(q.fields, isFieldKey) }) ?? { headline: '', summary: '', advice: '', highlights: [] });
  });
}
