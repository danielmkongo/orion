import type { SeriesPoint, Timeseries } from '@/api/telemetry';
import { DAY, HOUR, MINUTE, bridgeAfter, paceOf, quietAfter } from '@/components/charts/time';

/** Size of one point at each zoom level. The same steps the server groups by, so every piece lines up. */
export const LEVELS = [
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 30_000, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 7 * DAY];
/** Points in one piece. A window needs one or two, and a scroll needs the next one. */
export const TILE_POINTS = 500;
const KEEP = 600, AT_ONCE = 5;

/** The finest level that still gives a window about one point for every two pixels. */
export function pickLevel(span: number, width: number): number {
  const wanted = span / Math.min(600, Math.max(150, width / 2));
  return LEVELS.find(l => l >= wanted) ?? LEVELS[LEVELS.length - 1];
}
export const tileSpan = (level: number) => level * TILE_POINTS;

/** Index of the last point at or before `t`; -1 when all are later. */
export function lastBefore(points: SeriesPoint[], t: number): number {
  let lo = 0, hi = points.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (points[m][0] <= t) lo = m + 1; else hi = m; }
  return lo - 1;
}

export interface Piece { points: SeriesPoint[]; quiet: number; /** The same for fast samples, whose blocks have real pauses between them. */ pause: number; missing: Array<[number, number]>; failed: boolean; /** What is missing is not on its way: it was never worked out. */ idle?: boolean }
/** Where the graph gets its points from. */
export type PointStore = Pick<TileStore, 'version' | 'subscribe' | 'want' | 'points'>;
interface Tile { device: string; level: number; index: number; data: Map<string, SeriesPoint[]>; asked: Set<string>; flying: Set<string>; stale: boolean; retryAt: number; used: number }
type Fetch = (device: string, fields: string[], from: number, to: number, points: number) => Promise<Pick<Timeseries, 'series'>>;

/**
 * Readings, fetched in pieces as the reader scrolls and kept while the page is open. A piece that is not here yet is
 * drawn from any other zoom level that covers it, so zooming and scrolling never leave a hole where data is known.
 */
export class TileStore {
  version = 0;
  private tiles = new Map<string, Tile>();
  private listeners = new Set<() => void>();
  private queue: Tile[] = [];
  private busy = 0;
  private flushing = false;
  private clock = 0;
  private read = new Map<string, { version: number; piece: Piece }>();

  constructor(private fetch: Fetch, private now: () => number = Date.now) {}

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private changed() { this.version++; this.listeners.forEach(f => f()); }
  get loading() { return this.busy > 0 || this.queue.length > 0; }

  private tile(device: string, level: number, index: number): Tile {
    const key = `${device}|${level}|${index}`;
    let t = this.tiles.get(key);
    if (!t) this.tiles.set(key, (t = { device, level, index, data: new Map(), asked: new Set(), flying: new Set(), stale: false, retryAt: 0, used: 0 }));
    t.used = ++this.clock;
    return t;
  }

  /** Whether anything of this measurement can be drawn yet. */
  has(device: string, field: string) { for (const t of this.tiles.values()) if (t.device === device && t.data.has(field)) return true; return false; }

  /** Make sure this stretch of time is here, or on its way. */
  want(device: string, fields: string[], level: number, from: number, to: number) {
    const size = tileSpan(level), end = Math.min(to, this.now());
    for (let i = Math.floor(from / size); i * size <= end; i++) {
      const t = this.tile(device, level, i);
      if (t.retryAt > this.now()) continue;
      let more = false;
      for (const f of fields) if (!t.asked.has(f)) { t.asked.add(f); more = true; }
      if ((more || t.stale) && !this.queue.includes(t)) this.queue.push(t);
    }
    if (this.queue.length && !this.flushing) { this.flushing = true; queueMicrotask(() => { this.flushing = false; this.flush(); }); }
  }

