import { describe, expect, it } from 'vitest';
import { derive, parse, refs, work } from '../src/lib/analysis/formula';
import { recognise, shapeOf, toBase } from '../src/lib/analysis/kinds';
import { TOOLS, fill, match, runTool, toolOf } from '../src/lib/analysis/tools';
import { rainflow } from '../src/lib/analysis/tools/vibration';
import { filter, heightAt, peaks, spectrum } from '../src/lib/analysis/dsp';
import { fitLine, moments, pearson, quantile, sorted, together } from '../src/lib/analysis/core';
import type { Chart, Ctx, Info, Kind, Result, Series, Setting } from '../src/lib/analysis/types';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, T0 = Date.UTC(2026, 10, 2); // a Monday
/** Repeatable noise, so a test that passes keeps passing. */
function noise(seed = 1) { let s = seed; const u = () => { s = (s * 1664525 + 1013904223) % 4294967296; return (s + 0.5) / 4294967296; }; return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()); }
function slow(label: string, kind: Kind, unit: string, step: number, n: number, f: (t: number, i: number) => number, keep: (t: number, i: number) => boolean = () => true): Series {
  const t: number[] = [], v: number[] = []; for (let i = 0; i < n; i++) if (keep(i * step, i)) { t.push(T0 + i * step); v.push(f(i * step, i)); }
  return { id: `d|${label}`, label, unit, kind, t: Float64Array.from(t), v: Float64Array.from(v), step, fast: false, bucketMs: 0, total: t.length };
}
/** Samples at `fs` per second; `t` is in seconds. */
const fast = (label: string, kind: Kind, unit: string, fs: number, seconds: number, f: (t: number, i: number) => number, keep?: (t: number) => boolean): Series => ({ ...slow(label, kind, unit, 1000 / fs, Math.round(fs * seconds), (ms, i) => f(ms / 1000, i), keep && (ms => keep(ms / 1000))), fast: true });
const info = (label: string, kind: Kind, o: Partial<Info> = {}): Info => ({ id: `d|${label}`, device: 'd', key: label, label, unit: '', kind, why: '', chosen: false, step: 15 * MIN, fast: false, selected: true, ...o });
const run = (tool: string, input: Series | Record<string, Series>, params: Record<string, Setting> = {}, many: Series[] = []): Result => {
  const one = 'v' in input && input.v instanceof Float64Array ? { x: input as Series } : (input as Record<string, Series>), all = Object.values(one).concat(many), from = Math.min(...all.map(s => s.t[0])), to = Math.max(...all.map(s => s.t[s.t.length - 1]));
  return runTool({ tool, input: one, many, params, tz: 'UTC', from, to });
};
const fig = (r: Result, label: string) => { const f = r.figures?.find(x => x.label === label); if (!f) throw new Error(`no “${label}” in ${r.figures?.map(x => x.label).join(', ')}`); return Number(String(f.value).replace('± ', '')); };
const line = (r: Result, i = 0) => (r.charts!.filter(c => c.type === 'line') as Array<Extract<Chart, { type: 'line' }>>)[i];
const near = (a: number, b: number, share = 0.02) => expect(Math.abs(a - b)).toBeLessThanOrEqual(Math.abs(b) * share + 1e-9);
const TAU = 2 * Math.PI;

describe('what a parameter is', () => {
  const kind = (key: string, unit = '', isFast = false, v?: number[]) => recognise({ key, label: key, unit }, isFast, v && shapeOf(v)).kind;
  it('goes by the unit, then the name, then how it behaves', () => {
    expect(kind('x', 'g', true)).toBe('vibration'); expect(kind('x', 'm/s²')).toBe('vibration'); expect(kind('x', 'mm/s')).toBe('velocity'); expect(kind('p1', 'kW')).toBe('power'); expect(kind('m', 'kWh')).toBe('energy');
    expect(kind('T1', '°C')).toBe('temperature'); expect(kind('temp')).toBe('temperature'); expect(kind('humidity', '%')).toBe('humidity'); expect(kind('tank', '%')).toBe('level'); expect(kind('battery', '%')).toBe('level');
    expect(kind('ax', '', true)).toBe('vibration'); expect(kind('accel_x_rms')).toBe('vibration'); expect(kind('Vrms', 'V')).toBe('voltage'); expect(kind('i_l1')).toBe('current'); expect(kind('weight', 'g')).toBe('vibration'); expect(kind('moisture', 'g')).toBe('humidity');
    expect(kind('q', '', false, [0, 1, 1, 0])).toBe('state'); expect(kind('q', '', false, Array.from({ length: 40 }, (_, i) => i * 2))).toBe('counter'); expect(kind('q', '', false, Array.from({ length: 40 }, (_, i) => Math.sin(i)))).toBe('other');
  });
  it('knows the factor to the base unit', () => { expect(toBase('mA', 'current')).toBe(0.001); expect(toBase('kW', 'power')).toBe(1000); expect(toBase('MW', 'power')).toBe(1e6); expect(toBase('g', 'vibration')).toBeCloseTo(9.80665); expect(toBase('V', 'voltage')).toBe(1); expect(toBase('W', 'power')).toBe(1); });
});

