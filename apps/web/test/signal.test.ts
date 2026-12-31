import { describe, expect, it } from 'vitest';
import { analysisFrom, sourcesOf } from '../src/components/analysis/data';
import { DRAWN } from '../src/components/analysis/glyphs';
import { Layers, WORKED } from '../src/components/analysis/layers';
import { TileStore } from '../src/components/explore/tiles';
import { rms } from '../src/lib/analysis/core';
import { STEPS, applyStep, areaUnit, runStep, slopeUnit, startWith, unitAfter, type Step, type StepType } from '../src/lib/analysis/steps';
import { TOOLS, fill, runTool, toolOf } from '../src/lib/analysis/tools';
import type { Chart, Info, Series } from '../src/lib/analysis/types';

const TAU = Math.PI * 2, T0 = Date.UTC(2026, 5, 1), MIN = 60_000, HOUR = 60 * MIN;
const make = (n: number, step: number, fast: boolean, unit: string, f: (s: number, i: number) => number, has: (i: number) => boolean = () => true): Series => { const t: number[] = [], v: number[] = []; for (let i = 0; i < n; i++) if (has(i)) { t.push(T0 + i * step); v.push(f((i * step) / 1000, i)); } return { id: 'd|x', label: 'x', unit, kind: 'other', t: Float64Array.from(t), v: Float64Array.from(v), step, fast, bucketMs: 0, total: t.length }; };
const fast = (unit: string, f: (s: number) => number, n = 4000) => make(n, 1, true, unit, f), slow = (unit: string, f: (s: number, i: number) => number, n = 300, has?: (i: number) => boolean) => make(n, MIN, false, unit, f, has);
const go = (type: StepType, x: Series, params: Record<string, string | number> = {}) => runStep({ type, params: { ...startWith(type, x), ...params } }, x), inner = (y: Float64Array, cut = 500) => y.subarray(cut, y.length - cut);
const run = (id: string, x: Series, params: Record<string, string | number> = {}, many: Series[] = []) => runTool({ tool: id, input: many.length ? { a: x } : { x }, many, params, tz: 'UTC', from: x.t[0], to: x.t[x.t.length - 1] }), fig = (r: ReturnType<typeof run>, label: string) => r.figures!.find(f => f.label === label)!.value as number;

