import { tzOffset } from '@/components/charts/time';
import { gapLimit, holds, limits, mean, median, moments, parting, quantile, sorted, variance } from '../core';
import { peaks, spectrum } from '../dsp';
import { is, toBase } from '../kinds';
import { TooLittle, best, no, ok, type Series, type Tool } from '../types';
import { DAY, HOUR, dur, hz, need, num, pick, plural, round, spanOf, val } from './common';

export interface Runs { on: Array<{ a: number; b: number }>; off: number[]; time: number; all: number; level: number; clear: number }
/** Stretches of running. A reading must clearly pass the level before the state changes, so noise around it is not counted as starts. */
export function onOff(x: Series, given = NaN): Runs {
  const p = is(x, 'state') || (limits(x.v)[0] === 0 && limits(x.v)[1] === 1) ? { level: 0.5, low: 0, high: 1, clear: 1 } : parting(x.v), level = Number.isFinite(given) ? given : p.level, band = Number.isFinite(given) ? 0 : (p.high - p.low) * 0.1, gap = gapLimit(x), on: Runs['on'] = [], off: number[] = []; let state = x.v[0] > level, from = x.t[0], whole = false, time = 0, all = 0;
  const end = (t: number, known: boolean) => { if (state) { on.push({ a: from, b: t }); time += t - from; } else if (whole && known) off.push(t - from); };
  for (let i = 1; i < x.t.length; i++) {
    const d = x.t[i] - x.t[i - 1]; if (d > gap) { end(x.t[i - 1], false); state = x.v[i] > level; from = x.t[i]; whole = false; continue; }
    all += d; const next = state ? x.v[i] > level - band : x.v[i] > level + band; if (next !== state) { end(x.t[i], true); state = next; from = x.t[i]; whole = true; }
  }
  end(x.t[x.t.length - 1], false); return { on, off, time, all, level, clear: p.clear };
}

