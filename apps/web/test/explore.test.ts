import { describe, expect, it, vi } from 'vitest';
import { LEVELS, TileStore, lastBefore, pickLevel, tileSpan } from '../src/components/explore/tiles';
import { TimeView } from '../src/components/explore/view';
import { compareRuns, elapsed } from '../src/components/explore/runs';

const HOUR = 3_600_000, DAY = 24 * HOUR, NOW = 2003 * DAY;
type P = [number, number, number, number, number];
const every = (step: number) => vi.fn(async (_d: string, fields: string[], from: number, to: number) => {
  const out: P[] = []; for (let t = Math.ceil(from / step) * step; t <= to; t += step) out.push([t, t / HOUR, t / HOUR, t / HOUR, 1]);
  return { series: Object.fromEntries(fields.map(f => [f, out])) };
});
const settle = async (s: TileStore) => { do await new Promise(r => setTimeout(r, 2)); while (s.loading); };

describe('readings in pieces', () => {
  it('picks a zoom level that fits the screen', () => {
    for (const span of [HOUR, DAY, 30 * DAY, 365 * DAY, 5 * 365 * DAY]) for (const width of [320, 900, 1600]) {
      const n = span / pickLevel(span, width); expect(n).toBeLessThanOrEqual(600); expect(LEVELS).toContain(pickLevel(span, width));
    }
  });
  it('joins pieces without a hole or a double, and asks for each only once', async () => {
    const fetch = every(HOUR), s = new TileStore(fetch, () => NOW), level = HOUR, size = tileSpan(level), from = NOW - 3 * size, to = NOW;
    s.want('d', ['a'], level, from, to); s.want('d', ['a', 'b'], level, from, to); await settle(s);
    const calls = fetch.mock.calls.length; s.want('d', ['a', 'b'], level, from, to); await settle(s);
    expect(fetch.mock.calls.length).toBe(calls);
    const { points, missing } = s.points('d', 'b', level, from, to);
    expect(missing).toEqual([]);
    for (let i = 1; i < points.length; i++) expect(points[i][0] - points[i - 1][0]).toBe(HOUR);
    expect(points[lastBefore(points, NOW)][0]).toBe(NOW);
  });
  it('draws from another zoom level until its own piece arrives, and never asks for the future', async () => {
    const fetch = every(HOUR), s = new TileStore(fetch, () => NOW);
    s.want('d', ['a'], 6 * HOUR, NOW - 60 * DAY, NOW + 900 * DAY); await settle(s);
    for (const c of fetch.mock.calls) expect(c[3]).toBeLessThanOrEqual(NOW);
    const finer = s.points('d', 'a', HOUR, NOW - 20 * DAY, NOW);
    expect(finer.missing).toEqual([]); expect(finer.points.length).toBeGreaterThan(400);
    expect(s.points('d', 'never', HOUR, NOW - DAY, NOW).missing.length).toBe(1);
  });
  it('fetches the present again after new readings, keeping what is drawn', async () => {
    const fetch = every(HOUR), s = new TileStore(fetch, () => NOW);
    s.want('d', ['a'], HOUR, NOW - DAY, NOW); await settle(s); const n = fetch.mock.calls.length;
    s.refresh('d'); expect(s.points('d', 'a', HOUR, NOW - DAY, NOW).missing).toEqual([]);
    s.want('d', ['a'], HOUR, NOW - DAY, NOW); await settle(s); expect(fetch.mock.calls.length).toBe(n + 1);
  });
  it('says when a piece failed, and tries again later', async () => {
    let now = NOW; const good = every(HOUR); let bad = true;
    const s = new TileStore((...a) => (bad ? Promise.reject(new Error('offline')) : good(...a)), () => now);
    s.want('d', ['a'], HOUR, NOW - DAY, NOW); await settle(s);
    expect(s.points('d', 'a', HOUR, NOW - DAY, NOW).failed).toBe(true);
    bad = false; now += 6000; s.want('d', ['a'], HOUR, NOW - DAY, NOW); await settle(s);
    expect(s.points('d', 'a', HOUR, NOW - DAY, NOW)).toMatchObject({ failed: false, missing: [] });
  });
});

describe('the window on time', () => {
  const view = () => { const v = new TimeView(NOW - DAY, NOW, () => NOW, () => true); v.min = NOW - 90 * DAY; return v; };
  it('stays within reach of the readings and keeps its length', () => {
    const v = view();
    v.pan(-1000 * DAY); expect(v.span).toBe(DAY); expect(v.from).toBeGreaterThanOrEqual(v.min - DAY); expect(v.live).toBe(false);
    v.pan(1000 * DAY); expect(v.span).toBeCloseTo(DAY, 0); expect(v.to).toBeLessThan(NOW + DAY * 0.03); expect(v.live).toBe(true);
  });
  it('zooms around the pointer', () => {
    const v = view(); v.pan(-10 * DAY); const at = v.from + v.span * 0.3; v.zoom(0.5, at);
    expect((at - v.from) / v.span).toBeCloseTo(0.3); expect(v.span).toBe(DAY / 2);
  });
  it('shows everything at most, and no less than two minutes', () => {
    const v = view(); v.zoom(1e6); expect(v.span).toBeLessThan(120 * DAY); v.zoom(1e-9); expect(v.span).toBe(120_000);
  });
});

describe('comparing runs', () => {
  const run = (from: number, hours: number, name: string) => ({ device: 'd', from, to: from + hours * HOUR, name });
  const line = (from: number, hours: number, at: (h: number) => number) => Array.from({ length: hours + 1 }, (_, h): P => [from + h * HOUR, at(h), at(h), at(h), 1]);
  const a = run(0, 48, 'Batch 1'), b = run(100 * DAY, 48, 'Batch 2');
  const hill = (top: number, when: number) => (h: number) => top - Math.abs(h - when);
  it('names the difference in average, height and time of the peak', () => {
    const [text] = compareRuns([a, b], [line(a.from, 48, hill(50, 10)), line(b.from, 48, hill(60, 20))], { label: 'Temperature', unit: '°C' });
    expect(text).toMatch(/^Batch 2 averaged .* °C higher Temperature than Batch 1/);
    expect(text).toContain('It peaked at 60 °C, 10 °C above Batch 1, 10 h later in the run.');
  });
  it('compares the same hours when one run is longer', () => {
    const [text] = compareRuns([a, run(b.from, 96, 'Batch 2')], [line(a.from, 48, () => 20), line(b.from, 96, h => (h <= 48 ? 20 : 90))], { label: 'Temperature', unit: '°C' });
    expect(text).toContain('about the same Temperature as Batch 1 over the first 48 h'.replace('48 h', '2 days'));
  });
  it('says so when a run has no readings', () => {
    expect(compareRuns([a, b], [line(0, 48, () => 1), []], { label: 'Humidity', unit: '%' })).toEqual(['Batch 2 has no Humidity readings to compare.']);
  });
  it('counts time from the start', () => { expect([0, 30 * 60_000, 6 * HOUR, 76 * HOUR].map(elapsed)).toEqual(['Start', '30 min', '6 h', '3 days 4 h']); });
});
