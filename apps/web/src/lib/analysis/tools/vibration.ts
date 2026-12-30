import { even, rms, moments, type Even } from '../core';
import { filter, heightAt, integrate, outline, peaks, spectrum, type Spectrum } from '../dsp';
import { is, toBase } from '../kinds';
import { TooLittle, best, no, ok, type Info, type Series, type Tool } from '../types';
import { hz, need, nice, num, pick, round, val } from './common';
import { spectrumChart } from './frequency';

const shaky = (x: { kind: Info['kind'] }) => is(x, 'vibration', 'velocity');
const askFast = 'Needs acceleration sent as fast samples (g or m/s²)';
/** Guide levels for vibration velocity on machine housings, mm/s RMS. */
const ZONES: Record<string, { name: string; at: [number, number, number] }> = { 1: { name: 'Small, up to 15 kW', at: [0.71, 1.8, 4.5] }, 2: { name: 'Medium, 15 to 75 kW', at: [1.12, 2.8, 7.1] }, 3: { name: 'Large on a rigid base', at: [1.8, 4.5, 11.2] }, 4: { name: 'Large on a flexible base', at: [2.8, 7.1, 18] } };
const VERDICT = [['A', 'good, like a new machine'], ['B', 'fine for long running'], ['C', 'not fit for long running: plan a check'], ['D', 'high enough to cause damage']] as const;
/** The spectrum as velocity in mm/s, from acceleration or velocity. */
function velocity(x: Series, size = 16384): Spectrum { const s = spectrum(x, size), k = toBase(x.unit, x.kind); if (x.kind === 'velocity') return { ...s, amp: s.amp.map(v => v * k), psd: s.psd.map(v => v * k * k) }; const w = (f: number) => (f > 0 ? (1000 * k) / (2 * Math.PI * f) : 0); return { ...s, amp: s.amp.map((v, i) => v * w(s.f[i])), psd: s.psd.map((v, i) => v * w(s.f[i]) ** 2) }; }
const band = (s: Spectrum, lo: number, hi: number) => Math.sqrt(s.psd.reduce((a, p, i) => (s.f[i] >= lo && s.f[i] <= hi ? a + p * s.df : a), 0));
const smooth = (x: Series, e: Even, f: (v: Float64Array) => Float64Array): Series => ({ ...x, t: Float64Array.from(e.parts.flatMap(p => Array.from(p.v, (_, i) => p.t0 + i * e.step))), v: Float64Array.from(e.parts.flatMap(p => Array.from(f(p.v)))) });

export const BEARINGS: Record<string, { name: string; n: number; d: number; D: number }> = { 6203: { name: '6203', n: 8, d: 6.746, D: 28.5 }, 6205: { name: '6205', n: 9, d: 7.94, D: 39.04 } };
/** Times per turn of the shaft that each part of a rolling bearing is struck, with the outer ring standing still. */
export function bearing(n: number, d: number, D: number, angle = 0) { const r = (d / D) * Math.cos((angle * Math.PI) / 180); return { outer: (n / 2) * (1 - r), inner: (n / 2) * (1 + r), ball: (D / (2 * d)) * (1 - r * r), cage: (1 - r) / 2 }; }

