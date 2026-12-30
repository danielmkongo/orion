import { Command } from '../models/Command.js';
import type { CommandCreateInput } from '@orion/shared';
import { realtimeService } from './realtime.service.js';
import { commandBus } from './command-bus.js';
import { Device } from '../models/Device.js';
import { clampInt, isObjectId, str } from '../lib/input.js';

export const ACK_STATUSES = ['acknowledged', 'executed', 'failed'] as const;
export type AckStatus = typeof ACK_STATUSES[number];

export function ackStatus(value: unknown, fallback: AckStatus = 'executed'): AckStatus {
  return ACK_STATUSES.includes(value as AckStatus) ? (value as AckStatus) : fallback;
}

export class CommandService {
  /** Returns null when the device does not belong to the organisation. */
  async create(orgId: string, userId: string, input: CommandCreateInput) {
    const name = str(input?.name, 100);
    if (!name || !isObjectId(input.deviceId)) return null;
    if (!(await Device.exists({ _id: input.deviceId, orgId }))) return null;

    const cmd = await Command.create({
      deviceId: input.deviceId,
      orgId,
      issuedBy: userId,
      name,
      payload: input.payload ?? {},
      maxRetries: clampInt(input.maxRetries, 3, 0, 10),
      scheduledFor: input.scheduledFor ? new Date(input.scheduledFor) : undefined,
      ttl: clampInt(input.ttl, 86_400, 10, 30 * 86_400),
    });

    realtimeService.emit({
      type: 'command.sent',
      orgId,
      deviceId: input.deviceId,
      timestamp: new Date().toISOString(),
      data: { commandId: cmd.id, name: cmd.name, deviceId: input.deviceId },
    });

    const obj = cmd.toObject();
    commandBus.emit('command.created', { deviceId: input.deviceId, command: obj });
    return obj;
  }

  async list(orgId: string, deviceId?: string, limit = 50) {
    const filter: Record<string, unknown> = { orgId };
    if (deviceId) filter.deviceId = deviceId;
    return Command.find(filter).sort({ createdAt: -1 }).limit(clampInt(limit, 50, 1, 500)).lean();
  }

  async acknowledge(commandId: string, deviceId: string, status: AckStatus, response?: object, errorMessage?: string) {
    if (!isObjectId(commandId)) return null;
    const now = new Date();
    const update: Record<string, unknown> = { status };

    if (status === 'acknowledged') update.acknowledgedAt = now;
    if (status === 'executed') { update.acknowledgedAt = now; update.executedAt = now; }
    if (status === 'failed') { update.failedAt = now; update.errorMessage = errorMessage; }
    if (response) update.response = response;

    // "Received" can arrive after "done"; it must not undo it.
    const finished = status === 'acknowledged' ? { status: { $nin: ['executed', 'failed'] } } : {};
    const cmd = await Command.findOneAndUpdate({ _id: commandId, deviceId, ...finished }, { $set: update }, { new: true });
    if (!cmd) return Command.findOne({ _id: commandId, deviceId });

    if (cmd) {
      realtimeService.emit({
        type: status === 'executed' ? 'command.executed' : status === 'failed' ? 'command.failed' : 'command.acknowledged',
        orgId: cmd.orgId.toString(),
        deviceId,
        timestamp: new Date().toISOString(),
        data: { commandId, status, response, errorMessage },
      });
    }

    return cmd;
  }

  async getPending(deviceId: string) {
    await this.expire(deviceId);
    return Command.find({ deviceId, status: 'pending' }).sort({ createdAt: 1 }).limit(10).lean();
  }

  /** Note that a command left for the device. False when it was already sent, answered or cancelled. */
  async markSent(commandId: unknown): Promise<boolean> {
    const res = await Command.updateOne({ _id: commandId, status: 'pending' }, { $set: { status: 'sent', sentAt: new Date() } });
    return res.modifiedCount > 0;
  }

  /** Hand waiting commands to a device that just made contact, oldest first. */
  async deliverPending(deviceId: string, send: (command: any) => void): Promise<void> {
    for (const command of await this.getPending(deviceId)) {
      if (await this.markSent(command._id)) send(command);
    }
  }

  /** Give up on commands nobody collected in time. */
  async expire(deviceId?: string): Promise<void> {
    const age = { $add: ['$createdAt', { $multiply: [{ $ifNull: ['$ttl', 86_400] }, 1000] }] };
    const old = await Command.find({ status: 'pending', ...(deviceId ? { deviceId } : {}), $expr: { $lt: [age, new Date()] } })
      .select('orgId deviceId').limit(500).lean();
    for (const cmd of old) {
      const res = await Command.updateOne({ _id: cmd._id, status: 'pending' }, { $set: { status: 'timeout', failedAt: new Date() } });
      if (!res.modifiedCount) continue;
      realtimeService.emit({
        type: 'command.failed', orgId: String(cmd.orgId), deviceId: String(cmd.deviceId), timestamp: new Date().toISOString(),
        data: { commandId: String(cmd._id), status: 'timeout' },
      });
    }
  }

  async cancel(commandId: string, orgId: string) {
    return Command.findOneAndUpdate(
      { _id: commandId, orgId, status: { $in: ['pending', 'sent'] } },
      { $set: { status: 'cancelled' } },
      { new: true }
    );
  }
}

export const commandService = new CommandService();
