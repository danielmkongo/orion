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
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500,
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
  if (step < 1000) return fraction(ms, step, dtf(tz, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(ms));
  const midnight = (ms + tzOffset(tz, ms)) % DAY === 0;
  if (midnight) return dtf(tz, { day: 'numeric', month: 'short' }).format(ms);
  return dtf(tz, step < MINUTE ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : { hour: '2-digit', minute: '2-digit' }).format(ms);
}

/** Adds the part of a second to a clock time. Below a millisecond the hours no longer fit, nor do they matter. */
function fraction(ms: number, step: number, clock: string): string {
  const digits = step >= 100 ? 1 : step >= 10 ? 2 : step >= 1 ? 3 : step >= 0.1 ? 4 : step >= 0.01 ? 5 : 6;
  const part = (((ms % 1000) + 1000) % 1000) / 1000, text = Math.min(part, 1 - 10 ** -digits).toFixed(digits).slice(1);
  return `${step < 1 ? clock.slice(-2) : clock}${text}${step < 1 ? ' s' : ''}`;
}

/** How exactly to write a moment when `span` is on screen: nothing, whole seconds, or the size of the last digit in ms. */
export const exactly = (span: number): boolean | number => (span >= 6 * HOUR ? false : span >= 20_000 ? true : 10 ** Math.floor(Math.log10(span / 1000)));

export const formatMoment = (ms: number, tz: string, seconds: boolean | number = false): string =>
  typeof seconds === 'number' && seconds < 1000 ? fraction(ms, Math.max(1, seconds), formatMoment(ms, tz, true)) : dtf(tz, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), ...(Math.abs(Date.now() - ms) > 300 * DAY ? { year: 'numeric' } : {}) }).format(ms); // the year only when it could be mistaken for this one

export function formatDuration(ms: number): string {
  if (ms > 0 && ms < 1) return `${Number((ms * 1000).toPrecision(3))} µs`;
  if (ms < 1000) return `${Number(Math.max(0, ms).toPrecision(3))} ms`;
  if (ms < 59_500) return `${Number((ms / 1000).toPrecision(ms < 10_000 ? 2 : 3))} s`;
  const m = Math.round(ms / MINUTE);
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
  const text = v.toFixed(digits); return /^-0(\.0+)?$/.test(text) ? text.slice(1) : text; // never “-0.00”
}

/* ── Series ─────────────────────────────────────────────── */

export interface Point { ts: number; value: number; min?: number; max?: number }

function median(sorted: number[]): number {
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
}

/**
 * How long a pause may be before the line breaks, as a share of the normal pace of the sensor: a little late still belongs
 * to the line, almost twice the pace does not. There is no fixed time in it, because every sensor has its own pace.
 */
export const LATE = 1.75;
export const quietAfter = (pace: number, bucketMs = 0) => (pace > 0 ? Math.max(pace * LATE, bucketMs * 2) : Math.max(2 * MINUTE, bucketMs * 2));
/** How long a pause calculations may bridge. One or two missed readings are filled in, so that a spectrum or a sum does not fall apart. */
export const bridgeAfter = (pace: number, bucketMs = 0) => Math.max(pace * 4, bucketMs * 2.5, pace > 0 ? Math.min(2 * MINUTE, pace * 20) : 2 * MINUTE);

/**
 * The normal time between readings, from intervals in rising order. Usually the middle one. A sensor that sends in pairs or
 * bursts, or never quite on time, has many longer waits too: those are its pace, not silence.
 */
export function paceOf(sorted: ArrayLike<number>): number {
  const n = sorted.length; if (!n) return 0;
  const usual = sorted[Math.floor(n / 2)], long = sorted[Math.min(n - 1, Math.floor(n * 0.9))];
  return n >= 3 && long > usual * LATE ? long : usual;
}

/**
 * Whether the line breaks before reading `i`. The wait must be long for this sensor, and also next to the waits around it:
 * a sensor that slows down for a while is still sending. `from` and `to` are the first and last reading that may be looked at.
 */
export function breaksAt(t: (i: number) => number, i: number, limit: number, from: number, to: number): boolean {
  const wait = t(i) - t(i - 1); if (!(wait > limit)) return false;
  const near: number[] = []; for (let k = Math.max(from + 1, i - 5); k <= Math.min(to, i + 5); k++) if (k !== i) near.push(t(k) - t(k - 1));
  if (near.length < 3) return true;
  near.sort((a, b) => b - a); return wait > near[Math.floor(near.length * 0.35)] * LATE;
}

/** Split where a device went quiet, so silence is drawn as a gap and never as a line. */
export function splitGaps(points: Point[], bucketMs = 0): { segments: Point[][]; gaps: Array<{ from: number; to: number }>; quiet: number } {
  if (points.length < 2) return { segments: points.length ? [points] : [], gaps: [], quiet: quietAfter(0, bucketMs) };
  const deltas: number[] = [];
  for (let i = 1; i < points.length; i++) deltas.push(points[i].ts - points[i - 1].ts);
  const limit = quietAfter(paceOf([...deltas].sort((a, b) => a - b)), bucketMs);
  const segments: Point[][] = [];
  const gaps: Array<{ from: number; to: number }> = [];
  let current = [points[0]];
  for (let i = 1; i < points.length; i++) {
    if (breaksAt(k => points[k].ts, i, limit, 0, points.length - 1)) {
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
export function silenceWords(s: Silence, px: number, room: number, tz: string, word = 'signal'): { text: string; upright: boolean } | null {
  const full = s.open === 'start' ? 'No readings' : s.open === 'end' ? `No ${word} since ${formatMoment(s.from, tz)}` : `No ${word} for ${formatDuration(s.to - s.from)}`;
  if (px >= full.length * 6 + 14) return { text: full, upright: false };
  if (px >= 66) return { text: s.open === 'start' ? full : `No ${word}`, upright: false };
  return px >= 15 && room >= 70 ? { text: s.open === 'start' ? 'No readings' : `No ${word}`, upright: true } : null;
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
