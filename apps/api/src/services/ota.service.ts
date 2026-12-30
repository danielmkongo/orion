import { Device } from '../models/Device.js';
import { Firmware } from '../models/Firmware.js';
import { OtaJob } from '../models/OtaJob.js';
import { config } from '../config/index.js';
import { isObjectId } from '../lib/input.js';

/** Above 0 when `a` is newer than `b`. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => String(v).replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

const appliesTo = (target: { category?: string; deviceIds?: unknown[] }, device: { _id: unknown; category?: string }) =>
  // Firmware for one kind of hardware can destroy another, so the category always has to match.
  target.category === (device.category ?? 'custom') && (!target.deviceIds?.length || target.deviceIds.some(id => String(id) === String(device._id)));

class OtaService {
  /** The update a device should install now, or null. */
  async updateFor(device: any, version: string) {
    if (device.firmwareVersion !== version) await Device.updateOne({ _id: device._id }, { $set: { firmwareVersion: version } });
    const active = await Firmware.find({ orgId: device.orgId, status: 'active', fileUrl: { $nin: [null, ''] } }).lean();
    const [newest] = active
      .filter(fw => appliesTo(fw, device) && compareVersions(fw.version, version) > 0)
      .sort((a, b) => compareVersions(b.version, a.version));
    if (!newest) return null;
    const url = newest.fileUrl!.startsWith('/') ? config.frontendUrl + newest.fileUrl : newest.fileUrl;
    return { version: newest.version, url, checksum: newest.checksum, sha256: newest.sha256 };
  }

  /** Offer a version to a whole category, or to chosen devices first. */
  async deploy(orgId: string, input: { name?: unknown; firmwareId?: unknown; deviceIds?: unknown }): Promise<{ job?: object; error?: string; status?: number }> {
    const fw = isObjectId(input.firmwareId) ? await Firmware.findOne({ _id: input.firmwareId, orgId }) : null;
    if (!fw) return { status: 404, error: 'Firmware not found' };
    if (!fw.fileUrl) return { status: 400, error: 'This version has no file, so there is nothing to install' };

    const wanted = Array.isArray(input.deviceIds) ? [...new Set(input.deviceIds.map(String))] : [];
    if (!wanted.every(isObjectId)) return { status: 400, error: 'Unknown device' };
    const found = await Device.countDocuments({ orgId, category: fw.category, ...(wanted.length ? { _id: { $in: wanted } } : {}) });
    if (!found) return { status: 400, error: `There is no ${fw.category} device to update` };
    if (wanted.length && found !== wanted.length) return { status: 400, error: `This version is only for ${fw.category} devices` };

    fw.status = 'active';
    fw.deviceIds = wanted as any;
    await fw.save();
    const name = String(input.name ?? '').trim().slice(0, 120) || `${fw.name} v${fw.version}`;
    const job = await OtaJob.create({ orgId, name, firmwareId: fw._id, firmwareVersion: fw.version, category: fw.category, deviceIds: wanted, startedAt: new Date() });
    return { job: job.toObject() };
  }

  async stop(orgId: string, id: string) {
    const job = isObjectId(id) ? await OtaJob.findOneAndUpdate({ _id: id, orgId }, { $set: { stoppedAt: new Date() } }, { new: true }) : null;
    if (job) await Firmware.updateOne({ _id: job.firmwareId, orgId, status: 'active' }, { $set: { status: 'ready' } });
    return job;
  }

  /** Rollouts with progress counted from what the devices themselves report. */
  async jobs(orgId: string): Promise<object[]> {
    const [jobs, firmware, devices] = await Promise.all([
      OtaJob.find({ orgId }).sort({ startedAt: -1 }).limit(100).lean(),
      Firmware.find({ orgId }).select('category status').lean(),
      Device.find({ orgId }).select('category firmwareVersion').lean(),
    ]);
    const byId = new Map(firmware.map(f => [String(f._id), f]));
    return jobs.map(job => {
      const fw = byId.get(String(job.firmwareId));
      const targets = devices.filter(d => appliesTo({ category: job.category ?? fw?.category, deviceIds: job.deviceIds }, d));
      const progress = targets.filter(d => d.firmwareVersion && compareVersions(d.firmwareVersion, job.firmwareVersion) >= 0).length;
      const total = targets.length;
      const status = total && progress === total ? 'completed'
        : job.stoppedAt || fw?.status !== 'active' ? 'stopped'
        : progress ? 'in_progress' : 'pending';
      return { ...job, progress, total, status };
    });
  }

  async list(orgId: string, status?: string): Promise<object[]> {
    const [firmware, devices] = await Promise.all([
      Firmware.find({ orgId, ...(status && status !== 'all' ? { status: String(status) } : {}) }).sort({ uploadedAt: -1 }).lean(),
      Device.find({ orgId }).select('category firmwareVersion').lean(),
    ]);
    // How many devices run each version right now.
    return firmware.map(fw => ({ ...fw, devices: devices.filter(d => d.category === fw.category && d.firmwareVersion && compareVersions(d.firmwareVersion, fw.version) === 0).length }));
  }
}

export const otaService = new OtaService();
