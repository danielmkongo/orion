import { mean, type Even, type Nums } from './core';
import { TooLittle, type Series } from './types';
import { even } from './core';

/* ── Fourier ── */
const twiddles = new Map<number, [Float64Array, Float64Array]>();
/** In place; the length must be a power of two. */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let x = re[i]; re[i] = re[j]; re[j] = x; x = im[i]; im[i] = im[j]; im[j] = x; } }
  let tw = twiddles.get(n);
  if (!tw) { tw = [new Float64Array(n / 2), new Float64Array(n / 2)]; for (let i = 0; i < n / 2; i++) { tw[0][i] = Math.cos((2 * Math.PI * i) / n); tw[1][i] = -Math.sin((2 * Math.PI * i) / n); } if (twiddles.size > 6) twiddles.clear(); twiddles.set(n, tw); }
  const [c, s] = tw, sign = inverse ? -1 : 1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, jump = n / len;
    for (let i = 0; i < n; i += len) for (let k = 0, w = 0; k < half; k++, w += jump) {
      const a = i + k, b = a + half, wr = c[w], wi = s[w] * sign, xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
export const power2 = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(2, n)));
const floor2 = (n: number) => 2 ** Math.floor(Math.log2(n));
export const hann = (n: number) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
/** Takes away the middle value and the slope, which would otherwise look like a very slow wave. */
export function level(v: Nums): Float64Array {
  const n = v.length, m = mean(v), c = (n - 1) / 2; let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (i - c) * (v[i] - m); sxx += (i - c) ** 2; }
  const b = sxx ? sxy / sxx : 0; return Float64Array.from({ length: n }, (_, i) => v[i] - m - b * (i - c));
}

export interface Spectrum {
  f: Float64Array; /** Height of the wave at each frequency (0 to peak). */ amp: Float64Array; /** Power per hertz. */ psd: Float64Array;
  df: number; fs: number; averages: number; how: 'welch' | 'whole' | 'lomb'; /** Longest wave that can be told apart, in seconds. */ length: number;
  hann: boolean;
}

/** Averages the spectra of overlapping pieces (Welch). Each piece lies inside one unbroken stretch. */
export function welch(parts: Even['parts'], fs: number, size: number): Spectrum {
  const w = hann(size), half = size / 2, pw = new Float64Array(half + 1), sum = w.reduce((a, b) => a + b, 0), sq = w.reduce((a, b) => a + b * b, 0); let k = 0;
  for (const p of parts) for (let at = 0; at + size <= p.v.length; at += half) {
    const re = level(p.v.subarray(at, at + size)), im = new Float64Array(size);
    for (let i = 0; i < size; i++) re[i] *= w[i];
    fft(re, im); k++;
    for (let i = 0; i <= half; i++) pw[i] += re[i] * re[i] + im[i] * im[i];
  }
  if (!k) throw new TooLittle('No unbroken stretch is long enough for a spectrum. Show a longer period.');
  const f = new Float64Array(half + 1), amp = new Float64Array(half + 1), psd = new Float64Array(half + 1);
  for (let i = 0; i <= half; i++) { const one = i === 0 || i === half ? 1 : 2; f[i] = (i * fs) / size; amp[i] = (one * Math.sqrt(pw[i] / k)) / sum; psd[i] = (one * pw[i]) / k / (fs * sq); }
  return { f, amp, psd, df: fs / size, fs, averages: k, how: 'welch', length: size / fs, hann: true };
}

/**
 * Lomb–Scargle with a floating mean: the least-squares fit of a wave at every frequency, straight from the times of the
 * readings. Gaps and uneven steps do no harm.
 */