describe('which tools suit which data', () => {
  const ctx = (all: Info[]): Ctx => ({ all, chosen: all.filter(x => x.selected), from: 0, to: DAY }), state = (all: Info[], id: string) => match(ctx(all)).find(m => m.tool.id === id)!.fit;
  const top = (all: Info[], n = 3) => match(ctx(all)).filter(m => m.fit.state === 'best').sort((a, b) => a.fit.rank - b.fit.rank).slice(0, n).map(m => m.tool.id);
  it('never offers power tools for temperature, and says what they need', () => {
    const t = [info('temp', 'temperature', { unit: '°C' })];
    for (const id of ['energy', 'quality-ac', 'powerfactor', 'phases', 'severity', 'envelope', 'bearing', 'orders', 'motion', 'waterfall', 'correlation', 'coherence']) { expect(state(t, id).state, id).toBe('no'); expect(state(t, id).why.length, id).toBeGreaterThan(10); }
    expect(state(t, 'energy').why).toBe('Needs power in W or kW, or an energy meter in kWh'); expect(top(t)).toContain('limit'); expect(state(t, 'total')).toMatchObject({ state: 'ok', why: expect.stringContaining('°C·h') }); // integrating is allowed for anything, only not recommended
  });
  it('puts the right tools first for each kind of data', () => {
    const v = { fast: true, step: 0.3125 };
    expect(top([info('ax', 'vibration', { ...v, unit: 'g' })])).toEqual(['severity', 'spectrum', 'envelope']);
    expect(top([info('i', 'current', { ...v, unit: 'A' })])[0]).toBe('quality-ac'); expect(top([info('u', 'voltage', v), info('i', 'current', v)], 4)).toContain('powerfactor');
    expect(top([info('p', 'power', { unit: 'kW' })])[0]).toBe('energy'); expect(top([info('pump', 'state')])[0]).toBe('onoff'); expect(top([info('strain', 'other', { unit: 'µε' })])[0]).toBe('rainflow'); expect(state([info('ax', 'vibration', v)], 'week').why).toContain('ax RMS');
    expect(top([info('a', 'temperature'), info('b', 'humidity'), info('c', 'pressure')])).toContain('correlation');
  });
  it('suggests something for every kind, and every tool explains itself', () => {
    for (const k of ['vibration', 'velocity', 'rotation', 'sound', 'current', 'voltage', 'power', 'energy', 'temperature', 'humidity', 'pressure', 'flow', 'level', 'speed', 'state', 'counter', 'other'] as Kind[]) for (const f of [true, false]) expect(top([info('x', k, { fast: f, step: f ? 1 : MIN })], 9).length, `${k} ${f}`).toBeGreaterThan(1);
    expect(new Set(TOOLS.map(t => t.id)).size).toBe(TOOLS.length); for (const t of TOOLS) { expect(t.line.length).toBeGreaterThan(15); expect(t.when.length).toBeGreaterThan(15); expect(t.method.length).toBeGreaterThan(15); }
  });
  it('fills places with parameters that belong there', () => {
    const all = [info('p', 'power', { selected: false }), info('u', 'voltage'), info('i', 'current', { selected: false })]; expect(fill(toolOf('powerfactor')!.takes as any, ctx(all))).toEqual({ v: 'd|u', i: 'd|i', p: 'd|p' });
    expect(fill(toolOf('phases')!.takes as any, ctx([info('t', 'voltage'), ...['1', '2', '3'].map(k => info(k, 'current'))]))).toEqual({ a: 'd|1', b: 'd|2', c: 'd|3' });
  });
});

describe('formulas', () => {
  const names = [{ key: 'v', label: 'Voltage' }, { key: 'i', label: 'Current' }, { key: 'fan speed', label: 'Fan speed' }], at = (e: string, o: Record<string, number> = { v: 230, i: 2, 'fan speed': 9 }) => work(parse(e, names), k => o[k]);
  it('follows the usual order', () => { expect(at('v * i / 1000 + 1')).toBeCloseTo(1.46); expect(at('-v^2 + 0')).toBe(-52900); expect(at('2^3^2 * i')).toBe(1024); expect(at('10 - 4 - i')).toBe(4); expect(at('sqrt([Fan speed]) + max(v, i, 500)')).toBe(503); expect(at('if(v > 200, i, 0)')).toBe(2); expect(at('2 * -i')).toBe(-4); expect(refs(parse('v*i+v', names))).toEqual(['v', 'i']); });
  it('says what is wrong and never runs code', () => { for (const [e, m] of [['v *', /too early/], ['w + 1', /no parameter called “w”/], ['foo(v)', /no function called “foo”/], ['(v', /Expected “\)”/], ['1 + 1', /at least one parameter/], ['constructor(v)', /no function/], ['v; alert(1)', /does not belong/], ['', /Type a formula/], ['pow(v)', /takes 2/]] as const) expect(() => parse(e, names)).toThrow(m); });
  it('pairs readings by time, not by place', () => { const v = slow('v', 'voltage', 'V', MIN, 100, () => 230), i = slow('i', 'current', 'A', MIN, 100, (_, k) => k, (_, k) => k < 20 || k > 60), p = derive(parse('v*i', names), { v, i }, { id: 'f', label: 'P', unit: 'W', kind: 'power' }); expect(p.v.length).toBe(59); expect(p.v[20]).toBe(230 * 61); });
});

