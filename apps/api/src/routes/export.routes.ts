import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { Device } from '../models/Device.js';
import { requirePermission } from '../middleware/auth.js';
import { csvCell, exportDevice, readingsCsv } from '../services/export.service.js';
import { isObjectId } from '../lib/input.js';

const zone = (value: unknown) => {
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: String(value || 'UTC') }).resolvedOptions().timeZone; } catch { return 'UTC'; }
};

export async function exportRoutes(app: FastifyInstance) {
  app.get('/export/devices-csv', { preHandler: requirePermission('devices:read') }, async (req, reply) => {
    const devices = await Device.find({ orgId: req.user.orgId }).sort({ name: 1 }).lean() as any[];
    const cols: Array<[string, (d: any) => unknown]> = [
      ['id', d => String(d._id)], ['name', d => d.name], ['serial', d => d.serialNumber], ['type', d => d.category], ['connection', d => d.protocol],
      ['status', d => d.status], ['last seen (UTC)', d => d.lastSeenAt?.toISOString()], ['registered (UTC)', d => d.createdAt?.toISOString()],
      ['latitude', d => d.location?.lat], ['longitude', d => d.location?.lng], ['firmware', d => d.firmwareVersion], ['tags', d => (d.tags ?? []).join('; ')],
    ];
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="devices.csv"');
    return reply.send(`\uFEFF${[cols.map(c => c[0]).join(','), ...devices.map(d => cols.map(c => csvCell(c[1](d))).join(','))].join('\n')}\n`);
  });

  /** Every reading, with real times. Give `deviceIds`, `from` and `to` to narrow it, `tz` for the local time column. */
  app.get('/export/telemetry-csv', { preHandler: requirePermission('telemetry:read') }, async (req, reply) => {
    const q = req.query as any;
    const asked = String(q.deviceIds ?? q.deviceId ?? '').split(',').filter(Boolean);
    const ids = asked.filter(isObjectId);
    if (asked.length !== ids.length) return reply.code(400).send({ error: 'deviceIds is not valid' });
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="readings.csv"');
    return reply.send(Readable.from(readingsCsv(req.user.orgId, { deviceIds: ids.length ? ids : undefined, from: q.from, to: q.to, tz: zone(q.tz) })));
  });

  /** One device over a period, in columns: what reports and workbooks are made from. */
  app.get('/export/device/:id', { preHandler: requirePermission('telemetry:read') }, async (req, reply) => {
    const q = req.query as any;
    const data = await exportDevice(req.user.orgId, (req.params as any).id, { from: q.from, to: q.to, rows: q.rows });
    return data ? reply.send(data) : reply.code(404).send({ error: 'Device not found' });
  });
}