export function lomb(t: Nums, v: Nums, from: number, to: number, count: number): { f: Float64Array; amp: Float64Array; share: Float64Array } {
  const n = t.length, m = mean(v), t0 = t[0], f = new Float64Array(count), amp = new Float64Array(count), share = new Float64Array(count);
  let yy = 0; for (let i = 0; i < n; i++) yy += (v[i] - m) ** 2; yy /= n;
  for (let k = 0; k < count; k++) {
    const hz = from + ((to - from) * k) / Math.max(1, count - 1), om = 2 * Math.PI * hz; let C = 0, S = 0, YC = 0, YS = 0, CC = 0, CS = 0; f[k] = hz;
    for (let i = 0; i < n; i++) { const a = om * (t[i] - t0), c = Math.cos(a), s = Math.sin(a), y = v[i] - m; C += c; S += s; YC += y * c; YS += y * s; CC += c * c; CS += c * s; }
    C /= n; S /= n; YC /= n; YS /= n; CC = CC / n - C * C; CS = CS / n - C * S; const SS = 1 - (CC + C * C) - S * S, D = CC * SS - CS * CS;
    if (!(D > 1e-12)) continue;
    const a = (YC * SS - YS * CS) / D, b = (YS * CC - YC * CS) / D;
    amp[k] = Math.hypot(a, b); share[k] = yy > 0 ? Math.max(0, Math.min(1, (YC * a + YS * b) / yy)) : 0;
  }
  return { f, amp, share };
}

/** The spectrum by whichever method the readings allow. `size` limits the piece length for fast samples. */
export function spectrum(s: Series, size = 8192): Spectrum & { note?: string } {
  if (s.v.length < 16) throw new TooLittle(`A spectrum needs at least 16 readings; there are ${s.v.length} here.`);
  if (s.fast) {
    const e = even(s, 16), longest = Math.max(...e.parts.map(p => p.v.length));
    return welch(e.parts, e.fs, Math.max(16, Math.min(size, floor2(longest))));
  }
  let e: Even | null = null; try { e = even(s, 16); } catch { /* only scattered readings: the other method still works */ }
  const longest = e?.parts.reduce((a, b) => (b.v.length > a.v.length ? b : a));
  if (e && longest && longest.v.length >= s.v.length * 0.9) {
    // One look at the whole stretch keeps the longest cycles apart.
    const x = level(longest.v), n = x.length, big = power2(n * 4), w = hann(n), re = new Float64Array(big), im = new Float64Array(big), sum = w.reduce((a, b) => a + b, 0), sq = w.reduce((a, b) => a + b * b, 0);
    for (let i = 0; i < n; i++) re[i] = x[i] * w[i]; fft(re, im);
    const half = big / 2, f = new Float64Array(half + 1), amp = new Float64Array(half + 1), psd = new Float64Array(half + 1);
    for (let i = 0; i <= half; i++) { const p = re[i] ** 2 + im[i] ** 2, one = i === 0 || i === half ? 1 : 2; f[i] = (i * e.fs) / big; amp[i] = (one * Math.sqrt(p)) / sum; psd[i] = (one * p) / (e.fs * sq); }
    return { f, amp, psd, df: e.fs / big, fs: e.fs, averages: 1, how: 'whole', length: n / e.fs, hann: true, note: e.moved ? 'The readings were not evenly spaced, so they were first placed on a regular grid.' : undefined };
  }
  let t = Float64Array.from(s.t, x => (x - s.t[0]) / 1000), v = Float64Array.from(s.v), step = s.step / 1000;
  const every = Math.ceil(v.length / 3000);
  if (every > 1) { const a: number[] = [], b: number[] = []; for (let i = 0; i + every <= v.length; i += every) { a.push(mean(t.subarray(i, i + every))); b.push(mean(v.subarray(i, i + every))); } t = Float64Array.from(a); v = Float64Array.from(b); step *= every; }
  const T = t[t.length - 1] - t[0], count = Math.min(9000, Math.max(32, Math.round((T / step / 2) * 4))), top = 0.5 / step;
  // The slope goes first: over a long period it would swallow every slow cycle.
  const mt = mean(t), mv = mean(v); let a = 0, b = 0; for (let i = 0; i < v.length; i++) { a += (t[i] - mt) * (v[i] - mv); b += (t[i] - mt) ** 2; }
  for (let i = 0; i < v.length; i++) v[i] -= mv + (a / b) * (t[i] - mt);
  const r = lomb(t, v, 1 / T, top, count);
  return { f: r.f, amp: r.amp, psd: Float64Array.from(r.amp, x => (x * x * T) / 2), df: (top - 1 / T) / (count - 1), fs: 1 / step, averages: 1, how: 'lomb', length: T, hann: false, note: every > 1 ? `Every ${every} readings were averaged first, so cycles shorter than ${every * 2} readings are not shown.` : 'There are gaps here, so a method was used that needs no even spacing.' };
}

