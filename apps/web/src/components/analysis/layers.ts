import type { SeriesPoint } from '@/api/telemetry';
import { bridgeAfter, quietAfter } from '@/components/charts/time';
import type { Piece, TileStore } from '@/components/explore/tiles';
import type { Series } from '@/lib/analysis/types';

/** The device a line belongs to when Orion worked it out on this page. */
export const WORKED = '~worked';
const first = (t: ArrayLike<number>, x: number) => { let a = 0, b = t.length; while (a < b) { const m = (a + b) >> 1; if (t[m] < x) a = m + 1; else b = m; } return a; };

/** The readings of the graph, together with signals worked out from them, so both are drawn and scrolled as one. */
export class Layers {
  private own = 0;
  private listeners = new Set<() => void>();
  private set_ = new Map<string, { s: Series; from: number; to: number }>();
  private read = new Map<string, Piece>();
  constructor(private base: TileStore) {}
  get version() { return this.base.version + this.own * 1e7; }
  subscribe = (fn: () => void) => { this.listeners.add(fn); const stop = this.base.subscribe(fn); return () => { this.listeners.delete(fn); stop(); }; };
  want: TileStore['want'] = (device, ...rest) => { if (device !== WORKED) this.base.want(device, ...rest); };
  /** `from` and `to`: the stretch that was worked out. */
  put(all: Series[], from: number, to: number) {
    if (!all.length && !this.set_.size) return;
    this.set_ = new Map(all.map(s => [s.id, { s, from, to }])); this.read.clear(); this.own++; this.listeners.forEach(f => f());
  }
  points(device: string, field: string, level: number, from: number, to: number): Piece {
    if (device !== WORKED) return this.base.points(device, field, level, from, to);
    const got = this.set_.get(field); if (!got) return { points: [], quiet: Infinity, pause: Infinity, missing: [[from, to]], failed: false, idle: true };
    // Whole blocks, so that scrolling by a pixel does not count everything again.
    const block = level * 600, a = Math.floor(from / block) * block, b = Math.ceil(to / block) * block, key = `${field}|${level}|${a}|${b}`, kept = this.read.get(key); if (kept) return kept;
    const { s } = got, out: SeriesPoint[] = [], i0 = Math.max(0, first(s.t, a) - 1), i1 = Math.min(s.t.length, first(s.t, b) + 1);
    if (s.step >= level * 0.7) for (let i = i0; i < i1; i++) out.push([s.t[i], s.v[i], s.v[i], s.v[i], 1]);
    else for (let i = i0; i < i1;) { const cell = Math.floor(s.t[i] / level); let n = 0, sum = 0, lo = Infinity, hi = -Infinity; for (; i < i1 && Math.floor(s.t[i] / level) === cell; i++) { const v = s.v[i]; n++; sum += v; if (v < lo) lo = v; if (v > hi) hi = v; } out.push([cell * level, sum / n, lo, hi, n]); }
    const missing: Piece['missing'] = []; if (got.from > a) missing.push([a, got.from]); if (got.to < b) missing.push([got.to, b]);
    const quiet = quietAfter(s.step, Math.max(level, s.bucketMs)), piece: Piece = { points: out, quiet, pause: bridgeAfter(s.step, Math.max(level, s.bucketMs)), missing, failed: false, idle: true };
    if (this.read.size > 60) this.read.clear(); this.read.set(key, piece); return piece;
  }
}