describe('core maths', () => {
  it('statistics match worked examples', () => { const m = moments([2, 4, 4, 4, 5, 5, 7, 9]); expect(m.mean).toBe(5); expect(m.sd).toBeCloseTo(Math.sqrt(32 / 7)); expect(m.rms).toBeCloseTo(Math.sqrt(29)); expect(m.skew).toBeCloseTo(0.65625); expect(m.kurt).toBeCloseTo(2.78125); expect(quantile(sorted([1, 2, 3, 4]), 0.25)).toBe(1.75); expect(pearson([1, 2, 3], [2, 4, 6])).toBeCloseTo(1); });
  it('pairs by time with a gap in one of them (the old page gave −0.69 here)', () => { const f = (t: number) => Math.sin((TAU * t) / DAY), a = slow('a', 'temperature', '', 15 * MIN, 384, f), b = slow('b', 'temperature', '', 15 * MIN, 384, f, t => t < DAY || t > 1.5 * DAY), m = together([a, b]); expect(m.t.length).toBeGreaterThan(300); expect(pearson(m.v[0], m.v[1])).toBeGreaterThan(0.9999); });
  it('averages fast samples over a slow reading', () => { const a = slow('a', 'power', '', MIN, 60, t => t / MIN), b = slow('b', 'power', '', 1000, 3600, t => t / MIN), m = together([a, b]); expect(m.t.length).toBe(60); expect(m.v[1][30]).toBeCloseTo(30, 1); });
  it('is not fooled into a trend by a slow wander', () => { let hits = 0; for (let k = 1; k <= 60; k++) { const g = noise(k); let x = 0; const v = Array.from({ length: 400 }, () => (x = 0.95 * x + g())), f = fitLine(v.map((_, i) => i), v); if (Math.abs(f.slope) > 2.1 * f.se) hits++; } expect(hits).toBeLessThan(12); });
  it('filters without delay, without false edges, and 3 dB down at the corner', () => {
    const flat = filter(new Float64Array(2000).fill(30), 100, 'low', 0, 5); expect(Math.max(...flat.map(x => Math.abs(x - 30)))).toBeLessThan(1e-6);
    const gain = (f: number, type: 'low' | 'high' | 'band' | 'stop', lo: number, hi: number) => moments(filter(Float64Array.from({ length: 8000 }, (_, i) => Math.sin((TAU * f * i) / 1000)), 1000, type, lo, hi).slice(2000, 6000)).rms * Math.SQRT2;
    expect(gain(50, 'low', 0, 50)).toBeCloseTo(Math.SQRT1_2, 2); expect(gain(5, 'low', 0, 50)).toBeCloseTo(1, 2); expect(gain(200, 'low', 0, 50)).toBeLessThan(0.001); expect(gain(50, 'high', 50, 0)).toBeCloseTo(Math.SQRT1_2, 2); expect(gain(100, 'band', 50, 200)).toBeCloseTo(1, 1); expect(gain(100, 'stop', 50, 200)).toBeLessThan(0.1);
    const x = Float64Array.from({ length: 4000 }, (_, i) => Math.sin((TAU * 10 * i) / 1000)), y = filter(x, 1000, 'low', 0, 100); expect(Math.max(...Array.from(x, (v, i) => Math.abs(v - y[i])).slice(500, 3500))).toBeLessThan(0.01); expect(() => filter(x, 1000, 'low', 0, 600)).toThrow(/half the sampling speed/);
  });
});

