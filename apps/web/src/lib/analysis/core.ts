import { bridgeAfter } from '@/components/charts/time';
import { TooLittle, type Series } from './types';

export type Nums = ArrayLike<number>;
export const sorted = (v: Nums) => Float64Array.from(v).sort();
/** Value below which a share of sorted readings lie, with a straight line between neighbours. */
export function quantile(s: Nums, q: number): number {
  if (!s.length) return NaN;
  const at = (s.length - 1) * q, i = Math.floor(at), a = s[i], b = s[Math.min(i + 1, s.length - 1)];
  return a + (b - a) * (at - i);
}
export const median = (v: Nums) => quantile(sorted(v), 0.5);
/** Typical distance from the median, scaled to equal the standard deviation of normally spread readings. */
export function spread(v: Nums, mid = median(v)): number { return median(Float64Array.from(v, x => Math.abs(x - mid))) * 1.4826; }

export function mean(v: Nums): number { let s = 0; for (let i = 0; i < v.length; i++) s += v[i]; return s / v.length; }
export function variance(v: Nums, m = mean(v)): number { let s = 0; for (let i = 0; i < v.length; i++) s += (v[i] - m) ** 2; return v.length > 1 ? s / (v.length - 1) : 0; }
export function limits(v: Nums): [number, number] { let a = Infinity, b = -Infinity; for (let i = 0; i < v.length; i++) { if (v[i] < a) a = v[i]; if (v[i] > b) b = v[i]; } return [a, b]; }
export function rms(v: Nums): number { let s = 0; for (let i = 0; i < v.length; i++) s += v[i] * v[i]; return Math.sqrt(s / v.length); }

export interface Moments { n: number; mean: number; sd: number; min: number; max: number; rms: number; peak: number; crest: number; skew: number; kurt: number }
/** Kurtosis is the full one: 3 for normally spread readings. Skewness and kurtosis are 0 and NaN for a constant. */
export function moments(v: Nums): Moments {
  const n = v.length, m = mean(v), [min, max] = limits(v); let a = 0, b = 0, c = 0, q = 0;
  for (let i = 0; i < n; i++) { const d = v[i] - m, e = d * d; a += e; b += e * d; c += e * e; q += v[i] * v[i]; }
  const vr = a / n, flat = !(vr > 1e-24 * Math.max(1, m * m)), r = Math.sqrt(q / n), peak = Math.max(Math.abs(min), Math.abs(max));
  return { n, mean: m, sd: n > 1 ? Math.sqrt(a / (n - 1)) : 0, min, max, rms: r, peak, crest: r ? peak / r : NaN, skew: flat ? 0 : b / n / vr ** 1.5, kurt: flat ? NaN : c / n / vr ** 2 };
}

/** Stretches without a gap, as [first, after last]. For fast samples one missing sample already splits. */
export function stretches(s: Pick<Series, 't' | 'step' | 'fast' | 'bucketMs'>): Array<[number, number]> {
  const limit = s.fast ? s.step * 1.5 : bridgeAfter(s.step, s.bucketMs), out: Array<[number, number]> = [];
  let a = 0;
  for (let i = 1; i < s.t.length; i++) if (s.t[i] - s.t[i - 1] > limit) { out.push([a, i]); a = i; }
  if (s.t.length) out.push([a, s.t.length]);
  return out;
}
export const gapLimit = (s: Pick<Series, 'step' | 'fast' | 'bucketMs'>) => (s.fast ? s.step * 1.5 : bridgeAfter(s.step, s.bucketMs));

/** The share of time each reading stands for, in ms. Silence is given to nobody. */
export function holds(s: Series): Float64Array {
  const w = new Float64Array(s.t.length), limit = gapLimit(s);
  for (let i = 1; i < s.t.length; i++) { const d = s.t[i] - s.t[i - 1]; if (d <= limit) { w[i] += d / 2; w[i - 1] += d / 2; } }
  for (let i = 0; i < w.length; i++) if (!w[i]) w[i] = s.step; // a reading on its own
  return w;
}

export interface Even { fs: number; step: number; parts: Array<{ t0: number; v: Float64Array }>; moved: boolean }
/** Evenly spaced stretches, which filters and spectra need. Readings are moved onto a regular grid, never across a gap. */
export function even(s: Series, least = 8): Even {
  const step = s.step, parts: Even['parts'] = []; let moved = false;
  for (const [a, b] of stretches(s)) {
    if (b - a < 2) continue;
    if (s.fast) { if (b - a >= least) parts.push({ t0: s.t[a], v: s.v.slice(a, b) }); continue; }
    const n = Math.floor((s.t[b - 1] - s.t[a]) / step + 0.5) + 1;
    if (n < least) continue;
    const v = new Float64Array(n); let j = a;
    for (let i = 0; i < n; i++) {
      const t = Math.min(s.t[a] + i * step, s.t[b - 1]);
      while (j < b - 2 && s.t[j + 1] < t) j++;
      const t0 = s.t[j], t1 = s.t[j + 1];
      if (Math.abs(t0 - t) > step * 0.05 && Math.abs(t1 - t) > step * 0.05) moved = true;
      v[i] = t1 > t0 ? s.v[j] + (s.v[j + 1] - s.v[j]) * Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : s.v[j];
    }
    parts.push({ t0: s.t[a], v });
  }
  if (!parts.length) throw new TooLittle(`There is no unbroken stretch of ${least} readings of ${s.label} here. Show a longer period.`);
  return { fs: 1000 / step, step, parts, moved };
}

