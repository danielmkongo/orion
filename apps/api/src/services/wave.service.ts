import { Types } from 'mongoose';
import { Device } from '../models/Device.js';
import { Wave } from '../models/Wave.js';
import { parseStamp, toReal, toStored, type DeviceClock } from '../lib/device-time.js';
import { isFieldKey } from '../lib/input.js';
import type { SeriesPoint } from './telemetry.service.js';

/**
 * Fast sensors (vibration, current, sound…) send a block of samples in one message:
 *   { "samples": { "start": 1767085200123, "rate": 3200, "values": { "ax": [..], "ay": [..] } } }
 * Values may also be packed: { "b64": "…", "type": "i16" | "f32", "scale": 0.001, "offset": 0 } (little-endian).
 */
export interface Block { t0: number; rate: number; n: number; values: Record<string, Float32Array> }

export const MAX_BLOCK = 500_000;
const MAX_KEYS = 40, CHUNK = 4096, SLICES = 64, HOUR = 3_600_000;
/** Longest a stored stretch can be, so range queries know how far back to look. */
const LONGEST = HOUR;
const MIN_RATE = 1e-4, MAX_RATE = 1e6;

function unpack(raw: any): Float32Array | null {
  if (Array.isArray(raw)) return raw.length > MAX_BLOCK ? null : Float32Array.from(raw, v => (typeof v === 'number' ? v : typeof v === 'boolean' ? +v : NaN));
  if (!raw || typeof raw.b64 !== 'string' || raw.b64.length > MAX_BLOCK * 6) return null;
  const bytes = Buffer.from(raw.b64, 'base64'), wide = raw.type === 'f32' ? 4 : 2, n = Math.floor(bytes.length / wide);
  if (n > MAX_BLOCK || (raw.type && raw.type !== 'f32' && raw.type !== 'i16')) return null;
  const scale = Number.isFinite(raw.scale) ? raw.scale : 1, offset = Number.isFinite(raw.offset) ? raw.offset : 0;
  return Float32Array.from({ length: n }, (_, i) => (wide === 4 ? bytes.readFloatLE(i * 4) : bytes.readInt16LE(i * 2)) * scale + offset);
}

/** Null when the message has no samples to read. `samples` that is not an object is an ordinary reading. */
export function readBlock(body: Record<string, unknown>, clock: DeviceClock, now = Date.now()): (Block & { floating: boolean }) | null {
  const s = body.samples as any;
  if (!s || typeof s !== 'object' || Array.isArray(s) || !s.values || typeof s.values !== 'object') return null;
  const rate = Number(s.rate ?? 1000 / Number(s.interval_ms));
  if (!(rate >= MIN_RATE && rate <= MAX_RATE)) return null;
  const values: Record<string, Float32Array> = {};
  let n = 0;
  for (const [key, raw] of Object.entries(s.values).slice(0, MAX_KEYS)) {
    const v = isFieldKey(key) ? unpack(raw) : null;
    if (!v?.length) continue;
    values[key] = v; n = Math.max(n, v.length);
  }
  if (!n || n * Object.keys(values).length > MAX_BLOCK * 4) return null;
  for (const [key, v] of Object.entries(values)) if (v.length < n) { const full = new Float32Array(n).fill(NaN); full.set(v); values[key] = full; }
  const start = parseStamp(s.start, clock, now);
  // Without a start, the block ends when the message says it was sent, or when it arrived.
  const end = parseStamp(body.timestamp, clock, now) ?? toStored(now, clock);
  return { t0: start ?? end - (n / rate) * 1000, rate, n, values, floating: start === null };
}

const floats = (b: any): Float32Array => {
  const buf: Buffer = Buffer.isBuffer(b) ? b : Buffer.from(b.buffer ?? b);
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
};
const bytes = (f: Float32Array) => Buffer.from(f.buffer, f.byteOffset, f.byteLength);

function pack(v: Float32Array) {
  const slices = Math.min(SLICES, v.length), e = new Float32Array(slices * 3);
  let min = Infinity, max = -Infinity, sum = 0, sq = 0, c = 0, last: number | null = null;
  for (let s = 0; s < slices; s++) {
    let lo = Infinity, hi = -Infinity, total = 0, k = 0;
    for (let i = Math.floor(s * v.length / slices); i < Math.floor((s + 1) * v.length / slices); i++) {
      const x = v[i];
      if (!Number.isFinite(x)) { v[i] = NaN; continue; }
      if (x < lo) lo = x; if (x > hi) hi = x;
      total += x; sq += x * x; k++; last = x;
    }
    e.set(k ? [total / k, lo, hi] : [NaN, NaN, NaN], s * 3);
    if (k) { min = Math.min(min, lo); max = Math.max(max, hi); sum += total; c += k; }
  }
  return c ? { b: bytes(v), e: bytes(e), min, max, sum, sq, c, last } : null;
}

