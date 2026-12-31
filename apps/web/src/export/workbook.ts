import { breaksAt, formatDuration, paceOf, quietAfter, tzOffset } from '@/components/charts/time';
import { dataWindow, type DeviceExport, type ReportData } from './build';
import { TOO_SHORT, hourPicks, hoursOf, offsets } from './hours';
import { STYLE as S, column, sheetName, workbook, type Cell, type Chart, type Sheet } from './xlsx';

const COLORS = ['#F47230', '#257DE0', '#00B894', '#F2A600', '#EE7FAC', '#008A17', '#6A4CE2', '#EC4647'];
const DAY = 86_400_000;
/** Above this Excel's charts turn sluggish, so they draw from a grouped copy. */
const CHART_ROWS = 4000;

/** Real time → the number Excel shows as that local clock time. */
const zones = new Map<string, (t: number) => number>();
const serial = (t: number, tz: string) => { let off = zones.get(tz); if (!off) zones.set(tz, (off = offsets(tz))); return (t + off(t)) / DAY + 25569; };

interface Quiet { from: number; to: number; before: number; text: string }
/** Where nothing arrived, by the same rule as the graphs. `before` is the reading that ends the silence. */
function silencesIn(t: number[], bucketMs: number, from: number, to: number, tz: string): Quiet[] {
  if (!t.length) return [];
  const n = t.length, limit = quietAfter(paceOf(t.slice(1).map((x, i) => x - t[i]).sort((a, b) => a - b)), bucketMs), out: Quiet[] = [];
  if (t[0] - from > limit) out.push({ from, to: t[0], before: 0, text: `No readings before ${stamp(t[0], tz)}` });
  for (let i = 1; i < n; i++) if (breaksAt(k => t[k], i, limit, 0, n - 1)) out.push({ from: t[i - 1], to: t[i], before: i, text: `No signal for ${formatDuration(t[i] - t[i - 1])}, until ${stamp(t[i], tz)}` });
  const until = Math.min(to, Date.now());
  if (until - t[n - 1] > limit) out.push({ from: t[n - 1], to: until, before: n, text: `No signal since ${stamp(t[n - 1], tz)}` });
  return out;
}

