import { describe, expect, it } from 'vitest';
import { answers } from '../src/components/charts/answers';
import { tzOffset } from '../src/components/charts/time';
import { sheetsFor } from '../src/export/workbook';
import { hourPicks, hoursOf } from '../src/export/hours';
import { column, sheetName, workbook } from '../src/export/xlsx';

const H = 3_600_000, from = Date.UTC(2026, 11, 1, 21);
const t = Array.from({ length: 96 }, (_, i) => from + i * H);
const v = t.map((x, i) => (i === 50 ? 99 : 20 + 5 * Math.sin((i / 24) * 2 * Math.PI)));
const device = (name: string) => ({ device: { id: name, name, category: 'x', serial: '', description: '', since: from }, from, to: from + 96 * H, total: 96, bucketMs: 0, t, fields: [{ key: 'temp', label: 'Temperature', unit: '°C', kind: 'number' as const }], cols: { temp: v }, track: [], alerts: [{ t: t[3], title: '=cmd()', message: '<b>', severity: 'info' }] });
const report = { title: 'A & B', note: '', org: '', tz: 'Africa/Nairobi', from, to: from + 96 * H, story: null, show: {} as any, devices: [device("Pump/1's"), device("Pump/1's")] };

describe('workbook', () => {
  it('names columns and sheets the way Excel allows', () => {
    expect([0, 25, 26, 701, 702].map(column)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
    const taken = new Set<string>();
    expect([sheetName("a/b:[c]'", taken), sheetName('A B C', taken), sheetName('', taken)]).toEqual(['a b c', 'A B C 2', 'Sheet']);
  });
  it('shows local time and links every figure to the readings', () => {
    const sheets = sheetsFor(report);
    expect(sheets.map(s => s.name)).toEqual(['Summary', 'Charts', 'Hour by hour', 'Pump 1 s', 'Pump 1 s 2', 'Alerts']);
    // 21:00 UTC on the 1st is midnight on the 2nd in Nairobi: a whole day number.
    expect((sheets[3].rows[1][0] as any).v).toBe(Date.UTC(2026, 11, 2) / 86_400_000 + 25569);
    const row = sheets[0].rows.find(r => r[1] === 'Temperature') as any[];
    expect(row[4].f).toBe("AVERAGE('Pump 1 s'!B2:B97)");
    expect(row[6].v).toBe(99);
    expect(sheets[1].charts).toHaveLength(2);
  });
  it('shows where there was no signal', () => {
    const some = (keep: (i: number) => boolean) => ({ ...device('Pump'), t: t.filter((_, i) => keep(i)), cols: { temp: v.filter((_, i) => keep(i)) } });
    const make = (d: any) => sheetsFor({ ...report, devices: [d] });
    expect(make(device('Pump')).some(s => s.name === 'Chart data')).toBe(false); // nothing missing, nothing added
    const sheets = make(some(i => i < 40 || i > 50)), rows = sheets.find(s => s.name === 'Pump')!.rows, grey = rows.filter(r => /^No signal for 12 h/.test(String((r[2] as any)?.v)));
    expect(grey).toHaveLength(1);
    expect((grey[0][1] as any).v).toBeNull(); // empty, never zero
    expect(rows.indexOf(grey[0])).toBe(41);
    expect((sheets[0].rows.find(r => r[1] === 'Temperature') as any)[4].f).toBe("AVERAGE('Pump'!B2:B87)");
    expect(sheets.find(s => s.name === 'Charts')!.charts![0].words?.text).toEqual(['No signal']);
    expect(sheets.find(s => s.name === 'Chart data')!.hidden).toBe(true);
    // Months of readings with many single misses: listed in the rows, but far too narrow to break or shade a line.
    const M = 900_000, long = Array.from({ length: 8000 }, (_, i) => i).filter(i => i % 9 || i % 2), long3 = { ...device('Pump'), t: long.map(i => from + i * M), cols: { temp: long.map(() => 20) } };
    const wide = sheetsFor({ ...report, to: from + 8000 * M, devices: [{ ...long3, to: from + 8000 * M }] });
    expect(wide.find(s => s.name === 'Charts')!.charts![0].shading).toBeUndefined();
    expect(wide.find(s => s.name === 'Pump')!.rows.length).toBeGreaterThan(8000 - 1);
    expect(wide.find(s => s.name === 'Chart data')!.rows.every(r => r.length === 2)).toBe(true); // one line, no breaks
    // Two parameters that take turns are both joined up, without a zone.
    const turns = { ...device('Pump'), fields: ['a', 'b'].map(key => ({ key, label: key, unit: '', kind: 'number' as const })), cols: { a: v.map((x, i) => (i % 2 ? null : x)), b: v.map((x, i) => (i % 2 ? x : null)) } };
    expect(make(turns).find(s => s.name === 'Charts')!.charts!.map(c => c.shading)).toEqual([undefined, undefined]);
  });
  it('shows hour by hour what matters, not what comes first', () => {
    for (const tz of ['Africa/Nairobi', 'Asia/Kathmandu', 'Europe/London']) { // London changes its clock inside this stretch
      const at = Array.from({ length: 600 }, (_, i) => Date.UTC(2026, 9, 22) + i * 1_000_000); expect(hoursOf(at, tz)).toEqual(at.map(x => Math.floor((x + tzOffset(tz, x)) / H)));
    }
    const day = (i: number) => Math.sin((i / 24) * 2 * Math.PI), noise = (i: number) => ((i * 7919) % 101) / 101;
    const make: Record<string, (i: number) => number> = { battery: day, still: () => 5, random: noise, small: i => 20 + day(i) + noise(i) * 0.2, big: i => 40 + 15 * day(i) + noise(i) * 3, copy: i => 41 + 14.9 * day(i) + noise(i) * 3, damp: i => 60 + 9 * Math.cos((i / 24) * 2 * Math.PI) + noise(i) };
    const d: any = { ...device('Pump'), fields: Object.keys(make).map(key => ({ key, label: key, unit: key === 'damp' ? '%' : 'C', kind: 'number' })), cols: Object.fromEntries(Object.entries(make).map(([k, f]) => [k, t.map((_, i) => f(i))])), alerts: [] };
    const got = (more: object = {}) => hourPicks(d, { ...report, ...more }).map(p => p.field.key);
    expect(got().slice(0, 2).sort()).toEqual(['big', 'damp']); // the widest daily swing, then something different, not its copy
    expect(got()).not.toContain('still'); expect(got()).not.toContain('battery');
    expect(got({ hours: ['random', 'still'] })).toEqual(['still', 'random']); // a person's choice wins, whatever it is
    expect(got({ hours: ['gone'] })).toEqual(got()); // chosen for another device
    expect(got({ story: { highlights: [{ deviceId: 'Pump', field: 'random', tone: 'warn' }] } })).toContain('random');
    const starred = { ...d, fields: d.fields.map((f: any) => ({ ...f, main: f.key === 'random' || f.key === 'battery' })) };
    expect(hourPicks(starred, report).map(p => p.field.key).slice(0, 2)).toEqual(['battery', 'random']); expect(hourPicks(starred, report)).toHaveLength(3); // stars first, then what Orion finds
    expect(hourPicks(starred, { ...report, hours: ['copy'] }).map(p => p.field.key)).toEqual(['copy']); // and a choice for this report before either
    const sheet = sheetsFor({ ...report, devices: [d], hours: ['copy'] }).find(s => s.name === 'Hour by hour')!;
    expect((sheet.rows[0][0] as any).v).toContain('copy'); expect((sheet.rows[1][0] as any).v).toContain('Chosen by you'); expect(sheet.scales).toHaveLength(1);
  });
  it('always shows hour by hour when it is ticked, or says why not', () => {
    const cut = (every: number, n: number) => { const at = Array.from({ length: n }, (_, i) => from + i * every); return { ...device('Pump'), t: at, cols: { temp: at.map((_, i) => 20 + (i % 7)) }, alerts: [] }; };
    const sheet = (d: any, more: object = {}) => sheetsFor({ ...report, devices: [d], ...more }).find(s => s.name === 'Hour by hour');
    for (const [every, n] of [[H / 4, 12], [H / 4, 96], [H / 60, 600], [6 * H, 800]]) { // 3 hours, a day, 10 hours of fast readings, 200 days
      const d = cut(every, n), s = sheet(d, { to: from + every * n })!;
      expect(s.scales).toHaveLength(1); expect((s.rows[0][0] as any).v).toContain('Temperature');
    }
    expect((sheet(cut(H / 4, 96))!.rows[1][0] as any).v).not.toContain('follows the time of day'); // one day cannot show that
    expect((sheet(cut(1000, 60))!.rows[1][0] as any).v).toContain('within one hour');
    expect((sheet({ ...cut(H / 4, 96), cols: { temp: Array(96).fill(5) } })!.rows[1][0] as any).v).toContain('no measurement moved');
    expect(sheet(cut(H / 4, 96), { show: { rhythm: false } })).toBeUndefined();
  });
  it('writes a zip', async () => {
    const b = new Uint8Array(await (await workbook(sheetsFor(report))).arrayBuffer());
    expect([...b.slice(0, 4)]).toEqual([0x50, 0x4b, 3, 4]);
  });
});

it('answers questions from the readings alone', () => {
  const data = { from, to: from + 96 * H, bucketMs: 0, lastDataAt: null, series: {}, stats: { temp: { min: 15, max: 99, avg: 20.8, count: 96, last: 20 } } };
  const got = answers([{ field: { key: 'temp', label: 'Temperature', unit: '°C' }, points: t.map((ts, i) => ({ ts, value: v[i] })) }], data, undefined, [], 'UTC');
  expect(got[0].lines[0].t).toBe(t[50]);
  expect(got.find(a => a.ask === 'Anything odd?')!.lines[0].t).toBe(t[50]);
  expect(got.find(a => a.ask === 'Did it ever go silent?')!.lines[0].text).toMatch(/^No/);
});
