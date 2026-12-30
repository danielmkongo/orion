import { gapLimit, holds, mean, moments, quantile, rolling, slopes, sorted, stretches, thin, fitLine, t975 } from '../core';
import { filter } from '../dsp';
import { is, toBase } from '../kinds';
import { area, areaUnit } from '../steps';
import { TooLittle, best, no, ok, type Info, type Tool } from '../types';
import { DAY, HOUR, dur, need, nice, num, per, pick, round, spanOf, val, when } from './common';

const counts = (x: Info) => is(x, 'counter', 'energy');

export const overview: Tool[] = [
  {
    id: 'stats', name: 'Statistics', group: 'Overview', takes: 'one', words: 'average mean spread percentile rms peak crest factor skewness kurtosis standard deviation',
    line: 'The middle, the spread and the shape of the readings in figures.', when: 'First look at any parameter, or to write down how it normally behaves.',
    method: 'Standard deviation divides by n − 1. RMS and peak are measured from zero. Kurtosis is 3 for normally spread readings; higher means more sudden spikes. When readings are uneven, the average over time counts each one for as long as it held.',
    fit: x => (is(x, 'state') ? ok('On and off has few statistics; “On and off cycles” says more.') : counts(x) ? ok('A meter only goes up, so its average says little.') : best(x.fast ? 6 : 2, x.fast ? 'RMS, peak and crest factor sum up a waveform' : 'the normal range of this parameter at a glance')),
    run: ({ x }) => {
      need(x, 2); const m = moments(x.v), s = sorted(x.v), w = holds(x); let a = 0, b = 0; for (let i = 0; i < w.length; i++) { a += w[i] * x.v[i]; b += w[i]; }
      const over = a / b, u = x.unit, q = (p: number) => round(quantile(s, p)), uneven = Math.abs(over - m.mean) > m.sd * 0.02 && !x.fast;
      return {
        answer: x.fast ? `${x.label} has an RMS of ${val(m.rms, u)} and a peak of ${val(m.peak, u)}${m.kurt > 5 ? ', with sharp spikes in it' : ''}.` : `${x.label} is usually between ${val(quantile(s, 0.05), u)} and ${val(quantile(s, 0.95), u)}, with ${val(quantile(s, 0.5), u)} in the middle.`,
        figures: [
          { label: 'Average', value: round(m.mean), unit: u }, ...(uneven ? [{ label: 'Average over time', value: round(over), unit: u, hint: 'Each reading counts for as long as it held' }] : []),
          { label: 'Middle (median)', value: q(0.5), unit: u }, { label: 'Standard deviation', value: round(m.sd), unit: u }, { label: 'Lowest', value: round(m.min), unit: u }, { label: 'Highest', value: round(m.max), unit: u },
          { label: 'RMS', value: round(m.rms), unit: u }, { label: 'Peak from zero', value: round(m.peak), unit: u }, { label: 'Crest factor', value: round(m.crest, 4), hint: 'Peak divided by RMS. 1.41 for a pure wave' },
          { label: 'Skewness', value: round(m.skew, 3), hint: '0 when both sides are alike' }, { label: 'Kurtosis', value: Number.isFinite(m.kurt) ? round(m.kurt, 3) : null, hint: '3 is normal, 1.5 a pure wave, above 4 spiky' }, { label: 'Readings', value: m.n },
        ],
        tables: [{ title: 'Percentiles', head: ['Share below', `Value${u ? ` (${u})` : ''}`], rows: [1, 5, 10, 25, 50, 75, 90, 95, 99].map(p => [`${p}%`, q(p / 100)]) }],
      };
    },
  },
  {
    id: 'spreadout', name: 'Distribution (histogram)', group: 'Overview', takes: 'one', words: 'histogram bell curve frequency',
    line: 'How often each value occurs, next to the bell curve it would have if it were purely random.', when: 'To see whether there is one normal level or several, and how long the tails are.',
    method: 'Bar width follows Freedman and Diaconis, which suits skewed readings too. The number of bars can be set by hand.',
    params: () => [num('bars', 'Number of bars', 0, { min: 0, max: 200, hint: '0 lets Orion choose' })],
    fit: x => (counts(x) || is(x, 'state') ? no('Needs a parameter that moves up and down') : best(x.fast ? 14 : 9, 'shows whether there is one normal level or several')),
    run: ({ x, num: n }) => {
      need(x, 10); const s = sorted(x.v), lo = s[0], hi = s[s.length - 1]; if (lo === hi) throw new TooLittle(`${x.label} never changes here: it is always ${val(lo, x.unit)}.`);
      const iqr = quantile(s, 0.75) - quantile(s, 0.25), auto = iqr > 0 ? Math.round((hi - lo) / ((2 * iqr) / Math.cbrt(s.length))) : 20, k = n('bars', 0) >= 2 ? Math.min(200, Math.round(n('bars', 0))) : Math.min(80, Math.max(8, auto));
      const y = new Array<number>(k).fill(0); for (const v of s) y[Math.min(k - 1, Math.floor(((v - lo) / (hi - lo)) * k))]++;
      const smooth = y.map((_, i) => (y[i - 2] ?? 0) + 2 * (y[i - 1] ?? 0) + 3 * y[i] + 2 * (y[i + 1] ?? 0) + (y[i + 2] ?? 0)), top = Math.max(...smooth); let humps = 0, low = 0, rising = true;
      for (const v of smooth) { if (rising && v < top * 0.02) low = 0; if (rising) { if (v - low > top * 0.15) { humps++; rising = false; low = v; } else low = Math.min(low, v); } else if (v > low) low = v; else if (low - v > top * 0.15) { rising = true; low = v; } }
      const share = y.map(v => (100 * v) / s.length), at = y.indexOf(Math.max(...y)), edge = (i: number) => lo + ((hi - lo) * i) / k;
      const m = moments(x.v), wide = ((hi - lo) / k) * 100, curve = { name: 'Bell curve (normal)', x: Array.from({ length: 121 }, (_, i) => lo + ((hi - lo) * i) / 120), y: Array.from({ length: 121 }, (_, i) => (wide * Math.exp(-0.5 * ((lo + ((hi - lo) * i) / 120 - m.mean) / m.sd) ** 2)) / (m.sd * Math.sqrt(2 * Math.PI))) };
      return { answer: `${x.label} is most often between ${val(edge(at), x.unit)} and ${val(edge(at + 1), x.unit)}.${humps > 1 ? ` There are ${humps} separate levels it tends to stay at.` : ''}`, charts: [{ type: 'bars', title: `How often each value of ${x.label} occurs`, x: { label: x.label, unit: x.unit }, y: { label: 'Share of readings', unit: '%' }, edges: Array.from({ length: k + 1 }, (_, i) => edge(i)), sets: [{ name: x.label, y: share }], curve }] };
    },
  },
  {
    id: 'quality', name: 'Data quality', group: 'Overview', takes: 'one', words: 'missing gaps stuck frozen irregular duplicate sensor fault',
    line: 'Missing, late, repeated and frozen readings.', when: 'Before trusting any other result, or when a sensor may be faulty.',
    method: 'The usual interval is the median time between readings. A reading counts as missing when a pause is longer than one and a half intervals. A sensor looks frozen when it repeats one exact value far longer than it normally does.',
    fit: x => best(x.fast ? 15 : 12, 'shows whether readings are missing or frozen'),
    run: ({ x }) => {
      need(x, 3); const n = x.t.length, gaps: Array<[number, number, number]> = []; let missing = 0, uneven = 0, dup = 0, run = 0, longest = 0, longAt = 0; const runs: number[] = [];
      for (let i = 1; i < n; i++) {
        const d = x.t[i] - x.t[i - 1]; if (d <= 0) dup++; if (Math.abs(d - x.step) > x.step * 0.1) uneven++;
        if (d > x.step * 1.5) missing += Math.round(d / x.step) - 1; if (d > gapLimit(x)) gaps.push([x.t[i - 1], x.t[i], d]);
        if (x.v[i] === x.v[i - 1]) run++; else { runs.push(run); run = 0; } if (run > longest) { longest = run; longAt = i; }
      }
      const got = n / (n + missing), usual = quantile(sorted(runs), 0.95) || 0, kinds = new Set(x.v).size, still = !is(x, 'state', 'counter', 'energy') && longest + 1 >= Math.max(20, usual * 5) && longest * x.step > (x.fast ? 0 : HOUR);
      gaps.sort((a, b) => b[2] - a[2]); const gone = gaps.reduce((a, g) => a + g[2], 0), alarm = got < 0.9 || still;
      return {
        answer: x.bucketMs ? `There are ${x.total} readings here, so they were loaded as averages of ${dur(x.bucketMs)}. Show a shorter period to check single readings.` : `${(got * 100).toFixed(got > 0.995 ? 1 : 0)}% of the expected readings arrived${gaps.length ? `, with ${gaps.length === 1 ? 'one break' : `${gaps.length} breaks`}` : ' without a break'}.${still ? ` It showed exactly ${val(x.v[longAt], x.unit)} for ${dur(longest * x.step)}, which looks like a frozen sensor.` : ''}`,
        figures: [
          { label: 'Readings received', value: n }, { label: x.fast ? 'Samples per second' : 'Usual interval', value: x.fast ? round(1000 / x.step) : x.step, kind: x.fast ? undefined : 'duration', unit: x.fast ? 'Hz' : undefined },
          { label: x.fast ? 'Received inside blocks' : 'Received of expected', value: round((x.fast ? 1 : got) * 100, 4), unit: '%', tone: x.fast ? undefined : got > 0.98 ? 'good' : got > 0.9 ? 'warn' : 'bad' },
          { label: x.fast ? 'Pauses between blocks' : 'Breaks', value: gaps.length }, { label: x.fast ? 'Time between blocks' : 'Silent for', value: gone, kind: 'duration' }, { label: 'Off the usual interval', value: round((100 * uneven) / (n - 1), 3), unit: '%' },
          { label: 'Same time twice', value: dup, tone: dup ? 'warn' : undefined }, { label: 'Longest repeat of one value', value: longest * x.step, kind: 'duration', tone: still ? 'bad' : undefined }, { label: 'Different values', value: kinds },
        ],
        charts: x.fast ? [] : [{ type: 'line', title: 'Time between readings', x: { label: 'Time', kind: 'time' }, y: { label: 'Interval', unit: x.step >= 120_000 ? 'min' : 's' }, traces: [{ name: 'Interval', x: x.t.slice(1), y: x.t.slice(1).map((t, i) => (t - x.t[i]) / (x.step >= 120_000 ? 60_000 : 1000)) }], zero: true }],
        tables: gaps.length ? [{ title: x.fast ? 'Longest pauses' : 'Longest breaks', head: ['From', 'To', 'Length'], kinds: ['time', 'time', 'duration'], rows: gaps.slice(0, 20) }] : [],
        notes: alarm && !x.bucketMs ? ['Results from other tools leave the silent time out; they never draw a line across it.'] : [],
      };
    },
  },
  {
    id: 'smooth', name: 'Smoothing', group: 'Overview', takes: 'one', words: 'moving average median noise',
    line: 'The same readings with the jitter taken out.', when: 'When noise hides the real movement.',
    method: 'Average or median of all readings in a window centred on each moment, so nothing is shifted in time. The median ignores single spikes. The window never reaches across a gap.',
    params: x => { const p = per(x?.step ?? 60_000); return [pick('how', 'Method', 'median', [['median', 'Moving median'], ['mean', 'Moving average']]), num('window', 'Window', nice(((x?.step ?? 60_000) * 15) / p.ms), { unit: p.name, min: 0 })]; },
    fit: x => (is(x, 'state') || counts(x) ? no('Needs a parameter that moves up and down') : x.fast ? ok('For fast samples, “Filter” does this better.') : best(16, 'takes the jitter out')),
    run: ({ x, num: n, say }) => {
      need(x, 5); const p = per(x.step), half = (n('window', 0) * p.ms) / 2; if (!(half >= x.step)) throw new TooLittle(`Choose a window of at least ${dur(x.step * 2)}, so it holds more than one reading.`);
      const y = rolling(x.t, x.v, half, say('how', 'median') === 'mean' ? 'mean' : 'median', stretches(x)), left = x.v.map((v, i) => v - y[i]), a = moments(x.v).sd, b = moments(left).sd;
      return { answer: `Smoothing over ${dur(half * 2)} takes out jitter of about ±${val(b * 2, x.unit)}.`, figures: [{ label: 'Jitter taken out (standard deviation)', value: round(b), unit: x.unit }, { label: 'Share of all movement', value: round(a ? Math.min(100, (100 * b * b) / (a * a)) : 0, 3), unit: '%' }], charts: [{ type: 'line', title: `${x.label}, smoothed`, x: { label: 'Time', kind: 'time' }, y: { label: x.label, unit: x.unit }, traces: [{ name: 'Readings', x: x.t, y: x.v, faint: true }, { name: 'Smoothed', x: x.t, y }] }] };
    },
  },
  {
    id: 'rate', name: 'Rate of change (d/dt)', group: 'Overview', takes: 'one', words: 'derivative slope differentiate speed rising falling',
    line: 'How fast the value rises or falls.', when: 'To find sudden rises, leaks, or heating and cooling speed.',
    method: 'The slope of a straight line through the readings in a window around each moment, which is far calmer than the difference of two readings.',
    params: x => { const p = per(x?.step ?? 60_000); return [num('window', 'Window', nice(((x?.step ?? 60_000) * 6) / p.ms), { unit: p.name, min: 0 })]; },
    fit: x => (is(x, 'state') ? no('Needs a measured value, not on and off') : x.fast && is(x, 'vibration', 'sound', 'voltage', 'current') ? ok('A waveform always changes fast; “Spectrum” says more.') : best(counts(x) ? 3 : 11, counts(x) ? 'turns the meter into how much is used per hour' : 'finds sudden rises and falls')),
    run: ({ x, num: n, tz }) => {
      need(x, 5); const p = per(x.step), half = (n('window', 0) * p.ms) / 2; if (!(half >= x.step * 0.99)) throw new TooLittle(`Choose a window of at least ${dur(x.step * 2)}.`);
      const y = slopes(x, half, p.ms), u = `${x.unit || 'per'}${x.unit ? '/' : ' '}${p.name}`;
      let up = -1, down = -1; for (let i = 0; i < y.length; i++) if (Number.isFinite(y[i])) { if (up < 0 || y[i] > y[up]) up = i; if (down < 0 || y[i] < y[down]) down = i; }
      if (up < 0) throw new TooLittle('The readings are too far apart for this window.');
      const span = spanOf(x), line = (word: string, i: number) => `${word} was ${val(Math.abs(y[i]), u)}, ${when(x.t[i], tz, span)}`;
      return { answer: y[up] <= 0 ? `${x.label} never rises here. ${line('The fastest fall', down)}.` : y[down] >= 0 ? `${x.label} never falls here. ${line('The fastest rise', up)}.` : `${line('The fastest rise', up)}; ${line('the fastest fall', down)}.`, figures: [{ label: 'Fastest rise', value: round(Math.max(0, y[up])), unit: u }, { label: 'At', value: x.t[up], kind: 'time' }, { label: 'Fastest fall', value: round(Math.min(0, y[down])), unit: u }, { label: 'At', value: x.t[down], kind: 'time' }], charts: [{ type: 'line', title: `How fast ${x.label} changes`, x: { label: 'Time', kind: 'time' }, y: { label: 'Change', unit: u }, traces: [{ name: x.label, x: x.t, y }], levels: [{ y: 0, label: '' }] }] };
    },
  },
  {
    id: 'trend', name: 'Trend', group: 'Overview', takes: 'one', words: 'long term drift slope regression',
    line: 'Whether the value drifts up or down over the whole period, and how sure that is.', when: 'To spot slow wear, drift or loss over days and months.',
    method: 'A straight line through all readings. The margin is a 95% interval that allows for neighbouring readings being alike, so a slow wander is not mistaken for a trend.',
    fit: x => (is(x, 'state') ? no('Needs a measured value, not on and off') : counts(x) ? ok('A meter always goes up; “Rate of change” says more.') : x.fast ? ok(`A few seconds of samples show no long trend. Use ${x.label} RMS for that.`) : best(7, 'finds slow drift that is hard to see')),
    run: ({ x }) => {
      need(x, 10); const p = spanOf(x) > 4 * DAY ? { ms: DAY, name: 'day' } : per(x.step), d = thin(x.t, x.v, 4000), f = fitLine(d.t, d.v), m = t975(f.neff - 2) * f.se * p.ms, s = f.slope * p.ms, sure = Math.abs(s) > m, span = spanOf(x), u = `${x.unit ? `${x.unit} ` : ''}per ${p.name === 'h' ? 'hour' : p.name === 's' ? 'second' : p.name === 'min' ? 'minute' : p.name}`, line = (t: number) => f.at + f.slope * (t - f.mt), a = x.t[0], b = x.t[x.t.length - 1];
      return {
        answer: sure ? `${x.label} is ${s > 0 ? 'rising' : 'falling'} by ${val(Math.abs(s), u)}, which is ${val(Math.abs(f.slope * span), x.unit)} over these ${dur(span)}.` : `There is no clear trend: any drift is smaller than the normal ups and downs of ${x.label}.`,
        figures: [{ label: 'Change', value: round(s, 4), unit: u, tone: undefined }, { label: 'Margin (95%)', value: `± ${val(m)}`, unit: u }, { label: 'Over the whole period', value: round(f.slope * span, 4), unit: x.unit }, { label: 'Explained by the line', value: round(f.r2 * 100, 3), unit: '%' }],
        charts: [{ type: 'line', title: `${x.label} and its trend`, x: { label: 'Time', kind: 'time' }, y: { label: x.label, unit: x.unit }, traces: [{ name: 'Readings', x: x.t, y: x.v, faint: true }, { name: 'Trend', x: [a, b], y: [line(a), line(b)], dash: !sure }] }],
      };
    },
  },
  {
    id: 'total', name: 'Running total (∫ dt)', group: 'Overview', takes: 'one', words: 'integral integrate integration cumulative sum accumulated energy volume amp hours',
    line: 'Adds the value up over time: power into energy, flow into volume, current into charge.', when: 'When what matters is how much there was altogether.',
    method: 'The area under the line between neighbouring readings. Nothing is added for time without readings, and the result says how much time that was. For waves the average is taken off first, or a small offset would grow without end.',
    params: x => [pick('zero', 'Average first', x?.fast ? 'off' : 'keep', [['keep', 'Keep it'], ['off', 'Take it off']], 'Take it off for vibration and other waves')],
    fit: x => (is(x, 'power') ? best(4, 'adds power up into energy') : is(x, 'flow') ? best(1, 'adds flow up into volume') : is(x, 'current') && !x.fast ? best(8, 'adds current up into charge (Ah)')
      : counts(x) ? no('A meter is a total already. “Rate of change” turns it back into use per hour') : is(x, 'state') ? no('Needs a measured value. “On and off cycles” adds up running time') : is(x, 'vibration') ? ok('“Velocity and movement” gives speed in mm/s, without the drift of adding up.') : ok(`Works on any number; the total of ${x.kind === 'other' ? 'this' : x.kind} is in ${areaUnit(x.unit, per(x.step).name as 'h').unit}.`)),
    run: ({ x, say }) => {
      need(x, 2); const k = toBase(x.unit, x.kind), own = x.kind === 'power' || x.kind === 'current', a = areaUnit(x.unit, per(x.step).name as 's' | 'min' | 'h'), [unit, scale, ms] = x.kind === 'power' ? ['kWh', k / 1000, HOUR] : own ? ['Ah', k, HOUR] : [a.unit, 1, a.ms];
      const off = say('zero', x.fast ? 'off' : 'keep') === 'off', y = area(x, ms / scale, off ? mean(x.v) : 0), limit = gapLimit(x), sum = y[y.length - 1]; let silent = 0; for (let i = 1; i < y.length; i++) { const d = x.t[i] - x.t[i - 1]; if (d > limit) silent += d; }
      const span = spanOf(x), heard = span - silent, title = off ? `${x.label}, added up around its average` : 'Running total';
      if (off) { const m = moments(y); return { answer: `Added up around its average, ${x.label} swings between ${val(m.min, unit)} and ${val(m.max, unit)}.`, figures: [{ label: 'Lowest', value: round(m.min), unit }, { label: 'Highest', value: round(m.max), unit }, { label: 'RMS', value: round(m.rms), unit }, { label: 'Average taken off', value: round(mean(x.v)), unit: x.unit }], charts: [{ type: 'line', title, x: { label: 'Time', kind: 'time' }, y: { label: 'Total', unit }, traces: [{ name: 'Total', x: x.t, y }] }] }; }
      return { answer: `${x.label} adds up to ${val(sum, unit)} in ${dur(heard)}.${silent > span * 0.02 ? ` Another ${dur(silent)} had no readings and is not counted.` : ''}`, figures: [{ label: 'Total', value: round(sum), unit }, { label: 'Measured time', value: heard, kind: 'duration' }, { label: 'Without readings', value: silent, kind: 'duration', tone: silent > span * 0.1 ? 'warn' : undefined }, { label: 'On average per day', value: heard > HOUR ? round((sum / heard) * DAY) : null, unit }], charts: [{ type: 'line', title, x: { label: 'Time', kind: 'time' }, y: { label: 'Total', unit }, traces: [{ name: 'Total', x: x.t, y }], zero: true }] };
    },
  },
  {
    id: 'filter', name: 'Filter', group: 'Frequency', takes: 'one', words: 'low pass high pass band pass notch stop butterworth noise hum',
    line: 'Low pass, high pass, band pass or notch: keeps or removes a range of frequencies.', when: 'To take out hum, noise or slow drift, or to look at one band only.',
    method: 'Butterworth filter run forwards and backwards, so nothing moves in time. Each unbroken stretch is filtered on its own and starts settled, so there is no false swing at the edges.',
    params: x => { const top = 500 / (x?.step ?? 1000), slowOne = !x?.fast; return [pick('type', 'Type', 'low', [['low', 'Low pass: keep slower'], ['high', 'High pass: keep faster'], ['band', 'Band pass: keep between'], ['stop', 'Notch: remove between']]), ...(slowOne ? [num('hi', 'Shortest wave', nice(((x?.step ?? 60_000) * 12) / per(x?.step ?? 60_000).ms), { unit: per(x?.step ?? 60_000).name, min: 0 }), num('lo', 'Longest wave', nice(((x?.step ?? 60_000) * 120) / per(x?.step ?? 60_000).ms), { unit: per(x?.step ?? 60_000).name, min: 0 })] : [num('lo', 'Lower frequency', nice(top / 50), { unit: 'Hz', min: 0, max: top }), num('hi', 'Higher frequency', nice(top / 5), { unit: 'Hz', min: 0, max: top })]), pick('order', 'Steepness', '4', [['2', 'Gentle'], ['4', 'Normal'], ['8', 'Steep']])]; },
    fit: x => (is(x, 'state') || counts(x) ? no('Needs a parameter that moves up and down') : x.fast ? best(12, 'takes out hum or keeps one band') : ok('“Smoothing” is simpler for slow readings.')),
    run: ({ x, num: n, say }) => {
      const type = say('type', 'low') as 'low' | 'high' | 'band' | 'stop', p = per(x.step), f = (id: string) => (x.fast ? n(id, 0) : 1000 / (n(id, 0) * p.ms)), limit = stretches(x).filter(([a, b]) => b - a >= 12); if (!limit.length) throw new TooLittle('There is no unbroken stretch of 12 readings here.');
      const y = new Float64Array(x.v.length).fill(NaN), fs = 1000 / x.step; for (const [a, b] of limit) y.set(filter(x.v.subarray(a, b), fs, type, f('lo'), f('hi'), Number(say('order', '4'))), a);
      const kept = y.filter(Number.isFinite), m = moments(kept), was = moments(x.v);
      return { answer: `What is left has an RMS of ${val(m.rms, x.unit)}, against ${val(was.rms, x.unit)} before.`, figures: [{ label: 'RMS before', value: round(was.rms), unit: x.unit }, { label: 'RMS after', value: round(m.rms), unit: x.unit }, { label: 'Peak after', value: round(m.peak), unit: x.unit }], charts: [{ type: 'line', title: `${x.label}, filtered`, x: { label: 'Time', kind: 'time' }, y: { label: x.label, unit: x.unit }, traces: [{ name: 'Readings', x: x.t, y: x.v, faint: true }, { name: 'Filtered', x: x.t, y }] }] };
    },
  },
];
