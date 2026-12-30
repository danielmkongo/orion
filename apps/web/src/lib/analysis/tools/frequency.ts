import { even, limits } from '../core';
import { overTime, peaks, spectrum } from '../dsp';
import { is } from '../kinds';
import { TooLittle, best, no, ok, type Chart, type Info, type Series, type Tool } from '../types';
import { DAY, HOUR, dur, hz, num, pace, pick, plural, round, val } from './common';

const flat = (x: Series) => { const [a, b] = limits(x.v); if (a === b) throw new TooLittle(`${x.label} never changes here, so it has no frequencies.`); };
const up = (x: Info) => !is(x, 'counter', 'energy');
const detail = (x?: Info) => pick('size', 'Detail', x?.fast ? '4096' : '64', x?.fast ? [['512', 'Rough, very steady'], ['1024', 'Rough'], ['4096', 'Normal'], ['16384', 'Fine'], ['65536', 'Very fine, needs more data']] : [['16', 'Short pieces'], ['64', 'Normal'], ['256', 'Long pieces']], 'Finer detail needs longer pieces of data');
/** Fast signals are read in hertz, slow ones by how long a cycle takes. */
export function spectrumChart(x: Series, f: ArrayLike<number>, y: ArrayLike<number>, title: string, label: string, unit: string, marks: Array<{ f: number; label: string }> = [], log = false, zero = true): Chart {
  const on: number[] = []; for (let i = 0; i < f.length; i++) if (f[i] > 0) on.push(i); if (!x.fast) on.reverse();
  return { type: 'line', title, x: x.fast ? { label: 'Frequency', unit: 'Hz', kind: log ? 'log' : 'number' } : { label: 'Length of the cycle', kind: 'period' }, y: { label, unit }, traces: [{ name: label, x: on.map(i => (x.fast ? f[i] : 1000 / f[i])), y: on.map(i => y[i]) }], marks: marks.map(m => ({ x: x.fast ? m.f : 1000 / m.f, label: m.label, tone: 'info' as const })), zero };
}
const dB = (z: Float32Array[], floor = -80) => { let top = 0; for (const r of z) for (const v of r) if (v > top) top = v; return z.map(r => Float32Array.from(r, v => (Number.isNaN(v) ? NaN : Math.max(floor, 10 * Math.log10(v / (top || 1) + 1e-30))))); };