describe('work on the signal', () => {
  it('differentiating a wave gives its slope, and integrating brings the wave back', () => {
    const d = go('diff', fast('m', s => Math.sin(TAU * 5 * s))); expect(Math.max(...inner(d))).toBeCloseTo(TAU * 5, 1);
    const i = go('int', fast('m/s', s => TAU * 5 * Math.cos(TAU * 5 * s) + 3)); // the offset of 3 would add up to 12
    expect(Math.max(...i) - Math.min(...i)).toBeCloseTo(2, 1);
    expect(go('diff', slow('°C', s => 20 + s / 1800))[50]).toBeCloseTo(2); expect(go('int', slow('kW', () => 3, 121))[120]).toBeCloseTo(6);
  });
  it('gives results the unit people expect', () => {
    expect([areaUnit('kW', 'min'), areaUnit('L/min', 'h'), areaUnit('m/s²', 's'), areaUnit('°C', 'h')].map(x => x.unit)).toEqual(['kWh', 'L', 'm/s', '°C·h']); expect([slopeUnit('kWh', 'min'), slopeUnit('°C', 'min'), slopeUnit('', 's')].map(x => x.unit)).toEqual(['kW', '°C/min', '1/s']);
    expect(unitAfter({ type: 'low', params: {} }, 'g')).toBe('g'); expect(unitAfter({ type: 'diff', params: { per: 's' } }, 'g')).toBe('g/s');
  });
  it('filters keep what they say and remove the rest', () => {
    const x = fast('g', s => Math.sin(TAU * 10 * s) + Math.sin(TAU * 50 * s) + Math.sin(TAU * 300 * s)), one = Math.SQRT1_2, size = (type: StepType, p: Record<string, number>) => rms(inner(go(type, x, p)));
    expect(size('low', { f: 25 })).toBeCloseTo(one, 1); expect(size('high', { f: 120 })).toBeCloseTo(one, 1); expect(size('band', { lo: 25, hi: 100 })).toBeCloseTo(one, 1); expect(size('notch', { f: 50, w: 1 })).toBeCloseTo(1, 1);
    const day = slow('°C', s => Math.sin((TAU * s) / 86_400) + Math.sin((TAU * s) / 1200), 5760); expect(rms(inner(go('low', day, { f: 3, per: 'h' })))).toBeCloseTo(one, 1); // slow sensors are set by the length of a wave
    expect(() => go('low', x, { f: 900 })).toThrow(/half the sampling speed/);
  });
  it('averages: moving, median and exponential', () => {
    const spike = slow('', (_, i) => (i === 100 ? 500 : 10)); expect(Math.max(...go('median', spike, { n: 5 }))).toBe(10); expect(go('mean', spike, { n: 5 })[100]).toBeCloseTo(108);
    const step = go('ema', slow('', (_, i) => (i < 10 ? 0 : 1)), { a: 0.5 }); expect([step[9], step[10], step[11]]).toEqual([0, 0.5, 0.75]);
  });
  it('never works across a gap', () => {
    const x = slow('kW', (_, i) => (i < 60 ? 2 : 4), 240, i => i < 60 || i >= 180), i = go('int', x), at = x.t.findIndex(t => t >= T0 + 180 * MIN); expect(i[at]).toBeCloseTo(i[at - 1]); expect(go('ema', x)[at]).toBe(4); expect(go('diff', x)[at]).toBeCloseTo(0);
  });
  it('steps build on earlier ones only, on every device that has the parameter', () => {
    const steps: Step[] = [{ id: 'a', type: 'low', on: 'v', params: { f: 50, per: 's' } }, { id: 'b', type: 'diff', on: '~a', params: { per: 's' } }, { id: 'c', type: 'diff', on: '~c', params: {} }], f = { key: 'v', label: 'Shake', unit: 'g' } as any;
    const s = sourcesOf(['d1', 'd2'], { d1: [f], d2: [] }, { d1: { v: 1000 }, d2: {} }, [], id => id, steps); expect([...s.keys()]).toEqual(['d1|v', 'd1|~a', 'd1|~b']); expect(s.get('d1|~b')).toMatchObject({ unit: 'g/s', rate: 1000, of: 'd1|~a', label: 'd/dt, Low pass 50 Hz, d1, Shake' });
    const x = fast('g', s2 => s2), once = applyStep(steps[0], x, x); expect(applyStep(steps[0], x, x).v).toBe(once.v); // the same work is done once
  });
  it('is carried by links and views, without anything that does not belong there', () => {
    const a = analysisFrom({ steps: [{ id: 'a', type: 'low', on: 'v', params: { f: 5, bad: {} }, junk: 1 }, { id: 'b', type: 'evil', on: 'v' }], focus: { from: 5, to: 9, z: 1 } })!; expect(a.steps).toEqual([{ id: 'a', type: 'low', on: 'v', params: { f: 5 } }]); expect(a.focus).toEqual({ from: 5, to: 9 });
    expect(analysisFrom({ focus: { from: 9, to: 5 } })!.focus).toBeUndefined(); expect(analysisFrom({})!.steps).toEqual([]);
  });
});

it('the graph gets worked-out signals like any other, at the detail it asks for', () => {
  const base = new TileStore(async () => ({ series: {} })), l = new Layers(base), x = { ...fast('g', s => Math.sin(TAU * 50 * s), 10_000), id: 'k' }; let heard = 0; l.subscribe(() => heard++); const was = l.version; l.put([x], T0, T0 + 10_000); expect(heard).toBe(1); expect(l.version).toBeGreaterThan(was);
  const far = l.points(WORKED, 'k', 20, T0, T0 + 10_000).points; expect(far.length).toBeLessThan(520); expect(far[5][3]).toBeCloseTo(1); expect(far[5][2]).toBeCloseTo(-1); expect(l.points(WORKED, 'k', 1, T0, T0 + 100).points.length).toBeGreaterThan(99);
  expect(l.points(WORKED, 'k', 20, T0 - 60_000, T0 + 60_000)).toMatchObject({ idle: true, failed: false }); expect(l.points(WORKED, 'k', 20, T0 - 60_000, T0 + 60_000).missing[0][1]).toBe(T0); expect(l.points(WORKED, 'gone', 20, 0, 1).points).toEqual([]);
});

