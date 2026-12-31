import { gapLimit, mean, rolling, slopes, stretches } from './core';
import { filter } from './dsp';
import { dur as formatDuration, nice, num, pick } from './tools/common';
import { TooLittle, type Info, type Param, type Series, type Setting } from './types';

/** Work done on the signal itself. The result is drawn with the signal, and every tool can start from it. */
export type StepType = 'mean' | 'median' | 'ema' | 'diff' | 'int' | 'low' | 'high' | 'band' | 'notch';
export interface Step {
  id: string; type: StepType;
  /** What it works on, on every device that has it: a parameter, a formula (`=name`) or an earlier step (`~id`). */
  on: string; params: Record<string, Setting>;
  /** Not drawn, but still there for the tools. */
  hidden?: boolean;
  /** Steps made together, for several lines at once, share this. They are shown, set and removed as one. */
  set?: string;
  /** Drawn in a graph of its own under the signal. Whatever changes the unit always is. */
  below?: boolean;
}
type About = Pick<Info, 'step' | 'fast' | 'unit'>;
interface StepDef { type: StepType; name: string; group: 'Smooth' | 'Calculus' | 'Filter'; line: string; when: string; words: string; params: (x: About, own?: Record<string, Setting>) => Param[]; tag: (p: Record<string, Setting>, fast: boolean) => string; sameUnit: boolean }

const TIME = { s: 1000, min: 60_000, h: 3_600_000 } as const;
/** The unit of time is chosen once, when the step is added, so that results keep their unit while zooming. */
const timeFor = (step: number): keyof typeof TIME => (step < 200 ? 's' : step < 20_000 ? 'min' : 'h');
const time = (p: Record<string, Setting>) => (p.per === 's' || p.per === 'min' ? p.per : 'h');
const n = (v: Setting | undefined, fallback: number) => (v === '' || v === undefined || !Number.isFinite(Number(v)) ? fallback : Number(v));
const waves = (x: About, readings: number, own?: Record<string, Setting>) => (x.fast ? nice(1000 / x.step / readings) : nice((x.step * readings) / TIME[time(own ?? { per: timeFor(x.step) })]));
/** Fast sensors are set in hertz, slow ones by how long a wave takes. */
const edge = (id: string, label: string, slowLabel: string, x: About, readings: number, own?: Record<string, Setting>) => num(id, x.fast ? label : slowLabel, waves(x, readings, own), { unit: x.fast ? 'Hz' : time(own ?? { per: timeFor(x.step) }), min: 0, ...(x.fast ? { max: 500 / x.step, hint: `Up to ${nice(500 / x.step)} Hz, half the sampling speed` } : { hint: 'How long one wave takes' }) });
const say = (p: Record<string, Setting>, id: string, fast: boolean) => (fast ? `${n(p[id], 0)} Hz` : `${n(p[id], 0)} ${time(p)}`);
const LONG: Record<string, { ms: number; name: string }> = { ms: { ms: 1, name: 'milliseconds' }, s: { ms: 1000, name: 'seconds' }, min: { ms: 60_000, name: 'minutes' }, h: { ms: 3_600_000, name: 'hours' }, d: { ms: 86_400_000, name: 'days' } };
/** One of these in milliseconds; for `r`, readings, it depends on the pace. */
export const unitMs = (by: Setting | undefined, step: number) => LONG[String(by)]?.ms ?? step;
/** How much is taken together: a length of time, which people can picture and which means the same for every sensor, or a number of readings. */
const span = (label: string, readings: number) => (x: About, own?: Record<string, Setting>): Param[] => {
  const ms = x.step * readings, by = own ? (LONG[String(own.by)] ? String(own.by) : 'r') : ms < 1000 ? 'ms' : ms < 120_000 ? 's' : ms < 7_200_000 ? 'min' : ms < 259_200_000 ? 'h' : 'd';
  return [num('n', label, by === 'r' ? readings : nice(ms / LONG[by].ms), { min: 0, max: 1e9, hint: 'How much is taken together. Longer is calmer' }), pick('by', 'In', by, [...Object.entries(LONG).filter(([, u]) => u.ms * 1000 >= x.step && u.ms <= x.step * 100_000).map(([k, u]) => [k, u.name] as [string, string]), ['r', 'readings']])];
};
/** Half of that, to both sides of each reading. */
const half = (p: Record<string, Setting>, x: Pick<Series, 'step'>, readings: number) => {
  if (LONG[String(p.by)]) { const ms = n(p.n, 0) * LONG[String(p.by)].ms; if (!(ms >= x.step * 1.99)) throw new TooLittle(`Readings are ${formatDuration(x.step)} apart. Take at least ${formatDuration(x.step * 2)} together.`); return ms / 2 + 0.01 * x.step; }
  const k = n(p.n, readings); if (!(k >= 2)) throw new TooLittle('Take at least 2 readings together.'); return ((k - 1) / 2 + 0.01) * x.step;
};
const over = (p: Record<string, Setting>, readings: number) => (LONG[String(p.by)] ? `over ${n(p.n, 0)} ${p.by === 'd' ? (n(p.n, 0) === 1 ? 'day' : 'days') : p.by}` : `of ${n(p.n, readings)}`);