export const frequency: Tool[] = [
  {
    id: 'spectrum', name: 'Spectrum (FFT)', group: 'Frequency', takes: 'one', words: 'fft fourier frequency amplitude harmonics',
    line: 'Which frequencies are in the signal and how strong each one is.', when: 'For vibration, current and sound; for slow data it shows daily and other rhythms.',
    method: 'Fast samples: overlapping pieces with a Hann window, averaged (Welch), after removing the middle value and slope. Slow readings: the whole stretch at once, or Lomb–Scargle when there are gaps.',
    params: x => [...(x?.fast ? [detail(x)] : []), pick('show', 'Show', 'height', [['height', 'Height of each wave'], ['power', 'Power density']]), ...(x?.fast ? [pick('axis', 'Frequency axis', 'even', [['even', 'Even'], ['log', 'Logarithmic']])] : [])],
    fit: x => (!up(x) ? no('Needs a parameter that moves up and down') : x.fast ? best(is(x, 'vibration', 'velocity', 'sound') ? 2 : 4, 'shows every frequency in the waveform') : is(x, 'state') ? ok('') : ok('For slow readings “Repeating cycles” is easier to read.')),
    run: ({ x, num, say }) => {
      flat(x); const s = spectrum(x, num('size', 4096)), p = peaks(s, 8), power = say('show', 'height') === 'power', top = p[0];
      return { answer: top ? `The strongest wave is ${pace(top.f)}, with a height of ${val(top.amp, x.unit)}.${p[1] ? ` Next comes ${pace(p[1].f)}.` : ''}` : 'No single frequency stands out: this looks like noise.', figures: [{ label: x.fast ? 'Strongest frequency' : 'Strongest cycle', value: top ? (x.fast ? round(top.f, 5) : 1000 / top.f) : null, unit: x.fast ? 'Hz' : undefined, kind: x.fast ? undefined : 'duration' }, { label: 'Its height (zero to peak)', value: top ? round(top.amp, 4) : null, unit: x.unit }, { label: x.fast ? 'Highest frequency measured' : 'Shortest cycle measured', value: x.fast ? round(s.fs / 2, 5) : 2000 / s.fs, unit: x.fast ? 'Hz' : undefined, kind: x.fast ? undefined : 'duration' }, ...(x.fast ? [{ label: 'Detail', value: round(s.df, 3), unit: 'Hz' }, { label: 'Pieces averaged', value: s.averages }] : [])],
        charts: [spectrumChart(x, s.f, power ? s.psd : s.amp, `Spectrum of ${x.label}`, power ? 'Power density' : 'Height', power ? `${x.unit || '1'}²/Hz` : x.unit, p.slice(0, 5).filter(q => q.amp >= p[0].amp * 0.05).map(q => ({ f: q.f, label: x.fast ? hz(q.f) : dur(1000 / q.f) })), say('axis', 'even') === 'log')], notes: s.note ? [s.note] : [] };
    },
  },
  {
    id: 'psd', name: 'Power spectral density (PSD)', group: 'Frequency', takes: 'one', words: 'psd fft welch power density noise floor nyquist decibel db band',
    line: 'How the power of the signal is spread over the frequencies, in dB or per hertz.', when: 'To compare noise and vibration between machines or measurements, whatever their length.',
    method: 'Hann window. Fast samples are averaged over overlapping pieces (Welch); slow readings are taken as a whole. The area under the curve is the square of the RMS, so the RMS of any band can be read from it. 0 dB is one unit squared per hertz.',
    params: x => [pick('scale', 'Scale', 'db', [['db', 'Decibels (dB)'], ['plain', 'Per hertz']]), ...(x?.fast ? [detail(x), pick('axis', 'Frequency axis', 'even', [['even', 'Even'], ['log', 'Logarithmic']]), num('lo', 'Band from', NaN, { unit: 'Hz', min: 0, hint: 'Empty starts at the lowest frequency' }), num('hi', 'Band to', NaN, { unit: 'Hz', min: 0, hint: 'Empty goes to the highest frequency' })] : [])],
    fit: x => (!up(x) ? no('Needs a parameter that moves up and down') : is(x, 'state') ? no('Needs a measured value, not on and off') : x.fast ? best(is(x, 'vibration', 'velocity', 'sound') ? 4.5 : 5.5, 'shows how power is spread over frequency, and the noise floor') : ok('')),
    run: ({ x, num: n, say }) => {
      flat(x); const s = spectrum(x, n('size', 4096)), p = peaks(s, 8), top = p[0], db = say('scale', 'db') === 'db', on = s.psd.subarray(1), max = on.reduce((a, b) => Math.max(a, b), 0), nyq = s.fs / 2, lo = Math.max(0, n('lo', 0)), hi = Math.min(nyq, n('hi', nyq)); if (!(hi > lo)) throw new TooLittle('The band must end above where it starts.');
      let inside = 0, all = 0; for (let i = 1; i < s.f.length; i++) { all += s.psd[i]; if (s.f[i] >= lo && s.f[i] <= hi) inside += s.psd[i]; } const floor = [...on].sort((a, b) => a - b)[on.length >> 1], say10 = (v: number) => Math.max(10 * Math.log10(max) - 120, 10 * Math.log10(v + 1e-300)), u = `${x.unit || '1'}²/Hz`, part = lo > 0 || hi < nyq;
      return {
        answer: top ? `Most power sits at ${pace(top.f)}, ${val(say10(s.psd[top.i]) - say10(floor))} dB above the noise floor.${part ? ` The band from ${hz(lo)} to ${hz(hi)} holds ${val((100 * inside) / all)}% of all power.` : ''}` : 'The power is spread evenly: this looks like noise.',
        figures: [
          ...(x.fast ? [{ label: 'Strongest frequency', value: top ? round(top.f, 5) : null, unit: 'Hz' }] : []), { label: x.fast ? 'One wave of it takes' : 'Strongest cycle', value: top ? 1000 / top.f : null, kind: 'duration' as const },
          { label: part ? 'RMS in the band' : 'RMS of all frequencies', value: s.how === 'lomb' ? null : round(Math.sqrt(inside * s.df), 4), unit: x.unit }, { label: 'Noise floor (median)', value: round(10 * Math.log10(floor + 1e-300), 4), unit: 'dB' },
          ...(x.fast ? [{ label: 'Sampling speed', value: round(s.fs, 5), unit: 'Hz' }, { label: 'Highest frequency (Nyquist)', value: round(nyq, 5), unit: 'Hz' }] : [{ label: 'Usual interval', value: 1000 / s.fs, kind: 'duration' as const }, { label: 'Shortest cycle (Nyquist)', value: 1000 / nyq, kind: 'duration' as const }]), { label: 'Pieces averaged', value: s.averages },
        ],
        charts: [spectrumChart(x, s.f, db ? Float64Array.from(s.psd, say10) : s.psd, `PSD of ${x.label}`, 'Power density', db ? `dB, 0 = 1 ${u}` : u, p.slice(0, 5).filter(q => q.amp >= p[0].amp * 0.05).map(q => ({ f: q.f, label: x.fast ? hz(q.f) : dur(1000 / q.f) })), say('axis', 'even') === 'log', !db)], notes: s.note ? [s.note] : [],
      };
    },
  },
  {
    id: 'peaks', name: 'Strongest frequencies', group: 'Frequency', takes: 'one', words: 'peak finder harmonics list families tones',
    line: 'A list of the waves that stand out, and which are multiples of one another.', when: 'To name what is in a spectrum: a motor, a gear, the mains.',
    method: 'Peaks at least four times above their surroundings. Frequency and height are read between the lines of the spectrum. A multiple may be off by at most half a percent plus one line.',
    params: x => (x?.fast ? [detail(x)] : []), fit: x => (!up(x) || is(x, 'state') ? no('Needs a parameter that moves up and down') : x.fast ? best(7, 'names the waves and their multiples') : ok('')),
    run: ({ x, num }) => {
      flat(x); const s = spectrum(x, num('size', 4096)), p = peaks(s, 24).sort((a, b) => a.f - b.f); if (!p.length) return { answer: 'No single frequency stands out: this looks like noise.' };
      const fits = (f: number, b: number) => { const k = Math.round(f / b); return k >= 1 && Math.abs(f - k * b) <= Math.max(s.how === 'welch' ? s.df : 0.6 / s.length, f * 0.005) ? k : 0; }; let base = p[0], many = 0, power = 0; for (const c of p) { const own = p.filter(q => fits(q.f, c.f)), w = own.reduce((a, q) => a + q.amp ** 2, 0); if (own.length > many || (own.length === many && w > power)) { base = c; many = own.length; power = w; } }
      const strong = [...p].sort((a, b) => b.amp - a.amp), family = many >= 3;
      return { answer: family ? `${many} of the ${p.length} waves are multiples of ${pace(base.f)}, so they likely share one source.` : `${plural(p.length, 'wave stands', 'waves stand')} out. The strongest is ${pace(strong[0].f)}.`, charts: [spectrumChart(x, s.f, s.amp, 'Waves that stand out', 'Height', x.unit, strong.slice(0, 10).map(q => ({ f: q.f, label: family && fits(q.f, base.f) ? `${fits(q.f, base.f)}×` : x.fast ? hz(q.f) : dur(1000 / q.f) })))], tables: [{ title: 'Waves', head: [x.fast ? 'Frequency (Hz)' : 'Length', `Height${x.unit ? ` (${x.unit})` : ''}`, 'Above surroundings (times)', 'Multiple of the base'], kinds: [x.fast ? 'number' : 'duration', 'number', 'number', 'text'], rows: strong.map(q => [x.fast ? round(q.f, 6) : 1000 / q.f, round(q.amp, 4), round(q.stands, 3), family && fits(q.f, base.f) ? `${fits(q.f, base.f)}×` : '']) }] };
    },
  },
  {
    id: 'spectrogram', name: 'Spectrogram', group: 'Frequency', takes: 'one', words: 'time frequency stft heatmap',
    line: 'How the frequencies change over time, as a map.', when: 'When a machine starts, stops or changes speed, or something comes and goes.',
    method: 'Spectra of short pieces side by side. Colours share one scale in decibels, so strong and weak moments can be compared. Empty columns are gaps.',
    params: x => [pick('size', 'Pieces of', x?.fast ? '1024' : '64', x?.fast ? [['256', '256 samples, sharp in time'], ['1024', '1024 samples'], ['4096', '4096 samples, sharp in frequency']] : [['16', '16 readings'], ['64', '64 readings'], ['256', '256 readings']])],
    fit: x => (!up(x) || is(x, 'state') ? no('Needs a parameter that moves up and down') : x.fast ? best(5, 'shows when each frequency appears') : ok('')),
    run: ({ x, num }) => {
      flat(x); const e = even(x, 16), size = Math.min(num('size', 256), 2 ** Math.floor(Math.log2(Math.max(...e.parts.map(p => p.v.length))))), r = overTime(e, size, 400), z = dB(r.z), rows = Math.min(256, r.f.length - 1), per = (r.f.length - 1) / rows, out = new Float32Array(rows * z.length).fill(NaN);
      z.forEach((c, i) => { for (let k = 0; k < rows; k++) { let m = -Infinity, any = false; for (let j = 1 + Math.floor(k * per); j < 1 + Math.max(Math.floor((k + 1) * per), Math.floor(k * per) + 1) && j < c.length; j++) if (Number.isFinite(c[j])) { m = Math.max(m, c[j]); any = true; } if (any) out[k * z.length + i] = m; } });
      const lead = r.z.map(c => { if (Number.isNaN(c[1])) return NaN; let b = 1; for (let i = 2; i < c.length; i++) if (c[i] > c[b]) b = i; return r.f[b]; }).filter(Number.isFinite).sort((a, b) => a - b), a = lead[Math.floor(lead.length * 0.1)], b = lead[Math.floor(lead.length * 0.9)], perDay = !x.fast && e.fs < 1 / 60, scale = x.fast ? 1 : perDay ? DAY / 1000 : HOUR / 1000;
      return { answer: b - a <= Math.max(e.fs / size * 2, b * 0.05) ? `The strongest frequency stays at ${pace(lead[lead.length >> 1])}.` : `The strongest frequency moves between ${pace(a)} and ${pace(b)}.`, charts: [{ type: 'heat', title: `Frequencies of ${x.label} over time`, x: { label: 'Time', kind: 'time' }, y: { label: x.fast ? 'Frequency' : 'Cycles', unit: x.fast ? 'Hz' : perDay ? 'per day' : 'per hour' }, xs: r.times, ys: Array.from({ length: rows }, (_, k) => r.f[Math.min(r.f.length - 1, 1 + Math.floor(k * per))] * scale), z: out, label: 'Strength', unit: 'dB' }] };
    },
  },
  {
    id: 'waterfall', name: 'Waterfall', group: 'Frequency', takes: 'one', words: 'cascade spectra stacked run up coast down',
    line: 'Spectra one behind the other, so growing and moving peaks can be followed.', when: 'For machines speeding up or slowing down, and to watch a fault grow.',
    method: 'Up to 28 averaged spectra spread evenly over the period, all on one height scale.', params: x => (x?.fast ? [detail(x)] : []),
    fit: x => (!x.fast ? no('Needs fast samples, such as vibration, current or sound') : is(x, 'state') ? no('Needs a waveform') : best(10, 'follows peaks as they grow or move')),
    run: ({ x, num }) => {
      flat(x); const e = even(x, 64), size = Math.min(num('size', 4096), 2 ** Math.floor(Math.log2(Math.max(...e.parts.map(p => p.v.length))))), r = overTime(e, size, 280), real = r.z.map((z, i) => ({ z, t: r.times[i] })).filter(c => Number.isFinite(c.z[1])), n = Math.min(28, real.length), rows = Array.from({ length: n }, (_, k) => { const own = real.slice(Math.floor((k * real.length) / n), Math.max(Math.floor(((k + 1) * real.length) / n), Math.floor((k * real.length) / n) + 1)), y = new Float32Array(r.f.length); for (const c of own) for (let i = 0; i < y.length; i++) y[i] += c.z[i] / own.length; for (let i = 0; i < y.length; i++) y[i] = Math.sqrt(y[i] * 3 * e.fs / size); return { t: own[0].t, y }; });
      let a = 0, b = 0; const total = (y: Float32Array) => Math.sqrt(y.reduce((s, v) => s + v * v, 0)); a = total(rows[0].y); b = total(rows[rows.length - 1].y);
      return { answer: Math.abs(b / a - 1) < 0.1 ? 'The spectrum is as strong at the end as at the start.' : `The signal is ${val(b > a ? b / a : a / b)} times ${b > a ? 'stronger' : 'weaker'} at the end than at the start.`, charts: [{ type: 'ridge', title: `Spectra of ${x.label}, oldest at the back`, x: { label: 'Frequency', unit: 'Hz' }, xs: Array.from(r.f), rows, label: 'Height', unit: x.unit }] };
    },
  },
];
