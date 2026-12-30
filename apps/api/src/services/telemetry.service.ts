import { Telemetry } from '../models/Telemetry.js';
import { Device } from '../models/Device.js';
import { Types } from 'mongoose';
import type { TelemetryPoint, TelemetryQuery } from '@orion/shared';
import { ruleEngineService } from './rule-engine.service.js';
import { realtimeService } from './realtime.service.js';
import { toReal, toStored, type DeviceClock } from '../lib/device-time.js';
import { clampInt, isFieldKey, isObjectId } from '../lib/input.js';
import { real, waveService } from './wave.service.js';

const LAT_KEYS = new Set(['lat', 'latitude', 'Lat', 'Latitude']);
const LNG_KEYS = new Set(['lng', 'lon', 'long', 'longitude', 'Lng', 'Lon', 'Long', 'Longitude']);
const ALT_KEYS = new Set(['alt', 'altitude', 'Alt', 'Altitude']);
const SPEED_KEYS = new Set(['speed', 'Speed', 'spd']);
const HEADING_KEYS = new Set(['heading', 'Heading', 'course', 'Course', 'bearing', 'Bearing']);

export function extractLocation(fields: Record<string, unknown>): {
  lat: number; lng: number; alt?: number; speed?: number; heading?: number; accuracy?: number
} | undefined {
  let lat: number | undefined;
  let lng: number | undefined;
  let alt: number | undefined;
  let speed: number | undefined;
  let heading: number | undefined;
  let accuracy: number | undefined;

  for (const [key, val] of Object.entries(fields)) {
    const n = typeof val === 'number' ? val : parseFloat(String(val));
    if (isNaN(n)) continue;
    if (LAT_KEYS.has(key)) lat = n;
    else if (LNG_KEYS.has(key)) lng = n;
    else if (ALT_KEYS.has(key)) alt = n;
    else if (SPEED_KEYS.has(key)) speed = n;
    else if (HEADING_KEYS.has(key)) heading = n;
    else if (key === 'accuracy' || key === 'acc') accuracy = n;
  }

  // Modules without a satellite fix report 0,0; anything out of range is noise.
  const valid = lat !== undefined && lng !== undefined
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    && !(lat === 0 && lng === 0);
  if (valid) {
    return { lat: lat!, lng: lng!, alt, speed, heading, accuracy };
  }
  return undefined;
}

/** Bucket widths that line up with how people read a clock. */
const BUCKETS_MS = [
  1e-6, 2e-6, 5e-6, 1e-5, 2e-5, 5e-5, 1e-4, 2e-4, 5e-4, 1e-3, 2e-3, 5e-3, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5,
  1, 2, 5, 10, 15, 30,
  60, 120, 300, 600, 900, 1800,
  3600, 7200, 10_800, 21_600, 43_200, 86_400, 7 * 86_400,
].map(s => s * 1000);

const MAX_RANGE_MS = 20 * 366 * 86_400_000;
/** Parameters one chart or report may carry. */
export const MAX_FIELDS = 40;
/** Tolerance for device clocks that run slightly ahead of the server. */
const FUTURE_SLACK_MS = 10 * 60_000;

/** [time, average, min, max, readings] — time is real UTC in milliseconds. */
export type SeriesPoint = [number, number, number, number, number];

export interface FieldStats { min: number; max: number; avg: number; count: number; last: number | null }

export interface SeriesResult {
  from: number;
  to: number;
  /** 0 when every reading is returned as it was received. */
  bucketMs: number;
  /** Most recent reading of the device at any time, so an empty chart can say where the data is. */
  lastDataAt: number | null;
  series: Record<string, SeriesPoint[]>;
  stats: Record<string, FieldStats>;
}

export function pickBucket(rangeMs: number, points: number): number {
  return BUCKETS_MS.find(b => rangeMs / b <= points) ?? BUCKETS_MS[BUCKETS_MS.length - 1];
}

function numeric(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return null;
}

function parseTime(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const ms = typeof value === 'number' ? value : /^\d{12,}(\.\d+)?$/.test(String(value)) ? Number(value) : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : fallback;
}