describe('spectra', () => {
  const g = noise(3), tone = fast('ax', 'vibration', 'g', 3200, 5, t => 1.5 * Math.sin(TAU * 49.7 * t) + 0.3 * Math.sin(TAU * 412.3 * t) + 7 + 0.02 * g());
  it('reads frequency and height of waves that lie between two lines', () => { const p = peaks(spectrum(tone, 4096), 5); expect(p[0].f).toBeCloseTo(49.7, 1); near(p[0].amp, 1.5); expect(p[1].f).toBeCloseTo(412.3, 1); near(p[1].amp, 0.3, 0.03); near(heightAt(spectrum(tone, 4096), 412).amp, 0.3, 0.03); });
  it('keeps the energy of the signal', () => { const s = spectrum(tone, 4096), sum = s.psd.reduce((a, p) => a + p * s.df, 0); near(sum, 1.5 ** 2 / 2 + 0.3 ** 2 / 2, 0.02); });
  it('finds the day in slow readings, also with a gap (the old page said 10.7 and 1.3 days)', () => {
    const day = (keep?: (t: number) => boolean) => slow('t', 'temperature', '°C', 15 * MIN, 96 * 16, t => 25 + 4 * Math.sin((TAU * t) / DAY) + 0.02 * (t / DAY), keep);
    for (const s of [day(), day(t => t < 5 * DAY || t > 8.3 * DAY), day((t => { const r = noise(5); return () => r() > -0.6; })())]) { const p = peaks(spectrum(s), 3, 3); near(1000 / p[0].f, DAY, 0.02); near(p[0].amp, 4, 0.05); }
    const r = run('cycles', day(t => t < 5 * DAY || t > 8.3 * DAY)); expect(r.answer).toContain('repeats every day'); near(fig(r, 'Strongest cycle'), DAY, 0.02); near(fig(r, 'Low to high'), 8, 0.05); expect(fig(r, 'Explained by it')).toBeGreaterThan(97);
  });
  it('reports noise as noise', () => { const r = noise(9); expect(run('spectrum', fast('n', 'vibration', 'g', 1000, 30, () => r())).answer).toContain('noise'); });
  it('names a family of multiples', () => { const s = fast('i', 'current', 'A', 4000, 4, t => [1, 2, 3, 5].reduce((a, k) => a + Math.sin(TAU * 50.2 * k * t) / k, 0) + 0.4 * Math.sin(TAU * 333 * t)), r = run('peaks', s); expect(r.answer).toMatch(/^4 of the 5 waves are multiples of 50\.2 Hz/); });
  it('follows a frequency through time and leaves gaps empty', () => { const s = fast('ax', 'vibration', 'g', 1000, 20, t => Math.sin(TAU * (t < 10 ? 50 : 200) * t), t => t < 8 || t > 11), r = run('spectrogram', s, { size: '256' }), h = r.charts![0] as Extract<Chart, { type: 'heat' }>; expect(r.answer).toMatch(/between 5\d(\.\d+)? Hz and (19|20)\d/); expect(Array.from(h.z).some(Number.isNaN)).toBe(true); const w = run('waterfall', s, { size: '512' }).charts![0] as Extract<Chart, { type: 'ridge' }>; expect(w.rows.length).toBeGreaterThan(10); const peak = (y: Float32Array) => w.xs[y.indexOf(Math.max(...y))]; near(peak(w.rows[0].y), 50, 0.05); near(peak(w.rows[w.rows.length - 1].y), 200, 0.02); });
});

describe('overview tools', () => {
  const ramp = slow('t', 'temperature', '°C', MIN, 600, t => 20 + t / HOUR);
  it('statistics, smoothing, rate and trend', () => {
    expect(fig(run('stats', fast('v', 'voltage', 'V', 5000, 1, t => 325 * Math.sin(TAU * 50 * t))), 'RMS')).toBeCloseTo(229.81, 1); expect(fig(run('stats', fast('v', 'voltage', 'V', 5000, 1, t => 325 * Math.sin(TAU * 50 * t))), 'Kurtosis')).toBeCloseTo(1.5, 2);
    expect(fig(run('rate', ramp, { window: 0.2 }), 'Fastest rise')).toBeCloseTo(1, 5); const g = noise(4), r = run('trend', slow('t', 'temperature', '°C', HOUR, 1000, t => 5 + (0.1 * t) / DAY + 0.5 * g())); near(fig(r, 'Change'), 0.1, 0.05); expect(r.answer).toContain('rising by'); const g2 = noise(8); expect(run('trend', slow('t', 'temperature', '°C', HOUR, 500, () => 5 + g2())).answer).toContain('no clear trend');
    const spike = slow('t', 'temperature', '', MIN, 200, (_, i) => (i === 100 ? 500 : 10)); expect(Math.max(...Array.from(line(run('smooth', spike, { how: 'median', window: 0.2 })).traces[1].y))).toBe(10);
  });
  it('totals: power, flow and charge, never across a gap', () => {
    expect(fig(run('total', slow('p', 'power', 'kW', 15 * MIN, 97, () => 2)), 'Total')).toBeCloseTo(48); expect(fig(run('total', slow('p', 'power', 'W', 15 * MIN, 97, () => 2000, t => t <= 6 * HOUR || t >= 18 * HOUR)), 'Total')).toBeCloseTo(24); expect(fig(run('total', slow('f', 'flow', 'L/min', MIN, 61, () => 3)), 'Total')).toBeCloseTo(180); expect(fig(run('total', slow('i', 'current', 'mA', MIN, 121, () => 500)), 'Total')).toBeCloseTo(1);
  });
  it('data quality counts what is missing and sees a frozen sensor', () => { const g = noise(2), s = slow('t', 'temperature', '', MIN, 1000, (_, i) => (i > 500 && i < 700 ? 20 : 20 + g()), (_, i) => i < 100 || i >= 200), r = run('quality', s); expect(fig(r, 'Received of expected')).toBeCloseTo(90, 0); expect(fig(r, 'Breaks')).toBe(1); expect(fig(r, 'Silent for')).toBe(101 * MIN); expect(r.answer).toContain('frozen sensor'); });
  it('distribution finds two levels', () => { const g = noise(6); expect(run('spreadout', slow('p', 'power', 'W', MIN, 2000, (_, i) => (i % 2 ? 100 : 500) + 10 * g())).answer).toContain('2 separate levels'); const h = noise(6); expect(run('spreadout', slow('p', 'power', 'W', MIN, 4000, () => h())).answer).not.toContain('separate'); });
});