export interface Peak { f: number; amp: number; /** Times stronger than its surroundings. */ stands: number; i: number }
/** Waves that rise clearly above their surroundings, strongest first, with frequency and height read between the lines of the spectrum. */
export function peaks(s: Spectrum, most = 10, least = 4, fromHz = 0): Peak[] {
  const a = s.amp, n = a.length, wide = s.how === 'welch' ? 2 : Math.max(2, Math.round(2 / (s.length * s.df))), out: Peak[] = [];
  const width = Math.max(8, wide * 8);
  for (let i = 1; i < n - 1; i++) {
    if (s.f[i] < fromHz || s.f[i] < 1.5 / s.length || a[i] <= 0) continue;
    let top = true; for (let j = Math.max(0, i - wide); j <= Math.min(n - 1, i + wide) && top; j++) if (a[j] > a[i] || (a[j] === a[i] && j < i)) top = false;
    if (!top) continue;
    const near: number[] = []; for (let j = Math.max(1, i - width * 2); j <= Math.min(n - 1, i + width * 2); j++) if (Math.abs(j - i) > wide * 1.5) near.push(a[j]);
    const floor = near.sort((x, y) => x - y)[near.length >> 1] || 0, stands = floor > 0 ? a[i] / floor : Infinity;
    if (stands < least) continue;
    let f = s.f[i], amp = a[i];
    if (s.how === 'welch') {
      const right = a[i + 1] >= a[i - 1], r = (right ? a[i + 1] : a[i - 1]) / a[i], d = Math.min(0.5, Math.max(0, (2 * r - 1) / (r + 1)));
      f += (right ? d : -d) * s.df; if (d > 1e-6) amp = (a[i] * (1 - d * d) * Math.PI * d) / Math.sin(Math.PI * d);
    } else { const p = a[i - 1], q = a[i + 1], c = p - 2 * a[i] + q, d = c < 0 ? (0.5 * (p - q)) / c : 0; f += d * s.df; amp = a[i] - 0.25 * (p - q) * d; }
    out.push({ f, amp, stands, i });
  }
  return out.sort((x, y) => y.amp - x.amp).slice(0, most);
}

/** Height of the wave at one frequency, allowing for it lying between two lines of the spectrum. */
export function heightAt(s: Spectrum, f: number, slack = 2): { f: number; amp: number; stands: number } {
  const c = f / s.df, a = Math.max(1, Math.floor(c - slack)), b = Math.min(s.amp.length - 2, Math.ceil(c + slack)); let i = a;
  if (b < a) return { f, amp: 0, stands: 0 };
  for (let j = a; j <= b; j++) if (s.amp[j] > s.amp[i]) i = j;
  const r = Math.max(s.amp[i + 1], s.amp[i - 1]) / (s.amp[i] || 1), d = Math.min(0.5, Math.max(0, (2 * r - 1) / (r + 1)));
  const near: number[] = []; for (let j = Math.max(1, i - 24); j <= Math.min(s.amp.length - 1, i + 24); j++) if (Math.abs(j - i) > 3) near.push(s.amp[j]);
  const floor = near.sort((x, y) => x - y)[near.length >> 1] || 0;
  return { f: s.f[i] + (s.amp[i + 1] >= s.amp[i - 1] ? d : -d) * s.df, amp: d > 1e-6 ? (s.amp[i] * (1 - d * d) * Math.PI * d) / Math.sin(Math.PI * d) : s.amp[i], stands: floor > 0 ? s.amp[i] / floor : 0 };
}

