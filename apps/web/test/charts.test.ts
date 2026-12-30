import { describe, expect, it } from 'vitest';
import { DAY, HOUR, MINUTE, RANGES, fromInput, preset, rangeSpan, resolveRange, splitGaps, timeTicks, toInput, findAnomalies, niceTicks } from '../src/components/charts/time';
import { distance, parseCoordinates, readLocation, zoneRing } from '../src/lib/geo';

const NOW = Date.UTC(2026, 5, 15, 12, 34, 56);

describe('time ranges', () => {
  it('gives every button its own window ending now', () => {
    const spans = RANGES.map(r => { const w = resolveRange(preset(r.id), NOW); expect(w.to).toBe(NOW); return w.to - w.from; });
    expect(new Set(spans).size).toBe(RANGES.length);
    expect(spans).toEqual(RANGES.map(r => r.ms));
  });
  it('keeps chosen dates fixed', () => {
    const r = { from: NOW - 3 * DAY, to: NOW - DAY } as any;
    expect(resolveRange(r, NOW + HOUR)).toEqual({ from: r.from, to: r.to });
    expect(rangeSpan(r)).toBe(2 * DAY);
  });
  it('reads date fields in the shown timezone', () => {
    for (const tz of ['Africa/Dar_es_Salaam', 'America/New_York', 'UTC']) {
      const minute = Math.floor(NOW / MINUTE) * MINUTE;
      expect(fromInput(toInput(minute, tz), tz)).toBe(minute);
    }
  });
});

describe('axes', () => {
  it('labels every range inside its limits, without crowding', () => {
    for (const r of RANGES) {
      const { ticks } = timeTicks(NOW - r.ms, NOW, 'Africa/Dar_es_Salaam', 8);
      expect(ticks.length).toBeGreaterThan(1);
      expect(ticks.length).toBeLessThanOrEqual(9);
      expect(ticks.every(t => t >= NOW - r.ms && t <= NOW)).toBe(true);
    }
  });
  it('puts day labels at local midnight', () => {
    const { ticks, step } = timeTicks(NOW - 7 * DAY, NOW, 'Africa/Dar_es_Salaam', 8);
    expect(step).toBe(DAY);
    expect(ticks.every(t => new Date(t).getUTCHours() === 21)).toBe(true);
  });
  it('rises evenly on the value axis, even for a flat line', () => {
    const t = niceTicks(0, 97);
    expect(t.every((v, i) => !i || v > t[i - 1])).toBe(true);
    expect(niceTicks(5, 5)).toEqual([5]);
  });
});

describe('lines', () => {
  const points = (n: number, step = MINUTE) => Array.from({ length: n }, (_, i) => ({ ts: NOW + i * step, value: 20 + Math.sin(i / 5) }));
  it('breaks where a device went silent', () => {
    const a = points(30), b = a.map(p => ({ ...p, ts: p.ts + 5 * HOUR }));
    const { segments, gaps } = splitGaps([...a, ...b]);
    expect(segments).toHaveLength(2);
    expect(gaps).toHaveLength(1);
  });
  it('finds a spike and leaves normal readings alone', () => {
    const p = points(80);
    expect(findAnomalies(p)).toHaveLength(0);
    p[40] = { ...p[40], value: 95 };
    expect(findAnomalies(p).map(x => x.ts)).toEqual([p[40].ts]);
  });
});

describe('places', () => {
  it('measures distance and closes zone outlines', () => {
    expect(distance({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111_195, -2);
    const ring = zoneRing({ type: 'circle', center: { lat: -6.8, lng: 39.2 }, radius: 1000 });
    expect(ring[0][0]).toBeCloseTo(ring.at(-1)![0], 9);
    for (const [lng, lat] of ring) expect(distance({ lat: -6.8, lng: 39.2 }, { lat, lng })).toBeCloseTo(1000, -1);
  });
  it('accepts coordinates and refuses impossible ones', () => {
    expect(parseCoordinates('-6.8, 39.28')).toEqual({ lat: -6.8, lng: 39.28 });
    expect(parseCoordinates('Dar es Salaam')).toBeNull();
    expect(parseCoordinates('95, 10')).toBeNull();
    expect(readLocation(null)).toBeNull();
  });
});
