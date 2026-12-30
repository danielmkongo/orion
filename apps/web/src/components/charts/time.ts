/** Time and number maths shared by every chart. Pure functions, covered by test/charts.test.ts. */

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

/* ── Ranges ─────────────────────────────────────────────── */

export type TimeRange =
  | { id: string; ms: number }
  | { id: 'custom'; from: number; to: number };

export const RANGES: Array<{ id: string; label: string; ms: number }> = [
  { id: '1h', label: '1H', ms: HOUR },
  { id: '6h', label: '6H', ms: 6 * HOUR },
  { id: '24h', label: '24H', ms: DAY },
  { id: '7d', label: '7D', ms: 7 * DAY },
  { id: '30d', label: '30D', ms: 30 * DAY },
  { id: '90d', label: '90D', ms: 90 * DAY },
];

export const preset = (id: string): TimeRange => {
  const r = RANGES.find(x => x.id === id) ?? RANGES[2];
  return { id: r.id, ms: r.ms };
};

export function resolveRange(range: TimeRange, now = Date.now()): { from: number; to: number } {
  return 'from' in range ? { from: range.from, to: range.to } : { from: now - range.ms, to: now };
}

export const rangeSpan = (range: TimeRange) => ('from' in range ? range.to - range.from : range.ms);

/** How often a live view is worth refreshing: a 30-day chart does not change every ten seconds. */
export function refreshEvery(range: TimeRange): number | false {
  if ('from' in range) return false;
  if (range.ms <= HOUR) return 10_000;
  if (range.ms <= 6 * HOUR) return 30_000;
  if (range.ms <= DAY) return 60_000;
  return 5 * MINUTE;
}

/* ── Time zones ─────────────────────────────────────────── */

const formatters = new Map<string, Intl.DateTimeFormat>();
export function dtf(tz: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = tz + JSON.stringify(options);
  let f = formatters.get(key);
  if (!f) {
    try { f = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: tz }); }
    catch { f = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }); }
    formatters.set(key, f);
  }
  return f;
}

/** Offset of `tz` from UTC in ms at that instant, positive east of Greenwich. */
export function tzOffset(tz: string, utcMs: number): number {
  const p: Record<string, number> = {};
  const f = dtf(tz, { hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  for (const part of f.formatToParts(utcMs)) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(utcMs / 1000) * 1000;
}

/** Clock digits in `tz`, written as if they were UTC → the real instant. */
export function wallToUtc(wallMs: number, tz: string): number {
  const guess = wallMs - tzOffset(tz, wallMs);
  return wallMs - tzOffset(tz, guess);
}

/** Value for a datetime-local input showing `ms` in `tz`. */
export const toInput = (ms: number, tz: string) => new Date(ms + tzOffset(tz, ms)).toISOString().slice(0, 16);
/** Reads a datetime-local input as a time in `tz`. NaN when empty or incomplete. */
export const fromInput = (value: string, tz: string) => {
  const wall = Date.parse(`${value}:00Z`);
  return Number.isFinite(wall) ? wallToUtc(wall, tz) : NaN;
};

const STEPS = [
  1000, 2000, 5000, 10_000, 15_000, 30_000,
  MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE,
  HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR,
  DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 60 * DAY, 90 * DAY, 180 * DAY, 365 * DAY,
];

/** Ticks on round local times (midnight, 06:00, …) rather than at arbitrary fractions of the window. */
export function timeTicks(from: number, to: number, tz: string, maxTicks: number): { ticks: number[]; step: number } {
  const span = to - from;
  const step = STEPS.find(s => span / s <= maxTicks) ?? STEPS[STEPS.length - 1];
  const start = from + tzOffset(tz, from);
  const ticks: number[] = [];
  for (let wall = Math.ceil(start / step) * step; ticks.length < 60; wall += step) {
    const t = wallToUtc(wall, tz);
    if (t > to) break;
    if (t >= from) ticks.push(t);
  }
  return { ticks, step };
}

export function formatTick(ms: number, step: number, tz: string): string {
  if (step >= DAY) return dtf(tz, { day: 'numeric', month: 'short' }).format(ms);
  const midnight = (ms + tzOffset(tz, ms)) % DAY === 0;
  if (midnight) return dtf(tz, { day: 'numeric', month: 'short' }).format(ms);
  return dtf(tz, step < MINUTE ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : { hour: '2-digit', minute: '2-digit' }).format(ms);
}

export const formatMoment = (ms: number, tz: string, seconds = false) =>
  dtf(tz, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), ...(Math.abs(Date.now() - ms) > 300 * DAY ? { year: 'numeric' } : {}) }).format(ms); // the year only when it could be mistaken for this one