/** Turn caller-supplied bounds into a sane, real-time window. */
export function normaliseRange(from: unknown, to: unknown, defaultMs = 86_400_000): { from: number; to: number } {
  const now = Date.now();
  const end = Math.min(parseTime(to, now), now);
  let start = parseTime(from, end - defaultMs);
  if (start >= end) start = end - defaultMs;
  return { from: Math.max(start, end - MAX_RANGE_MS), to: end };
}

export class TelemetryService {
  /** Returns the position this reading replaced; null when there was none or this one is older. */
  async ingest(deviceId: string, orgId: string, point: TelemetryPoint, ranges: Record<string, { min: number; max: number }> = {}): Promise<{ lat: number; lng: number } | null> {
    const timestamp = new Date(point.timestamp);
    await Telemetry.create({ deviceId, orgId, timestamp, fields: point.fields, location: point.location, meta: point.meta ?? {} });

    const now = new Date();
    const set: Record<string, unknown> = { lastSeenAt: now, status: 'online' };
    const before = await Device.findOneAndUpdate(
      { _id: deviceId, orgId },
      { $set: set, $max: { lastDataAt: timestamp } },
      { new: false },
    ).lean() as any;
    if (!before) return null;
    let previous: { lat: number; lng: number } | null = null;

    if (point.location) {
      // Devices that upload a backlog must not move the marker back in time.
      const replaced = await Device.findOneAndUpdate(
        { _id: deviceId, $or: [{ 'location.timestamp': { $exists: false } }, { 'location.timestamp': null }, { 'location.timestamp': { $lte: timestamp } }] },
        { $set: { location: { ...point.location, timestamp } } },
        { new: false },
      ).select('location').lean() as any;
      // Without a timestamp the position was typed in by a person, not measured.
      const old = replaced?.location;
      if (old?.timestamp && old.lat != null && old.lng != null) previous = { lat: old.lat, lng: old.lng };
    }
    if (!before.firstSeenAt) await Device.updateOne({ _id: deviceId, firstSeenAt: null }, { $set: { firstSeenAt: now } });

    if (before.status !== 'online') {
      realtimeService.emitDeviceStatus(orgId, deviceId, 'online');
      ruleEngineService.evaluate(orgId, deviceId, { status: 'online' }, before, 'device_status')
        .catch(err => console.error('[rule-engine] evaluation failed:', err.message));
    }
    ruleEngineService.evaluate(orgId, deviceId, point.fields, before, 'telemetry', ranges)
      .catch(err => console.error('[rule-engine] evaluation failed:', err.message));
    return previous;
  }

  private async clock(deviceId: string, orgId: string): Promise<(DeviceClock & { lastDataAt?: Date; waves?: Record<string, number> }) | null> {
    if (!isObjectId(deviceId)) return null;
    return Device.findOne({ _id: deviceId, orgId }).select('timezone timestampFormat clockOffsetMin lastDataAt waves').lean() as any;
  }

  /** When a device's readings begin and end, and the nearest ones around a moment, so a reader never scrolls into nothing. */
  async extent(deviceId: string, orgId: string, around?: unknown) {
    const device = await this.clock(deviceId, orgId);
    if (!device) return null;
    const own = { deviceId: new Types.ObjectId(deviceId), orgId: new Types.ObjectId(orgId) };
    const latest = new Date(toStored(Date.now(), device) + FUTURE_SLACK_MS);
    const find = async (range: Record<string, Date>, order: 1 | -1) => {
      const doc = await Telemetry.findOne({ ...own, timestamp: { $lte: latest, ...range } }).sort({ timestamp: order }).select('timestamp').lean() as any;
      return doc ? toReal(+doc.timestamp, device) : null;
    };
    const t = parseTime(around, NaN), at = Number.isFinite(t) ? new Date(toStored(t, device)) : null;
    const [first, last, before, after] = await Promise.all([
      find({}, 1), find({}, -1), at ? find({ $lte: at < latest ? at : latest }, -1) : null, at ? find({ $gte: at }, 1) : null,
    ]);
    const recent = await Telemetry.find({ ...own, timestamp: { $lte: latest } }).sort({ timestamp: -1 }).limit(30).select('timestamp -_id').lean() as any[];
    const gaps = recent.slice(1).map((d, i) => +recent[i].timestamp - +d.timestamp).filter(g => g > 0).sort((a, b) => a - b);
    const rates = Object.values(device.waves ?? {});
    // The usual time between readings, and between samples of the fastest parameter.
    const step = Math.min(gaps[gaps.length >> 1] ?? Infinity, rates.length ? 1000 / Math.max(...rates) : Infinity);
    const wave = rates.length ? await waveService.edge(deviceId, orgId, {}, 1) : null;
    const waveStart = wave ? real(wave.t0, device) : null;
    return {
      first: waveStart !== null && (first === null || waveStart < first) ? waveStart : first,
      last, before, after, step: Number.isFinite(step) ? step : null, waves: device.waves ?? {},
    };
  }

