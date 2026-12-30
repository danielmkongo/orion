import type { FastifyInstance, FastifyRequest } from 'fastify';
import mongoose, { Types } from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Alert } from '../models/Alert.js';
import { Device } from '../models/Device.js';
import { Organization } from '../models/Organization.js';
import { Telemetry } from '../models/Telemetry.js';
import { User } from '../models/User.js';
import { requirePlatformAdmin } from '../middleware/auth.js';
import { authService } from '../services/auth.service.js';
import { mqttService } from '../services/mqtt.service.js';
import { ONLINE_WINDOW_MS } from '../services/device.service.js';
import { clampInt, escapeRegex, isObjectId, str } from '../lib/input.js';

/**
 * The overseer console: every account, organisation and device on the platform.
 * Device keys and password hashes never leave the server, and every change made here is recorded.
 */
export async function platformRoutes(app: FastifyInstance) {
  const guard = { preHandler: requirePlatformAdmin };

  const audit = (req: FastifyRequest, action: string, resource: string, resourceId: string, orgId: unknown, details: object = {}) =>
    AuditLog.create({
      orgId, userId: req.user.sub, action, resource, resourceId,
      details: { ...details, by: req.user.email, scope: 'platform' },
      ipAddress: req.ip, userAgent: req.headers['user-agent'],
    });

  const search = (value: unknown, fields: string[]): Record<string, unknown> => {
    const text = str(value, 100);
    if (!text) return {};
    const re = { $regex: escapeRegex(text), $options: 'i' };
    return { $or: fields.map(f => ({ [f]: re })) };
  };
  const paging = (q: any) => ({ limit: clampInt(q.limit, 50, 1, 200), offset: clampInt(q.offset, 0, 0, 1_000_000) });
  const online = () => new Date(Date.now() - ONLINE_WINDOW_MS);

  app.get('/platform/overview', guard, async (_req, reply) => {
    const day = 86_400_000;
    const now = Date.now();
    const monthAgo = new Date(now - 30 * day);
    const [orgs, users, devices, devicesOnline, newUsers, newDevices, activeUsers, messages, activeAlerts, signups, registrations] = await Promise.all([
      Organization.countDocuments(),
      User.countDocuments({ isActive: true }),
      Device.countDocuments(),
      Device.countDocuments({ lastSeenAt: { $gte: online() } }),
      User.countDocuments({ createdAt: { $gte: new Date(now - 7 * day) } }),
      Device.countDocuments({ createdAt: { $gte: new Date(now - 7 * day) } }),
      User.countDocuments({ lastLoginAt: { $gte: new Date(now - 7 * day) } }),
      // Range on the id = time of arrival, served by the id index.
      Telemetry.countDocuments({ _id: { $gte: Types.ObjectId.createFromTime(Math.floor((now - day) / 1000)) } }),
      Alert.countDocuments({ status: 'active' }),
      User.aggregate([{ $match: { createdAt: { $gte: monthAgo } } }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } }]),
      Device.aggregate([{ $match: { createdAt: { $gte: monthAgo } } }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } }]),
    ]);
    const u = new Map(signups.map(s => [s._id, s.count]));
    const d = new Map(registrations.map(s => [s._id, s.count]));
    const growth = Array.from({ length: 30 }, (_, i) => {
      const date = new Date(now - (29 - i) * day).toISOString().slice(0, 10);
      return { date, users: u.get(date) ?? 0, devices: d.get(date) ?? 0 };
    });
    return reply.send({
      orgs, users, devices, devicesOnline, newUsers, newDevices, activeUsers, messages24h: messages, activeAlerts, growth,
      system: {
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: Math.round(process.memoryUsage().rss / 1048576),
        database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
        mqtt: mqttService.isConnected() ? 'connected' : 'off',
      },
    });
  });

  app.get('/platform/orgs', guard, async (req, reply) => {
    const q = req.query as any;
    const { limit, offset } = paging(q);
    const filter = search(q.search, ['name', 'slug']);
    const [orgs, total] = await Promise.all([
      Organization.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit).select('name slug plan createdAt isDemo suspended').lean(),
      Organization.countDocuments(filter),
    ]);
    const ids = orgs.map(o => o._id);
    const [users, devices] = await Promise.all([
      User.aggregate([{ $match: { orgId: { $in: ids }, isActive: true } }, { $group: { _id: '$orgId', count: { $sum: 1 }, lastLogin: { $max: '$lastLoginAt' } } }]),
      Device.aggregate([{ $match: { orgId: { $in: ids } } }, { $group: { _id: '$orgId', count: { $sum: 1 }, online: { $sum: { $cond: [{ $gte: ['$lastSeenAt', online()] }, 1, 0] } }, lastSeen: { $max: '$lastSeenAt' } } }]),
    ]);
    const u = new Map(users.map(x => [String(x._id), x]));
    const d = new Map(devices.map(x => [String(x._id), x]));
    return reply.send({
      total,
      data: orgs.map(o => ({
        ...o,
        users: u.get(String(o._id))?.count ?? 0,
        lastLoginAt: u.get(String(o._id))?.lastLogin ?? null,
        devices: d.get(String(o._id))?.count ?? 0,
        devicesOnline: d.get(String(o._id))?.online ?? 0,
        lastSeenAt: d.get(String(o._id))?.lastSeen ?? null,
      })),
    });
  });

  const orgNames = async (rows: Array<{ orgId: unknown }>) => {
    const orgs = await Organization.find({ _id: { $in: rows.map(r => r.orgId) } }).select('name isDemo').lean();
    return new Map(orgs.map(o => [String(o._id), o.name]));
  };
  const orgFilter = (q: any) => (isObjectId(q.orgId) ? { orgId: q.orgId } : {});

  app.get('/platform/users', guard, async (req, reply) => {
    const q = req.query as any;
    const { limit, offset } = paging(q);
    const filter = { ...search(q.search, ['email', 'name']), ...orgFilter(q) };
    const [users, total] = await Promise.all([
      User.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit).select('email name role orgId isActive createdAt lastLoginAt').lean(),
      User.countDocuments(filter),
    ]);
    const names = await orgNames(users);
    return reply.send({ total, data: users.map(u => ({ ...u, orgName: names.get(String(u.orgId)) ?? '—' })) });
  });

  app.get('/platform/devices', guard, async (req, reply) => {
    const q = req.query as any;
    const { limit, offset } = paging(q);
    const filter = { ...search(q.search, ['name', 'serialNumber']), ...orgFilter(q) };
    const [devices, total] = await Promise.all([
      Device.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit)
        .select('name serialNumber category protocol orgId lastSeenAt createdAt firmwareVersion location').lean(),
      Device.countDocuments(filter),
    ]);
    const names = await orgNames(devices);
    const threshold = +online();
    return reply.send({
      total,
      data: devices.map(d => ({
        ...d,
        status: d.lastSeenAt && +d.lastSeenAt >= threshold ? 'online' : 'offline',
        orgName: names.get(String(d.orgId)) ?? '—',
      })),
    });
  });

  app.patch('/platform/orgs/:id', guard, async (req, reply) => {
    const { id } = req.params as any;
    const { suspended } = (req.body ?? {}) as any;
    if (!isObjectId(id) || typeof suspended !== 'boolean') return reply.code(400).send({ error: 'suspended must be true or false' });
    if (id === req.user.orgId) return reply.code(400).send({ error: 'You cannot suspend your own organisation' });
    const org = await Organization.findByIdAndUpdate(id, { $set: { suspended } }, { new: true }).lean();
    if (!org) return reply.code(404).send({ error: 'Not found' });
    authService.invalidateAll();
    if (suspended) for (const u of await User.find({ orgId: id }).select('_id').lean()) await authService.revokeAll(String(u._id));
    await audit(req, suspended ? 'org.suspend' : 'org.restore', 'organization', id, id, { name: org.name });
    return reply.send({ ok: true });
  });

  app.patch('/platform/users/:id', guard, async (req, reply) => {
    const { id } = req.params as any;
    const { isActive } = (req.body ?? {}) as any;
    if (!isObjectId(id) || typeof isActive !== 'boolean') return reply.code(400).send({ error: 'isActive must be true or false' });
    if (id === req.user.sub) return reply.code(400).send({ error: 'You cannot disable yourself' });
    const user = await User.findByIdAndUpdate(id, { $set: { isActive } }, { new: true }).lean();
    if (!user) return reply.code(404).send({ error: 'Not found' });
    if (isActive) authService.invalidate(id); else await authService.revokeAll(id);
    await audit(req, isActive ? 'user.enable' : 'user.disable', 'user', id, user.orgId, { email: user.email });
    return reply.send({ ok: true });
  });

  app.post('/platform/users/:id/sign-out', guard, async (req, reply) => {
    const { id } = req.params as any;
    const user = isObjectId(id) ? await User.findById(id).select('email orgId').lean() : null;
    if (!user) return reply.code(404).send({ error: 'Not found' });
    await authService.revokeAll(id, id === req.user.sub ? req.user.sid : undefined);
    await audit(req, 'user.sign_out', 'user', id, user.orgId, { email: user.email });
    return reply.send({ ok: true });
  });

  app.get('/platform/audit', guard, async (req, reply) => {
    const { limit, offset } = paging(req.query);
    const filter = { 'details.scope': 'platform' };
    const [data, total] = await Promise.all([
      AuditLog.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit).lean(),
      AuditLog.countDocuments(filter),
    ]);
    return reply.send({ data, total });
  });
}