export const STEPS: StepDef[] = [
  { type: 'mean', name: 'Moving average', group: 'Smooth', sameUnit: true, words: 'ma smooth noise rolling mean', line: 'Evens out noise by averaging neighbouring readings.', when: 'The everyday way to make a jittery line readable.', params: span('Average over', 10), tag: p => `average ${over(p, 10)}` },
  { type: 'median', name: 'Moving median', group: 'Smooth', sameUnit: true, words: 'despike smooth outlier', line: 'Removes single spikes and keeps sharp steps sharp.', when: 'When a sensor now and then sends one wrong value.', params: span('Median over', 10), tag: p => `median ${over(p, 10)}` },
  { type: 'ema', name: 'Exponential average', group: 'Smooth', sameUnit: true, words: 'ema exponential alpha smooth', line: 'Smooths as readings come in, giving the newest the most weight.', when: 'To see what a controller or a device with this filter would see. It follows a little late.', params: () => [num('a', 'Weight of the newest (α)', 0.2, { min: 0.0001, max: 1, hint: 'Between 0 and 1. Smaller is smoother and later' })], tag: p => `EMA α ${n(p.a, 0.2)}` },
  { type: 'diff', name: 'Differentiate', group: 'Calculus', sameUnit: false, words: 'derivative d/dt slope rate of change differential speed rising falling', line: 'd/dt: how fast the value changes at each moment.', when: 'Temperature into heating speed, position into speed, a meter into use per hour.', params: span('Slope over', 3), tag: () => 'd/dt' },
  { type: 'int', name: 'Integrate', group: 'Calculus', sameUnit: false, words: 'integral ∫ dt sum area accumulate cumulative integration running total energy volume amp hours', line: '∫ dt: adds the value up over time.', when: 'Power into energy, flow into volume, acceleration into speed.', params: x => [pick('zero', 'Average first', x.fast ? 'off' : 'keep', [['keep', 'Keep it'], ['off', 'Take it off']], 'Taking the average off stops a small offset from growing without end. Use it for vibration and other waves')], tag: () => '∫ dt' },
  { type: 'low', name: 'Low pass', group: 'Filter', sameUnit: true, words: 'lp lowpass butterworth cutoff filter noise', line: 'Keeps slow movement and removes everything faster.', when: 'To take off noise above the frequencies you care about.', params: (x, own) => [edge('f', 'Cutoff', 'Shortest wave kept', x, 12, own)], tag: (p, fast) => `low pass ${say(p, 'f', fast)}` },
  { type: 'high', name: 'High pass', group: 'Filter', sameUnit: true, words: 'hp highpass butterworth cutoff filter drift offset', line: 'Keeps fast movement and removes offset and drift.', when: 'To take gravity or slow drift out of a vibration signal.', params: (x, own) => [edge('f', 'Cutoff', 'Longest wave kept', x, 120, own)], tag: (p, fast) => `high pass ${say(p, 'f', fast)}` },
  { type: 'band', name: 'Band pass', group: 'Filter', sameUnit: true, words: 'bp bandpass butterworth filter range', line: 'Keeps one range of frequencies only.', when: 'To look at one source on its own, such as a shaft or a gear.', params: (x, own) => (x.fast ? [edge('lo', 'From', '', x, 50, own), edge('hi', 'To', '', x, 6, own)] : [edge('hi', '', 'Shortest wave', x, 12, own), edge('lo', '', 'Longest wave', x, 120, own)]), tag: (p, fast) => `band pass ${fast ? n(p.lo, 0) : n(p.hi, 0)} to ${say(p, fast ? 'hi' : 'lo', fast)}` },
  { type: 'notch', name: 'Notch', group: 'Filter', sameUnit: true, words: 'band stop reject hum 50 hz 60 hz mains filter', line: 'Removes one frequency and leaves the rest.', when: 'To take mains hum or one loud tone out of the signal.', params: (x, own) => [x.fast && 500 / x.step > 60 ? num('f', 'Centre', 50, { unit: 'Hz', min: 0, max: 500 / x.step, hint: '50 Hz or 60 Hz for mains hum' }) : edge('f', 'Centre', 'Wave to remove', x, 24, own), num('w', 'Width', 0.5, { unit: 'octaves', min: 0.02, max: 4, hint: '1 octave is from one frequency to twice as much' })], tag: (p, fast) => `notch ${say(p, 'f', fast)}` },
];
export const stepOf = (type: string) => STEPS.find(s => s.type === type);
/** Settings a new step starts with. They are kept with the step, so it means the same for any period. */
export function startWith(type: StepType, x: About): Record<string, Setting> {
  return { ...Object.fromEntries(stepOf(type)!.params(x).map(p => [p.id, p.value])), per: timeFor(x.step) };
}