/* ── Filters ── */
type Biquad = [number, number, number, number, number];
function sections(type: 'low' | 'high', fc: number, fs: number, order: number): Biquad[] {
  // Two passes halve the level at the corner twice; the corner is moved so the pair together is 3 dB down where it was asked for.
  const c = (Math.SQRT2 - 1) ** (1 / (2 * order)), k = Math.tan((Math.PI * fc) / fs) * (type === 'low' ? 1 / c : c), out: Biquad[] = [];
  for (let i = 0; i < order / 2; i++) {
    const q = 2 * Math.cos((Math.PI * (2 * i + 1)) / (2 * order)), kk = k * k, n = 1 / (1 + q * k + kk);
    out.push(type === 'low' ? [kk * n, 2 * kk * n, kk * n, 2 * (kk - 1) * n, (1 - q * k + kk) * n] : [n, -2 * n, n, 2 * (kk - 1) * n, (1 - q * k + kk) * n]);
  }
  return out;
}
function pass(x: Float64Array, [b0, b1, b2, a1, a2]: Biquad): void {
  // Starts settled on the first value, so a steady signal stays steady from the first reading on.
  const gain = (b0 + b1 + b2) / (1 + a1 + a2), y0 = gain * x[0]; let z2 = b2 * x[0] - a2 * y0, z1 = b1 * x[0] - a1 * y0 + z2;
  for (let i = 0; i < x.length; i++) { const u = x[i], y = b0 * u + z1; z1 = b1 * u - a1 * y + z2; z2 = b2 * u - a2 * y; x[i] = y; }
}
/** Forwards and backwards, so nothing is shifted in time. */
function twice(v: Nums, bank: Biquad[], pad: number): Float64Array {
  const n = v.length, p = Math.min(pad, n - 1), x = new Float64Array(n + 2 * p);
  for (let i = 0; i < p; i++) { x[i] = 2 * v[0] - v[p - i]; x[n + p + i] = 2 * v[n - 1] - v[n - 2 - i]; }
  for (let i = 0; i < n; i++) x[p + i] = v[i];
  for (const b of bank) pass(x, b); x.reverse(); for (const b of bank) pass(x, b); x.reverse();
  return x.slice(p, p + n);
}
export type FilterType = 'low' | 'high' | 'band' | 'stop';
/** Butterworth without delay. `lo` and `hi` in Hz: low uses `hi`, high uses `lo`, band and stop use both. */
export function filter(v: Nums, fs: number, type: FilterType, lo: number, hi: number, order = 4): Float64Array {
  const need = type === 'low' ? [hi] : type === 'high' ? [lo] : [lo, hi];
  if (need.some(f => !(f > 0 && f < fs / 2))) throw new TooLittle(`Choose a frequency between 0 and ${Number((fs / 2).toPrecision(3))} Hz: half the sampling speed is the highest that can be told apart.`);
  if (need.length === 2 && !(lo < hi)) throw new TooLittle('The lower frequency must be below the higher one.');
  const pad = (f: number) => Math.ceil((3 * fs * order) / (2 * f));
  const run = (x: Nums, kind: 'low' | 'high', f: number) => twice(x, sections(kind, f, fs, order), pad(f));
  if (type === 'low') return run(v, 'low', hi);
  if (type === 'high') return run(v, 'high', lo);
  const band = run(run(v, 'high', lo), 'low', hi);
  return type === 'band' ? band : Float64Array.from(band, (x, i) => v[i] - x);
}

/** How strongly the signal swings at each moment: the outline of its waves (Hilbert transform). */
export function outline(v: Nums): Float64Array {
  const n = v.length, big = power2(n), re = new Float64Array(big), im = new Float64Array(big); for (let i = 0; i < n; i++) re[i] = v[i];
  fft(re, im); for (let i = 1; i < big / 2; i++) { re[i] *= 2; im[i] *= 2; } for (let i = big / 2 + 1; i < big; i++) re[i] = im[i] = 0;
  fft(re, im, true); return Float64Array.from({ length: n }, (_, i) => Math.hypot(re[i], im[i]));
}