  /**
   * Chart data for one device. The whole window is always covered: when it holds more readings than fit,
   * they are grouped, and each group keeps its minimum and maximum so spikes stay visible.
   */
  async timeseries(deviceId: string, orgId: string, fields: string[], opts: { from?: unknown; to?: unknown; points?: unknown }): Promise<SeriesResult | null> {
    const device = await this.clock(deviceId, orgId);
    if (!device) return null;

    const keys = [...new Set(fields.filter(isFieldKey))].slice(0, MAX_FIELDS);
    const { from, to } = normaliseRange(opts.from, opts.to);
    const points = clampInt(opts.points, 500, 20, 2000);
    const isLive = Date.now() - to < 60_000;
    const range = {
      $gte: new Date(toStored(from, device)),
      $lte: new Date(toStored(to, device) + (isLive ? FUTURE_SLACK_MS : 0)),
    };
    const match = { deviceId: new Types.ObjectId(deviceId), orgId: new Types.ObjectId(orgId), timestamp: range };

    const result: SeriesResult = {
      from, to, bucketMs: 0,
      lastDataAt: device.lastDataAt ? toReal(+device.lastDataAt, device) : null,
      series: Object.fromEntries(keys.map(k => [k, []])),
      stats: {},
    };
    if (!keys.length) return result;

    const waved = keys.filter(k => device.waves?.[k]);
    const stored = { from: toStored(Math.floor(from), device) + from % 1, to: toStored(Math.floor(to), device) + to % 1 + (isLive ? FUTURE_SLACK_MS : 0) };
    const [total, samples, lastDocs] = await Promise.all([
      Telemetry.countDocuments(match).limit(points + 1),
      waved.length ? waveService.count(deviceId, orgId, waved, stored.from, stored.to) : 0,
      Promise.all(keys.map(k => Telemetry.findOne({ ...match, [`fields.${k}`]: { $exists: true, $ne: null } })
        .sort({ timestamp: -1 }).select({ [`fields.${k}`]: 1 }).lean())),
    ]);
    if (!total && !samples) return result;

    const bucketMs = total <= points && samples <= points ? 0 : pickBucket(to - from, points);
    result.bucketMs = bucketMs;
    if (total) result.series = await this.grouped(match, keys, bucketMs, device);
    const waves = samples ? await waveService.series(deviceId, orgId, waved, stored.from, stored.to, bucketMs, device) : {};
    for (const k of waved) {
      const more = waves[k]?.series ?? [];
      // A parameter that used to be sent one by one keeps those readings too.
      if (more.length) result.series[k] = result.series[k].length ? [...result.series[k], ...more].sort((a, b) => a[0] - b[0]) : more;
    }

    keys.forEach((k, i) => {
      const series = result.series[k];
      if (!series.length) return;
      let min = Infinity, max = -Infinity, sum = 0, count = 0;
      for (const [, avg, lo, hi, n] of series) {
        if (lo < min) min = lo;
        if (hi > max) max = hi;
        sum += avg * n;
        count += n;
      }
      result.stats[k] = { min, max, avg: sum / count, count, last: waves[k]?.last ?? numeric((lastDocs[i] as any)?.fields?.[k]) };
    });
    return result;
  }