describe('the tools that came back', () => {
  it('PSD: power, noise floor and the RMS of a band', () => {
    const x = fast('g', s => 2 * Math.sin(TAU * 60 * s) + Math.sin(TAU * 200 * s), 20_000), r = run('psd', x); expect(fig(r, 'Strongest frequency')).toBeCloseTo(60, 0); expect(fig(r, 'RMS of all frequencies')).toBeCloseTo(Math.sqrt(2.5), 1); expect(fig(r, 'Highest frequency (Nyquist)')).toBe(500);
    expect(fig(run('psd', x, { lo: 150, hi: 250 }), 'RMS in the band')).toBeCloseTo(Math.SQRT1_2, 1); const c = r.charts![0] as Extract<Chart, { type: 'line' }>, top = Math.max(...Array.from(c.traces[0].y)); expect(c.y.unit).toContain('dB'); expect(Math.min(...Array.from(c.traces[0].y))).toBeGreaterThanOrEqual(top - 120.001);
  });
  it('the histogram carries a bell curve of the same area', () => { let s = 7; const u = () => (s = (s * 16807) % 2147483647) / 2147483647, x = slow('', () => 10 + 2 * Math.sqrt(-2 * Math.log(u())) * Math.cos(TAU * u()), 4000), c = run('spreadout', x).charts![0] as Extract<Chart, { type: 'bars' }>, top = Math.max(...c.curve!.y); expect(Math.abs(top / Math.max(...c.sets[0].y) - 1)).toBeLessThan(0.15); expect(c.curve!.x[c.curve!.y.indexOf(top)]).toBeCloseTo(10, 0); });
  it('3D: any figure on any axis, a colour per parameter, and all figures of a dot', () => {
    const a = fast('g', s => 5 + Math.sin(TAU * 50 * s)), b = { ...fast('g', s => 3 * Math.sin(TAU * 120 * s)), id: 'd|y', label: 'y' }, c = run('features', a, { window: 200, x: '0', y: '3', z: '9', dots: 'each' }, [a, b]).charts![0] as Extract<Chart, { type: 'cloud' }>;
    expect(c.axes).toEqual(['Average', 'Peak to peak', 'Main frequency (Hz)']); expect(c.groups!.names).toEqual(['x', 'y']); const last = c.points.length - 3; expect(c.points[0]).toBeCloseTo(5); expect(c.points[1]).toBeCloseTo(2, 1); expect(c.points[last]).toBeCloseTo(0); expect(c.points[last + 1]).toBeCloseTo(6, 0); expect(c.facts!.v.length).toBe((c.points.length / 3) * c.facts!.names.length);
  });
  it('integrates anything that is measured, and swings around the average for waves', () => { expect(fig(run('total', slow('°C', () => 4, 121)), 'Total')).toBeCloseTo(8); expect(fig(run('total', fast('g', s => 9 + Math.sin(TAU * 10 * s))), 'Average taken off')).toBeCloseTo(9, 1); });
  it('a worked-out signal is never put into a tool unasked', () => { const i = (key: string, selected: boolean): Info => ({ id: `d|${key}`, device: 'd', key, label: key, unit: 'g', kind: 'vibration', why: '', chosen: false, step: 1, fast: true, selected }), all = [i('ax', true), i('~s', false)]; expect(Object.values(fill(toolOf('coherence')!.takes as any, { all, chosen: [all[0]], from: 0, to: 1 }))).not.toContain('d|~s'); });
  it('every tool and step has its own drawing', () => { for (const t of TOOLS) expect(DRAWN, t.id).toContain(t.id); for (const s of STEPS) { expect(DRAWN).toContain(`+${s.type}`); expect(s.line.length).toBeGreaterThan(15); expect(s.when.length).toBeGreaterThan(15); } });
});
