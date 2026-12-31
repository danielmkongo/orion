import { Types } from 'mongoose';
import { Alert } from '../models/Alert.js';
import { Device } from '../models/Device.js';
import { Telemetry } from '../models/Telemetry.js';
import { toReal, toStored, tzOffsetMs } from '../lib/device-time.js';
import { clampInt, isFieldKey, isObjectId } from '../lib/input.js';
import { MAX_FIELDS, normaliseRange, telemetryService } from './telemetry.service.js';

type Cell = number | string | null;

export interface ExportField { key: string; label: string; unit: string; color?: string; kind: 'number' | 'text' ; main?: boolean}
export interface DeviceExport {
  device: { id: string; name: string; category: string; serial: string; description: string; since: number };
  from: number;
  to: number;
  /** Readings in the period. */
  total: number;
  /** 0 when every reading is included, otherwise the size of each group. */
  bucketMs: number;
  t: number[];
  fields: ExportField[];
  cols: Record<string, Cell[]>;
  /** Lowest and highest reading of each group; only when grouped. */
  lo?: Record<string, Array<number | null>>;
  hi?: Record<string, Array<number | null>>;
  track: Array<[number, number, number]>;
  alerts: Array<{ t: number; title: string; message: string; severity: string }>;
}

const pretty = (key: string) =>
  key.replace(/[_-]+/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/\b\w/g, c => c.toUpperCase()).trim();
/** Positions have their own track. */
const isPosition = (key: string) => /^(gps_?)?(lat|latitude|lng|lon|long|longitude)$/i.test(key);
const FUTURE_SLACK_MS = 10 * 60_000;

function cell(v: unknown): Cell {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v == null) return null;
  return typeof v === 'object' ? JSON.stringify(v).slice(0, 500) : String(v).slice(0, 500);
}

function describe(device: any, key: string, kind: ExportField['kind']): ExportField {
  const f = (device.meta?.dataSchema?.fields ?? []).find((x: any) => x?.key === key);
  const label = typeof f?.label === 'string' ? f.label.trim() : '';
  return { key, label: label && label !== key ? label : pretty(key), unit: String(f?.unit ?? '').trim(), color: f?.chartColor || undefined, kind, ...(f?.main === true && kind === 'number' ? { main: true } : {}) };
}

function window(device: any, from: number, to: number) {
  return { $gte: new Date(toStored(from, device)), $lte: new Date(toStored(to, device) + (Date.now() - to < 60_000 ? FUTURE_SLACK_MS : 0)) };
}

export async function exportDevice(orgId: string, deviceId: string, opts: { from?: unknown; to?: unknown; rows?: unknown }): Promise<DeviceExport | null> {
  if (!isObjectId(deviceId)) return null;
  const device = await Device.findOne({ _id: deviceId, orgId }).lean() as any;
  if (!device) return null;
  const { from, to } = normaliseRange(opts.from, opts.to);
  const max = clampInt(opts.rows, 50_000, 500, 50_000);
  const match = { deviceId: new Types.ObjectId(deviceId), orgId: new Types.ObjectId(orgId), timestamp: window(device, from, to) };

  const [total, alerts, track] = await Promise.all([
    Telemetry.countDocuments(match),
    Alert.find({ orgId, deviceId, createdAt: { $gte: new Date(from), $lte: new Date(to) } }).sort({ createdAt: -1 }).limit(500).lean() as Promise<any[]>,
    telemetryService.getLocationHistory(deviceId, orgId, from, to, 3000) as Promise<any[]>,
  ]);
  const out: DeviceExport = {
    device: { id: deviceId, name: device.name, category: device.category, serial: device.serialNumber ?? '', description: device.description ?? '', since: +device.createdAt },
    from, to, total, bucketMs: 0, t: [], fields: [], cols: {},
    track: track.filter(p => p.location?.lat || p.location?.lng).map(p => [p.t, p.location.lat, p.location.lng]),
    alerts: alerts.reverse().map(a => ({ t: +a.createdAt, title: a.title, message: a.message, severity: a.severity })),
  };
  if (!total) return out;
  // Main measurements come first, so they lead every report and are never the ones left out when there are too many.
  const schema: any[] = device.meta?.dataSchema?.fields ?? [];
  const planned: string[] = [...schema.filter(f => f?.main === true), ...schema.filter(f => f?.main !== true)].map(f => f?.key).filter(isFieldKey);
  const inOrder = (keys: string[]) => [...planned.filter(k => keys.includes(k)), ...keys.filter(k => !planned.includes(k))];

  if (total <= max) {
    const docs = await Telemetry.find(match).sort({ timestamp: 1 }).select('timestamp fields -_id').lean() as any[];
    const text = new Set<string>(), numbers = new Set<string>();
    for (const d of docs) for (const [k, raw] of Object.entries(d.fields ?? {})) {
      const v = cell(raw);
      if (v !== null) (typeof v === 'number' ? numbers : text).add(k);
    }
    const keys = inOrder([...new Set([...numbers, ...text])]).filter(k => !isPosition(k));
    out.t = docs.map(d => toReal(+d.timestamp, device));
    // A column with any text in it stays text, so nothing is lost.
    out.fields = keys.map(k => describe(device, k, text.has(k) ? 'text' : 'number'));
    for (const k of keys) out.cols[k] = docs.map(d => cell(d.fields?.[k]));
    return out;
  }

  // Too many to carry one by one: groups that keep their lowest and highest reading.
  const [sample] = await Telemetry.aggregate([
    { $match: match }, { $sample: { size: 500 } }, { $project: { kv: { $objectToArray: '$fields' } } }, { $unwind: '$kv' },
    { $match: { $expr: { $or: [{ $isNumber: '$kv.v' }, { $eq: [{ $type: '$kv.v' }, 'bool'] }] } } },
    { $group: { _id: null, keys: { $addToSet: '$kv.k' } } },
  ]);
  const keys = inOrder((sample?.keys ?? []).filter(isFieldKey)).filter(k => !isPosition(k)).slice(0, MAX_FIELDS);
  const s = await telemetryService.timeseries(deviceId, orgId, keys, { from, to, points: 2000 });
  if (!s) return out;
  out.bucketMs = s.bucketMs;
  const at = new Map<number, number>();
  for (const k of keys) for (const [t] of s.series[k]) at.set(t, 0);
  out.t = [...at.keys()].sort((a, b) => a - b);
  out.t.forEach((t, i) => at.set(t, i));
  out.fields = keys.filter(k => s.series[k].length).map(k => describe(device, k, 'number'));
  out.lo = {}; out.hi = {};
  for (const { key } of out.fields) {
    const avg: Cell[] = Array(out.t.length).fill(null), lo = [...avg] as number[], hi = [...avg] as number[];
    for (const [t, a, l, h] of s.series[key]) { const i = at.get(t)!; avg[i] = a; lo[i] = l; hi[i] = h; }
    out.cols[key] = avg; out.lo[key] = lo; out.hi[key] = hi;
  }
  return out;
}

