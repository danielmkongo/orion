import { describe, expect, it } from 'vitest';
import { TOO_CLOSE, colorDistance, dashes, distinctColors, fieldColors, seriesColor } from '../src/components/charts/colors';
import { spreadLabels } from '../src/components/charts/LineChart';

describe('line colours', () => {
  const steps = Array.from({ length: 8 }, (_, i) => seriesColor(i));
  it('keeps our own steps apart', () => {
    for (const a of steps) for (const b of steps) if (a !== b) expect(colorDistance(a, b)).toBeGreaterThan(TOO_CLOSE);
    expect(distinctColors(steps)).toEqual(steps);
  });
  it('separates parameters that all have the default orange', () => {
    const out = distinctColors(Array(6).fill('#FF6A30'));
    expect(out[0]).toBe('#FF6A30');
    for (const a of out) for (const b of out) if (a !== b) expect(colorDistance(a, b)).toBeGreaterThanOrEqual(TOO_CLOSE);
    expect(new Set(out).size).toBe(6);
  });
  it('separates fields that are eight places apart, and leaves earlier choices alone', () => {
    const fields = Array.from({ length: 12 }, (_, i) => ({ key: `f${i}` }));
    const two = fieldColors(fields, ['f0', 'f8']);
    expect(two.f0).toBe(seriesColor(0));
    expect(two.f8).not.toBe(two.f0);
    expect(fieldColors(fields, ['f0', 'f8', 'f3'])).toMatchObject(two);
  });
});

it('spreads names so they never overlap or leave the plot', () => {
  const out = spreadLabels([50, 51, 52, 198, 199, 5], 16, 10, 200);
  const sorted = [...out].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(16);
  expect(sorted[0]).toBeGreaterThanOrEqual(10);
  expect(sorted[5]).toBeLessThanOrEqual(200);
});

it('tells twenty lines apart by colour and dash together', () => {
  const colors = distinctColors(Array(20).fill('#FF6A30')), dash = dashes(colors);
  for (let i = 0; i < 20; i++) for (let j = 0; j < i; j++) expect(dash[i] !== dash[j] || colorDistance(colors[i], colors[j]) >= TOO_CLOSE).toBe(true);
});
