import { nanoid } from 'nanoid';
import { Types } from 'mongoose';
import { clampInt, escapeRegex, isObjectId, pick } from '../lib/input.js';
import { Device, IDevice } from '../models/Device.js';
import { Telemetry } from '../models/Telemetry.js';
import { commandBus } from './command-bus.js';
import type { DeviceCreateInput, DeviceUpdateInput } from '@orion/shared';

export const ONLINE_WINDOW_MS = 60 * 60 * 1000; // 1 hour

/** Everything a client may set. Not here: orgId, apiKey, status, lastSeenAt. */
const EDITABLE = [
  'name', 'description', 'serialNumber', 'category', 'protocol', 'payloadFormat', 'tags', 'attributes', 'location',
  'templateId', 'projectId', 'firmwareVersion', 'hardwareVersion', 'timezone', 'timestampFormat', 'clockOffsetMin', 'meta',
] as const;

function applyEffectiveStatus(device: any): any {
  if (!device) return device;
  const lastSeen = device.lastSeenAt ? new Date(device.lastSeenAt).getTime() : 0;
  const isRecent = lastSeen > 0 && Date.now() - lastSeen < ONLINE_WINDOW_MS;
  return { ...device, status: isRecent ? 'online' : 'offline' };
}

export class DeviceService {
  async list(orgId: string, filters: { status?: string; category?: string; tags?: string[]; search?: string; limit?: number; offset?: number }) {
    const query: Record<string, unknown> = { orgId };

    if (filters.category) query.category = filters.category;
    if (filters.tags?.length) query.tags = { $in: filters.tags };
    if (filters.search) {
      const search = { $regex: escapeRegex(String(filters.search).slice(0, 100)), $options: 'i' };
      query.$or = [
        { name: search },
        { serialNumber: search },
        { description: search },
      ];
    }

    // Filter in the query, not afterwards, so pages and totals stay right.
    const threshold = new Date(Date.now() - ONLINE_WINDOW_MS);
    if (filters.status === 'online') query.lastSeenAt = { $gte: threshold };
    else if (filters.status === 'offline') query.lastSeenAt = { $not: { $gte: threshold } };
    else if (filters.status) query.status = filters.status;

    const [devices, total] = await Promise.all([
      Device.find(query)
        .skip(clampInt(filters.offset, 0, 0, 1_000_000))
        .limit(clampInt(filters.limit, 50, 1, 1000))
        .sort({ updatedAt: -1 })
        .lean(),
      Device.countDocuments(query),
    ]);

    return { devices: devices.map(applyEffectiveStatus), total };
  }

  async getById(id: string, orgId: string): Promise<IDevice | null> {
    if (!isObjectId(id)) return null;
    const doc = await Device.findOne({ _id: id, orgId }).lean() as any;
    return applyEffectiveStatus(doc);
  }

  async getByApiKey(apiKey: string): Promise<IDevice | null> {
    if (typeof apiKey !== 'string' || !apiKey) return null;
    return Device.findOne({ apiKey }).lean() as any;
  }

  async create(orgId: string, input: DeviceCreateInput): Promise<IDevice> {
    const apiKey = `dev_${nanoid(32)}`;
    const device = await Device.create({
      ...pick(input, EDITABLE),
      orgId,
      apiKey,
      tags: input.tags ?? [],
      attributes: input.attributes ?? [],
    });
    return device.toObject();
  }

  async update(id: string, orgId: string, input: DeviceUpdateInput): Promise<IDevice | null> {
    return Device.findOneAndUpdate({ _id: id, orgId }, { $set: pick(input, EDITABLE) }, { new: true, runValidators: true }).lean() as any;
  }

  async delete(id: string, orgId: string): Promise<boolean> {
    const res = await Device.deleteOne({ _id: id, orgId });
    if (res.deletedCount) commandBus.emit('device.revoked', id);
    return res.deletedCount > 0;
  }

  async markSeen(deviceId: string): Promise<void> {
    const now = new Date();
    await Device.updateOne(
      { _id: deviceId },
      { $set: { lastSeenAt: now, status: 'online' } }
    );
  }

  async getStats(orgId: string) {
    const onlineThreshold = new Date(Date.now() - ONLINE_WINDOW_MS);
    const [total, online, byCategory] = await Promise.all([
      Device.countDocuments({ orgId }),
      Device.countDocuments({ orgId, lastSeenAt: { $gte: onlineThreshold } }),
      Device.aggregate([
        { $match: { orgId: new Types.ObjectId(orgId) } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
      ]),
    ]);

    return { total, online, offline: total - online, byCategory };
  }

  async regenerateApiKey(deviceId: string, orgId: string): Promise<string | null> {
    const newKey = `dev_${nanoid(32)}`;
    const res = await Device.updateOne({ _id: deviceId, orgId }, { $set: { apiKey: newKey } });
    if (!res.matchedCount) return null;
    commandBus.emit('device.revoked', deviceId); // whoever holds the old key is cut off now
    return newKey;
  }
}

export const deviceService = new DeviceService();