/** What adding up over time gives: watts become watt-hours, litres per minute become litres. */
export function areaUnit(unit: string, per: keyof typeof TIME): { unit: string; ms: number } {
  const u = unit.trim(), rate = /^(.+)\/(s|sec|min|h|hr|hour)$/i.exec(u);
  if (/^[kMG]?W$|^[kMG]?VA$|^[kM]?var$|^m?A$/.test(u)) return { unit: `${u}h`, ms: TIME.h };
  if (rate) return { unit: rate[1], ms: /^s/i.test(rate[2]) ? TIME.s : /^m/i.test(rate[2]) ? TIME.min : TIME.h };
  if (/^m\/s[²2]$|^m\/s\^2$/.test(u)) return { unit: 'm/s', ms: TIME.s };
  if (/^lpm$/i.test(u)) return { unit: 'L', ms: TIME.min }; if (/^gpm$/i.test(u)) return { unit: 'gal', ms: TIME.min };
  return { unit: u ? `${u}·${per}` : per, ms: TIME[per] };
}
/** What differentiating gives: a distance becomes a speed, kilowatt-hours become kilowatts. */
export function slopeUnit(unit: string, per: keyof typeof TIME): { unit: string; ms: number } {
  const u = unit.trim(); if (/^[kMG]?Wh$|^m?Ah$/.test(u)) return { unit: u.slice(0, -1), ms: TIME.h }; if (u === 'm/s') return { unit: 'm/s²', ms: TIME.s };
  return { unit: `${u || '1'}/${per}`, ms: TIME[per] };
}
export const unitAfter = (s: Pick<Step, 'type' | 'params'>, unit: string) => (s.type === 'diff' ? slopeUnit(unit, time(s.params)).unit : s.type === 'int' ? areaUnit(unit, time(s.params)).unit : unit);

/** Area under the line between neighbouring readings. It stands still where nothing was measured. */
export function area(x: Series, ms: number, offset = 0): Float64Array {
  const y = new Float64Array(x.v.length), limit = gapLimit(x); let sum = 0;
  for (let i = 1; i < y.length; i++) { const d = x.t[i] - x.t[i - 1]; if (d <= limit) sum += (((x.v[i] + x.v[i - 1]) / 2 - offset) * d) / ms; y[i] = sum; }
  return y;
}

/** One step, worked out. Never across a gap: each unbroken stretch stands on its own. */
export function runStep(step: Pick<Step, 'type' | 'params'>, x: Series): Float64Array {
  const p = step.params, own = stretches(x), y = new Float64Array(x.v.length).fill(NaN), per = time(p);
  if (step.type === 'mean' || step.type === 'median') return rolling(x.t, x.v, half(p, x, 10), step.type, own);
  if (step.type === 'ema') { const a = n(p.a, 0.2); if (!(a > 0 && a <= 1)) throw new TooLittle('The weight must be between 0 and 1.'); for (const [i0, i1] of own) { y[i0] = x.v[i0]; for (let i = i0 + 1; i < i1; i++) y[i] = a * x.v[i] + (1 - a) * y[i - 1]; } return y; }
  if (step.type === 'diff') return slopes(x, half(p, x, 3), slopeUnit(x.unit, per).ms);
  if (step.type === 'int') return area(x, areaUnit(x.unit, per).ms, p.zero === 'off' ? mean(x.v) : 0);
  const hz = (id: string) => { const v = n(p[id], 0); return x.fast ? v : 1000 / (v * TIME[per]); }, long = own.filter(([a, b]) => b - a >= 12), w = n(p.w, 0.5) / 2;
  if (!long.length) throw new TooLittle('There is no unbroken stretch of 12 readings here. Show a longer period.');
  const f = hz('f'), [type, lo, hi] = step.type === 'low' ? ['low', 0, f] as const : step.type === 'high' ? ['high', f, 0] as const : step.type === 'band' ? ['band', hz('lo'), hz('hi')] as const : ['stop', f * 2 ** -w, f * 2 ** w] as const;
  for (const [a, b] of long) y.set(filter(x.v.subarray(a, b), 1000 / x.step, type, lo, hi, 4), a);
  return y;
}
const done = new WeakMap<Float64Array, Map<string, Series>>();
/** The same work on the same readings is done once, however many cards ask for it. */
export function applyStep(step: Step, x: Series, as: Pick<Series, 'id' | 'label' | 'unit' | 'kind'>): Series {
  let by = done.get(x.v); if (!by) done.set(x.v, (by = new Map())); const key = JSON.stringify([step.type, step.params, x.unit]); let out = by.get(key);
  if (!out) { const y = runStep(step, x); let k = 0; const t = new Float64Array(y.length), v = new Float64Array(y.length); for (let i = 0; i < y.length; i++) if (Number.isFinite(y[i])) { t[k] = x.t[i]; v[k++] = y[i]; } out = { ...x, t: t.slice(0, k), v: v.slice(0, k) }; if (by.size > 12) by.clear(); by.set(key, out); }
  return { ...out, ...as };
}
