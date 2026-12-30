import type { FastifyInstance } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import { authService } from '../services/auth.service.js';
import { config } from '../config/index.js';
import { IngestLog } from '../models/IngestLog.js';
import { Dashboard } from '../models/Dashboard.js';
import { GeneratedCode } from '../models/GeneratedCode.js';
import { Organization } from '../models/Organization.js';
import { Device } from '../models/Device.js';
import { Wave } from '../models/Wave.js';
import { Telemetry } from '../models/Telemetry.js';
import { Alert } from '../models/Alert.js';
import { Rule } from '../models/Rule.js';
import { OtaJob } from '../models/OtaJob.js';
import { Firmware } from '../models/Firmware.js';
import { Share } from '../models/Share.js';
import { Page } from '../models/Page.js';
import { User } from '../models/User.js';
import { Geofence } from '../models/Geofence.js';
import { SavedView } from '../models/SavedView.js';
import { Command } from '../models/Command.js';

export async function orgRoutes(app: FastifyInstance) {
  app.get('/org', { preHandler: authenticate }, async (req, reply) => {
    const org = await Organization.findById(req.user.orgId).lean();
    if (!org) return reply.code(404).send({ error: 'Organization not found' });
    return reply.send(org);
  });

  app.patch('/org', { preHandler: authenticate }, async (req, reply) => {
    if (!['admin', 'super_admin'].includes(req.user.role)) {
      return reply.code(403).send({ error: 'Admin access required' });
    }
    const { name, settings } = req.body as any;
    const update: Record<string, unknown> = {};
    if (name && typeof name === 'string') update.name = name.trim();
    if (settings && typeof settings === 'object') update.settings = settings;

    const org = await Organization.findByIdAndUpdate(
      req.user.orgId,
      { $set: update },
      { new: true }
    ).lean();
    if (!org) return reply.code(404).send({ error: 'Organization not found' });
    return reply.send(org);
  });

  app.delete('/org', { preHandler: authenticate, config: { rateLimit: { max: config.rateLimit.auth, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!['admin', 'super_admin'].includes(req.user.role)) {
      return reply.code(403).send({ error: 'Admin access required' });
    }
    const { password } = (req.body ?? {}) as any;
    if (typeof password !== 'string' || !(await authService.checkPassword(req.user.sub, password))) {
      return reply.code(400).send({ error: 'Enter your password to delete the organisation' });
    }
    const orgId = req.user.orgId;

    await Promise.all([
      Device.deleteMany({ orgId }),
      Telemetry.deleteMany({ orgId }),
      Wave.deleteMany({ orgId }),
      Alert.deleteMany({ orgId }),
      Rule.deleteMany({ orgId }),
      OtaJob.deleteMany({ orgId }),
      Firmware.deleteMany({ orgId }),
      Share.deleteMany({ orgId }),
      Page.deleteMany({ orgId }),
      Geofence.deleteMany({ orgId }),
      SavedView.deleteMany({ orgId }),
      Command.deleteMany({ orgId }),
      IngestLog.deleteMany({ orgId }),
      Dashboard.deleteMany({ orgId }),
      GeneratedCode.deleteMany({ orgId }),
    ]);
    await User.deleteMany({ orgId });
    await Organization.findByIdAndDelete(orgId);
    authService.invalidateAll();

    return reply.send({ ok: true });
  });
}