export const vibration: Tool[] = [
  {
    id: 'severity', name: 'Vibration level', group: 'Vibration', takes: 'one', words: 'iso 10816 20816 severity zone mm/s velocity rms machine health',
    line: 'Whether the machine shakes too much, on the scale engineers use.', when: 'For motors, pumps, fans and compressors, measured on the bearing housing.',
    method: 'RMS velocity between 10 and 1000 Hz, worked out from the spectrum of the acceleration. Guide levels are those of ISO 10816-1. They are a rough guide; the maker’s own limits come first.',
    params: x => [pick('machine', 'Machine', '2', Object.entries(ZONES).map(([k, z]) => [k, z.name])), ...(x?.fast ? [num('lo', 'From', 10, { unit: 'Hz', min: 0.5 }), num('hi', 'To', 1000, { unit: 'Hz', min: 1 })] : [])],
    fit: x => (x.fast && shaky(x) ? best(1, 'judges the shaking on the scale engineers use') : is(x, 'velocity') ? best(1, 'judges the shaking on the scale engineers use') : no(is(x, 'vibration') ? askFast : 'Needs vibration (g, m/s² or mm/s)')),
    run: ({ x, num: n, say }) => {
      const z = ZONES[say('machine', '2')] ?? ZONES[2], notes: string[] = []; let v: number, extra: Series | null = null, s: Spectrum | null = null; const lo = Math.max(0.5, n('lo', 10));
      if (x.fast) { s = velocity(x); const top = Math.min(n('hi', 1000), s.fs / 2.2); if (!(top > lo)) throw new TooLittle(`This sensor samples ${hz(s.fs)}, which is too slow for ${hz(lo)} and above.`); v = band(s, lo, top); if (top < n('hi', 1000)) notes.push(`The sensor can only follow vibration up to ${hz(top)}, so faster shaking is not counted.`); if (lo < 3 * s.df) notes.push('The samples are short for such low frequencies. Send longer blocks for a safer result.'); } else { need(x, 1); extra = { ...x, v: x.v.map(a => a * toBase(x.unit, x.kind)) }; v = extra.v[extra.v.length - 1]; }
      if (!x.unit && x.kind === 'vibration') notes.push('No unit is set for this parameter, so m/s² was assumed. If it is in g, the real level is 9.8 times higher. Set the unit on the device page.');
      const i = z.at.filter(a => v > a).length, [letter, words] = VERDICT[i];
      return { answer: `${val(v, 'mm/s')} RMS: zone ${letter}, ${words}.`, figures: [{ label: 'Vibration velocity', value: round(v, 4), unit: 'mm/s RMS', tone: i < 2 ? 'good' : i === 2 ? 'warn' : 'bad' }, { label: 'Zone', value: letter, tone: i < 2 ? 'good' : i === 2 ? 'warn' : 'bad' }, ...(z.at[i] ? [{ label: 'Next zone starts at', value: z.at[i], unit: 'mm/s' }] : [])], charts: [extra ? { type: 'line', title: 'Vibration over time', x: { label: 'Time', kind: 'time' }, y: { label: 'Velocity', unit: 'mm/s' }, traces: [{ name: x.label, x: extra.t, y: extra.v }], levels: z.at.map((y, k) => ({ y, label: `Zone ${VERDICT[k + 1][0]}`, tone: k ? 'bad' as const : 'warn' as const })), zero: true } : spectrumChart(x, s!.f.filter(f => f >= lo * 0.5), s!.amp.filter((_, k) => s!.f[k] >= lo * 0.5), 'Where the shaking is', 'Velocity', 'mm/s', peaks({ ...s! }, 5, 4, lo).map(p => ({ f: p.f, label: hz(p.f) })), true)], tables: [{ title: `Guide levels: ${z.name}`, head: ['Zone', 'mm/s RMS', 'Meaning'], rows: VERDICT.map(([l, w], k) => [l, k === 0 ? `up to ${z.at[0]}` : k === 3 ? `above ${z.at[2]}` : `${z.at[k - 1]} to ${z.at[k]}`, w]) }], notes };
    },
  },
  {
    id: 'motion', name: 'Velocity and movement', group: 'Vibration', takes: 'one', words: 'integrate acceleration displacement micrometre mm/s',
    line: 'Turns acceleration into speed of the shaking and distance moved.', when: 'To compare with limits in mm/s, or to know how far a part really moves.',
    method: 'Integrated by frequency. Everything slower than the lowest frequency is left out, because a tiny sensor offset would otherwise grow without end.',
    params: x => [num('lo', 'Lowest frequency', x ? Math.max(1, nice(Math.min(10, 100 / x.step))) : 10, { unit: 'Hz', min: 0.01 })], fit: x => (x.fast && is(x, 'vibration') ? best(8, 'turns acceleration into mm/s and movement') : no(askFast)),
    run: ({ x, num: n }) => {
      const e = even(x, 64), f = n('lo', 10), k = toBase(x.unit, x.kind); if (!(f > 0 && f < e.fs / 2)) throw new TooLittle(`Choose a frequency between 0 and ${hz(e.fs / 2)}.`); if (e.parts.every(p => (p.v.length / e.fs) * f < 4)) throw new TooLittle('The blocks are too short for such a low frequency. Raise it or send longer blocks.');
      const v = smooth(x, e, a => integrate(a, e.fs, f).map(y => y * k * 1000)), d = smooth(x, e, a => integrate(a, e.fs, f, 2).map(y => y * k * 1e6)), a = moments(x.v.map(y => y * k)), mv = moments(v.v), md = moments(d.v);
      return { answer: `It shakes at ${val(mv.rms, 'mm/s')} RMS and moves ${val(md.max - md.min, 'µm')} from end to end.`, figures: [{ label: 'Acceleration', value: round(a.sd, 4), unit: 'm/s² RMS' }, { label: 'Velocity', value: round(mv.rms, 4), unit: 'mm/s RMS' }, { label: 'Velocity, peak', value: round(mv.peak, 4), unit: 'mm/s' }, { label: 'Movement, end to end', value: round(md.max - md.min, 4), unit: 'µm' }], charts: [{ type: 'line', title: 'Velocity', x: { label: 'Time', kind: 'time' }, y: { label: 'Velocity', unit: 'mm/s' }, traces: [{ name: 'Velocity', x: v.t, y: v.v }] }, { type: 'line', title: 'Movement', x: { label: 'Time', kind: 'time' }, y: { label: 'Movement', unit: 'µm' }, traces: [{ name: 'Movement', x: d.t, y: d.v, color: 1 }] }] };
    },
  },
  {
    id: 'orders', name: 'Machine speed and its multiples', group: 'Vibration', takes: 'one', words: 'orders rpm imbalance misalignment looseness 1x 2x harmonics',
    line: 'How strong the shaking is at the running speed and its multiples.', when: 'To tell imbalance, misalignment and looseness apart.',
    method: 'Heights are read from the velocity spectrum at each multiple of the speed. The hints are common patterns, not a diagnosis.',
    params: () => [num('rpm', 'Speed', NaN, { unit: 'rpm', min: 0, hint: 'Empty lets Orion find it in the spectrum' })], fit: x => (x.fast && shaky(x) ? best(4, 'separates imbalance, misalignment and looseness') : no('Needs vibration sent as fast samples')),
    run: ({ x, num: n }) => {
      const s = velocity(x, 32768), given = n('rpm', 0), low = Math.max(4, 4 * s.df), found = given ? null : peaks(s, 12, 5, low).filter(p => p.f < 400); if (!given && !found?.length) throw new TooLittle('No running speed can be seen in the spectrum. Type the speed yourself.');
      const strongest = found?.[0].f ?? 0, f0 = given ? given / 60 : [...found!].sort((a, b) => a.f - b.f).find(p => p.amp > found![0].amp * 0.15 && Math.abs(strongest / p.f - Math.round(strongest / p.f)) < 0.03)!.f; if (f0 < 3 * s.df) throw new TooLittle(`${hz(f0)} is too slow for blocks this short. Send longer blocks.`);
      const tune = heightAt(s, f0, Math.max(2, (f0 * 0.02) / s.df)), f = tune.stands > 4 ? tune.f : f0, rows = [0.5, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter(k => k * f < s.fs / 2.1).map(k => ({ k, ...heightAt(s, k * f) })), at = (k: number) => rows.find(r => r.k === k)?.amp ?? 0, seen = rows.filter(r => r.stands > 4), one = at(1), many = seen.filter(r => r.k >= 3).length, half = (rows.find(r => r.k === 0.5)?.stands ?? 0) > 4 && at(0.5) > one * 0.1;
      const hint = !seen.length ? 'Nothing stands out at this speed or its multiples.' : many >= 4 || half ? 'Many multiples together often point to looseness.' : at(2) > one * 0.5 ? 'A strong second multiple often points to misalignment.' : one > 2 * Math.max(...rows.filter(r => r.k !== 1).map(r => r.amp), 0) ? 'Shaking mostly at the running speed often points to imbalance.' : 'No typical pattern stands out.';
      return { answer: `${given ? 'At' : 'The speed looks like'} ${val(f * 60, 'rpm')}: ${val(one, 'mm/s')} at the running speed. ${hint}`, figures: [{ label: 'Running speed', value: round(f * 60, 5), unit: 'rpm', hint: given ? undefined : 'Guessed from the spectrum' }, { label: 'In hertz', value: round(f, 5), unit: 'Hz' }, { label: 'At running speed', value: round(one, 4), unit: 'mm/s' }, { label: 'At twice the speed', value: round(at(2), 4), unit: 'mm/s' }], charts: [{ type: 'bars', title: 'Shaking at each multiple of the speed', x: { label: 'Times running speed' }, y: { label: 'Velocity, peak', unit: 'mm/s' }, labels: rows.map(r => `${r.k}×`), sets: [{ name: 'Velocity', y: rows.map(r => r.amp) }] }], tables: [{ title: 'Multiples', head: ['Multiple', 'Frequency (Hz)', 'Velocity (mm/s)', 'Above surroundings (times)'], rows: rows.map(r => [`${r.k}×`, round(r.f, 5), round(r.amp, 4), round(r.stands, 3)]) }] };
    },
  },
  {
    id: 'envelope', name: 'Envelope spectrum', group: 'Vibration', takes: 'one', words: 'demodulation hilbert bearing impacts knocking',
    line: 'How often small knocks come back, even when louder shaking hides them.', when: 'For early bearing and gear damage.',
    method: 'The ringing between the two frequencies is kept, its outline is taken (Hilbert transform), and the spectrum of that outline shows the rhythm of the knocks.',
    params: x => { const fs = 1000 / (x?.step ?? 1); return [num('lo', 'Ringing from', nice(fs * 0.1), { unit: 'Hz', min: 1 }), num('hi', 'to', nice(fs * 0.4), { unit: 'Hz', min: 1 })]; }, fit: x => (x.fast && is(x, 'vibration', 'sound') ? best(3, 'uncovers early bearing damage') : no('Needs acceleration or sound sent as fast samples')),
    run: ({ x, num: n }) => {
      const { s } = knocks(x, n('lo', 0), n('hi', 0)), p = peaks(s, 10, 5, 2 * s.df).filter(q => q.f < s.fs / 8), top = p[0], cut = s.f.filter(f => f <= s.fs / 8).length;
      return { answer: top ? `Knocks repeat at ${hz(top.f)}, standing ${val(top.stands)} times above the rest.` : 'No regular knocking was found.', figures: [{ label: 'Rhythm of the knocks', value: top ? round(top.f, 5) : null, unit: 'Hz' }, { label: 'Above surroundings', value: top ? round(top.stands, 3) : null, unit: 'times' }], charts: [spectrumChart(x, s.f.slice(0, cut), s.amp.slice(0, cut), 'Rhythm of the knocks', 'Height', x.unit, p.slice(0, 6).map(q => ({ f: q.f, label: hz(q.f) })))], tables: p.length ? [{ title: 'Rhythms found', head: ['Frequency (Hz)', 'Height', 'Above surroundings (times)'], rows: p.map(q => [round(q.f, 5), round(q.amp, 4), round(q.stands, 3)]) }] : [] };
    },
  },
  {
    id: 'bearing', name: 'Bearing faults', group: 'Vibration', takes: 'one', words: 'bpfo bpfi bsf ftf outer race inner race ball cage',
    line: 'Whether the knocks match a damaged ring, ball or cage of your bearing.', when: 'When you know the bearing and the speed of the shaft.',
    method: 'The rhythm each part would give follows from the size of the bearing and the speed. Orion looks for it, and two of its multiples, in the envelope spectrum. The outer ring is taken to stand still.',
    params: x => { const fs = 1000 / (x?.step ?? 1); return [num('rpm', 'Speed of the shaft', NaN, { unit: 'rpm', min: 1 }), pick('model', 'Bearing', '6205', [...Object.values(BEARINGS).map(b => [b.name, b.name] as [string, string]), ['own', 'Another, sizes below']]), num('n', 'Balls or rollers', 9, { min: 3, max: 200 }), num('d', 'Ball diameter', 7.94, { unit: 'mm', min: 0.1 }), num('D', 'Pitch diameter', 39.04, { unit: 'mm', min: 1 }), num('angle', 'Contact angle', 0, { unit: '°', min: 0, max: 80 }), num('lo', 'Ringing from', nice(fs * 0.1), { unit: 'Hz', min: 1 }), num('hi', 'to', nice(fs * 0.4), { unit: 'Hz', min: 1 })]; },
    fit: x => (x.fast && is(x, 'vibration', 'sound') ? best(5, 'checks a known bearing for damage') : no('Needs acceleration or sound sent as fast samples')),
    run: ({ x, num: n, say }) => {
      const rpm = n('rpm', NaN); if (!(rpm > 0)) return { answer: 'Type the speed of the shaft to start.' }; const own = BEARINGS[say('model', '6205')], g = own ? bearing(own.n, own.d, own.D) : bearing(n('n', 9), n('d', 7.94), n('D', 39.04), n('angle', 0)); if (Object.values(g).some(v => !(v > 0))) throw new TooLittle('These sizes cannot be right: the balls must be smaller than the pitch diameter.');
      const { s } = knocks(x, n('lo', 0), n('hi', 0)), fr = rpm / 60, parts = ([['Outer ring', g.outer], ['Inner ring', g.inner], ['Ball', 2 * g.ball], ['Cage', g.cage]] as const).map(([name, k]) => { const f = k * fr, h = [1, 2, 3].filter(m => m * f < s.fs / 2.2).map(m => heightAt(s, m * f, Math.max(1.5, (0.015 * m * f) / s.df))); return { name, f, h, hits: h.filter(q => q.stands > 5).length, stands: h[0]?.stands ?? 0 }; });
      if (parts[3].f < 2 * s.df) parts.pop(); const bad = parts.filter(p => p.stands > 5 && p.hits >= 2).sort((a, b) => b.stands - a.stands), some = parts.filter(p => p.stands > 5), cut = s.f.filter(f => f <= Math.max(...parts.map(p => p.f)) * 3.6).length;
      return { answer: bad.length ? `The knocks match the ${bad[0].name.toLowerCase()} (${hz(bad[0].f)}, ${val(bad[0].stands)} times above the rest). Damage there is likely.` : some.length ? `There is a weak sign at the ${some[0].name.toLowerCase()}, without the multiples that damage usually gives. Watch it.` : 'None of the four parts shows a sign of damage.', charts: [spectrumChart(x, s.f.slice(0, cut), s.amp.slice(0, cut), 'Rhythm of the knocks', 'Height', x.unit, parts.map(p => ({ f: p.f, label: p.name })))], tables: [{ title: 'Parts of the bearing', head: ['Part', 'Per turn', 'Frequency (Hz)', 'Above surroundings (times)', 'Multiples seen'], rows: parts.map(p => [p.name, round(p.f / fr, 5), round(p.f, 5), round(p.stands, 3), `${p.hits} of ${p.h.length}`]) }], notes: ['A speed that is off by one percent already moves these frequencies. Use the measured speed, not the one on the plate.'] };
    },
  },
  {
    id: 'rainflow', name: 'Load cycle counting', group: 'Vibration', takes: 'one', words: 'rainflow fatigue strain stress miner damage wohler life',
    line: 'Counts load swings by size, which decides how fast material wears out.', when: 'For strain, force, pressure or temperature swings on parts that can crack.',
    method: 'Rainflow counting as in ASTM E1049. The equal load is the one swing size that would wear the part as much in the same number of cycles.',
    params: () => [num('m', 'Material slope', 5, { min: 1, max: 20, hint: 'About 3 for welds, 5 for steel, 10 for composites' })],
    fit: x => (/strain|stress|load|force|torque|bend/i.test(`${x.key} ${x.label}`) || /^(µε|ue|ustrain|mpa|k?n|k?nm|kgf?)$/i.test(x.unit) ? best(1, 'counts load swings by size') : is(x, 'state', 'counter', 'energy') ? no('Needs a load, strain, pressure or temperature') : ok('Meant for strain, force, pressure or temperature swings.')),
    run: ({ x, num: n }) => {
      need(x, 5); const e = even(x, 3), list = e.parts.flatMap(p => rainflow(p.v)); if (!list.length) throw new TooLittle(`${x.label} never changes here.`); const m = n('m', 5), N = list.reduce((a, c) => a + c.count, 0), top = Math.max(...list.map(c => c.range)), same = (list.reduce((a, c) => a + c.count * c.range ** m, 0) / N) ** (1 / m), k = 20, y = new Array<number>(k).fill(0); for (const c of list) y[Math.min(k - 1, Math.floor((c.range / top) * k))] += c.count;
      const wear = new Array<number>(k).fill(0); for (const c of list) wear[Math.min(k - 1, Math.floor((c.range / top) * k))] += c.count * c.range ** m; const all = wear.reduce((a, b) => a + b, 0), big = wear.slice(k / 2).reduce((a, b) => a + b, 0) / all;
      return { answer: `${val(N)} load cycles, the largest ${val(top, x.unit)}. Swings larger than half of that cause ${val(big * 100)}% of the wear.`, figures: [{ label: 'Cycles', value: round(N) }, { label: 'Largest swing', value: round(top, 4), unit: x.unit }, { label: 'Equal load', value: round(same, 4), unit: x.unit, hint: 'One swing size with the same wear' }], charts: [{ type: 'bars', title: 'Cycles by size', x: { label: 'Swing', unit: x.unit }, y: { label: 'Cycles' }, edges: Array.from({ length: k + 1 }, (_, i) => (top * i) / k), sets: [{ name: 'Cycles', y }] }, { type: 'bars', title: 'Share of the wear by size', x: { label: 'Swing', unit: x.unit }, y: { label: 'Wear', unit: '%' }, edges: Array.from({ length: k + 1 }, (_, i) => (top * i) / k), sets: [{ name: 'Wear', y: wear.map(w => (100 * w) / all) }] }] };
    },
  },
];

/** The outline of the ringing in a band, and its spectrum. */
export function knocks(x: Series, lo: number, hi: number): { s: Spectrum } {
  const e = even(x, 256), out = smooth(x, e, v => outline(filter(v, e.fs, 'band', lo, hi, 4))), m = rms(out.v); if (!(m > 0)) throw new TooLittle('There is nothing in this band.');
  return { s: spectrum(out, 65536) };
}

/** ASTM E1049 rainflow counting: full cycles where a swing closes inside a larger one, half cycles for what is left. */
export function rainflow(v: ArrayLike<number>): Array<{ range: number; mean: number; count: number }> {
  const turn: number[] = []; for (let i = 0; i < v.length; i++) { const x = v[i], n = turn.length; if (n && x === turn[n - 1]) continue; if (n > 1 && (turn[n - 1] - turn[n - 2]) * (x - turn[n - 1]) > 0) turn[n - 1] = x; else turn.push(x); }
  const out: Array<{ range: number; mean: number; count: number }> = [], st: number[] = [], add = (a: number, b: number, count: number) => out.push({ range: Math.abs(a - b), mean: (a + b) / 2, count });
  for (const p of turn) { st.push(p); while (st.length >= 3) { const n = st.length, X = Math.abs(st[n - 1] - st[n - 2]), Y = Math.abs(st[n - 2] - st[n - 3]); if (X < Y) break; if (n === 3) { add(st[0], st[1], 0.5); st.shift(); } else { add(st[n - 3], st[n - 2], 1); st.splice(n - 3, 2); } } }
  for (let i = 1; i < st.length; i++) add(st[i - 1], st[i], 0.5); return out;
}