export function csvCell(val: unknown): string {
  let s = val == null ? '' : typeof val === 'object' ? JSON.stringify(val) : String(val);
  // Text starting with these is run as a formula by spreadsheet apps.
  if (typeof val === 'string' && /^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d.]+$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const localTime = (ms: number, tz: string) => new Date(ms + tzOffsetMs(tz, ms)).toISOString().slice(0, 19).replace('T', ' ');

/** Every reading, however many, sent as it is read so the server never holds the whole file. */
export async function* readingsCsv(orgId: string, opts: { deviceIds?: string[]; from?: unknown; to?: unknown; tz: string }): AsyncGenerator<string> {
  const filter: Record<string, unknown> = { orgId };
  if (opts.deviceIds) filter._id = { $in: opts.deviceIds };
  const devices = await Device.find(filter).sort({ name: 1 }).select('name serialNumber timezone timestampFormat clockOffsetMin').lean() as any[];
  const all = !opts.from && !opts.to;
  const { from, to } = normaliseRange(opts.from, opts.to);
  const matchFor = (d: any) => ({ deviceId: d._id, orgId: new Types.ObjectId(orgId), ...(all ? {} : { timestamp: window(d, from, to) }) });

  const keys = new Set<string>();
  for (const d of devices) {
    const rows = await Telemetry.aggregate([
      { $match: matchFor(d) }, { $project: { kv: { $objectToArray: '$fields' } } }, { $unwind: '$kv' }, { $group: { _id: '$kv.k' } },
    ]).allowDiskUse(true);
    rows.map(r => String(r._id)).sort().forEach(k => keys.add(k));
  }
  const cols = [...keys];
  // The first character tells Excel the file is UTF-8, so ° and µ survive.
  yield `\uFEFF${['device', 'serial', `time (${opts.tz})`, 'time (UTC)', ...cols].map(csvCell).join(',')}\n`;
  for (const d of devices) {
    let part = '', n = 0;
    for await (const doc of Telemetry.find(matchFor(d)).sort({ timestamp: 1 }).select('timestamp fields -_id').lean().cursor({ batchSize: 2000 })) {
      const t = toReal(+(doc as any).timestamp, d);
      part += `${csvCell(d.name)},${csvCell(d.serialNumber ?? '')},${localTime(t, opts.tz)},${new Date(t).toISOString()}${cols.map(k => `,${csvCell((doc as any).fields?.[k])}`).join('')}\n`;
      if (++n % 1000 === 0) { yield part; part = ''; }
    }
    if (part) yield part;
  }
}
