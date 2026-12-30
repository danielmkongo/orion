import type { Result, Series, Table } from '@/lib/analysis/types';
import { dtf } from '@/components/charts/time';

export function save(body: Blob | string, name: string) {
  const url = URL.createObjectURL(typeof body === 'string' ? new Blob(['\uFEFF', body], { type: 'text/csv;charset=utf-8' }) : body), a = document.createElement('a');
  a.href = url; a.download = name.replace(/[^\p{L}\p{N}._ -]+/gu, ' ').trim(); a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
/** A cell for a spreadsheet. Text that would start a formula there is kept as text. */
const cell = (v: unknown) => { if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return ''; if (typeof v === 'number') return String(v); const s = String(v), t = /^[=+\-@\t\r]/.test(s) && !/^[-+]?\d[\d.,]*%?$/.test(s) ? `'${s}` : s; return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const row = (...v: unknown[]) => v.map(cell).join(',');
let last = { sec: NaN, tz: '', text: '' };
/** 2026-12-30 14:05:09.123 in the time zone on screen, with as many digits as the reading has. */
export function stamp(ms: number, tz: string): string {
  const sec = Math.floor(ms / 1000); if (last.sec !== sec || last.tz !== tz) { const p = Object.fromEntries(dtf(tz, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(ms).map(x => [x.type, x.value])); last = { sec, tz, text: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}` }; }
  const part = ((ms % 1000) + 1000) % 1000, tail = part ? `.${String(Math.floor(part)).padStart(3, '0')}${part % 1 ? (part % 1).toFixed(3).slice(2) : ''}` : '';
  return last.text + tail;
}
const tableRows = (t: Table, tz: string) => [row(t.title), row(...t.head.map((h, i) => (t.kinds?.[i] === 'duration' ? `${h} (s)` : h))), ...t.rows.map(r => row(...r.map((v, i) => (typeof v === 'number' && t.kinds?.[i] === 'time' ? stamp(v, tz) : typeof v === 'number' && t.kinds?.[i] === 'duration' ? v / 1000 : v))))];

/** Everything a tool found: the answer, its figures, its tables and the points behind each graph. */
export function resultCsv(name: string, about: string, r: Result, tz: string): string {
  const out = [row(name), row(about), row(r.answer), '']; if (r.figures?.length) { out.push(row('Figure', 'Value', 'Unit', 'Note')); for (const f of r.figures) out.push(row(f.label, typeof f.value === 'number' && f.kind === 'time' ? stamp(f.value, tz) : typeof f.value === 'number' && f.kind === 'duration' ? f.value / 1000 : f.value, f.kind === 'duration' ? 's' : f.kind === 'time' ? tz : f.unit ?? '', f.hint ?? '')); out.push(''); }
  for (const t of r.tables ?? []) out.push(...tableRows(t, tz), '');
  for (const c of r.charts ?? []) {
    out.push(row(c.title));
    if (c.type === 'line') { const time = c.x.kind === 'time', far = c.x.kind === 'elapsed' || c.x.kind === 'period', head = `${c.x.label}${far ? ' (s)' : c.x.unit ? ` (${c.x.unit})` : ''}`, X = (v: number) => (time ? stamp(v, tz) : far ? v / 1000 : v); for (const t of c.traces) { out.push(row(head, `${t.name}${c.y.unit ? ` (${c.y.unit})` : ''}`, ...(t.lo ? ['Low', 'High'] : []))); for (let i = 0; i < t.x.length; i++) if (Number.isFinite(t.y[i])) out.push(row(X(t.x[i]), t.y[i], ...(t.lo && t.hi ? [t.lo[i], t.hi[i]] : []))); } }
    else if (c.type === 'bars') { out.push(row(...(c.edges ? ['From', 'To'] : [c.x.label]), ...c.sets.map(s => `${s.name}${c.y.unit ? ` (${c.y.unit})` : ''}`))); c.sets[0].y.forEach((_, i) => out.push(row(...(c.edges ? [c.edges[i], c.edges[i + 1]] : [c.labels![i]]), ...c.sets.map(s => s.y[i])))); }
    else if (c.type === 'heat') { out.push(row('', ...(c.xNames ?? c.xs.map(x => (c.x.kind === 'time' ? stamp(x, tz) : x))))); c.ys.forEach((y, j) => out.push(row(c.yNames?.[j] ?? y, ...Array.from(c.z.subarray(j * c.xs.length, (j + 1) * c.xs.length))))); }
    else if (c.type === 'ridge') { out.push(row('Time', ...c.xs)); for (const x of c.rows) out.push(row(stamp(x.t, tz), ...Array.from(x.y))); }
    else { out.push(row('Time', ...c.axes)); for (let i = 0; i < c.times.length; i++) out.push(row(stamp(c.times[i], tz), c.points[i * 3], c.points[i * 3 + 1], c.points[i * 3 + 2])); }
    out.push('');
  }
  if (r.notes?.length) out.push(...r.notes.map(n => row(n)));
  return out.join('\r\n');
}
/** The readings themselves, one parameter after the other so that every sample keeps its own time. */
export function readingsCsv(all: Series[], tz: string): string {
  const out = [row('Parameter', `Time (${tz})`, 'Value', 'Unit')]; for (const s of all) for (let i = 0; i < s.t.length; i++) out.push(row(s.label, stamp(s.t[i], tz), s.v[i], s.unit)); return out.join('\r\n');
}