export interface Merged { series: SeriesPoint[]; last: number | null }
const own = (deviceId: string, orgId: string) => ({ deviceId: new Types.ObjectId(deviceId), orgId: new Types.ObjectId(orgId) });
const between = (from: number, to: number) => ({ t0: { $gte: from - LONGEST, $lte: to }, t1: { $gt: from } });

export const waveService = {
  /** Stores a block; false when this exact block was already stored. */
  async store(deviceId: string, orgId: string, block: Block, floating: boolean): Promise<boolean> {
    const ids = own(deviceId, orgId), step = 1000 / block.rate, length = block.n * step;
    if (floating) {
      // Arrival times wobble. A block that follows the previous one directly is joined to it.
      const before = await Wave.findOne({ ...ids, t0: { $gte: block.t0 - LONGEST - length, $lt: block.t0 + length / 2 } }).sort({ t0: -1 }).select('t1 rate').lean() as any;
      if (before && before.rate === block.rate && Math.abs(before.t1 - block.t0) < Math.min(2000, length / 2)) block.t0 = before.t1;
    }
    const size = Math.max(1, Math.min(CHUNK, Math.floor(block.rate * LONGEST / 1000)));
    const ops: any[] = [];
    for (let at = 0; at < block.n; at += size) {
      const n = Math.min(size, block.n - at), fields: Record<string, unknown> = {};
      for (const [key, v] of Object.entries(block.values)) { const p = pack(v.slice(at, at + n)); if (p) fields[key] = p; }
      const keys = Object.keys(fields).sort();
      if (!keys.length) continue;
      const t0 = block.t0 + at * step, k = keys.join('\n');
      ops.push({ updateOne: { filter: { deviceId: ids.deviceId, t0, k }, upsert: true, update: { $setOnInsert: { orgId: ids.orgId, t1: t0 + n * step, dur: n * step, rate: block.rate, n, fields } } } });
    }
    let added = 0;
    for (let i = 0; i < ops.length; i += 50) added += (await Wave.bulkWrite(ops.slice(i, i + 50), { ordered: false })).upsertedCount;
    if (added) await Device.updateOne({ _id: deviceId, orgId }, { $set: Object.fromEntries(Object.keys(block.values).map(k => [`waves.${k}`, block.rate])) });
    return added > 0;
  },

  /** The ordinary reading every block leaves behind: true RMS and the largest swing from zero. */
  summary(block: Block) {
    const fields: Record<string, number> = {}, ranges: Record<string, { min: number; max: number }> = {}, last: Record<string, number> = {};
    for (const [key, v] of Object.entries(block.values)) {
      let sq = 0, c = 0, min = Infinity, max = -Infinity, end = NaN;
      for (const x of v) if (Number.isFinite(x)) { sq += x * x; c++; end = x; if (x < min) min = x; if (x > max) max = x; }
      if (!c) continue;
      const tidy = (x: number) => Number(x.toPrecision(7));
      fields[`${key}_rms`.slice(0, 100)] = tidy(Math.sqrt(sq / c));
      fields[`${key}_peak`.slice(0, 100)] = tidy(Math.max(Math.abs(min), Math.abs(max)));
      ranges[key] = { min: tidy(min), max: tidy(max) }; last[key] = tidy(end);
    }
    return { fields, ranges, last };
  },

  async count(deviceId: string, orgId: string, keys: string[], from: number, to: number): Promise<number> {
    const rows = await Wave.aggregate([
      { $match: { ...own(deviceId, orgId), ...between(from, to), $or: keys.map(k => ({ [`fields.${k}`]: { $exists: true } })) } },
      // Only the part of each stretch that lies inside the window.
      { $group: { _id: null, n: { $sum: { $multiply: ['$n', { $divide: [{ $subtract: [{ $min: ['$t1', to] }, { $max: ['$t0', from] }] }, '$dur'] }] } } } },
    ]);
    return Math.ceil(rows[0]?.n ?? 0);
  },

  /** Graph data in stored time bounds, returned in real time. `bucketMs` 0 gives the samples themselves. */
  async series(deviceId: string, orgId: string, keys: string[], from: number, to: number, bucketMs: number, clock: DeviceClock): Promise<Record<string, Merged>> {
    const ids = own(deviceId, orgId), has = { $or: keys.map(k => ({ [`fields.${k}`]: { $exists: true } })) };
    const cells = new Map<string, Map<number, { t: number; s: number; lo: number; hi: number; n: number }>>(keys.map(k => [k, new Map()]));
    const raw: Record<string, SeriesPoint[]> = Object.fromEntries(keys.map(k => [k, []]));
    const last: Record<string, { t: number; v: number }> = {};
    const add = (key: string, t: number, avg: number, lo: number, hi: number, n: number) => {
      const map = cells.get(key)!, id = Math.floor(t / bucketMs), c = map.get(id);
      if (!c) map.set(id, { t: t * n, s: avg * n, lo, hi, n });
      else { c.t += t * n; c.s += avg * n; c.n += n; if (lo < c.lo) c.lo = lo; if (hi > c.hi) c.hi = hi; }
    };
    const note = (key: string, t: number, v: number) => { if (!last[key] || t > last[key].t) last[key] = { t, v }; };

    // Whole stretches shorter than one group are added up inside the database.
    if (bucketMs) {
      const group: Record<string, unknown> = { _id: { $floor: { $divide: [{ $add: ['$t0', { $divide: ['$dur', 2] }] }, bucketMs] } }, t: { $avg: { $add: ['$t0', { $divide: ['$dur', 2] }] } } };
      keys.forEach((k, i) => {
        group[`s${i}`] = { $sum: `$fields.${k}.sum` }; group[`n${i}`] = { $sum: `$fields.${k}.c` };
        group[`l${i}`] = { $min: `$fields.${k}.min` }; group[`h${i}`] = { $max: `$fields.${k}.max` }; group[`e${i}`] = { $last: `$fields.${k}.last` };
      });
      const rows = await Wave.aggregate([
        { $match: { ...ids, t0: { $gte: from, $lte: to }, t1: { $lte: to }, dur: { $lte: bucketMs } } },
        { $project: Object.fromEntries([['t0', 1], ['dur', 1], ...keys.flatMap(k => ['sum', 'c', 'min', 'max', 'last'].map(p => [`fields.${k}.${p}`, 1]))]) },
        { $sort: { t0: 1 } }, { $group: group as any },
      ]).allowDiskUse(true);
      for (const r of rows) keys.forEach((k, i) => { if (r[`n${i}`]) { add(k, r.t, r[`s${i}`] / r[`n${i}`], r[`l${i}`], r[`h${i}`], r[`n${i}`]); note(k, r.t, r[`e${i}`]); } });
    }
    const pull = async (where: object, part: 'b' | 'e') => {
      const select = Object.fromEntries([['t0', 1], ['rate', 1], ['n', 1], ...keys.map(k => [`fields.${k}.${part}`, 1])]);
      for await (const d of Wave.find({ ...ids, ...has, ...where }).sort({ t0: 1 }).select(select).lean().cursor({ batchSize: 50 }) as any) {
        const step = 1000 / d.rate;
        for (const k of keys) {
          const f = d.fields?.[k]?.[part];
          if (!f) continue;
          const v = floats(f);
          if (part === 'e') {
            const slices = v.length / 3;
            for (let s = 0; s < slices; s++) {
              const a = Math.floor(s * d.n / slices), b = Math.floor((s + 1) * d.n / slices), t = d.t0 + (a + b - 1) / 2 * step;
              if (Number.isFinite(v[s * 3]) && t >= from && t <= to) { add(k, t, v[s * 3], v[s * 3 + 1], v[s * 3 + 2], b - a); note(k, t, v[s * 3]); }
            }
          } else for (let i = Math.max(0, Math.ceil((from - d.t0) / step)); i < v.length; i++) {
            const t = d.t0 + i * step;
            if (t > to) break;
            if (!Number.isFinite(v[i])) continue;
            note(k, t, v[i]);
            if (bucketMs) add(k, t, v[i], v[i], v[i], 1); else raw[k].push([t, v[i], v[i], v[i], 1]);
          }
        }
      }
    };
    if (!bucketMs) await pull(between(from, to), 'b');
    else await Promise.all([
      // Cut by an edge of the window: read exactly.
      pull({ ...between(from, to), dur: { $lte: bucketMs }, $and: [{ $or: [{ t0: { $lt: from } }, { t1: { $gt: to } }] }] }, 'b'),
      pull({ ...between(from, to), dur: { $gt: bucketMs, $lte: bucketMs * SLICES } }, 'e'),
      pull({ ...between(from, to), dur: { $gt: bucketMs * SLICES } }, 'b'),
    ]);
    return Object.fromEntries(keys.map(k => {
      const list = bucketMs
        ? [...cells.get(k)!.values()].map(c => [c.t / c.n, c.s / c.n, c.lo, c.hi, c.n] as SeriesPoint).sort((a, b) => a[0] - b[0])
        : raw[k];
      for (const p of list) p[0] = real(p[0], clock);
      return [k, { series: list, last: last[k]?.v ?? null }];
    }));
  },

  /** The samples themselves, newest first until `max` is reached, for analysis. */
  async samples(deviceId: string, orgId: string, key: string, from: number, to: number, max: number, clock: DeviceClock) {
    const blocks: Array<{ t0: number; rate: number; n: number; b64: string }> = [];
    let used = 0;
    const where = { ...own(deviceId, orgId), ...between(from, to), [`fields.${key}`]: { $exists: true } };
    for await (const d of Wave.find(where).sort({ t0: -1 }).select({ t0: 1, rate: 1, n: 1, [`fields.${key}.b`]: 1 }).lean().cursor({ batchSize: 20 }) as any) {
      if (used >= max) break;
      const step = 1000 / d.rate, v = floats(d.fields[key].b);
      let a = Math.max(0, Math.ceil((from - d.t0) / step - 1e-6));
      const b = Math.min(v.length, Math.floor((to - d.t0) / step + 1e-6) + 1);
      a = Math.max(a, b - (max - used));
      if (b <= a) continue;
      blocks.push({ t0: real(d.t0 + a * step, clock), rate: d.rate, n: b - a, b64: bytes(v.slice(a, b)).toString('base64') });
      used += b - a;
    }
    blocks.reverse();
    const total = used < max ? used : await this.count(deviceId, orgId, [key], from, to);
    return { blocks, used, total: Math.max(total, used) };
  },

  async edge(deviceId: string, orgId: string, where: object, order: 1 | -1) {
    return Wave.findOne({ ...own(deviceId, orgId), ...where }).sort({ t0: order }).select('t0 t1').lean() as any;
  },

  async newest(deviceId: string, orgId: string, keys: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    await Promise.all(keys.map(async k => {
      const d = await Wave.findOne({ ...own(deviceId, orgId), [`fields.${k}`]: { $exists: true } }).sort({ t0: -1 }).select({ [`fields.${k}.last`]: 1 }).lean() as any;
      if (typeof d?.fields?.[k]?.last === 'number') out[k] = d.fields[k].last;
    }));
    return out;
  },

  async rename(deviceId: string, orgId: string, oldKey: string, newKey: string): Promise<number> {
    const res = await Wave.updateMany({ deviceId, orgId, [`fields.${oldKey}`]: { $exists: true } }, { $rename: { [`fields.${oldKey}`]: `fields.${newKey}` } });
    if (res.modifiedCount) await Device.updateOne({ _id: deviceId, orgId, [`waves.${oldKey}`]: { $exists: true } }, { $rename: { [`waves.${oldKey}`]: `waves.${newKey}` } });
    return res.modifiedCount ?? 0;
  },

  async clear(deviceId: string, orgId: string): Promise<number> {
    const res = await Wave.deleteMany({ deviceId, orgId });
    await Device.updateOne({ _id: deviceId, orgId }, { $unset: { waves: 1 } });
    return res.deletedCount ?? 0;
  },
};

/** Stored → real time, keeping the fraction of a millisecond. */
export function real(stored: number, clock: DeviceClock): number {
  const whole = Math.floor(stored);
  return toReal(whole, clock) + (stored - whole);
}

/** Long lists of samples are shortened before a message is kept for the "Raw payloads" panel. */
export function shortenSamples(body: Record<string, any>): Record<string, any> {
  const s = body.samples;
  if (!s || typeof s !== 'object' || !s.values || typeof s.values !== 'object') return body;
  const values = Object.fromEntries(Object.entries(s.values).slice(0, MAX_KEYS).map(([k, v]: [string, any]) =>
    [k, Array.isArray(v) ? (v.length > 10 ? [...v.slice(0, 10), `… ${v.length} samples`] : v) : typeof v?.b64 === 'string' ? { ...v, b64: `${v.b64.slice(0, 40)}…` } : v]));
  return { ...body, samples: { ...s, values } };
}