/** Index of the last time at or before `t`, -1 when there is none. */
export function before(t: Nums, x: number): number { let lo = 0, hi = t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] <= x) lo = m + 1; else hi = m; } return lo - 1; }

/** Every parameter at the same moments. Pairs are made by time, never by place in the list; moments where one is silent are left out. */
export function together(list: Series[], most = 200_000): { t: Float64Array; v: Float64Array[]; step: number } {
  // The slowest one sets the pace; faster ones are averaged over its interval.
  const base = list.reduce((a, b) => (b.step > a.step * 1.01 ? b : a)), step = base.step, every = Math.max(1, Math.ceil(base.t.length / most));
  const t: number[] = [], cols: number[][] = list.map(() => []);
  const same = list.map(s => s === base || (s.t.length === base.t.length && s.t[0] === base.t[0] && s.t[s.t.length - 1] === base.t[base.t.length - 1] && s.step === base.step));
  const sums = list.map((s, k) => { if (same[k] || !(s.step < step * 0.5)) return null; const c = new Float64Array(s.v.length + 1); for (let i = 0; i < s.v.length; i++) c[i + 1] = c[i] + s.v[i]; return c; });
  const lim = list.map(gapLimit), row = new Array<number>(list.length);
  for (let i = 0; i < base.t.length; i += every) {
    const x = base.t[i]; let whole = true;
    for (let k = 0; k < list.length && whole; k++) {
      const s = list[k];
      if (same[k] && s.t[i] === x) { row[k] = s.v[i]; continue; }
      const c = sums[k];
      if (c) { const a = before(s.t, x - step / 2) + 1, b = before(s.t, x + step / 2) + 1; if (b > a) row[k] = (c[b] - c[a]) / (b - a); else whole = false; continue; }
      const j = before(s.t, x), a = s.t[j], b = s.t[j + 1];
      if (j >= 0 && x - a <= s.step * 0.01) row[k] = s.v[j];
      else if (j >= 0 && b !== undefined && b - a <= lim[k]) row[k] = s.v[j] + ((s.v[j + 1] - s.v[j]) * (x - a)) / (b - a);
      else if (j >= 0 && x - a <= s.step * 0.6) row[k] = s.v[j];
      else if (b !== undefined && b - x <= s.step * 0.6) row[k] = s.v[j + 1];
      else whole = false;
    }
    if (whole) { t.push(x); row.forEach((v, k) => cols[k].push(v)); }
  }
  return { t: Float64Array.from(t), v: cols.map(c => Float64Array.from(c)), step: step * every };
}

export function pearson(a: Nums, b: Nums): number {
  const x = mean(a), y = mean(b); let p = 0, q = 0, r = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - x, e = b[i] - y; p += d * e; q += d * d; r += e * e; }
  return q > 0 && r > 0 ? p / Math.sqrt(q * r) : NaN;
}
export function ranks(v: Nums): Float64Array {
  const at = Uint32Array.from(v, (_, i) => i).sort((a, b) => v[a] - v[b]), out = new Float64Array(v.length);
  for (let i = 0; i < at.length;) { let j = i; while (j + 1 < at.length && v[at[j + 1]] === v[at[i]]) j++; for (let k = i; k <= j; k++) out[at[k]] = (i + j) / 2; i = j + 1; }
  return out;
}

export interface Line { slope: number; at: number; se: number; r2: number; neff: number; sd: number; mt: number; sxx: number }
/**
 * Straight line through readings. Neighbouring readings resemble each other, so the uncertainty counts how many
 * independent ones there really are; without that, a slow wander would look like a certain trend.
 */
