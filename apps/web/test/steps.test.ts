import { expect, it } from 'vitest';
import { jump, outcome } from '../src/components/analysis/StepCard';
import { runStep, type StepType } from '../src/lib/analysis/steps';
import type { Series } from '../src/lib/analysis/types';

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