/** Integrates by frequency, leaving out everything slower than `fc`, where a tiny offset would grow without end. */
export function integrate(v: Nums, fs: number, fc: number, times = 1): Float64Array {
  const x = level(v), n = x.length, big = power2(n * 2), re = new Float64Array(big), im = new Float64Array(big), edge = Math.min(Math.floor(n / 20), Math.ceil((2 * fs) / fc));
  for (let i = 0; i < n; i++) re[i] = x[i] * (i < edge ? 0.5 - 0.5 * Math.cos((Math.PI * i) / edge) : i >= n - edge ? 0.5 - 0.5 * Math.cos((Math.PI * (n - 1 - i)) / edge) : 1);
  fft(re, im);
  for (let i = 0; i < big; i++) {
    const f = ((i <= big / 2 ? i : i - big) * fs) / big, a = Math.abs(f);
    if (a < fc) { re[i] = im[i] = 0; continue; }
    for (let k = 0; k < times; k++) { const w = 2 * Math.PI * f, r = re[i]; re[i] = im[i] / w; im[i] = -r / w; }
  }
  fft(re, im, true); return re.slice(0, n);
}

/** Spectra along time: columns of power per hertz. Columns without data stay empty (NaN). */
export function overTime(e: Even, size: number, columns: number): { times: number[]; f: Float64Array; z: Float32Array[] } {
  const w = hann(size), sq = w.reduce((a, b) => a + b * b, 0), half = size / 2, times: number[] = [], z: Float32Array[] = [];
  const total = e.parts.reduce((a, p) => a + Math.max(0, p.v.length - size + 1), 0); if (!total) throw new TooLittle('No unbroken stretch is long enough for this. Choose shorter pieces or show a longer period.');
  const hop = Math.max(Math.floor(size / 4), Math.ceil(total / columns));
  e.parts.forEach(p => {
    if (p.v.length < size) return;
    if (times.length) { times.push(p.t0 - e.step); z.push(new Float32Array(half + 1).fill(NaN)); }
    for (let at = 0; at + size <= p.v.length; at += hop) {
      const re = level(p.v.subarray(at, at + size)), im = new Float64Array(size), row = new Float32Array(half + 1); for (let i = 0; i < size; i++) re[i] *= w[i]; fft(re, im);
      for (let i = 0; i <= half; i++) row[i] = ((i === 0 || i === half ? 1 : 2) * (re[i] ** 2 + im[i] ** 2)) / (e.fs * sq);
      times.push(p.t0 + (at + size / 2) * e.step); z.push(row);
    }
  });
  return { times, f: Float64Array.from({ length: half + 1 }, (_, i) => (i * e.fs) / size), z };
}

/** How alike two signals are at each frequency (0 to 1), how much stronger the second is, and how far it lags. */
export function cross(a: Even['parts'], b: Even['parts'], fs: number, size: number) {
  const w = hann(size), half = size / 2, aa = new Float64Array(half + 1), bb = aa.slice(), xr = aa.slice(), xi = aa.slice(); let k = 0;
  a.forEach((p, n) => { for (let at = 0; at + size <= Math.min(p.v.length, b[n].v.length); at += half) {
    // Two real signals in one transform: one as the real part, the other as the imaginary part.
    const x = level(p.v.subarray(at, at + size)), y = level(b[n].v.subarray(at, at + size)); for (let i = 0; i < size; i++) { x[i] *= w[i]; y[i] *= w[i]; } fft(x, y); k++;
    for (let i = 0; i <= half; i++) { const j = (size - i) % size, ar = (x[i] + x[j]) / 2, ai = (y[i] - y[j]) / 2, br = (y[i] + y[j]) / 2, bi = (x[j] - x[i]) / 2; aa[i] += ar * ar + ai * ai; bb[i] += br * br + bi * bi; xr[i] += ar * br + ai * bi; xi[i] += ar * bi - ai * br; }
  } });
  if (k < 4) throw new TooLittle('Comparing frequencies needs at least four pieces of data. Choose shorter pieces or show a longer period.');
  return {
    averages: k, f: Float64Array.from({ length: half + 1 }, (_, i) => (i * fs) / size),
    alike: Float64Array.from(aa, (x, i) => (x * bb[i] > 0 ? (xr[i] ** 2 + xi[i] ** 2) / (x * bb[i]) : 0)),
    gain: Float64Array.from(aa, (x, i) => (x > 0 ? Math.hypot(xr[i], xi[i]) / x : 0)), phase: Float64Array.from(xr, (x, i) => (Math.atan2(xi[i], x) * 180) / Math.PI),
  };
}
