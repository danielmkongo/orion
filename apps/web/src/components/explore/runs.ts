import type { Timeseries } from '@/api/telemetry';
import { formatDuration, formatValue } from '@/components/charts/time';

/** One stretch of one device, such as a batch in a drier. Runs are compared from their own start. */
export interface Run { device: string; from: number; to: number; name: string }

interface Shape { avg: number; top: number; topAt: number; low: number; n: number }
/** A run up to `length` after its start, so a long run and a short one are compared over the same hours. */
export function shapeOf(run: Run, points: Timeseries['series'][string] | undefined, length: number): Shape | null {
  let sum = 0, n = 0, top = -Infinity, topAt = 0, low = Infinity;
  for (const [t, avg, lo, hi, count] of points ?? []) {
    if (t < run.from || t > run.from + length) continue;
    sum += avg * count; n += count;
    if (hi > top) { top = hi; topAt = t - run.from; }
    low = Math.min(low, lo);
  }
  return n ? { avg: sum / n, top, topAt, low, n } : null;
}

/** What sets the later runs apart from the first, in plain words. Worked out here from the readings. */
export function compareRuns(runs: Run[], series: Array<Timeseries['series'][string] | undefined>, field: { label: string; unit: string }): string[] {
  if (runs.length < 2) return [];
  const [a, ...rest] = runs, unit = field.unit ? ` ${field.unit}` : '', out: string[] = [];
  rest.forEach((b, i) => {
    const length = Math.min(a.to - a.from, b.to - b.from), x = shapeOf(a, series[0], length), y = shapeOf(b, series[i + 1], length);
    if (!x || !y) { out.push(`${!x && !y ? `${a.name} and ${b.name} have` : `${x ? b.name : a.name} has`} no ${field.label} readings to compare.`); return; }
    const range = Math.max(x.top, y.top) - Math.min(x.low, y.low), v = (n: number) => `${formatValue(n, range)}${unit}`;
    const gap = (n: number) => (field.unit === '%' ? `${formatValue(n, range)} points` : v(n)); // a difference between two percentages is not a percentage
    const diff = y.avg - x.avg, longer = b.to - b.from - (a.to - a.from), later = y.topAt - x.topAt;
    const over = Math.abs(longer) > length * 0.02 ? ` over the first ${formatDuration(length)}` : '';
    const first = Math.abs(diff) <= range * 0.02 ? `${b.name} averaged about the same ${field.label} as ${a.name}${over} (${v(y.avg)}).`
      : `${b.name} averaged ${gap(Math.abs(diff))} ${diff > 0 ? 'higher' : 'lower'} ${field.label} than ${a.name}${over} (${v(y.avg)} against ${v(x.avg)}).`;
    const peak = Math.abs(y.top - x.top) <= range * 0.02 ? `It peaked at ${v(y.top)}, like ${a.name}` : `It peaked at ${v(y.top)}, ${gap(Math.abs(y.top - x.top))} ${y.top > x.top ? 'above' : 'below'} ${a.name}`;
    const when = Math.abs(later) <= length * 0.02 ? 'at about the same point' : `${formatDuration(Math.abs(later))} ${later > 0 ? 'later' : 'earlier'} in the run`;
    out.push(`${first} ${peak}, ${when}.`);
  });
  return out;
}

/** "+3 days 4 h" along the bottom of a comparison. */
export function elapsed(ms: number): string {
  if (Math.abs(ms) < 1e-6) return 'Start';
  if (Math.abs(ms) < 60_000) return formatDuration(ms);
  const h = Math.round(ms / 360_000) / 10;
  if (Math.abs(h) < 1) return `${Math.round(ms / 60_000)} min`;
  if (Math.abs(h) < 48) return `${h} h`;
  const d = Math.trunc(h / 24), r = Math.round(h - d * 24);
  return `${d} days${r ? ` ${r} h` : ''}`;
}