describe('limits and unusual readings', () => {
  const wave = slow('t', 'temperature', '°C', MIN, 1441, t => 10 * Math.sin((TAU * t) / (6 * HOUR)));
  it('time above a limit, with the crossing between readings', () => { const r = run('limit', wave, { limit: 5, side: 'above' }); near(fig(r, 'Share of measured time'), 100 / 3, 0.01); expect(fig(r, 'Times crossed')).toBe(4); near(fig(r, 'Longest'), 2 * HOUR, 0.01); near(fig(run('limit', wave, { limit: 0, side: 'below' }), 'Share of measured time'), 50, 0.01); });
  it('lists events', () => { const r = run('events', wave, { limit: 5, side: 'above', pause: 0 }); expect(fig(r, 'Events')).toBe(4); near(fig(r, 'Usual time between starts'), 6 * HOUR, 0.01); expect(Number(r.tables![0].rows[0][2])).toBeCloseTo(10, 1); });
  it('flags spikes, not the daily rhythm', () => { const g = noise(7), s = slow('t', 'temperature', '', 15 * MIN, 1000, (t, i) => 20 + 8 * Math.sin((TAU * t) / DAY) + 0.1 * g() + (i === 400 || i === 700 ? 5 : 0)), r = run('unusual', s); expect(fig(r, 'Unusual readings')).toBe(2); expect(r.tables![0].rows.map(x => (Number(x[0]) - T0) / (15 * MIN)).sort()).toEqual([400, 700]); });
  it('flags combinations that are each normal on their own', () => { const g = noise(11), h = noise(12), x = Array.from({ length: 800 }, () => g()), a = slow('speed', 'speed', '', MIN, 800, (_, i) => x[i]), b = slow('amps', 'current', '', MIN, 800, (_, i) => (i === 300 ? -1.5 : x[i] * 2 + 0.1 * h())); a.v[300] = 1.2; const r = run('combined', { a }, {}, [a, b]); expect(fig(r, 'Unusual moments')).toBeLessThan(6); expect((Number(r.tables![0].rows[0][0]) - T0) / MIN).toBe(300); });
  it('finds the moment a level moved', () => { const g = noise(13), r = run('changes', slow('t', 'temperature', '', MIN, 900, (_, i) => (i < 300 ? 10 : i < 600 ? 14 : 12) + g())); expect(r.tables![0].rows.length).toBe(2); expect(Math.abs((Number(r.tables![0].rows[0][0]) - T0) / MIN - 300)).toBeLessThan(5); expect(Number(r.tables![0].rows[1][3])).toBeCloseTo(-2, 0); const h = noise(14); expect(run('changes', slow('t', 'temperature', '', MIN, 900, () => h())).answer).toContain('stayed the same'); });
  it('control chart is quiet for a steady process and speaks up after a shift', () => { const g = noise(15), h = noise(16); expect(fig(run('control', slow('w', 'other', '', MIN, 500, () => 50 + g())), 'Rules broken')).toBeLessThan(4); expect(fig(run('control', slow('w', 'other', '', MIN, 500, (_, i) => 50 + h() + (i > 400 ? 3 : 0))), 'Rules broken')).toBeGreaterThan(10); });
  it('forecast gives the right date, and none without a trend', () => { const g = noise(17), r = run('forecast', slow('tank', 'level', '%', HOUR, 240, t => 90 - (2 * t) / DAY + 0.2 * g()), { limit: 20, last: 100 }); near((fig(r, 'Expected') - T0) / DAY, 35, 0.02); expect(fig(r, 'Earliest')).toBeLessThan(fig(r, 'Latest')); const h = noise(18); expect(run('forecast', slow('tank', 'level', '%', HOUR, 240, () => 50 + h()), { limit: 20 }).answer).toContain('No forecast'); });
  it('forecast starts afresh after a refill, and knows a tank is empty at 0%', () => { const g = noise(18), r = run('forecast', slow('tank', 'level', '%', HOUR, 240, t => 95 - ((3 * t) / DAY + (t > 5 * DAY ? -40 : 0)) + 0.1 * g()), { last: 100 }); near((fig(r, 'Expected') - T0) / DAY, 45, 0.02); expect(r.notes!.join()).toMatch(/jumped by/); });
});

