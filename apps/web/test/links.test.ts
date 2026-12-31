import { describe, expect, it } from 'vitest';
import { reportHtml, type DeviceExport, type ReportData } from '../src/export/build';
import { cleanPairs, correlate, describeLink, linkSection, nextPair, rankPairs, type Pair } from '../src/export/links';

let seed = 7;
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
type Cell = number | string | null;
const make = (cols: Record<string, Cell[]>, name = 'Pump'): DeviceExport => {
  const n = Math.max(...Object.values(cols).map(c => c.length));
  return {
    device: { id: name, name, category: 'x', serial: '', description: '', since: 0 }, from: 0, to: n * 60_000, total: n, bucketMs: 0,
    t: Array.from({ length: n }, (_, i) => i * 60_000), cols, track: [], alerts: [],
    fields: Object.keys(cols).map(key => ({ key, label: key.toUpperCase(), unit: '', kind: cols[key].some(v => typeof v === 'string') ? 'text' as const : 'number' as const })),
  };
};
const run = (n: number, f: (i: number) => Cell) => Array.from({ length: n }, (_, i) => f(i));
const only = (d: DeviceExport, ...pairs: Pair[]) => linkSection(d, 'mine', pairs)!.cards.map(c => c.text);

describe('automatic pairs', () => {
  it('finds a link between the last two of twenty parameters', () => {
    const cols: Record<string, Cell[]> = {};
    for (let k = 0; k < 18; k++) cols[`p${k}`] = run(600, noise);
    cols.p18 = run(600, i => Math.sin(i / 20)); cols.p19 = run(600, i => -3 * Math.sin(i / 20) + noise() * 2);
    const got = linkSection(make(cols))!;
    expect(got.cards).toHaveLength(1);
    expect(got.cards[0]).toMatchObject({ a: 'p18', b: 'p19', tag: 'Strongest pair', plot: true });
    expect(got.cards[0].text).toMatch(/^Very strong link: when one rises, the other falls \(\u22120\.9\d\)$/);
    expect(got.note).toMatch(/Orion found this pair by calculation: it compared every pair of the 20 measurements/);
    expect(got.note).toContain('does not show that one thing causes the other');
  });
  it('says so when nothing is strong enough, or nothing can be compared', () => {
    const none = linkSection(make({ a: run(500, noise), b: run(500, noise), c: run(500, noise) }))!;
    expect(none.cards).toEqual([]);
    expect(none.note).toMatch(/found no link strong enough to show\. The closest was/);
    expect(linkSection(make({ a: run(50, () => 1), b: run(50, noise) }))!.note).toMatch(/no two of them both changed/);
    expect(linkSection(make({ a: run(50, noise) }))).toBeNull();
  });
  it('does not lose parameters that are sent rarely when it samples', () => {
    const cols = { a: run(60_000, noise), rare: run(60_000, i => (i % 101 === 7 ? i % 5 : null)), twin: run(60_000, i => (i % 101 === 7 ? (i % 5) * 2 : null)) };
    expect(rankPairs(make(cols)).pairs[0]).toMatchObject({ a: { key: 'rare' }, b: { key: 'twin' } });
  });
  it('stays quick with twenty parameters and a full report of readings', () => {
    const cols: Record<string, Cell[]> = {};
    for (let k = 0; k < 20; k++) cols[`p${k}`] = run(60_000, i => Math.sin(i / (50 + k)) + noise());
    const d = make(cols), start = performance.now();
    linkSection(d);
    expect(performance.now() - start).toBeLessThan(1500);
    const again = performance.now();
    for (let i = 0; i < 50; i++) linkSection({ ...d, fields: [...d.fields] });
    expect(performance.now() - again).toBeLessThan(100);
  });
});

describe('main measurements in automatic pairs', () => {
  const base = run(600, i => Math.sin(i / 20)) as number[], near = (k: number) => base.map(v => v * k + noise() * 0.02), d = make({ deep: near(1), shallow: near(1.1), inside: base.map(v => v + noise() * 1.2), damp: base.map(v => -v + noise() * 1.2), other: run(600, noise) });
  d.fields.forEach(f => { f.unit = f.key === 'damp' ? '%' : 'C'; });
  const star = (...keys: string[]) => ({ ...d, fields: d.fields.map(f => ({ ...f, main: keys.includes(f.key) })) });
  it('do not stop at two sensors that say the same', () => {
    expect(rankPairs(d).pairs[0]).toMatchObject({ a: { key: 'deep' }, b: { key: 'shallow' } });
    expect(linkSection(d)!.cards[0]).toMatchObject({ b: 'damp' });
  });
  it('are what the pairs are about', () => {
    const one = linkSection(star('inside'))!;
    expect(one.cards).toHaveLength(2); expect(one.cards.every(c => c.a === 'inside')).toBe(true); expect(one.cards[0].tag).toBe('Most linked to INSIDE'); expect(one.note).toContain('INSIDE, the main measurement');
    const two = linkSection(star('inside', 'damp'))!.cards;
    expect(two.map(c => c.a)).toEqual(['inside', 'damp']); expect(new Set(two.map(c => [c.a, c.b].sort().join())).size).toBe(2);
  });
  it('say so when nothing is linked to them', () => {
    const none = linkSection(star('other'))!; expect(none.note).toContain('Nothing was clearly linked to OTHER'); expect(none.cards.length).toBeGreaterThan(0);
  });
});

