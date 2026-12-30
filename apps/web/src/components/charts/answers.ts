import type { Timeseries } from '@/api/telemetry';
import type { FieldInfo } from './TelemetryExplorer';
import { DAY, HOUR, findAnomalies, formatDuration, formatMoment, formatValue, splitGaps, tzOffset, type Point } from './time';

export interface Answer { ask: string; lines: Array<{ text: string; t?: number }>; needsBefore?: boolean }

/** Questions about the chart, answered here in the browser from the readings on screen. Nothing is sent anywhere. */
export function answers(drawn: Array<{ field: FieldInfo; points: Point[] }>, data: Timeseries, previous: Timeseries | undefined, alerts: any[], tz: string): Answer[] {
  const list = drawn.filter(d => d.points.length && data.stats[d.field.key]);
  if (!list.length) return [];
  const show = (d: typeof list[number], v: number) => { const s = data.stats[d.field.key]; return `${formatValue(v, s.max - s.min)}${d.field.unit ? ` ${d.field.unit}` : ''}`; };
  const out: Answer[] = [];

  out.push({ ask: 'When was it highest and lowest?', lines: list.flatMap(d => {
    let top = d.points[0], low = d.points[0];
    for (const p of d.points) { if ((p.max ?? p.value) > (top.max ?? top.value)) top = p; if ((p.min ?? p.value) < (low.min ?? low.value)) low = p; }
    return [{ text: `${d.field.label} was highest at ${show(d, top.max ?? top.value)}, ${formatMoment(top.ts, tz)}.`, t: top.ts }, { text: `${d.field.label} was lowest at ${show(d, low.min ?? low.value)}, ${formatMoment(low.ts, tz)}.`, t: low.ts }];
  }) });

  out.push({ ask: 'Is that normal?', needsBefore: true, lines: list.map(d => {
    const s = data.stats[d.field.key], b = previous?.stats[d.field.key];
    if (!b || b.count < 6) return { text: `There is not enough data from the period before to compare ${d.field.label} with.` };
    const diff = s.avg - b.avg, usual = b.max - b.min;
    const word = Math.abs(diff) < usual * 0.05 ? 'about the same as' : `${show(d, Math.abs(diff))} ${diff > 0 ? 'higher than' : 'lower than'}`;
    return { text: `${d.field.label} averaged ${show(d, s.avg)}, ${word} the period before${s.max > b.max + usual * 0.1 ? `. Its high of ${show(d, s.max)} went past the earlier ${show(d, b.max)}` : ''}.` };
  }) });

  const odd = list.flatMap(d => findAnomalies(d.points).map(p => ({ d, p }))).sort((a, b) => b.p.ts - a.p.ts);
  out.push({ ask: 'Anything odd?', lines: [
    ...alerts.filter(a => { const t = Date.parse(a.createdAt); return t >= data.from && t <= data.to; }).slice(0, 3).map(a => ({ text: `The alert “${a.title}” was raised ${formatMoment(Date.parse(a.createdAt), tz)}.`, t: Date.parse(a.createdAt) })),
    ...odd.slice(0, 4).map(({ d, p }) => ({ text: `${d.field.label} read ${show(d, p.value)}, unlike the readings around it, ${formatMoment(p.ts, tz)}.`, t: p.ts })),
  ] });
  if (!out[2].lines.length) out[2].lines.push({ text: 'No. No alerts were raised and every reading fits the ones around it.' });

  const { gaps } = splitGaps(list[0].points, data.bucketMs);
  out.push({ ask: 'Did it ever go silent?', lines: gaps.length
    ? [...gaps].sort((a, b) => b.to - b.from - (a.to - a.from)).slice(0, 4).map(g => ({ text: `For ${formatDuration(g.to - g.from)}, starting ${formatMoment(g.from, tz)}.`, t: g.from }))
    : [{ text: 'No, readings kept arriving throughout.' }] });

  if (data.to - data.from >= 2 * DAY) out.push({ ask: 'What does a usual day look like?', lines: list.map(d => {
    const h = Array.from({ length: 24 }, () => ({ s: 0, n: 0 }));
    for (const p of d.points) { const c = h[Math.floor(((p.ts + tzOffset(tz, p.ts)) % DAY) / HOUR)]; c.s += p.value; c.n++; }
    const m = h.map((c, i) => ({ i, v: c.n ? c.s / c.n : NaN })).filter(c => Number.isFinite(c.v)).sort((a, b) => a.v - b.v), at = (i: number) => `${String(i).padStart(2, '0')}:00`;
    const s = data.stats[d.field.key], low = m[0], top = m[m.length - 1];
    return { text: top.v - low.v < (s.max - s.min) * 0.2 ? `${d.field.label} has no clear daily pattern.` : `${d.field.label} is usually lowest around ${at(low.i)} (${show(d, low.v)}) and highest around ${at(top.i)} (${show(d, top.v)}).` };
  }) });
  return out;
}