  /** Readings one by one (bucketMs 0) or grouped, in real time. */
  private async grouped(match: Record<string, unknown>, keys: string[], bucketMs: number, device: DeviceClock): Promise<Record<string, SeriesPoint[]>> {
    const out: Record<string, SeriesPoint[]> = Object.fromEntries(keys.map(k => [k, []]));
    if (!bucketMs) {
      const docs = await Telemetry.find(match).sort({ timestamp: 1 })
        .select({ timestamp: 1, ...Object.fromEntries(keys.map(k => [`fields.${k}`, 1])) }).lean() as any[];
      for (const doc of docs) {
        const t = toReal(+doc.timestamp, device);
        for (const k of keys) {
          const v = numeric(doc.fields?.[k]);
          if (v !== null) out[k].push([t, v, v, v, 1]);
        }
      }
      return out;
    }
    const project: Record<string, unknown> = { t: { $toLong: '$timestamp' } };
    const group: Record<string, unknown> = { _id: { $floor: { $divide: ['$t', bucketMs] } }, t: { $avg: '$t' } };
    keys.forEach((k, i) => {
      const path = `$fields.${k}`;
      project[`f${i}`] = {
        $switch: {
          branches: [
            { case: { $isNumber: path }, then: path },
            { case: { $eq: [path, true] }, then: 1 },
            { case: { $eq: [path, false] }, then: 0 },
          ],
          default: null,
        },
      };
      group[`a${i}`] = { $avg: `$f${i}` };
      group[`l${i}`] = { $min: `$f${i}` };
      group[`h${i}`] = { $max: `$f${i}` };
      group[`n${i}`] = { $sum: { $cond: [{ $isNumber: `$f${i}` }, 1, 0] } };
    });
    const rows = await Telemetry.aggregate([{ $match: match }, { $project: project }, { $group: group as any }, { $sort: { _id: 1 } }]).allowDiskUse(true);
    for (const row of rows) {
      const t = Math.round(toReal(Math.round(row.t), device));
      keys.forEach((k, i) => { if (row[`n${i}`]) out[k].push([t, row[`a${i}`], row[`l${i}`], row[`h${i}`], row[`n${i}`]]); });
    }
    return out;
  }

  /**
   * Everything an analysis needs: each reading as it was received, and fast samples in packed blocks.
   * Only when a period holds more than a browser can work through are readings grouped, and the answer says so.
   */
  async raw(deviceId: string, orgId: string, fields: string[], opts: { from?: unknown; to?: unknown; max?: unknown }) {
    const device = await this.clock(deviceId, orgId);
    if (!device) return null;
    const keys = [...new Set(fields.filter(isFieldKey))].slice(0, MAX_FIELDS);
    const { from, to } = normaliseRange(opts.from, opts.to);
    const slack = Date.now() - to < 60_000 ? FUTURE_SLACK_MS : 0;
    const waved = keys.filter(k => device.waves?.[k]);
    const match = { deviceId: new Types.ObjectId(deviceId), orgId: new Types.ObjectId(orgId), timestamp: { $gte: new Date(toStored(from, device)), $lte: new Date(toStored(to, device) + slack) } };
    const max = Math.min(clampInt(opts.max, 262_144, 256, 1_048_576), Math.floor(2_097_152 / Math.max(1, waved.length)));
    const most = Math.min(200_000, Math.floor(1_500_000 / Math.max(1, keys.length)));
    const total = keys.length ? await Telemetry.countDocuments(match) : 0;
    const bucketMs = total > most ? pickBucket(to - from, Math.min(20_000, Math.floor(most / 3))) : 0;
    const series = total ? await this.grouped(match, keys, bucketMs, device) : {};
    const readings: Record<string, { t: number[]; v: number[]; lo?: number[]; hi?: number[] }> = {};
    for (const k of keys) {
      const s = series[k];
      if (s?.length) readings[k] = { t: s.map(p => p[0]), v: s.map(p => p[1]), ...(bucketMs ? { lo: s.map(p => p[2]), hi: s.map(p => p[3]) } : {}) };
    }
    const waves: Record<string, Awaited<ReturnType<typeof waveService.samples>>> = {};
    const a = toStored(Math.floor(from), device) + from % 1, b = toStored(Math.floor(to), device) + to % 1 + slack;
    for (const k of waved) {
      const w = await waveService.samples(deviceId, orgId, k, a, b, max, device);
      if (w.used) waves[k] = w;
    }
    return { from, to, total, bucketMs, readings, waves };
  }