export const patterns: Tool[] = [
  {
    id: 'cycles', name: 'Repeating cycles', group: 'Patterns over time', takes: 'one', words: 'period rhythm daily weekly seasonal periodicity autocorrelation lomb scargle',
    line: 'Rhythms that come back, how long they are and how strong.', when: 'To find daily and weekly habits, compressor cycles, or any steady rhythm.',
    method: 'A wave is fitted at every possible length (Lomb–Scargle), straight from the times of the readings, so gaps do no harm. Then the readings are folded on the strongest one to show its average shape.',
    params: x => [num('length', 'Fold on a length of', NaN, { unit: x?.fast ? 'ms' : 'h', min: 0, hint: 'Empty uses the strongest cycle' })],
    fit: x => (is(x, 'counter', 'energy') ? no('Needs a parameter that moves up and down') : x.fast ? ok('For fast samples “Spectrum” shows the same in more detail.') : best(is(x, 'temperature', 'humidity', 'pressure') ? 4 : 9, 'finds daily and other rhythms')),
    run: ({ x, num: n }) => {
      need(x, 24); if (limits(x.v)[0] === limits(x.v)[1]) throw new TooLittle(`${x.label} never changes here.`); const s = spectrum(x), span = spanOf(x), found = peaks(s, 6, 3).filter(p => 2000 / p.f <= span * 1.001), given = n('length', 0) * (x.fast ? 1 : HOUR), P = given > 0 ? given : found.length ? 1000 / found[0].f : 0;
      const length = Float64Array.from(s.f, f => 1000 / f), keep = Array.from(length.keys()).filter(i => s.f[i] > 0 && length[i] <= span / 1.5).reverse();
      const chart = { type: 'line' as const, title: 'Strength of every cycle length', x: { label: 'Length of the cycle', kind: 'period' as const }, y: { label: 'Height', unit: x.unit }, traces: [{ name: 'Height', x: keep.map(i => length[i]), y: keep.map(i => s.amp[i]) }], marks: found.slice(0, 4).map(p => ({ x: 1000 / p.f, label: dur(1000 / p.f), tone: 'info' as const })), zero: true };
      if (!P) return { answer: 'No cycle stands out. A rhythm must repeat at least twice in the period to be found.', charts: [chart] };
      const bins = 24, sum = new Float64Array(bins), sq = new Float64Array(bins), c = new Float64Array(bins); for (let i = 0; i < x.v.length; i++) { const b = Math.min(bins - 1, Math.floor((((x.t[i] - x.t[0]) % P) / P) * bins)); sum[b] += x.v[i]; sq[b] += x.v[i] ** 2; c[b]++; }
      const m = Array.from(sum, (v, i) => (c[i] ? v / c[i] : NaN)), all = mean(x.v); let within = 0; for (let b = 0; b < bins; b++) if (c[b]) within += sq[b] - c[b] * m[b] ** 2; const share = Math.max(0, 1 - within / (variance(x.v) * (x.v.length - 1))), ok_ = m.filter(Number.isFinite), swing = Math.max(...ok_) - Math.min(...ok_), name = Math.abs(P / DAY - 1) < 0.03 ? 'a day' : Math.abs(P / (7 * DAY) - 1) < 0.05 ? 'a week' : dur(P), xs = m.map((_, i) => ((i + 0.5) * P) / bins), sd = m.map((v, i) => (c[i] > 1 ? Math.sqrt(Math.max(0, sq[i] / c[i] - v * v)) : 0));
      return { answer: `${x.label} repeats every ${name.replace(/^a /, '')}${x.fast ? ` (${hz(1000 / P)})` : ''}, moving about ${val(swing, x.unit)} each time. This rhythm explains ${val(share * 100)}% of its movement.`, figures: [{ label: 'Strongest cycle', value: P, kind: 'duration' }, { label: 'Low to high', value: round(swing, 4), unit: x.unit }, { label: 'Explained by it', value: round(share * 100, 3), unit: '%' }, { label: 'Seen here', value: round(span / P, 3), unit: 'times' }],
        charts: [chart, { type: 'line', title: `One average cycle of ${name}`, x: { label: 'Since the start of the cycle', kind: 'elapsed' }, y: { label: x.label, unit: x.unit }, traces: [{ name: 'Average', x: xs, y: m, lo: m.map((v, i) => v - sd[i]), hi: m.map((v, i) => v + sd[i]) }], levels: [{ y: all, label: 'Average' }] }],
        tables: [{ title: 'Strongest cycles', head: ['Length', 'Height', 'Times stronger than its surroundings'], kinds: ['duration', 'number', 'number'], rows: found.map(p => [1000 / p.f, round(p.amp, 4), round(p.stands, 3)]) }], notes: s.note ? [s.note] : [] };
    },
  },
  {
    id: 'week', name: 'Hour and weekday map', group: 'Patterns over time', takes: 'one', words: 'heatmap calendar habit office hours night',
    line: 'The usual value for every hour of every weekday.', when: 'To see habits: when a building warms up, when machines run, what is left on at night.',
    method: 'Each reading goes to its hour and weekday in the time zone you see on the page, weighted by how long it held.',
    params: () => [pick('what', 'Show', 'avg', [['avg', 'Average'], ['max', 'Highest']])],
    fit: x => (x.fast ? no(`Needs days of slow readings. Use ${x.label} RMS`) : is(x, 'counter', 'energy') ? no('Needs a parameter that moves up and down') : best(is(x, 'power', 'state', 'flow') ? 3 : 14, 'shows habits by hour and day')),
    run: ({ x, say, tz }) => {
      need(x, 48); if (spanOf(x) < 2 * DAY) throw new TooLittle('This needs at least two days of readings. Show a longer period.'); const w = holds(x), sum = new Float64Array(168), wt = new Float64Array(168), top = new Float64Array(168).fill(-Infinity); let hour = NaN, off = 0;
      for (let i = 0; i < x.v.length; i++) { const h = Math.floor(x.t[i] / HOUR); if (h !== hour) { hour = h; off = tzOffset(tz, x.t[i]); } const l = x.t[i] + off, b = ((Math.floor(l / DAY) + 3) % 7) * 24 + Math.floor((l % DAY) / HOUR); sum[b] += x.v[i] * w[i]; wt[b] += w[i]; top[b] = Math.max(top[b], x.v[i]); }
      const high = say('what', 'avg') === 'max', z = Float32Array.from(sum, (s, i) => (wt[i] ? (high ? top[i] : s / wt[i]) : NaN)), known = Array.from(z.keys()).filter(i => Number.isFinite(z[i])), a = known.reduce((p, i) => (z[i] > z[p] ? i : p), known[0]), b = known.reduce((p, i) => (z[i] < z[p] ? i : p), known[0]), D = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'], at = (i: number) => `${D[Math.floor(i / 24)]} at ${String(i % 24).padStart(2, '0')}:00`;
      const part = (f: (i: number) => boolean) => { let p = 0, q = 0; for (let i = 0; i < 168; i++) if (f(i)) { p += sum[i]; q += wt[i]; } return q ? p / q : NaN; };
      return { answer: `${x.label} is usually highest on ${at(a)} (${val(z[a], x.unit)}) and lowest on ${at(b)} (${val(z[b], x.unit)}).`, figures: [{ label: 'Working days', value: round(part(i => i < 120)), unit: x.unit }, { label: 'Weekend', value: round(part(i => i >= 120)), unit: x.unit }, { label: 'Day, 06:00 to 18:00', value: round(part(i => i % 24 >= 6 && i % 24 < 18)), unit: x.unit }, { label: 'Night', value: round(part(i => i % 24 < 6 || i % 24 >= 18)), unit: x.unit }], charts: [{ type: 'heat', title: `Usual ${x.label} by hour and weekday`, x: { label: 'Hour of the day' }, y: { label: '' }, xs: Array.from({ length: 24 }, (_, i) => i), ys: [0, 1, 2, 3, 4, 5, 6], xNames: Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0')), yNames: D.map(d => d.slice(0, 3)), z, label: x.label, unit: x.unit }], notes: known.length < 168 ? [`${168 - known.length} of the 168 hours of the week have no readings yet and are left empty.`] : [] };
    },
  },
  {
    id: 'onoff', name: 'On and off cycles', group: 'Patterns over time', takes: 'one', words: 'duty cycle starts stops runtime compressor pump switching',
    line: 'How often something starts, how long it runs and rests.', when: 'For pumps, compressors, fans, heaters and doors.',
    method: 'Orion finds the level that best parts “running” from “resting” (Otsu), unless you give one. The value must clearly pass it, so noise is not counted as a start.',
    params: x => (x?.kind === 'state' ? [] : [num('limit', 'Counts as on above', NaN, { unit: x?.unit, hint: 'Empty lets Orion choose' })]),
    fit: x => (is(x, 'counter', 'energy') ? no('Needs power, current or an on/off signal') : is(x, 'state') ? best(1, 'counts starts and running time') : is(x, 'power', 'current') && !x.fast ? best(5, 'counts starts and running time from the load') : x.fast ? ok('') : ok('Useful when the value jumps between two levels.')),
    run: ({ x, num: n }) => {
      need(x, 10); const r = onOff(x, n('limit', NaN)), starts = r.on.filter((o, i) => i || o.a > x.t[0]).length, lengths = r.on.map(o => o.b - o.a);
      if (!Number.isFinite(r.level)) throw new TooLittle(`${x.label} never changes here.`);
      const vague = !Number.isFinite(n('limit', NaN)) && r.clear < 0.7;
      return { answer: `${x.label} was on for ${dur(r.time)}, ${val((100 * r.time) / (r.all || 1))}% of the measured time, and started ${plural(starts, 'time')}.`, figures: [{ label: 'Running', value: r.time, kind: 'duration' }, { label: 'Share of the time', value: round((100 * r.time) / (r.all || 1), 4), unit: '%' }, { label: 'Starts', value: starts }, { label: 'Starts per hour', value: round((starts * HOUR) / (r.all || 1), 3) }, { label: 'Usual run', value: lengths.length ? median(lengths) : null, kind: 'duration' }, { label: 'Longest run', value: lengths.length ? Math.max(...lengths) : null, kind: 'duration' }, { label: 'Usual rest', value: r.off.length ? median(r.off) : null, kind: 'duration' }],
        charts: [{ type: 'line', title: 'When it was on', x: { label: 'Time', kind: 'time' }, y: { label: x.label, unit: x.unit }, traces: [{ name: x.label, x: x.t, y: x.v }], levels: x.kind === 'state' ? [] : [{ y: r.level, label: `On above ${val(r.level, x.unit)}` }], areas: r.on.slice(0, 800).map(o => ({ from: o.a, to: o.b, tone: 'good' as const })) }], tables: [{ title: r.on.length > 200 ? 'Last 200 runs' : 'Runs', head: ['Start', 'Length'], kinds: ['time', 'duration'], rows: r.on.slice(-200).map(o => [o.a, o.b - o.a]) }],
        notes: vague ? ['There is no clear jump between on and off here. Type the level yourself if you know it.'] : [] };
    },
  },
  {
    id: 'compare', name: 'Compare', group: 'Patterns over time', takes: [{ id: 'a', label: 'This parameter' }, { id: 'b', label: 'Compared with', optional: true, hint: 'Leave as it is to compare with itself at another time' }], words: 'before after difference previous period week day two devices side by side',
    line: 'The same thing at another time, or on another device, side by side.', when: 'Before and after a repair, this week against last week, or one machine against its twin.',
    method: 'Both are laid over each other from their own start. The difference counts as real when it is larger than a 95% margin that allows for neighbouring readings being alike.',
    params: () => [pick('against', 'Time to compare with', 'previous', [['same', 'The same time (another parameter)'], ['previous', 'The period just before'], ['day', 'One day earlier'], ['week', 'One week earlier'], ['month', '30 days earlier'], ['year', 'One year earlier']])],
    shift: (p, from, to) => ({ same: 0, previous: to - from, day: DAY, week: 7 * DAY, month: 30 * DAY, year: 365 * DAY } as Record<string, number>)[String(p.against)] ?? to - from,
    fit: x => best(x.fast ? 16 : 15, 'shows what changed since last time'),
    run: ({ input, params, from, to }) => {
      const a = input.a, b = input.b; if (!a) throw new TooLittle('Choose a parameter.'); if (!b?.v.length) throw new TooLittle('There are no readings to compare with. Choose another time or parameter.'); need(a, 5); need(b, 5);
      const back = compare.shift!(params, from, to); if (!back && a.id === b.id) throw new TooLittle('This is the same parameter at the same time. Choose another time or another parameter.');
      const A = moments(a.v), B = moments(b.v), ind = (s: Series, sd: number) => { let r = 0; const m = mean(s.v); for (let i = 1; i < s.v.length; i++) r += (s.v[i] - m) * (s.v[i - 1] - m); const rho = Math.min(0.999, Math.max(0, r / (sd * sd * (s.v.length - 1) || 1))); return Math.max(2, (s.v.length * (1 - rho)) / (1 + rho)); }, margin = 1.96 * Math.sqrt(A.sd ** 2 / ind(a, A.sd) + B.sd ** 2 / ind(b, B.sd)), diff = A.mean - B.mean, same = Math.abs(diff) <= margin, other = b.id !== a.id ? b.label : 'before', sa = sorted(a.v), sb = sorted(b.v), q = [0.05, 0.25, 0.5, 0.75, 0.95], u = a.unit;
      if (a.unit !== b.unit && a.unit && b.unit && toBase(a.unit, a.kind) !== toBase(b.unit, b.kind)) throw new TooLittle(`${a.label} is in ${a.unit} and ${b.label} in ${b.unit}. Choose two with the same unit.`);
      const row = (name: string, x: number, y: number) => [name, round(x), round(y), round(x - y, 4), y ? `${x >= y ? '+' : '−'}${val(Math.abs((100 * (x - y)) / y))}%` : ''], t0 = from, name = (s: Series, is: string) => (a.id === b.id ? is : s.label);
      return { answer: same ? `No real difference: on average ${val(A.mean, u)} against ${val(B.mean, u)} ${b.id === a.id ? 'before' : `for ${b.label}`}, which is within the normal ups and downs.` : `${a.label} is on average ${val(Math.abs(diff), u)}${B.mean ? ` (${val(Math.abs((100 * diff) / B.mean))}%)` : ''} ${diff > 0 ? 'higher' : 'lower'} than ${other}.`, figures: [{ label: 'Difference of the averages', value: round(diff, 4), unit: u, tone: undefined }, { label: 'Margin (95%)', value: `± ${val(margin)}`, unit: u }],
        charts: [{ type: 'line', title: 'Laid over each other', x: { label: 'Since the start', kind: 'elapsed' }, y: { label: a.label, unit: u }, traces: [{ name: name(b, 'Before'), x: b.t.map(t => t - (t0 - back)), y: b.v, color: 1 }, { name: name(a, 'Now'), x: a.t.map(t => t - t0), y: a.v }] }],
        tables: [{ title: 'Side by side', head: ['', name(a, 'Now'), name(b, 'Before'), 'Difference', 'In %'], kinds: ['text', 'number', 'number', 'number', 'text'], rows: [row('Average', A.mean, B.mean), row('RMS', A.rms, B.rms), row('Standard deviation', A.sd, B.sd), row('Lowest', A.min, B.min), row('Highest', A.max, B.max), ...q.map(p => row(`${p * 100}% are below`, quantile(sa, p), quantile(sb, p)))] }] };
    },
  },
];
const compare = patterns.find(t => t.id === 'compare')!;
