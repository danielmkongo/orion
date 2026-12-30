import type { FastifyInstance } from 'fastify';
import { commandService, ackStatus } from '../services/command.service.js';
import { requirePermission, authenticateDevice } from '../middleware/auth.js';

export async function commandRoutes(app: FastifyInstance) {
  app.get('/commands', { preHandler: requirePermission('commands:read') }, async (req, reply) => {
    const { deviceId, limit } = req.query as any;
    const cmds = await commandService.list(req.user.orgId, deviceId, limit);
    return reply.send({ data: cmds });
  });

  app.post('/commands', { preHandler: requirePermission('commands:send') }, async (req, reply) => {
    const cmd = await commandService.create(req.user.orgId, req.user.sub, req.body as any);
    if (!cmd) return reply.code(404).send({ error: 'Device not found, or the command has no name' });
    return reply.code(201).send(cmd);
  });

  app.post('/commands/:id/cancel', { preHandler: requirePermission('commands:send') }, async (req, reply) => {
    const { id } = req.params as any;
    const cmd = await commandService.cancel(id, req.user.orgId);
    if (!cmd) return reply.code(404).send({ error: 'Command not found or cannot be cancelled' });
    return reply.send(cmd);
  });

  // Device-side: poll for pending commands
  app.get('/commands/pending', async (req, reply) => {
    const device = await authenticateDevice(req, reply);
    if (!device) return reply;
    return reply.send({ commands: await commandService.getPending(String(device._id)) });
  });

  // Device-side: acknowledge a command. The device is whoever owns the key, never what the body claims.
  app.post('/commands/ack', async (req, reply) => {
    const device = await authenticateDevice(req, reply);
    if (!device) return reply;
    const { commandId, status, response, errorMessage } = (req.body ?? {}) as any;
    const cmd = await commandService.acknowledge(commandId, String(device._id), ackStatus(status), response, errorMessage);
    if (!cmd) return reply.code(404).send({ error: 'Command not found' });
    return reply.send({ ok: true });
  });
}