describe('patterns', () => {
  it('hour and weekday map', () => { const r = run('week', slow('p', 'power', 'kW', 15 * MIN, 96 * 14, t => { const d = Math.floor(t / DAY) % 7, h = Math.floor((t % DAY) / HOUR); return d < 5 && h >= 8 && h < 17 ? 10 : 1; })), z = (r.charts![0] as Extract<Chart, { type: 'heat' }>).z; expect(z[9]).toBeCloseTo(10, 5); expect(z[5 * 24 + 9]).toBeCloseTo(1, 5); expect(z[3]).toBeCloseTo(1, 5); expect(fig(r, 'Weekend')).toBeCloseTo(1, 5); });
  it('counts starts and running time through noise', () => { const g = noise(19), r = run('onoff', slow('p', 'power', 'W', MIN, 1440, t => (t % HOUR < 20 * MIN ? 800 : 5) + 4 * g())); expect(fig(r, 'Starts')).toBe(23); near(fig(r, 'Share of the time'), 100 / 3, 0.02); near(fig(r, 'Usual run'), 20 * MIN, 0.02); near(fig(r, 'Usual rest'), 40 * MIN, 0.02); });
  it('compares two periods and knows when there is no difference', () => { const g = noise(20), h = noise(21), k = noise(22), a = slow('t', 'temperature', '°C', MIN, 1000, () => 22 + g()), b = { ...slow('t', 'temperature', '°C', MIN, 1000, () => 20 + h()) }, c = slow('t', 'temperature', '°C', MIN, 1000, () => 22 + k()); expect(fig(run('compare', { a, b }, { against: 'week' }), 'Difference of the averages')).toBeCloseTo(2, 0); expect(run('compare', { a, b: c }, { against: 'week' }).answer).toContain('No real difference'); });
});

describe('between parameters', () => {
  const f = (t: number) => Math.sin(t / 7e5) + 0.6 * Math.sin(t / 3.1e5) + 0.3 * Math.sin(t / 1.3e5), a = slow('heater', 'power', 'W', MIN, 1200, f), b = slow('room', 'temperature', '°C', MIN, 1200, t => 20 + 3 * f(t - 12 * MIN));
  it('delay, also when the second leads', () => { const r = run('delay', { a, b }); expect(fig(r, 'Delay')).toBeCloseTo(12 * MIN, -3); expect(r.answer).toMatch(/^room follows heater 12 min later/); expect(run('delay', { a: b, b: a }).answer).toMatch(/^room follows heater 12 min later/); });
  it('delay takes the shortest match of signals that repeat', () => { const g = noise(19), day = (label: string, late: number) => slow(label, 'temperature', '°C', 15 * MIN, 96 * 12, t => Math.sin((TAU * (t - late)) / DAY) + 0.3 * g()); const r = run('delay', { a: day('out', 0), b: day('in', 2 * HOUR) }); expect(fig(r, 'Delay') / HOUR).toBeCloseTo(2, 0); expect(r.notes!.join()).toMatch(/repeat/); });
  it('fits a line and a curve', () => { const x = slow('x', 'other', '', MIN, 300, (_, i) => i / 10), y = slow('y', 'other', '', MIN, 300, (_, i) => 3 * (i / 10) - 7), z = slow('z', 'other', '', MIN, 300, (_, i) => (i / 10) ** 2); expect(fig(run('scatter', { a: x, b: y }), 'Slope')).toBeCloseTo(3); expect(fig(run('scatter', { a: x, b: y }), 'y at zero')).toBeCloseTo(-7); expect(fig(run('scatter', { a: x, b: z }, { fit: '2' }), 'Explained (R²)')).toBeCloseTo(100); });
  it('correlation of many, with Spearman for bent relations', () => { const c = slow('c', 'other', '', MIN, 1200, t => -f(t)), r = run('correlation', { a }, {}, [a, b, c]), z = (r.charts![0] as Extract<Chart, { type: 'heat' }>).z; expect(z[2]).toBeCloseTo(-1, 4); expect(z[0]).toBe(1); const x = slow('x', 'other', '', MIN, 200, (_, i) => i), y = slow('y', 'other', '', MIN, 200, (_, i) => Math.exp(i / 10)); expect((run('correlation', { a: x }, { how: 'order' }, [x, y]).charts![0] as any).z[1]).toBeCloseTo(1); });
  it('finds what two sensors share', () => { const g = noise(23), h = noise(24), x = fast('a', 'vibration', 'g', 1000, 60, t => Math.sin(TAU * 80 * t) + 0.5 * g()), y = fast('b', 'vibration', 'g', 1000, 60, t => 2.5 * Math.sin(TAU * 80 * t - Math.PI / 2) + 0.5 * h()), r = run('coherence', { a: x, b: y }); expect(fig(r, 'Most in common at')).toBeCloseTo(80, 0); near(fig(r, 'Strength, second over first'), 2.5, 0.03); expect(fig(r, 'Phase')).toBeCloseTo(-90, 0); });
  it('3D features separate two states', () => { const g = noise(25), s = fast('ax', 'vibration', 'g', 1000, 40, t => (t < 20 ? Math.sin(TAU * 25 * t) : 3 * Math.sin(TAU * 180 * t)) + 0.05 * g()), p = (run('features', { a: s }, { window: 256 }, [s]).charts![0] as Extract<Chart, { type: 'cloud' }>).points, n = p.length / 3, first = Array.from({ length: n }, (_, i) => p[i * 3]), A = first.slice(0, n / 2 - 2), B = first.slice(n / 2 + 2); expect(Math.max(...A) < Math.min(...B) || Math.min(...A) > Math.max(...B)).toBe(true); });
});

