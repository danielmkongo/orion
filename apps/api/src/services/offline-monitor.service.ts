import { Device } from '../models/Device.js';
import { ONLINE_WINDOW_MS } from './device.service.js';
import { realtimeService } from './realtime.service.js';
import { commandService } from './command.service.js';
import { ruleEngineService } from './rule-engine.service.js';

/** Mark devices that went quiet, tell open dashboards, and run "device status" rules. */
export async function sweepOffline(): Promise<number> {
  const cutoff = new Date(Date.now() - ONLINE_WINDOW_MS);
  const stale = await Device.find({ status: 'online', lastSeenAt: { $lt: cutoff } })
    .select('name serialNumber orgId').limit(500).lean() as any[];

  for (const device of stale) {
    // Conditional, so a device that reports in the meantime stays online.
    const res = await Device.updateOne({ _id: device._id, status: 'online', lastSeenAt: { $lt: cutoff } }, { $set: { status: 'offline' } });
    if (!res.modifiedCount) continue;
    const orgId = String(device.orgId);
    const deviceId = String(device._id);
    realtimeService.emitDeviceStatus(orgId, deviceId, 'offline');
    await ruleEngineService.evaluate(orgId, deviceId, { status: 'offline' }, device, 'device_status');
  }
  return stale.length;
}

export function startOfflineMonitor(intervalMs = 60_000): NodeJS.Timeout {
  const run = () => {
    sweepOffline().catch(err => console.error('[offline-monitor]', err.message));
    commandService.expire().catch(err => console.error('[commands]', err.message));
  };
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();
  return timer;
}