  private flush() {
    while (this.busy < AT_ONCE && this.queue.length) {
      const t = this.queue.pop()!; // the newest request is where the reader is now
      const fields = [...t.asked].filter(f => !t.flying.has(f) && (t.stale || !t.data.has(f)));
      if (!fields.length) continue;
      const size = tileSpan(t.level), from = t.index * size;
      t.stale = false; this.busy++; fields.forEach(f => t.flying.add(f));
      if (this.busy === 1) this.listeners.forEach(f => f()); // loading has begun; nothing new to draw yet
      this.fetch(t.device, fields, from, Math.min(from + size - Math.min(0.001, t.level / 2), this.now()), TILE_POINTS)
        .then(r => { for (const f of fields) t.data.set(f, r.series[f] ?? []); t.retryAt = 0; })
        .catch(() => { t.retryAt = this.now() + 5000; for (const f of fields) if (!t.data.has(f)) t.asked.delete(f); setTimeout(() => this.changed(), 5100); })
        .finally(() => { this.busy--; fields.forEach(f => t.flying.delete(f)); this.trim(); this.changed(); this.flush(); });
    }
  }

  /** New readings arrived: fetch the piece that holds the present again. What is drawn stays until then. */
  refresh(device: string) {
    for (const t of this.tiles.values()) if (t.device === device && (t.index + 1) * tileSpan(t.level) > this.now() - 10 * MINUTE) t.stale = true;
    this.changed();
  }

  private trim() {
    if (this.tiles.size <= KEEP) return;
    [...this.tiles.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, this.tiles.size - KEEP).forEach(([k]) => this.tiles.delete(k));
    this.read.clear();
  }

  /** What is known of one measurement between two times, always sorted. */
  points(device: string, field: string, level: number, from: number, to: number): Piece {
    const size = tileSpan(level), end = Math.min(to, this.now()), i0 = Math.floor(from / size), i1 = Math.floor(end / size);
    const key = `${device}|${field}|${level}|${i0}|${i1}`, kept = this.read.get(key);
    if (kept?.version === this.version) return kept.piece;
    const out: SeriesPoint[] = [], missing: Array<[number, number]> = [];
    let widest = level, failed = false;
    for (let i = i0; i <= i1; i++) {
      const t = this.tiles.get(`${device}|${level}|${i}`), own = t?.data.get(field);
      if (own) { for (const p of own) out.push(p); continue; }
      const a = i * size, b = Math.min(a + size, this.now());
      if (t && t.retryAt > this.now()) failed = true;
      const other = this.elsewhere(device, field, level, a, b);
      if (other) { widest = Math.max(widest, other.level); for (const p of other.points) out.push(p); } else missing.push([a, b]);
    }
    const steps: number[] = []; for (let i = 1; i < out.length; i++) steps.push(out[i][0] - out[i - 1][0]);
    const usual = steps.sort((a, b) => a - b)[steps.length >> 1] ?? 0, pace = paceOf(steps);
    // Fast samples fill every column, so a few empty columns already are a pause.
    const full = usual > 0 && usual < 1000 && usual <= widest * 1.01;
    const piece = { points: out, quiet: quietAfter(pace, widest), pause: full ? Math.max(usual * 4, widest * 2.5) : bridgeAfter(usual, widest), missing, failed };
    if (this.read.size > 400) this.read.clear();
    this.read.set(key, { version: this.version, piece });
    return piece;
  }

  /** The same stretch from another zoom level: the nearest coarser one first, then finer ones. */
  private elsewhere(device: string, field: string, level: number, from: number, to: number) {
    const at = LEVELS.indexOf(level);
    for (const l of [...LEVELS.slice(at + 1), ...LEVELS.slice(0, at).reverse()]) {
      const size = tileSpan(l), i0 = Math.floor(from / size), i1 = Math.floor((to - 1) / size);
      if (i1 - i0 > 12) continue;
      const parts: SeriesPoint[] = []; let whole = true;
      for (let i = i0; i <= i1 && whole; i++) {
        const own = this.tiles.get(`${device}|${l}|${i}`)?.data.get(field);
        if (own) { for (const p of own) if (p[0] >= from && p[0] < to) parts.push(p); } else whole = false;
      }
      if (whole) return { level: l, points: parts };
    }
    return null;
  }
}
