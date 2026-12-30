import { tzOffset } from '@/components/charts/time';
import { dataWindow, type DeviceExport, type ReportData } from './build';
import { STYLE as S, column, sheetName, workbook, type Cell, type Chart, type Sheet } from './xlsx';

const COLORS = ['#F47230', '#257DE0', '#00B894', '#F2A600', '#EE7FAC', '#008A17', '#6A4CE2', '#EC4647'];
const DAY = 86_400_000, HOUR = 3_600_000;
/** Above this Excel's charts turn sluggish, so they draw from a grouped copy. */
const CHART_ROWS = 4000;

/** Real time → the number Excel shows as that local clock time. */
const serial = (t: number, tz: string) => (t + tzOffset(tz, t)) / DAY + 25569;

/** A workbook to keep working in: formulas that follow the readings, and charts that belong to Excel. */
export function sheetsFor(r: ReportData): Sheet[] {
  const taken = new Set(['summary', 'charts', 'hour by hour', 'alerts', 'chart data']);
  const at = (t: number): Cell => ({ v: serial(t, r.tz), s: S.time });
  const shown = dataWindow(r.devices, r.from, r.to), span = shown.to - shown.from, dateFormat = span > 2 * DAY ? 'd mmm' : 'hh:mm';
  const data: Sheet[] = [], charts: Chart[] = [], grouped: Cell[][] = [[]], groupedWidths: number[] = [];
  const table: Cell[][] = [], rhythm: Cell[][] = [], scales: string[] = [];

  for (const d of r.devices) {
    const name = sheetName(d.device.name, taken), numbers = d.fields.filter(f => f.kind === 'number');
    const head = (f: { label: string; unit: string }) => f.label + (f.unit ? ` (${f.unit})` : '');
    const cols = d.fields.flatMap(f => [{ f, name: head(f), v: d.cols[f.key] }, ...(d.lo && f.kind === 'number' ? [{ f, name: `${head(f)} lowest`, v: d.lo[f.key] }, { f, name: `${head(f)} highest`, v: d.hi![f.key] }] : [])]);
    const n = d.t.length, last = Math.max(2, n + 1);
    data.push({
      name, widths: [21, ...cols.map(c => Math.min(28, Math.max(12, c.name.length + 2)))], frozen: { rows: 1, cols: 1 }, filter: n ? `A1:${column(cols.length)}${last}` : undefined, heights: { 0: 30 },
      rows: [[`Time (${r.tz})`, ...cols.map(c => c.name)].map(v => ({ v, s: S.head })), ...d.t.map((t, i): Cell[] => [at(t), ...cols.map(c => c.v[i])])],
    });
    if (!n) { table.push([d.device.name, 'No readings in this period']); continue; }

    const big = n > CHART_ROWS, base = grouped[0].length;
    if (big) {
      const step = Math.ceil(n / 1500), rows = Math.ceil(n / step);
      const put = (row: number, col: number, c: Cell) => { (grouped[row] ??= [])[col] = c; };
      put(0, base, { v: `${name}, time`, s: S.head }); numbers.forEach((f, k) => put(0, base + 1 + k, { v: `${name}, ${head(f)}`, s: S.head }));
      for (let g = 0; g < rows; g++) {
        const from = g * step, to = Math.min(n, from + step);
        put(g + 1, base, at(d.t[from]));
        numbers.forEach((f, k) => { let s = 0, c = 0; for (let i = from; i < to; i++) { const v = d.cols[f.key][i]; if (typeof v === 'number') { s += v; c++; } } put(g + 1, base + 1 + k, c ? s / c : null); });
      }
      groupedWidths.push(21, ...numbers.map(() => 18));
      grouped[0].length = base + 1 + numbers.length;
    }
    numbers.forEach((f, k) => {
      const c = column(1 + cols.findIndex(x => x.f === f)), ref = `'${name}'!${c}2:${c}${last}`, lo = d.lo ? `'${name}'!${column(2 + cols.findIndex(x => x.f === f))}2:${column(2 + cols.findIndex(x => x.f === f))}${last}` : ref, hi = d.hi ? `'${name}'!${column(3 + cols.findIndex(x => x.f === f))}2:${column(3 + cols.findIndex(x => x.f === f))}${last}` : ref;
      const v = d.cols[f.key].filter((x): x is number => typeof x === 'number'); if (!v.length) return;
      const lows = (d.lo?.[f.key] ?? v).filter((x): x is number => x != null), highs = (d.hi?.[f.key] ?? v).filter((x): x is number => x != null);
      const avg = v.reduce((s, x) => s + x, 0) / v.length, sd = Math.sqrt(v.reduce((s, x) => s + (x - avg) ** 2, 0) / Math.max(1, v.length - 1));
      const calc = (fn: string, range: string, value: number): Cell => ({ v: value, f: `${fn}(${range})`, s: S.number });
      table.push([d.device.name, f.label, f.unit, { v: v[v.length - 1], f: `LOOKUP(9.99E+307,${ref})`, s: S.number }, calc('AVERAGE', ref, avg), calc('MIN', lo, lows.reduce((a, b) => Math.min(a, b))), calc('MAX', hi, highs.reduce((a, b) => Math.max(a, b))),
        v.length > 1 ? calc('STDEV', ref, sd) : null, { v: v.length, f: `COUNT(${ref})` }]);
      if (charts.length < 24) {
        const X = big ? column(base) : 'A', Y = big ? column(base + 1 + k) : c, end = big ? Math.ceil(n / Math.ceil(n / 1500)) + 1 : last, src = big ? 'Chart data' : name;
        charts.push({ title: `${r.devices.length > 1 ? `${d.device.name}: ` : ''}${head(f)}`, color: f.color ?? COLORS[k % 8], x: `'${src}'!$${X}$2:$${X}$${end}`, y: `'${src}'!$${Y}$2:$${Y}$${end}`, from: serial(shown.from, r.tz), to: serial(shown.to, r.tz), dateFormat, at: { row: charts.length * 15 } });
      }
    });

    if (span > 1.5 * DAY && span < 100 * DAY) for (const f of numbers.slice(0, 3)) {
      const cells = new Map<number, { s: number; n: number }>();
      d.t.forEach((t, i) => { const v = d.cols[f.key][i]; if (typeof v !== 'number') return; const k = Math.floor((t + tzOffset(r.tz, t)) / HOUR), c = cells.get(k) ?? { s: 0, n: 0 }; c.s += v; c.n++; cells.set(k, c); });
      const days = [...new Set([...cells.keys()].map(k => Math.floor(k / 24)))].sort((a, b) => a - b);
      if (!days.length) continue;
      if (rhythm.length) rhythm.push([]);
      rhythm.push([{ v: `${d.device.name}: ${head(f)}, hourly average`, s: S.strong }], [{ v: 'Day', s: S.head }, ...Array.from({ length: 24 }, (_, h): Cell => ({ v: `${String(h).padStart(2, '0')}:00`, s: S.head }))]);
      const first = rhythm.length + 1;
      for (const day of days) rhythm.push([{ v: day + 25569, s: S.day }, ...Array.from({ length: 24 }, (_, h): Cell => { const c = cells.get(day * 24 + h); return c ? { v: c.s / c.n, s: S.number } : null; })]);
      scales.push(`B${first}:Y${rhythm.length}`);
    }
  }

  const story = r.story, top: Cell[][] = [
    [{ v: r.title, s: S.title }], [{ v: `From ${stamp(r.from, r.tz)} to ${stamp(r.to, r.tz)} (${r.tz})`, s: S.dim }], [],
    [{ v: [story?.headline, story?.summary, r.note, story?.advice].filter(Boolean).join('\n\n') || 'No readings arrived in this period.', s: S.wrap }], [],
    ['Device', 'Measurement', 'Unit', 'Latest', 'Average', 'Lowest', 'Highest', 'Spread (SD)', d0grouped(r.devices) ? 'Groups' : 'Readings'].map(v => ({ v, s: S.head })),
  ];
  const alerts = r.devices.flatMap(d => d.alerts.map((a): Cell[] => [at(a.t), d.device.name, a.severity, a.title, a.message]));
  return [
    { name: 'Summary', widths: [28, 24, 9, 13, 13, 13, 13, 13, 12], rows: [...top, ...table, [], [{ v: 'These figures are formulas on the readings in this workbook. Made with Orion by Vortan.', s: S.dim }]], merges: ['A4:I4'], heights: { 0: 36, 3: 150 } },
    ...(charts.length ? [{ name: 'Charts', widths: [12], rows: [], charts }] : []),
    ...(rhythm.length ? [{ name: 'Hour by hour', widths: [14, ...Array(24).fill(8.5)], rows: rhythm, scales, frozen: { rows: 0, cols: 1 } }] : []),
    ...data,
    ...(alerts.length ? [{ name: 'Alerts', widths: [21, 28, 12, 40, 70], frozen: { rows: 1 }, filter: `A1:E${alerts.length + 1}`, rows: [['Time', 'Device', 'Severity', 'Alert', 'Message'].map((v): Cell => ({ v, s: S.head })), ...alerts] }] : []),
    ...(grouped[0].length ? [{ name: 'Chart data', widths: groupedWidths, frozen: { rows: 1 }, rows: grouped.map(row => Array.from(row)) }] : []),
  ];
}
const d0grouped = (devices: DeviceExport[]) => devices.some(d => d.bucketMs > 0);
const stamp = (t: number, tz: string) => new Date(t + tzOffset(tz, t)).toISOString().slice(0, 16).replace('T', ' ');

export const makeWorkbook = (r: ReportData) => workbook(sheetsFor(r));