describe('vibration', () => {
  // 1 g peak at 100 Hz is 9.80665 / (2π·100) m/s peak = 15.61 mm/s peak, 11.04 mm/s RMS, and 49.7 µm end to end.
  const one = fast('ax', 'vibration', 'g', 5000, 6, t => Math.sin(TAU * 100 * t) + 0.02);
  it('level in mm/s and movement in µm', () => { near(fig(run('severity', one, { machine: '2' }), 'Vibration velocity'), 11.04, 0.01); expect(run('severity', one, { machine: '2' }).answer).toContain('zone D'); expect(run('severity', one, { machine: '4' }).answer).toContain('zone C'); const m = run('motion', one, { lo: 10 }); near(fig(m, 'Velocity, peak'), 15.61, 0.03); near(fig(m, 'Movement, end to end'), 49.7, 0.05); near(fig(run('severity', slow('v', 'velocity', 'mm/s', MIN, 20, () => 1.5), { machine: '2' }), 'Vibration velocity'), 1.5); });
  it('multiples of the running speed', () => { const s = fast('ax', 'vibration', 'm/s²', 2000, 20, t => Math.sin(TAU * 24.8 * t) * 2 + 0.2 * Math.sin(TAU * 49.6 * t) + 0.01 * Math.sin(TAU * 333 * t)), r = run('orders', s, { rpm: 1500 }); near(fig(r, 'Running speed'), 1488, 0.002); near(fig(r, 'At running speed'), 2000 / (TAU * 24.8), 0.02); expect(r.answer).toContain('imbalance'); near(fig(run('orders', s), 'Running speed'), 1488, 0.002); });
  it('finds a damaged outer ring hidden under louder shaking', () => {
    const g = noise(26), fr = 1797 / 60, fo = 3.5848 * fr, s = fast('ax', 'vibration', 'g', 12_000, 8, t => { const k = (t * fo) % 1; return 1.2 * Math.sin(TAU * fr * t) + 0.5 * Math.exp((-k / fo) * 900) * Math.sin((TAU * 3000 * k) / fo) + 0.1 * g(); });
    const e = run('envelope', s, { lo: 2000, hi: 4500 }); near(fig(e, 'Rhythm of the knocks'), fo, 0.003); const b = run('bearing', s, { rpm: 1797, model: '6205', lo: 2000, hi: 4500 }); expect(b.answer).toContain('outer ring'); expect(b.tables![0].rows.map(r => Number(r[1]))).toEqual([3.5848, 5.4152, 4.7135, 0.39831].map(v => expect.closeTo(v, 2)));
    const h = noise(27); expect(run('bearing', fast('ax', 'vibration', 'g', 12_000, 8, t => Math.sin(TAU * fr * t) + 0.1 * h()), { rpm: 1797, model: '6205', lo: 2000, hi: 4500 }).answer).toContain('None');
  });
  it('rainflow gives the counts of the ASTM E1049 example', () => { const c = new Map<number, number>(); for (const r of rainflow([-2, 1, -3, 5, -1, 3, -4, 4, -2])) c.set(r.range, (c.get(r.range) ?? 0) + r.count); expect([...c].sort((a, b) => a[0] - b[0])).toEqual([[3, 0.5], [4, 1.5], [6, 0.5], [8, 1], [9, 0.5]]); near(fig(run('rainflow', slow('strain', 'other', 'µε', 1000, 1000, t => 100 * Math.sin((TAU * t) / 20_000))), 'Equal load'), 200, 0.01); });
});

describe('electrical', () => {
  const v = fast('u', 'voltage', 'V', 6400, 2, t => 325.27 * Math.sin(TAU * 50 * t)), i = fast('i', 'current', 'A', 6400, 2, t => 14.142 * Math.sin(TAU * 50 * t - Math.PI / 3));
  it('true RMS and distortion', () => { const s = fast('u', 'voltage', 'V', 6400, 2, t => 325.27 * Math.sin(TAU * 49.93 * t) + 325.27 * 0.05 * Math.sin(TAU * 149.79 * t) + 325.27 * 0.03 * Math.sin(TAU * 249.65 * t)), r = run('quality-ac', s); near(fig(r, 'Distortion (THD)'), 5.831, 0.02); expect(fig(r, 'Frequency')).toBeCloseTo(49.93, 2); near(fig(r, 'True RMS'), 230 * Math.sqrt(1 + 0.0034), 0.002); expect(r.answer).toContain('3rd harmonic'); expect(fig(run('quality-ac', v), 'Distortion (THD)')).toBeLessThan(0.1); expect(() => run('quality-ac', fast('dc', 'voltage', 'V', 1000, 2, () => 12))).toThrow(/direct current/); });
  it('power factor from samples and from readings', () => { const r = run('powerfactor', { v, i }); near(fig(r, 'Real power'), 1150, 0.003); near(fig(r, 'Apparent power'), 2300, 0.003); near(fig(r, 'Power factor'), 0.5, 0.003); expect(fig(r, 'Current behind by')).toBeCloseTo(60, 0); const k = (l: string, kd: Kind, u: string, x: number) => slow(l, kd, u, MIN, 50, () => x); near(fig(run('powerfactor', { v: k('u', 'voltage', 'V', 230), i: k('i', 'current', 'A', 10), p: k('p', 'power', 'kW', 1.84) }), 'Power factor'), 0.8); });
  it('energy, peak demand and meters that start again', () => {
    const p = slow('p', 'power', 'kW', 5 * MIN, 288 * 3 + 1, t => (t >= DAY && t < DAY + 30 * MIN ? 12 : 2)), r = run('energy', p, { window: '15' }); near(fig(r, 'Energy'), 3 * 48 + 5, 0.003); near(fig(r, 'Peak demand (15 min)'), 12, 0.01); expect(r.tables![0].rows.length).toBe(3); near(Number(r.tables![0].rows[0][1]), 48, 0.01);
    near(fig(run('energy', slow('m', 'energy', 'kWh', HOUR, 49, t => ((t / HOUR) * 3 + 50) % 120)), 'Energy'), 144, 0.03);
  });
  it('load duration and phase balance', () => { const p = slow('p', 'power', 'kW', MIN, 1000, (_, k) => (k < 100 ? 10 : 1)); expect(fig(run('duration', p), 'Above it 5% of the time')).toBe(10); expect(fig(run('duration', p), 'Above it 25% of the time')).toBe(1); const ph = [230, 232, 225].map((x, k) => slow(`L${k + 1}`, 'voltage', 'V', MIN, 50, () => x)); near(fig(run('phases', { a: ph[0], b: ph[1], c: ph[2] }), 'Imbalance'), (100 * 4) / 229, 0.003); });
});

