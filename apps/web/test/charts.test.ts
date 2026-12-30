import { describe, expect, it } from 'vitest';
import { DAY, HOUR, MINUTE, RANGES, fromInput, preset, rangeSpan, resolveRange, silences, silenceWords, splitGaps, timeTicks, toInput, findAnomalies, niceTicks } from '../src/components/charts/time';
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
  const at = (waits: number[]) => { let t = NOW; return [{ ts: t, value: 1 }, ...waits.map(w => ({ ts: (t += w), value: 1 }))]; };
  const S = 1000, repeat = (w: number[], n: number) => Array.from({ length: n }, () => w).flat();
  const pieces = (w: number[]) => splitGaps(at(w)).segments.map(x => x.length);
  it('keeps the line of a sensor that is not on time', () => {
    expect(pieces(repeat([2 * S, 15 * MINUTE], 40))).toEqual([81]); // sent in pairs
    expect(pieces(repeat([S, S, S, S, 20 * MINUTE], 30))).toEqual([151]); // sent in bursts
    let seed = 5; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    expect(pieces(Array.from({ length: 300 }, () => (3 + random() * 57) * MINUTE))).toEqual([301]); // 3 to 60 minutes
    expect(pieces([...repeat([MINUTE], 400), ...repeat([HOUR], 12), ...repeat([MINUTE], 400)])).toEqual([813]); // slower for half a day
  });
  it('breaks at almost twice the pace of each sensor, whatever that pace is', () => {
    for (const pace of [200, 5 * S, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, HOUR, DAY]) {
      const own = repeat([pace], 20);
      expect(pieces([...own, pace * 1.13, ...own, pace * 1.5, ...own])).toEqual([63]); // late
      expect(pieces([...own, pace * 1.8, ...own])).toEqual([21, 21]);
      expect(pieces([...own, pace * 2, ...own])).toEqual([21, 21]); // one reading missed
    }
  });
  it('still shows a real silence of such a sensor', () => {
    expect(pieces([...repeat([2 * S, 15 * MINUTE], 20), 9 * HOUR, ...repeat([2 * S, 15 * MINUTE], 20)])).toEqual([41, 41]);
    expect(pieces([...repeat([15 * MINUTE], 32), 16 * HOUR, ...repeat([15 * MINUTE], 32), 16 * HOUR, ...repeat([15 * MINUTE], 32)])).toEqual([33, 33, 33]); // off every night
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

describe('empty places on a graph', () => {
  const line = (...heard: Array<[number, number]>) => ({ heard, quiet: HOUR });
  it('names a silence only where every line is silent', () => {
    expect(silences([line([0, 10 * HOUR], [20 * HOUR, 30 * HOUR])], 0, 30 * HOUR)).toEqual([{ from: 10 * HOUR, to: 20 * HOUR }]);
    expect(silences([line([0, 10 * HOUR], [20 * HOUR, 30 * HOUR]), line([0, 30 * HOUR])], 0, 30 * HOUR)).toEqual([]);
    expect(silences([line([0, 10 * HOUR], [20 * HOUR, 30 * HOUR]), line([0, 15 * HOUR], [18 * HOUR, 30 * HOUR])], 0, 30 * HOUR)).toEqual([{ from: 15 * HOUR, to: 18 * HOUR }]);
  });
  it('knows the time before the first and after the last reading, but not an ordinary wait', () => {
    expect(silences([line([5 * HOUR, 10 * HOUR])], 0, 20 * HOUR).map(s => s.open)).toEqual(['start', 'end']);
    expect(silences([line([0.5 * HOUR, 10 * HOUR])], 0, 10.5 * HOUR)).toEqual([]);
    expect(silences([line()], 0, HOUR)).toEqual([]);
  });
  it('writes as much as fits', () => {
    const s = { from: NOW, to: NOW + 6 * DAY }, w = (px: number, room = 200) => silenceWords(s, px, room, 'UTC');
    expect(w(300)).toEqual({ text: 'No signal for 6 days', upright: false });
    expect(w(80)).toEqual({ text: 'No signal', upright: false });
    expect(w(20)).toEqual({ text: 'No signal', upright: true });
    expect([w(20, 40), w(6)]).toEqual([null, null]);
    expect(silenceWords({ ...s, open: 'end' }, 400, 200, 'UTC')!.text).toMatch(/^No signal since Mon,? 15 Jun/);
  });
});
