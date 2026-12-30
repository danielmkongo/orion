import { describe, expect, it } from 'vitest';
import { dataWindow } from '../src/export/build';

const DAY = 86_400_000, d = (...t: number[]) => ({ t, track: [], alerts: [] });
describe('the part of a period that is drawn', () => {
  it('leaves out empty months around the readings', () => {
    const w = dataWindow([d(200 * DAY, 280 * DAY), d(210 * DAY, 270 * DAY)], 0, 304 * DAY);
    expect(w.from).toBeGreaterThan(195 * DAY); expect(w.from).toBeLessThan(200 * DAY);
    expect(w.to).toBeGreaterThan(280 * DAY); expect(w.to).toBeLessThan(285 * DAY); // 24 silent days at the end
  });
  it('keeps the whole period when it is filled, or when there is nothing at all', () => {
    expect(dataWindow([d(DAY, 29 * DAY)], 0, 30 * DAY)).toEqual({ from: 0, to: 30 * DAY });
    expect(dataWindow([d()], 0, DAY)).toEqual({ from: 0, to: DAY });
  });
  it('gives a single reading some width', () => {
    const w = dataWindow([d(50 * DAY)], 0, 100 * DAY);
    expect(w.to - w.from).toBeGreaterThan(60_000);
  });
});