describe('process', () => {
  it('time to target: reached, still going, and stalled', () => {
    const dry = (n: number) => slow('moisture', 'humidity', '%', 5 * MIN, n, t => 12 + 28 * Math.exp(-t / (6 * HOUR))), r = run('target', dry(300), { target: 14 }); near(fig(r, 'Took'), 6 * HOUR * Math.log(14), 0.02); const go = run('target', dry(100), { target: 14 }); near(fig(go, 'If it keeps slowing') - T0, 6 * HOUR * Math.log(14), 0.35); expect(go.answer).toContain('to go'); const g = noise(28); expect(run('target', slow('moisture', 'humidity', '%', 5 * MIN, 300, () => 20 + 0.1 * g()), { target: 14 }).answer).toContain('no longer moving');
  });
});

it('every tool says plainly when there is too little data, and none breaks on odd input', () => {
  const g = noise(31), odd: Record<string, Series> = { one: slow('x', 'power', 'W', MIN, 1, () => 1), few: slow('x', 'power', 'W', MIN, 4, () => g()), flat: slow('x', 'temperature', '°C', MIN, 300, () => 5), gappy: slow('x', 'other', '', MIN, 2000, () => g(), (_, i) => i % 97 < 3), flatFast: fast('x', 'vibration', 'g', 1000, 3, () => 0), shortFast: fast('x', 'current', 'A', 1000, 0.02, () => g()), holes: fast('x', 'voltage', 'V', 1000, 5, t => Math.sin(300 * t), t => t % 0.5 < 0.05) };
  for (const tool of TOOLS) for (const [name, s] of Object.entries(odd)) {
    const b = { ...s, id: 'd|y', label: 'y', v: s.v.map(v => v + 1) }, c = { ...s, id: 'd|z', label: 'z' }, input = tool.takes === 'one' ? { x: s } : tool.takes === 'many' ? { a: s } : Object.fromEntries(tool.takes.map((r, i) => [r.id, [s, b, c][i]]));
    const params = Object.fromEntries((tool.params?.(undefined, { all: [], chosen: [], from: 0, to: 1 }) ?? []).map(p => [p.id, Number.isNaN(p.value) ? 3 : p.value]));
    try { const r = runTool({ tool: tool.id, input, many: tool.takes === 'many' ? [s, b, c] : [], params, tz: 'Africa/Nairobi', from: s.t[0], to: s.t[s.t.length - 1] }); expect(r.answer, `${tool.id} on ${name}`).not.toMatch(/NaN|undefined|Infinity|—/); }
    catch (e: any) { expect(e.name === 'Error' && e.constructor.name === 'TooLittle', `${tool.id} on ${name}: ${e.stack}`).toBe(true); }
  }
});

it('is quick with a quarter of a million samples', () => {
  const g = noise(40), s = fast('ax', 'vibration', 'g', 25_000, 10.4, t => Math.sin(TAU * 120 * t) + 0.1 * g()), took: Record<string, number> = {};
  for (const tool of TOOLS.filter(t => t.takes === 'one' && t.fit(info('ax', 'vibration', { fast: true, step: 0.04 }), { all: [], chosen: [], from: 0, to: 1 }).state !== 'no')) { const params = Object.fromEntries((tool.params?.(info('ax', 'vibration', { fast: true, step: 0.04 }), { all: [], chosen: [], from: 0, to: 1 }) ?? []).map(p => [p.id, p.value])), a = performance.now(); run(tool.id, s, { ...params, rpm: 7200 }); took[tool.id] = Math.round(performance.now() - a); }
  console.log(took); expect(Math.max(...Object.values(took))).toBeLessThan(6000);
});
