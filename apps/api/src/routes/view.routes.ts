import type { FastifyInstance } from 'fastify';
import { requirePermission } from '../middleware/auth.js';
import { viewService } from '../services/view.service.js';

/** Saved ways of looking at the data in Explore. Opening one never shows more than the reader could already see. */
export async function viewRoutes(app: FastifyInstance) {
  const read = { preHandler: requirePermission('telemetry:read') };
  const id = (req: any) => String(req.params.id);

  app.get('/views', read, async (req, reply) => reply.send({ data: await viewService.list(req.user.orgId, req.user.sub) }));

  app.post('/views', read, async (req, reply) => {
    const made = await viewService.create(req.user.orgId, req.user.sub, req.body);
    return made.view ? reply.code(201).send(made.view) : reply.code(400).send({ error: made.error });
  });

  app.patch('/views/:id', read, async (req, reply) => {
    const view = await viewService.update(req.user.orgId, req.user.sub, id(req), req.body);
    return view ? reply.send(view) : reply.code(404).send({ error: 'View not found, or it belongs to someone else' });
  });

  app.delete('/views/:id', read, async (req, reply) =>
    (await viewService.remove(req.user.orgId, req.user.sub, id(req)) ? reply.send({ ok: true }) : reply.code(404).send({ error: 'View not found, or it belongs to someone else' })));
}