export function fitLine(t: Nums, v: Nums): Line {
  const n = v.length, mt = mean(t), mv = mean(v); let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) { const d = t[i] - mt, e = v[i] - mv; sxx += d * d; sxy += d * e; syy += e * e; }
  const slope = sxx ? sxy / sxx : 0; let sse = 0, near = 0, last = 0;
  for (let i = 0; i < n; i++) { const r = v[i] - mv - slope * (t[i] - mt); sse += r * r; if (i) near += r * last; last = r; }
  const rho = sse > 0 ? Math.min(0.9999, Math.max(0, near / sse)) : 0, neff = Math.max(3, (n * (1 - rho)) / (1 + rho));
  const sd = Math.sqrt(sse / Math.max(1, n - 2)), se = sxx ? (Math.sqrt(sse / n / (sxx / n)) / Math.sqrt(Math.max(1, neff - 2))) : 0;
  return { slope, at: mv, se, r2: syy ? 1 - sse / syy : 0, neff, sd, mt, sxx };
}
/** 97.5% point of Student's t, close enough for any number of readings. */
export const t975 = (df: number) => { const d = Math.max(1, df); return d < 1.5 ? 12.7 : d < 2.5 ? 4.3 : 1.96 + 2.37 / d + 2.82 / d ** 2 + 2.6 / d ** 3; };

/** Average inside equal slices of time, for long lists where every reading would only slow things down. */
export function thin(t: Nums, v: Nums, most: number): { t: Float64Array; v: Float64Array } {
  if (t.length <= most) return { t: Float64Array.from(t), v: Float64Array.from(v) };
  const t0 = t[0], w = (t[t.length - 1] - t0) / most || 1, ot: number[] = [], ov: number[] = [];
  let k = 0, a = 0, b = 0, n = 0;
  for (let i = 0; i <= t.length; i++) {
    const c = i < t.length ? Math.min(most - 1, Math.floor((t[i] - t0) / w)) : -1;
    if (c !== k && n) { ot.push(a / n + t0); ov.push(b / n); a = b = n = 0; }
    if (i < t.length) { k = c; a += t[i] - t0; b += v[i]; n++; }
  }
  return { t: Float64Array.from(ot), v: Float64Array.from(ov) };
}

/** The value that best parts readings into a low and a high group (Otsu's method). */
export function parting(v: Nums): { level: number; low: number; high: number; clear: number } {
  const s = sorted(v), n = s.length, all = mean(s); let sum = 0, top = -1, level = NaN, low = NaN, high = NaN; const total = all * n;
  for (let i = 0; i < n - 1; i++) {
    sum += s[i]; if (s[i + 1] === s[i]) continue;
    const a = i + 1, b = n - a, ma = sum / a, mb = (total - sum) / b, between = (a / n) * (b / n) * (ma - mb) ** 2;
    if (between > top) { top = between; level = (s[i] + s[i + 1]) / 2; low = ma; high = mb; }
  }
  const whole = variance(s, all) * ((n - 1) / n);
  return { level: Number.isFinite(level) ? (low + high) / 2 : NaN, low, high, clear: whole > 0 ? top / whole : 0 };
}

/** Pearson's median of neighbours within a time window, for finding what does not fit. */
export function rolling(t: Nums, v: Nums, half: number, how: 'mean' | 'median', parts: Array<[number, number]>): Float64Array {
  const out = new Float64Array(v.length);
  for (const [a, b] of parts) {
    let lo = a, hi = a, sum = 0; const win: number[] = [];
    const find = (x: number) => { let p = 0, q = win.length; while (p < q) { const m = (p + q) >> 1; if (win[m] < x) p = m + 1; else q = m; } return p; };
    for (let i = a; i < b; i++) {
      while (hi < b && t[hi] <= t[i] + half) { if (how === 'mean') sum += v[hi]; else win.splice(find(v[hi]), 0, v[hi]); hi++; }
      while (t[lo] < t[i] - half) { if (how === 'mean') sum -= v[lo]; else win.splice(find(v[lo]), 1); lo++; }
      out[i] = how === 'mean' ? sum / (hi - lo) : win.length % 2 ? win[win.length >> 1] : (win[win.length / 2 - 1] + win[win.length / 2]) / 2;
    }
  }
  return out;
}

/** Slope of a straight line through the readings around each moment, per `ms` of time. Never across a gap. */
export function slopes(x: Pick<Series, 't' | 'v' | 'step' | 'fast' | 'bucketMs'>, half: number, ms: number): Float64Array {
  const y = new Float64Array(x.v.length).fill(NaN);
  for (const [a, b] of stretches(x)) {
    let lo = a, hi = a, k = 0, st = 0, sv = 0, stt = 0, stv = 0; const T0 = x.t[a], tt = (i: number) => (x.t[i] - T0) / ms, V0 = x.v[a];
    for (let i = a; i < b; i++) {
      while (hi < b && x.t[hi] <= x.t[i] + half) { const q = tt(hi), v = x.v[hi] - V0; k++; st += q; sv += v; stt += q * q; stv += q * v; hi++; }
      while (x.t[lo] < x.t[i] - half) { const q = tt(lo), v = x.v[lo] - V0; k--; st -= q; sv -= v; stt -= q * q; stv -= q * v; lo++; }
      const d = k * stt - st * st; if (k > 1 && d > 0) y[i] = (k * stv - st * sv) / d;
    }
  }
  return y;
}