/** A workbook to keep working in: formulas that follow the readings, and charts that belong to Excel. */
export function sheetsFor(r: ReportData): Sheet[] {
  const taken = new Set(['summary', 'charts', 'hour by hour', 'alerts', 'chart data']);
  const at = (t: number): Cell => ({ v: serial(t, r.tz), s: S.time });
  const shown = dataWindow(r.devices, r.from, r.to), span = shown.to - shown.from, dateFormat = span > 2 * DAY ? 'd mmm' : 'hh:mm';
  const data: Sheet[] = [], charts: Chart[] = [], helper: Cell[][] = [[]];
  /** Puts columns on the hidden sheet that charts draw from, and returns where each of them is. */
  const keep = (names: string[], rows: Cell[][]): string[] => {
    const base = helper[0].length;
    names.forEach((v, k) => { helper[0][base + k] = { v, s: S.head }; });
    rows.forEach((row, i) => row.forEach((c, k) => { (helper[i + 1] ??= [])[base + k] = c; }));
    return names.map((_, k) => `'Chart data'!$${column(base + k)}$2:$${column(base + k)}$${rows.length + 1}`);
  };
  const table: Cell[][] = [], rhythm: Cell[][] = [], scales: string[] = [];

  for (const d of r.devices) {
    const name = sheetName(d.device.name, taken), numbers = d.fields.filter(f => f.kind === 'number');
    const head = (f: { label: string; unit: string }) => f.label + (f.unit ? ` (${f.unit})` : '');
    const cols = d.fields.flatMap(f => [{ f, name: head(f), v: d.cols[f.key] }, ...(d.lo && f.kind === 'number' ? [{ f, name: `${head(f)} lowest`, v: d.lo[f.key] }, { f, name: `${head(f)} highest`, v: d.hi![f.key] }] : [])]);
    const n = d.t.length, quiet = silencesIn(d.t, d.bucketMs, d.from, d.to, r.tz), last = Math.max(2, n + quiet.length + 1);
    // A silence is a grey row of its own among the readings: no numbers in it, so formulas pass over it and lines break at it.
    const rows: Cell[][] = [], width = cols.length + (quiet.length ? 1 : 0);
    for (let i = 0, q = 0; i <= n; i++) {
      for (; quiet[q]?.before === i; q++) rows.push([{ v: serial(quiet[q].from, r.tz), s: S.quietTime }, ...cols.map((): Cell => ({ v: null, s: S.quiet })), { v: quiet[q].text, s: S.quiet }]);
      if (i < n) rows.push([at(d.t[i]), ...cols.map(c => c.v[i])]);
    }
    data.push({
      name, widths: [21, ...cols.map(c => Math.min(28, Math.max(12, c.name.length + 2))), ...(quiet.length ? [46] : [])], frozen: { rows: 1, cols: 1 }, filter: n ? `A1:${column(width)}${last}` : undefined, heights: { 0: 30 },
      rows: [[`Time (${r.tz})`, ...cols.map(c => c.name), ...(quiet.length ? ['Signal'] : [])].map(v => ({ v, s: S.head })), ...rows],
    });
    if (!n) { table.push([d.device.name, 'No readings in this period']); continue; }

    numbers.forEach((f, k) => {
      const c = column(1 + cols.findIndex(x => x.f === f)), ref = `'${name}'!${c}2:${c}${last}`, lo = d.lo ? `'${name}'!${column(2 + cols.findIndex(x => x.f === f))}2:${column(2 + cols.findIndex(x => x.f === f))}${last}` : ref, hi = d.hi ? `'${name}'!${column(3 + cols.findIndex(x => x.f === f))}2:${column(3 + cols.findIndex(x => x.f === f))}${last}` : ref;
      const v = d.cols[f.key].filter((x): x is number => typeof x === 'number'); if (!v.length) return;
      const lows = (d.lo?.[f.key] ?? v).filter((x): x is number => x != null), highs = (d.hi?.[f.key] ?? v).filter((x): x is number => x != null);
      const avg = v.reduce((s, x) => s + x, 0) / v.length, sd = Math.sqrt(v.reduce((s, x) => s + (x - avg) ** 2, 0) / Math.max(1, v.length - 1));
      const calc = (fn: string, range: string, value: number): Cell => ({ v: value, f: `${fn}(${range})`, s: S.number });
      table.push([d.device.name, f.label, f.unit, { v: v[v.length - 1], f: `LOOKUP(9.99E+307,${ref})`, s: S.number }, calc('AVERAGE', ref, avg), calc('MIN', lo, lows.reduce((a, b) => Math.min(a, b))), calc('MAX', hi, highs.reduce((a, b) => Math.max(a, b))),
        v.length > 1 ? calc('STDEV', ref, sd) : null, { v: v.length, f: `COUNT(${ref})` }]);
      if (charts.length < 24) {
        // Each parameter has its own pace, so its line breaks, and its silences are shaded, by its own readings.
        const heard: number[] = [], value: number[] = [];
        d.t.forEach((t, i) => { const x = d.cols[f.key][i]; if (typeof x === 'number') { heard.push(t); value.push(x); } });
        // Only silences wide enough to see at this scale. One missed reading in three months is thinner than a pixel: it is in the grey rows, not here.
        const pixel = span / 860, all = silencesIn(heard, d.bucketMs, shown.from, shown.to, r.tz), mute = all.filter(q => q.to - q.from >= 4 * pixel), title = `${name}, ${head(f)}`;
        const ends = [0, ...mute.map(q => q.before).filter(i => i > 0 && i < heard.length), heard.length];
        // Straight from the readings when that draws the same line; else from a copy without empty cells, grouped when there are very many.
        let x = `'${name}'!$A$2:$A$${last}`, y = `'${name}'!$${c}$2:$${c}$${last}`;
        if (heard.length !== n || n > CHART_ROWS || mute.length < all.length) {
          const group = n > CHART_ROWS ? pixel / 2 : 0, copy: Cell[][] = [];
          for (let e = 1; e < ends.length; e++) {
            if (e > 1) copy.push([]);
            for (let i = ends[e - 1], to = i; i < ends[e]; i = to) {
              let sum = 0; do sum += value[to++]; while (to < ends[e] && heard[to] - heard[i] < group);
              copy.push([at(to === ends[e] ? heard[to - 1] : heard[i]), sum / (to - i)]);
            }
          }
          [x, y] = keep([`${title}: time`, title], copy);
        }
        // A reading between two silences has no neighbour to draw a line to, so it is a dot.
        const alone = ends.slice(1).flatMap((e, i) => (e - ends[i] === 1 ? [[at(heard[e - 1]), value[e - 1]] as Cell[]] : []));
        const zones = mute.map(q => ({ from: Math.max(q.from, shown.from), to: Math.min(q.to, shown.to), text: q.text })).filter(q => q.to > q.from);
        // Excel has no shaded areas behind a line graph, so a zone is a thick line that goes up and down close together.
        const shade: Cell[][] = [];
        for (const q of zones) {
          if (shade.length) shade.push([]);
          const wide = q.to - q.from - 4 * pixel, turns = Math.max(0, Math.ceil(wide / (2 * pixel)));
          for (let i = 0; i <= turns; i++) { const t = at(turns ? q.from + 2 * pixel + (wide * i) / turns : (q.from + q.to) / 2); shade.push([t, i % 2], [t, 1 - (i % 2)]); }
        }
        const words = zones.flatMap(q => { const px = (q.to - q.from) / pixel, full = q.text.split(',')[0]; return px >= full.length * 6 + 14 ? [{ q, text: full }] : px >= 66 ? [{ q, text: full.startsWith('No readings') ? 'No readings' : 'No signal' }] : []; });
        const put = (what: string, rows: Cell[][]) => { if (!rows.length) return undefined; const [px, py] = keep([`${title}: ${what}, time`, `${title}: ${what}`], rows); return { x: px, y: py }; };
        const dots = put('single readings', alone), shading = put('no signal', shade), names = put('words', words.map(w => [at((w.q.from + w.q.to) / 2), 0.5]));
        charts.push({ title: `${r.devices.length > 1 ? `${d.device.name}: ` : ''}${head(f)}`, color: f.color ?? COLORS[k % 8], x, y, scale: scaleOf(lows, highs), dots, shading, words: names && { ...names, text: words.map(w => w.text) }, from: serial(shown.from, r.tz), to: serial(shown.to, r.tz), dateFormat, at: { row: charts.length * 15 } });
      }
    });

    const hour = hoursOf(d.t, r.tz);
    // Ticked means it is there: when it cannot be drawn, the sheet says why.
    if (r.show.rhythm !== false && d.t.length && new Set(hour).size < 2) rhythm.push(...(rhythm.length ? [[]] : []), [{ v: d.device.name, s: S.strong }], [{ v: TOO_SHORT, s: S.dim }]);
    else if (r.show.rhythm !== false) for (const { field: f, why } of hourPicks(d, r)) {
      const cells = new Map<number, { s: number; n: number }>();
      hour.forEach((k, i) => { const v = d.cols[f.key][i]; if (typeof v !== 'number') return; const c = cells.get(k) ?? { s: 0, n: 0 }; c.s += v; c.n++; cells.set(k, c); });
      const days = [...new Set([...cells.keys()].map(k => Math.floor(k / 24)))].sort((a, b) => a - b);
      if (!days.length) continue;
      if (rhythm.length) rhythm.push([]);
      rhythm.push([{ v: `${d.device.name}: ${head(f)}, hourly average`, s: S.strong }], [{ v: `${why} Pale is its lowest hour, dark orange its highest.${r.hours?.length ? '' : ' To choose yourself: Reports, Include, Hour by hour.'}`, s: S.dim }], [{ v: 'Day', s: S.head }, ...Array.from({ length: 24 }, (_, h): Cell => ({ v: `${String(h).padStart(2, '0')}:00`, s: S.head }))]);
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
    { name: 'Summary', widths: [28, 24, 9, 13, 13, 13, 13, 13, 12], rows: [...top, ...table, [], [{ v: 'These figures are formulas on the readings in this workbook. Grey areas in the charts, and grey rows among the readings, are times when no signal arrived. Made with Orion by Vortan.', s: S.dim }]], merges: ['A4:I4'], heights: { 0: 36, 3: 150 } },
    ...(charts.length ? [{ name: 'Charts', widths: [12], rows: [], charts }] : []),
    ...(rhythm.length ? [{ name: 'Hour by hour', widths: [14, ...Array(24).fill(8.5)], rows: rhythm, scales, frozen: { rows: 0, cols: 1 } }] : []),
    ...data,
    ...(alerts.length ? [{ name: 'Alerts', widths: [21, 28, 12, 40, 70], frozen: { rows: 1 }, filter: `A1:E${alerts.length + 1}`, rows: [['Time', 'Device', 'Severity', 'Alert', 'Message'].map((v): Cell => ({ v, s: S.head })), ...alerts] }] : []),
    // Only there for the charts to draw from. Hidden, because it is not something to read.
    ...(helper[0].length ? [{ name: 'Chart data', hidden: true, widths: helper[0].map(() => 21), frozen: { rows: 1 }, rows: helper.map(row => Array.from(row)) }] : []),
  ];
}
/** A vertical scale that fits the readings, as in the report. Excel would start most of them at 0 and flatten the line. */
function scaleOf(lows: number[], highs: number[]): Chart['scale'] {
  let lo = lows.reduce((a, b) => Math.min(a, b)), hi = highs.reduce((a, b) => Math.max(a, b));
  if (hi - lo < 1e-9) { const m = Math.abs(hi) * 0.05 || 1; lo -= m; hi += m; }
  const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw * 0.999)!, tidy = (x: number) => +x.toPrecision(12);
  return { min: tidy(Math.floor(lo / step) * step), max: tidy(Math.ceil(hi / step) * step), step: tidy(step) };
}
const d0grouped = (devices: DeviceExport[]) => devices.some(d => d.bucketMs > 0);
const stamp = (t: number, tz: string) => new Date(t + tzOffset(tz, t)).toISOString().slice(0, 16).replace('T', ' ');

export const makeWorkbook = (r: ReportData) => workbook(sheetsFor(r));