  /**
   * One field as {ts, value}, for shared pages and existing API users. `ts` follows the stored
   * convention (device-local digits for wall-clock devices), which is what those clients expect.
   */
  /** One field in real time: what charts need. `getSeries` keeps the device's own clock for older clients. */
  async points(deviceId: string, orgId: string, field: string, from: unknown, to: unknown, limit: unknown = 500) {
    const res = await this.timeseries(deviceId, orgId, [field], { from, to, points: clampInt(limit, 500, 20, 2000) });
    return (res?.series[field] ?? []).map(([t, value]) => ({ ts: t, value }));
  }

  async getSeries(deviceId: string, orgId: string, field: string, from: unknown, to: unknown, limit: unknown = 1000) {
    const [device, res] = await Promise.all([
      this.clock(deviceId, orgId),
      this.timeseries(deviceId, orgId, [field], { from, to, points: clampInt(limit, 500, 20, 2000) }),
    ]);
    if (!device || !res) return [];
    return (res.series[field] ?? []).map(([t, avg]) => ({ ts: new Date(toStored(t, device)), value: avg }));
  }

  async query(orgId: string, q: TelemetryQuery) {
    const filter: Record<string, any> = { orgId };
    const device = q.deviceId ? await this.clock(q.deviceId, orgId) : null;
    if (q.deviceId) {
      if (!device) return [];
      filter.deviceId = q.deviceId;
    } else if (q.deviceIds?.length) {
      filter.deviceId = { $in: q.deviceIds.filter(isObjectId) };
    }

    if (q.from || q.to) {
      const { from, to } = normaliseRange(q.from, q.to);
      filter.timestamp = {
        $gte: new Date(device ? toStored(from, device) : from),
        // Without a single device the time zone is unknown, so allow for the furthest one ahead.
        $lte: new Date((device ? toStored(to, device) : to + 14 * 3_600_000) + FUTURE_SLACK_MS),
      };
    }

    return Telemetry.find(filter)
      .sort({ timestamp: -1 })
      .limit(clampInt(q.limit, 200, 1, 5000))
      .skip(clampInt(q.offset, 0, 0, 1_000_000))
      .lean();
  }

  async getLatest(deviceId: string, orgId: string) {
    if (!isObjectId(deviceId)) return null;
    const [latest, device] = await Promise.all([
      Telemetry.findOne({ deviceId, orgId }).sort({ timestamp: -1 }).lean() as Promise<any>,
      this.clock(deviceId, orgId),
    ]);
    const keys = Object.keys(device?.waves ?? {}).filter(isFieldKey);
    if (!latest || !keys.length) return latest;
    const newest = await waveService.newest(deviceId, orgId, keys);
    return { ...latest, fields: { ...newest, ...latest.fields }, waves: device!.waves };
  }

  /** Track of a device, oldest first. Long tracks are thinned evenly rather than cut off. */
  async getLocationHistory(deviceId: string, orgId: string, from?: unknown, to?: unknown, limit: unknown = 1000) {
    const device = await this.clock(deviceId, orgId);
    if (!device) return [];
    const max = clampInt(limit, 1000, 2, 5000);
    const filter: Record<string, any> = { deviceId, orgId, 'location.lat': { $exists: true } };
    if (from || to) {
      const range = normaliseRange(from, to);
      filter.timestamp = {
        $gte: new Date(toStored(range.from, device)),
        $lte: new Date(toStored(range.to, device) + FUTURE_SLACK_MS),
      };
    }
    const docs = await Telemetry.find(filter).sort({ timestamp: -1 }).limit(20_000).select('location timestamp -_id').lean() as any[];
    docs.reverse();
    const step = (docs.length - 1) / (max - 1);
    const kept = docs.length <= max ? docs : Array.from({ length: max }, (_, i) => docs[Math.round(i * step)]);
    return kept.map(d => ({ ...d, t: toReal(+d.timestamp, device) }));
  }

  async renameField(deviceId: string, orgId: string, oldKey: string, newKey: string): Promise<number> {
    if (!isFieldKey(oldKey) || !isFieldKey(newKey) || oldKey === newKey) return 0;
    const result = await Telemetry.updateMany(
      { deviceId, orgId, [`fields.${oldKey}`]: { $exists: true } },
      { $rename: { [`fields.${oldKey}`]: `fields.${newKey}` } },
    );
    return (result.modifiedCount ?? 0) + await waveService.rename(deviceId, orgId, oldKey, newKey);
  }
}

export const telemetryService = new TelemetryService();
