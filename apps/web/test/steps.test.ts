import { expect, it } from 'vitest';
import { jump, outcome, together } from '../src/components/analysis/StepCard';
import { runStep, startWith, stepOf, unitMs, type StepType } from '../src/lib/analysis/steps';
import { analysisFrom, MOST_STEPS } from '../src/components/analysis/data';
import { SAME, toolOf } from '../src/lib/analysis/tools';
import { TooLittle, type Info, type Series } from '../src/lib/analysis/types';

const MIN = 60_000, make = (f: (i: number) => number, n = 200, at = (i: number) => i * MIN): Series => ({ id: 'd|x', key: 'x', label: 'X', unit: '°C', kind: 'temperature', step: MIN, fast: false, bucketMs: 0, total: n, t: Float64Array.from({ length: n }, (_, i) => at(i)), v: Float64Array.from({ length: n }, (_, i) => f(i)) }) as unknown as Series;
const after = (type: StepType, x: Series, params: Record<string, string | number> = {}): Series => ({ ...x, v: runStep({ type, params }, x) });

it('measures how far neighbours are apart, but never across a gap', () => {
  expect(jump(make(i => (i % 2 ? 2 : 0)))).toBeCloseTo(2);
  expect(jump(make(i => (i < 100 ? 0 : 1000), 200, i => (i < 100 ? i : i + 5000) * MIN))).toBe(0);
});
it('says what the work did to the signal', () => {
  const rough = make(i => 20 + (i % 2 ? 1 : -1));
  expect(outcome('mean', rough, after('mean', rough, { n: 10 }), 'UTC')).toMatch(/instead of 2.*% calmer/);
  expect(outcome('mean', make(() => 5), make(() => 5), 'UTC')).toMatch(/hardly moved/);
  const two = make(i => i, 2); expect(outcome('median', two, { ...two, v: Float64Array.of(0.5, 0.5) }, 'UTC')).toMatch(/only 2 readings/);
  const ramp = make(i => i); expect(outcome('mean', ramp, ramp, 'UTC')).toMatch(/almost no difference/);
  expect(outcome('diff', ramp, after('diff', ramp, { n: 3, per: 'min' }), 'UTC')).toMatch(/never falls/);
  expect(outcome('int', make(() => 2), after('int', make(() => 2), { per: 'min' }), 'UTC')).toMatch(/adds up to 398/);
  expect(outcome('low', ramp, { ...ramp, t: new Float64Array(), v: new Float64Array() }, 'UTC')).toMatch(/too few readings/);
});

it('takes a length of time together, and keeps older work in readings', () => {
  const x = make(i => 20 + (i % 2 ? 1 : -1)), run = (params: Record<string, string | number>) => [...runStep({ type: 'mean', params }, x)];
  expect(run({ n: 10, by: 'min' })).toEqual(run({ n: 600, by: 's' }));
  expect(run({ n: 10, by: 'r' })).toEqual(run({ n: 10 }));
  expect(() => run({ n: 1, by: 'min' })).toThrow(TooLittle); expect(() => run({ n: 1, by: 'min' })).toThrow(/at least 2/);
  // Whatever the pace, a new one starts with a window that works, in a unit people use.
  for (const [step, by] of [[1, 'ms'], [2000, 's'], [MIN, 'min'], [15 * MIN, 'h'], [86_400_000, 'd']] as const) {
    const s = { ...x, step, fast: step < 1000, t: x.t.map(t => (t / MIN) * step) } as Series, own = startWith('mean', s as unknown as Info);
    expect(own.by).toBe(by); expect((Number(own.n) * unitMs(own.by, step)) / step).toBeGreaterThan(5); expect(runStep({ type: 'mean', params: own }, s).length).toBe(200);
  }
  expect(stepOf('mean')!.tag({ n: 2.5, by: 'h' }, false)).toBe('average over 2.5 h'); expect(stepOf('mean')!.tag({ n: 10 }, false)).toBe('average of 10');
  expect(stepOf('mean')!.params(x as unknown as Info, { n: 10 }).find(p => p.id === 'by')?.value).toBe('r');
});
it('sums up several lines in one sentence', () => {
  const a = make(i => 20 + (i % 2 ? 1 : -1)), b = make(i => i), both = (type: StepType, params = {}) => [a, b].map((before, i) => ({ name: 'AB'[i], before, after: after(type, before, params) }));
  expect(together('mean', both('mean', { n: 10 }), 'UTC')).toMatch(/2 lines are 2% to \d+% calmer/);
  expect(together('diff', both('diff', { n: 3, per: 'min' }), 'UTC')).toMatch(/rose fastest/);
});
it('links keep what was made together, and older doubles point to the one that is offered', () => {
  const steps = Array.from({ length: MOST_STEPS + 5 }, (_, i) => ({ id: `s${i}`, type: 'mean', on: `p${i}`, params: { n: 5, by: 'h' }, set: i ? 'g1' : 'no good!' }));
  const got = analysisFrom({ steps })!; expect(got.steps).toHaveLength(MOST_STEPS); expect(got.steps![0]).not.toHaveProperty('set'); expect(got.steps![1]).toMatchObject({ set: 'g1', params: { n: 5, by: 'h' } });
  for (const [tool, step] of Object.entries(SAME)) { expect(toolOf(tool)).toBeTruthy(); expect(stepOf(step)).toBeTruthy(); }
});