export function formatDuration(ms: number): string {
  const m = Math.round(ms / MINUTE);
  if (m < 1) return `${Math.max(0, Math.round(ms / 1000))} s`;
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} days ${h % 24} h` : `${d} days`;
}

/* ── Values ─────────────────────────────────────────────── */

export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!(max > min)) return [min];
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw * 0.999)!;
  const out: number[] = [];
  for (let i = Math.ceil(min / step - 1e-9); i * step <= max + step * 1e-9; i++) out.push(Number((i * step).toPrecision(12)));
  return out;
}

export function formatValue(v: number | null | undefined, range?: number): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 1e6) return `${(v / 1e6).toFixed(abs >= 1e8 ? 0 : 1)}M`;
  if (abs >= 1e4) return `${(v / 1e3).toFixed(abs >= 1e5 ? 0 : 1)}k`;
  if (Number.isInteger(v)) return String(v);
  // Coordinates and small voltages need more digits than temperatures do.
  const scale = range && range > 0 ? range : abs;
  const digits = scale >= 100 ? 0 : scale >= 10 ? 1 : scale >= 1 ? 2 : scale >= 0.1 ? 3 : 4;
  return v.toFixed(digits);
}

/* ── Series ─────────────────────────────────────────────── */

export interface Point { ts: number; value: number; min?: number; max?: number }

function median(sorted: number[]): number {
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
}

/** Split where a device went quiet, so silence is drawn as a gap and never as a line. */
export function splitGaps(points: Point[], bucketMs = 0): { segments: Point[][]; gaps: Array<{ from: number; to: number }>; quiet: number } {
  if (points.length < 2) return { segments: points.length ? [points] : [], gaps: [], quiet: Math.max(bucketMs * 2.5, 2 * MINUTE) };
  const deltas: number[] = [];
  for (let i = 1; i < points.length; i++) deltas.push(points[i].ts - points[i - 1].ts);
  const limit = Math.max(median([...deltas].sort((a, b) => a - b)) * 4, bucketMs * 2.5, 2 * MINUTE);
  const segments: Point[][] = [];
  const gaps: Array<{ from: number; to: number }> = [];
  let current = [points[0]];
  for (let i = 1; i < points.length; i++) {
    if (deltas[i - 1] > limit) {
      segments.push(current);
      gaps.push({ from: points[i - 1].ts, to: points[i].ts });
      current = [];
    }
    current.push(points[i]);
  }
  segments.push(current);
  return { segments, gaps, quiet: limit };
}

/** A stretch in which nothing arrived. `open` when it runs past the first or the last known reading. */
export interface Silence { from: number; to: number; open?: 'start' | 'end' }

/** Where every line on a graph is silent at once: the empty places a reader could take for part of the picture. */
export function silences(lines: Array<{ heard: Array<[number, number]>; quiet: number }>, from: number, to: number): Silence[] {
  const heard = lines.flatMap(l => l.heard).sort((a, b) => a[0] - b[0]);
  if (!heard.length) return [];
  const least = Math.min(...lines.map(l => l.quiet)), out: Silence[] = [];
  const add = (a: number, b: number, open?: Silence['open']) => { if (b > from && a < to && b - a > least) out.push({ from: a, to: b, ...(open ? { open } : {}) }); };
  add(from, heard[0][0], 'start');
  let end = heard[0][1];
  for (const [a, b] of heard) { if (a > end) add(end, a); end = Math.max(end, b); }
  add(end, to, 'end');
  return out;
}

/** What to write in a silence `px` wide: all of it, only "No signal", the same turned upright, or nothing when even that would not fit. */
export function silenceWords(s: Silence, px: number, room: number, tz: string): { text: string; upright: boolean } | null {
  const full = s.open === 'start' ? 'No readings' : s.open === 'end' ? `No signal since ${formatMoment(s.from, tz)}` : `No signal for ${formatDuration(s.to - s.from)}`;
  if (px >= full.length * 6 + 14) return { text: full, upright: false };
  if (px >= 66) return { text: s.open === 'start' ? full : 'No signal', upright: false };
  return px >= 15 && room >= 70 ? { text: s.open === 'start' ? 'No readings' : 'No signal', upright: true } : null;
}

/** Index of the point nearest to `ts` in time-sorted data. */
export function nearest(points: Point[], ts: number): number {
  if (!points.length) return -1;
  let lo = 0, hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].ts < ts) lo = mid + 1; else hi = mid;
  }
  return lo > 0 && ts - points[lo - 1].ts <= points[lo].ts - ts ? lo - 1 : lo;
}

/**
 * Readings that do not fit their surroundings. Each is compared with the median of its neighbours, scaled
 * by their typical deviation, so a daily cycle or a slow drift is not flagged but a sudden spike is.
 */
export function findAnomalies(points: Point[], strength = 6, window = 12): Point[] {
  if (points.length < window * 2) return [];
  const residuals = points.map((p, i) => {
    const around: number[] = [];
    for (let j = Math.max(0, i - window); j <= Math.min(points.length - 1, i + window); j++) if (j !== i) around.push(points[j].value);
    return p.value - median(around.sort((a, b) => a - b));
  });
  const spread = median(residuals.map(Math.abs).sort((a, b) => a - b)) * 1.4826;
  const values = points.map(p => p.value);
  const range = values.reduce((a, b) => Math.max(a, b), -Infinity) - values.reduce((a, b) => Math.min(a, b), Infinity);
  const limit = Math.max(spread * strength, range * 0.12); // ignore flicker in almost constant signals
  if (!limit) return [];
  return points.filter((_, i) => Math.abs(residuals[i]) > limit);
}