describe('chosen pairs', () => {
  const d = make({
    a: run(100, i => i), up: run(100, i => i * 2 + 1), rnd: run(100, noise), fixed: run(100, () => 5),
    few: run(100, i => (i < 8 ? i : null)), late: run(100, i => (i >= 50 ? i : null)), early: run(100, i => (i < 50 ? i : null)), wind_direction: run(100, i => i), mode: run(100, () => 'on'),
  });
  it('are shown however weak, and explain when they cannot be compared', () => {
    expect(only(d, ['a', 'up'], ['a', 'rnd'])).toEqual(['Very strong link: they rise and fall together (1.00)', expect.stringMatching(/^No clear link \(/)]);
    expect(only(d, ['a', 'fixed'])[0]).toBe('FIXED never changed in this period, so there is nothing to compare.');
    expect(only(d, ['a', 'few'])[0]).toMatch(/^Too few shared readings to compare: only 8 hold both/);
    expect(only(d, ['late', 'early'])[0]).toMatch(/none hold both/);
    expect(only(d, ['a', 'wind_direction'])[0]).toMatch(/compass direction/);
    expect(linkSection(d, 'mine', [['a', 'fixed']])!.cards[0].plot).toBe(false);
  });
  it('appear only on devices with both parameters', () => {
    expect(linkSection(d, 'mine', [['a', 'elsewhere'], ['a', 'mode']])).toBeNull();
    expect(linkSection(d, 'mine', [])).toBeNull();
  });
  it('are offered without repeats, in either order', () => {
    expect(nextPair(['a', 'b', 'c'], [], ['b', 'c'])).toEqual(['b', 'c']);
    expect(nextPair(['a', 'b', 'c'], [['b', 'a']])).toEqual(['a', 'c']);
    expect(nextPair(['a', 'b'], [['b', 'a']])).toBeNull();
    expect(nextPair(['a'], [])).toBeNull();
  });
  it('survive saving, and damaged or older setups fall back to none', () => {
    expect(cleanPairs(undefined)).toEqual([]);
    expect(cleanPairs([['a', 'b'], ['b', 'a'], ['a', 'a'], ['a'], null, 'x', [1, 2]])).toEqual([['a', 'b']]);
    expect(cleanPairs(Array.from({ length: 9 }, (_, i) => ['a', `b${i}`]))).toHaveLength(6);
  });
});

it('puts strength into words', () => {
  expect(describeLink(0.87)).toBe('Strong link: they rise and fall together (0.87)');
  expect(describeLink(0.12)).toBe('No clear link (0.12)');
  expect(describeLink(-0.001)).toBe('No clear link (0.00)');
  expect(describeLink(-0.6)).toBe('Moderate link: when one rises, the other often falls (\u22120.60)');
});

it('matches a correlation worked out by hand', () => {
  const x = run(20, i => i), y = run(20, i => (i % 2 ? i + 1 : i - 1));
  expect(correlate({ x, y }, 'x', 'y').r).toBeCloseTo(675 / Math.sqrt(665 * 705), 10);
});

it('writes the pairs into the report file', () => {
  const show = { compare: false, side: false, together: true, reliability: false, rhythm: false, track: false, readings: false };
  const report = (extra: Partial<ReportData>): ReportData => ({ title: 'T', note: '', org: '', tz: 'UTC', from: 0, to: 1, story: null, show, devices: [make({ a: run(60, i => i), b: run(60, i => i) }), make({ a: run(60, i => i) }, 'Other')], ...extra });
  const read = (r: ReportData) => JSON.parse(/id="data">(.*?)<\/script>/s.exec(reportHtml(r, { preview: false }))![1]).devices.map((x: any) => x.links?.cards.map((c: any) => c.tag) ?? null);
  expect(read(report({}))).toEqual([['Strongest pair'], null]); // no mode, as in older setups
  expect(read(report({ pairMode: 'mine', pairs: [['b', 'a']] }))).toEqual([[''], null]);
  expect(read(report({ show: { ...show, together: false } }))).toEqual([null, null]);
});

it('never sends a colour the report cannot draw', () => {
  const d = make({ a: run(30, i => i), b: run(30, i => i), c: run(30, i => i), d: run(30, i => i) });
  ['hsl(var(--info))', 'hsl(var(--primary))', '#999', ''].forEach((color, i) => { d.fields[i].color = color; });
  const show = { compare: false, side: false, together: false, reliability: false, rhythm: false, track: false, readings: false };
  const html = reportHtml({ title: 'T', note: '', org: '', tz: 'UTC', from: 0, to: 1, story: null, show, devices: [d] }, { preview: false });
  const colors = JSON.parse(/id="data">(.*?)<\/script>/s.exec(html)![1]).devices[0].fields.map((f: any) => f.color);
  for (const c of colors) expect(c).toMatch(/^(#[0-9a-f]{3,6}|var\(--s[1-8]\))$/i);
  expect(new Set(colors).size).toBe(4);
  expect(colors[2]).toBe('#999');
});
