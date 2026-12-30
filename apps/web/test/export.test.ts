import { describe, expect, it } from 'vitest';
import { answers } from '../src/components/charts/answers';
import { sheetsFor } from '../src/export/workbook';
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
