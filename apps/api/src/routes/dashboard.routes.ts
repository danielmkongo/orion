import type { FastifyInstance } from 'fastify';
import { Dashboard } from '../models/Dashboard.js';
import { Telemetry } from '../models/Telemetry.js';
import { requirePermission } from '../middleware/auth.js';
import { nanoid } from 'nanoid';
import { Types } from 'mongoose';
import { Device } from '../models/Device.js';
import { Alert } from '../models/Alert.js';
import { ONLINE_WINDOW_MS } from '../services/device.service.js';
import { normaliseRange, pickBucket } from '../services/telemetry.service.js';
import { toReal } from '../lib/device-time.js';
import { pick } from '../lib/input.js';

export async function dashboardRoutes(app: FastifyInstance) {
  app.get('/dashboards', { preHandler: requirePermission('dashboards:read') }, async (req, reply) => {
    const dashboards = await Dashboard.find({ orgId: req.user.orgId })
      .sort({ isPinned: -1, updatedAt: -1 })
      .lean();
    return reply.send({ data: dashboards });
  });

  app.get('/dashboards/:id', { preHandler: requirePermission('dashboards:read') }, async (req, reply) => {
    const { id } = req.params as any;
    const d = await Dashboard.findOne({ _id: id, orgId: req.user.orgId }).lean();
    if (!d) return reply.code(404).send({ error: 'Dashboard not found' });
    return reply.send(d);
  });

  app.post('/dashboards', { preHandler: requirePermission('dashboards:write') }, async (req, reply) => {
    const body = req.body as any;
    const d = await Dashboard.create({
      orgId: req.user.orgId,
      name: body.name,
      description: body.description,
      widgets: (body.widgets ?? []).map((w: any) => ({ ...w, id: w.id ?? nanoid(8) })),
      isPublic: body.isPublic ?? false,
      isPinned: body.isPinned ?? false,
      createdBy: req.user.sub,
    });
    return reply.code(201).send(d);
  });

  app.patch('/dashboards/:id', { preHandler: requirePermission('dashboards:write') }, async (req, reply) => {
    const { id } = req.params as any;
    const d = await Dashboard.findOneAndUpdate(
      { _id: id, orgId: req.user.orgId },
      { $set: pick(req.body, ['name', 'description', 'widgets', 'isPublic', 'isPinned', 'meta']) },
      { new: true, runValidators: true }
    );
    if (!d) return reply.code(404).send({ error: 'Dashboard not found' });
    return reply.send(d);
  });

  app.delete('/dashboards/:id', { preHandler: requirePermission('dashboards:write') }, async (req, reply) => {
    const { id } = req.params as any;
    await Dashboard.deleteOne({ _id: id, orgId: req.user.orgId });
    return reply.send({ ok: true });
  });

  /** Per device: how many readings arrived in the window, and the latest values. */
  app.get('/dashboard/telemetry-summary', { preHandler: requirePermission('dashboards:read') }, async (req, reply) => {
    const q = req.query as any;
    const { from, to } = normaliseRange(q.from, q.to);
    const devices = await Device.find({ orgId: req.user.orgId, lastDataAt: { $ne: null } })
      .sort({ lastSeenAt: -1 }).limit(100).select('timezone timestampFormat clockOffsetMin').lean() as any[];

    const [counts, latest] = await Promise.all([
      Telemetry.aggregate([
        { $match: arrivals(req.user.orgId, from, to) },
        { $group: { _id: '$deviceId', pointCount: { $sum: 1 } } },
      ]),
      Promise.all(devices.map(d => Telemetry.findOne({ deviceId: d._id }).sort({ timestamp: -1 }).select('timestamp fields').lean())),
    ]);
    const byDevice = new Map(counts.map(c => [String(c._id), c.pointCount as number]));

    return reply.send({
      data: devices.flatMap((d, i) => {
        const pointCount = byDevice.get(String(d._id)) ?? 0;
        const last = latest[i];
        if (!pointCount || !last) return [];
        return [{ deviceId: d._id, pointCount, lastSeen: new Date(toReal(+last.timestamp, d)), fields: last.fields ?? {} }];
      }),
    });
  });

  /** One row per device for a report: how much of the period it was heard from, readings and alerts. */
  app.get('/reports/devices', { preHandler: requirePermission('dashboards:read') }, async (req, reply) => {
    const q = req.query as any;
    const { from, to } = normaliseRange(q.from, q.to);
    const HOUR = 3_600_000;
    const orgId = new Types.ObjectId(req.user.orgId);
    const [devices, hours, alerts] = await Promise.all([
      Device.find({ orgId }).sort({ name: 1 }).select('name category status lastSeenAt createdAt').lean() as Promise<any[]>,
      Telemetry.aggregate([
        { $match: arrivals(req.user.orgId, from, to) },
        { $project: { deviceId: 1, h: { $floor: { $divide: [{ $toLong: { $toDate: '$_id' } }, HOUR] } } } },
        { $group: { _id: { d: '$deviceId', h: '$h' }, n: { $sum: 1 } } },
        { $group: { _id: '$_id.d', readings: { $sum: '$n' }, heard: { $sum: 1 }, first: { $min: '$_id.h' } } },
      ]),
      Alert.aggregate([
        { $match: { orgId, createdAt: { $gte: new Date(from), $lte: new Date(to) } } },
        { $group: { _id: '$deviceId', n: { $sum: 1 } } },
      ]),
    ]);
    const heardBy = new Map(hours.map(h => [String(h._id), h]));
    const alertsBy = new Map(alerts.map(a => [String(a._id), a.n as number]));
    return reply.send({
      data: devices.map(d => {
        const h = heardBy.get(String(d._id));
        // A device registered halfway through is only judged from that point.
        const since = Math.max(+from, Math.min(+d.createdAt, h ? h.first * HOUR : Infinity));
        const expected = Math.max(1, Math.floor(+to / HOUR) - Math.floor(since / HOUR) + 1);
        return {
          _id: d._id, name: d.name, category: d.category, status: d.status, lastSeenAt: d.lastSeenAt ?? null,
          readings: h?.readings ?? 0, alerts: alertsBy.get(String(d._id)) ?? 0,
          availability: Math.min(100, Math.round(((h?.heard ?? 0) / expected) * 1000) / 10),
        };
      }),
    });
  });

  /** Everything the home screen needs in one request. */
  app.get('/dashboard/overview', { preHandler: requirePermission('dashboards:read') }, async (req, reply) => {
    const q = req.query as any;
    const { from, to } = normaliseRange(q.from, q.to);
    const orgId = new Types.ObjectId(req.user.orgId);
    const bucketMs = pickBucket(to - from, 60);
    const online = new Date(Date.now() - ONLINE_WINDOW_MS);

    const [total, onlineCount, volume, busiest, alertGroups, alertTimes] = await Promise.all([
      Device.countDocuments({ orgId }),
      Device.countDocuments({ orgId, lastSeenAt: { $gte: online } }),
      Telemetry.aggregate([
        { $match: arrivals(req.user.orgId, from, to) },
        { $project: { t: { $toLong: { $toDate: '$_id' } } } },
        { $group: { _id: { $subtract: ['$t', { $mod: ['$t', bucketMs] }] }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
      Telemetry.aggregate([
        { $match: arrivals(req.user.orgId, from, to) },
        { $group: { _id: '$deviceId', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 5 },
      ]),
      Alert.aggregate([
        { $match: { orgId, status: 'active' } },
        { $group: { _id: '$severity', count: { $sum: 1 } } },
      ]),
      Alert.find({ orgId, createdAt: { $gte: new Date(from), $lte: new Date(to) } })
        .sort({ createdAt: -1 }).limit(200).select('createdAt severity').lean(),
    ]);

    const names = await Device.find({ _id: { $in: busiest.map(b => b._id) } }).select('name').lean();
    const nameOf = new Map(names.map(d => [String(d._id), d.name]));
    // Fill quiet periods with zeros: a gap in arrivals is information, not missing data.
    const counts = new Map(volume.map(v => [Number(v._id), v.count as number]));
    const buckets: Array<{ t: number; count: number }> = [];
    for (let t = Math.floor(from / bucketMs) * bucketMs; t <= to; t += bucketMs) buckets.push({ t, count: counts.get(t) ?? 0 });

    return reply.send({
      from, to, bucketMs,
      devices: { total, online: onlineCount, offline: total - onlineCount },
      messages: { total: buckets.reduce((sum, b) => sum + b.count, 0), buckets },
      busiest: busiest.map(b => ({ deviceId: b._id, name: nameOf.get(String(b._id)) ?? 'Removed device', count: b.count })),
      alerts: {
        active: Object.fromEntries(alertGroups.map(a => [a._id, a.count])),
        times: alertTimes.map(a => ({ t: +a.createdAt, severity: a.severity })),
      },
    });
  });
}

/**
 * Telemetry that arrived in a real-time window. Devices disagree about the clock, but the document id
 * records the moment of arrival; the wider timestamp range only lets the index do its work.
 */
export function arrivals(orgId: string, from: number, to: number) {
  const slack = 15 * 3_600_000;
  return {
    orgId: new Types.ObjectId(orgId),
    timestamp: { $gte: new Date(from - slack), $lte: new Date(to + slack) },
    _id: { $gte: Types.ObjectId.createFromTime(Math.floor(from / 1000)), $lte: Types.ObjectId.createFromTime(Math.floor(to / 1000) + 1) },
  };
}
