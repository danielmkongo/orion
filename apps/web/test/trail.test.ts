import { describe, expect, it } from 'vitest';
import { headingAt, layoutTrail, slotAt, type Px } from '../src/components/map/trail-layout';

const road = (from: number, to: number, step = 10): Px[] => Array.from({ length: Math.abs(to - from) / step + 1 }, (_, i) => ({ x: from + Math.sign(to - from) * i * step, y: 0 }));
const arrows = (pts: Px[]) => {
  const t = layoutTrail(pts)!;
  return [...t.kept].flatMap((on, k) => (on ? [{ size: t.rank[k], a: headingAt(t, slotAt(t.total, k)) }] : []));
};

describe('trail arrows', () => {
  it('point the way the device went and grow towards where it is now', () => {
    const list = arrows(road(0, 1000));
    expect(list.length).toBeGreaterThan(15);
    list.forEach(x => expect(x.a).toBeCloseTo(0));
    for (let i = 1; i < list.length; i++) expect(list[i].size).toBeLessThan(list[i - 1].size); // newest first
  });
  it('show both ways on a road driven out and back', () => {
    const list = arrows([...road(0, 1000), ...road(990, 0)]);
    expect(list.some(x => Math.cos(x.a) > 0.9)).toBe(true);
    expect(list.some(x => Math.cos(x.a) < -0.9)).toBe(true);
  });
  it('do not pile up when the same road is driven many times', () => {
    const lap = [...road(0, 1000), ...road(990, 10)];
    expect(arrows(Array.from({ length: 40 }, () => lap).flat()).length).toBeLessThan(50);
  });
  it('ignore a device that only wanders where it is parked', () => {
    expect(layoutTrail([{ x: 0, y: 0 }, { x: 1, y: 2 }, { x: 2, y: 0 }, { x: 0, y: 1 }])).toBeNull();
  });
});
