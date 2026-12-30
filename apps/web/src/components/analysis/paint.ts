import { DAY, HOUR, MINUTE, exactly, formatDuration, formatMoment, formatTick, formatValue, niceTicks, quietAfter, timeTicks } from '@/components/charts/time';
import { dashes, distinctColors, seriesColor } from '@/components/charts/colors';
import { elapsed } from '@/components/explore/runs';
import { ELAPSED } from '@/components/explore/Timeline';
import type { Axis, Chart, Mark } from '@/lib/analysis/types';

/** Draws one result on a canvas, on screen or for a picture file, and says what lies under the pointer. */
export interface Env { ink: (css: string) => string; tz: string; font: string; dark: boolean; turn: { a: number; b: number; near?: number } }
export interface Win { from: number; to: number }
export interface Tip { x: number; y: number; head: string; rows: Array<{ color?: string; name: string; text: string }>; at?: number; /** Which dot of a cloud. */ dot?: number }
export interface Geo { left: number; right: number; top: number; bottom: number; full: Win; win: Win; scale: 'line' | 'log'; zooms: boolean; hit: (px: number, py: number) => Tip | null }

const TONE = { warn: 'hsl(var(--warn))', bad: 'hsl(var(--bad))', info: 'hsl(var(--info))', good: 'hsl(var(--good))' };
const toneOf = (t: Mark['tone'], env: Env) => env.ink(t ? TONE[t] : 'hsl(var(--muted-fg))');
const PERIODS = [0.01, 0.1, 1, 10, 100, 1000, 10_000, MINUTE, 10 * MINUTE, HOUR, 6 * HOUR, DAY, 7 * DAY, 30 * DAY, 365 * DAY];
const RAMP = { light: ['#e9eff7', '#8db8ea', '#2f77c8', '#0b2f63'], dark: ['#152030', '#1f4f8a', '#4f97e6', '#d3e6ff'] };
const POLES = { light: ['#1f63b8', '#ecebe7', '#d9571a'], dark: ['#4f97e6', '#2b2b2b', '#f08650'] };
const parts = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
export function mix(stops: string[], k: number): [number, number, number] {
  const at = Math.min(0.99999, Math.max(0, k)) * (stops.length - 1), i = Math.floor(at), a = parts(stops[i]), b = parts(stops[i + 1]), f = at - i;
  return [0, 1, 2].map(n => Math.round(a[n] + (b[n] - a[n]) * f)) as [number, number, number];
}
export const colorsOf = (chart: Chart): string[] => (chart.type === 'line' ? distinctColors(chart.traces.map((t, i) => seriesColor(t.color ?? i))) : chart.type === 'bars' ? distinctColors([...chart.sets, ...(chart.curve ? [0] : [])].map((_, i) => seriesColor(i))) : chart.type === 'cloud' && chart.groups ? distinctColors(chart.groups.names.map((_, i) => seriesColor(i))) : []);

const forward = (kind: Axis['kind']) => (kind === 'log' || kind === 'period' ? Math.log10 : (v: number) => v);
const nameOf = (a: Axis) => `${a.label}${a.unit ? ` (${a.unit})` : ''}`;
export function sayX(a: Axis, v: number, tz: string, span: number): string {
  if (a.kind === 'time') return formatMoment(v, tz, exactly(span));
  if (a.kind === 'period') return `Every ${formatDuration(v)}`;
  if (a.kind === 'elapsed') return `${a.label} ${v < 0 ? '−' : ''}${formatDuration(Math.abs(v))}`;
  return `${a.label ? `${a.label} ` : ''}${formatValue(v, a.kind === 'log' ? undefined : span / 50)}${a.unit ? ` ${a.unit}` : ''}`;
}
function ticksOf(a: Axis, win: Win, room: number, tz: string): Array<{ v: number; text: string }> {
  if (a.kind === 'none') return [];
  const span = win.to - win.from, few = Math.max(2, Math.floor(room / 84));
  if (a.kind === 'time') { const { ticks, step } = timeTicks(win.from, win.to, tz, few); return ticks.map(v => ({ v, text: formatTick(v, step, tz) })); }
  if (a.kind === 'elapsed') { const step = ELAPSED.find(s => span / s <= few) ?? span / few, out = []; for (let i = Math.ceil(win.from / step); i * step <= win.to; i++) out.push({ v: i * step, text: i ? `${i < 0 ? '−' : ''}${elapsed(Math.abs(i * step))}` : '0' }); return out; }
  if (a.kind === 'period') return thinOut(PERIODS.filter(v => v >= win.from && v <= win.to).map(v => ({ v, text: formatDuration(v) })), few);
  if (a.kind === 'log') { const out = []; for (let e = Math.floor(Math.log10(win.from)); e <= Math.log10(win.to); e++) for (const m of [1, 2, 5]) { const v = m * 10 ** e; if (v >= win.from && v <= win.to) out.push({ v, text: formatValue(v) }); } const tens = out.filter(t => Number.isInteger(Math.log10(t.v) + 1e-12) || Math.abs(Math.log10(t.v) - Math.round(Math.log10(t.v))) < 1e-9); return out.length <= few ? out : thinOut(tens, few); }
  const t = niceTicks(win.from, win.to, Math.max(3, Math.floor(room / 62))); return t.map(v => ({ v, text: formatValue(v, t.length > 1 ? Math.abs(t[1] - t[0]) * 3 : undefined) }));
}
const thinOut = <T,>(list: T[], most: number) => { const by = Math.ceil(list.length / most); return by > 1 ? list.filter((_, i) => i % by === 0) : list; };
const cut = (g: CanvasRenderingContext2D, s: string, w: number) => { if (g.measureText(s).width <= w) return s; while (s.length > 1 && g.measureText(`${s}…`).width > w) s = s.slice(0, -1); return `${s}…`; };
/** First index at or after v in a rising list. */
function first(x: ArrayLike<number>, v: number): number { let a = 0, b = x.length; while (a < b) { const m = (a + b) >> 1; if (x[m] < v) a = m + 1; else b = m; } return a; }

/** Worked out once for each chart: the ends, and where a line has to break. */
interface Known { full: Win; rising: boolean[]; pause: number[] }
const cache = new WeakMap<object, Known>();
function know(c: Extract<Chart, { type: 'line' }>): Known {
  const had = cache.get(c); if (had) return had;
  const log = c.x.kind === 'log' || c.x.kind === 'period'; let from = Infinity, to = -Infinity;
  const rising: boolean[] = [], pause: number[] = [];
  for (const t of c.traces) {
    let up = true, last = -Infinity; const steps: number[] = [], by = Math.max(1, Math.floor(t.x.length / 2000));
    for (let i = 0; i < t.x.length; i++) { const v = t.x[i]; if (!Number.isFinite(v)) continue; if (!log || v > 0) { if (v < from) from = v; if (v > to) to = v; } if (v < last) up = false; else if (i && i % by === 0 && last > -Infinity) steps.push(v - last); last = v; }
    steps.sort((a, b) => a - b); rising.push(up); pause.push(c.x.kind === 'time' && steps.length > 4 ? quietAfter(steps[steps.length >> 1]) : Infinity);
  }
  if (!(to > from)) { const m = Number.isFinite(from) ? from : 0, w = c.x.kind === 'time' ? MINUTE : Math.abs(m) || 1; from = log ? m / 2 : m - w; to = log ? m * 2 : m + w; }
  const k = { full: { from, to }, rising, pause }; cache.set(c, k); return k;
}

export function paint(g: CanvasRenderingContext2D, W: number, H: number, chart: Chart, win: Win | null, env: Env): Geo {
  g.font = `11px ${env.font}`; g.lineJoin = 'round'; g.textBaseline = 'alphabetic';
  if (chart.type === 'cloud') return cloud(g, W, H, chart, env);
  if (chart.type === 'ridge') return ridge(g, W, H, chart, win, env);
  if (chart.type === 'heat') return heat(g, W, H, chart, win, env);
  return chart.type === 'bars' ? bars(g, W, H, chart, env) : line(g, W, H, chart, win, env);
}

const frame = (W: number, H: number, left = 58, bottom = 40) => ({ left, right: W - 14, top: 22, bottom: H - bottom });
function axes(g: CanvasRenderingContext2D, b: { left: number; right: number; top: number; bottom: number }, x: Axis, y: Axis | null, win: Win, X: (v: number) => number, yr: Win, Y: (v: number) => number, env: Env, ys?: Array<{ v: number; text: string }>) {
  const dim = env.ink('hsl(var(--muted-fg))'), rule = env.ink('hsl(var(--border))');
  g.fillStyle = dim; g.strokeStyle = rule; g.lineWidth = 1;
  g.textAlign = 'right';
  for (const t of ys ?? niceTicks(yr.from, yr.to, Math.max(2, Math.floor((b.bottom - b.top) / 46))).map((v, _, all) => ({ v, text: formatValue(v, all.length > 1 ? Math.abs(all[1] - all[0]) * 3 : undefined) }))) {
    const py = Math.round(Y(t.v)) + 0.5; if (!ys) { g.beginPath(); g.moveTo(b.left, py); g.lineTo(b.right, py); g.stroke(); }
    g.fillText(cut(g, t.text, b.left - 10), b.left - 7, py + 3.5);
  }
  g.textAlign = 'center'; let end = -Infinity;
  for (const t of ticksOf(x, win, b.right - b.left, env.tz)) { const px = X(t.v), w = g.measureText(t.text).width / 2; if (px - w < end + 8 || px < b.left - 1 || px > b.right + 1) continue; const at = Math.min(px, g.canvas.width ? b.right + 12 - w : px); g.fillText(t.text, at, b.bottom + 16); end = at + w; }
  if (x.label && x.kind !== 'time') { g.textAlign = 'right'; g.fillText(cut(g, nameOf(x), b.right - b.left), b.right, b.bottom + 32); }
  if (y?.label) { g.textAlign = 'left'; g.fillText(cut(g, nameOf(y), W0(b)), 4, 12); }
}
const W0 = (b: { left: number; right: number }) => b.right - 4;

function line(g: CanvasRenderingContext2D, W: number, H: number, c: Extract<Chart, { type: 'line' }>, zoom: Win | null, env: Env): Geo {
  const b = frame(W, H, 58, c.x.kind === 'time' || !c.x.label ? 24 : 40), k = know(c), win = zoom ?? k.full, f = forward(c.x.kind), a = f(win.from), z = f(win.to), wide = b.right - b.left;
  const X = (v: number) => b.left + ((f(v) - a) / (z - a)) * wide, inks = colorsOf(c), dash = dashes(inks);
  const part = c.traces.map((t, i) => (k.rising[i] ? [Math.max(0, first(t.x, win.from) - 1), Math.min(t.x.length, first(t.x, win.to) + 1)] : [0, t.x.length]));
  let lo = c.zero ? 0 : Infinity, hi = c.zero ? 0 : -Infinity;
  c.traces.forEach((t, i) => { for (let j = part[i][0]; j < part[i][1]; j++) { if (t.x[j] < win.from || t.x[j] > win.to) continue; const p = t.lo ? t.lo[j] : t.y[j], q = t.hi ? t.hi[j] : t.y[j]; if (p < lo) lo = p; if (q > hi) hi = q; if (t.y[j] < lo) lo = t.y[j]; if (t.y[j] > hi) hi = t.y[j]; } });
  if (!(hi >= lo)) { lo = 0; hi = 1; }
  // A level near the readings is worth making room for; one far away would flatten them.
  const room = hi - lo || Math.abs(hi) || 1; for (const l of c.levels ?? []) if (l.y > lo - room && l.y < hi + room) { lo = Math.min(lo, l.y); hi = Math.max(hi, l.y); }
  if (hi === lo) { const w = Math.abs(hi) * 0.1 || 1; lo -= w; hi += w; }
  const pad = (hi - lo) * 0.06, y0 = c.zero && lo === 0 ? 0 : lo - pad, y1 = hi + pad, Y = (v: number) => b.bottom - ((v - y0) / (y1 - y0)) * (b.bottom - b.top);
  axes(g, b, c.x, c.y, win, X, { from: y0, to: y1 }, Y, env);

  g.save(); g.beginPath(); g.rect(b.left, b.top - 2, wide, b.bottom - b.top + 3); g.clip();
  for (const s of c.areas ?? []) { const p = Math.max(b.left, X(s.from)), q = Math.min(b.right, X(s.to)); if (q < b.left || p > b.right) continue; g.globalAlpha = 0.14; g.fillStyle = toneOf(s.tone ?? 'warn', env); g.fillRect(p, b.top, Math.max(1.5, q - p), b.bottom - b.top); g.globalAlpha = 1; }
  c.traces.forEach((t, i) => {
    const color = env.ink(inks[i]), [s, e] = part[i];
    if (t.lo && t.hi) { g.globalAlpha = 0.16; g.fillStyle = color; const by = Math.max(1, Math.floor((e - s) / (wide * 2))); g.beginPath(); let open = false; const back: Array<[number, number]> = []; const shut = () => { for (let n = back.length - 1; n >= 0; n--) g.lineTo(back[n][0], back[n][1]); g.closePath(); back.length = 0; open = false; }; for (let j = s; j < e; j += by) { const p = t.lo[j], q = t.hi[j]; if (!Number.isFinite(p) || !Number.isFinite(q)) { if (open) shut(); continue; } const x = X(t.x[j]); if (open) g.lineTo(x, Y(q)); else { g.moveTo(x, Y(q)); open = true; } back.push([x, Y(p)]); } if (open) shut(); g.fill(); g.globalAlpha = 1; }
    if (t.dots) {
      g.fillStyle = color; const n = e - s, r = n > 3000 ? 1.4 : n > 600 ? 2 : 3; g.globalAlpha = t.faint ? (n > 3000 ? 0.28 : 0.5) : 0.95;
      for (let j = s; j < e; j++) { const x = X(t.x[j]), y = Y(t.y[j]); if (x >= b.left - 4 && x <= b.right + 4 && Number.isFinite(y)) { g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); } } g.globalAlpha = 1; return;
    }
    g.strokeStyle = color; g.globalAlpha = t.faint ? 0.6 : 1; g.lineWidth = t.faint ? 1.4 : e - s > wide * 3 ? 1.25 : 2; g.setLineDash(t.dash ? [6, 4] : dash[i] ? dash[i].split(' ').map(Number) : []); g.beginPath();
    let up = false, prev = -Infinity;
    if (k.rising[i] && e - s > wide * 4) {
      // More points than pixels: the lowest and highest in each column, so no spike is lost.
      let col = -1, mn = 0, mx = 0, a0 = 0, z0 = 0; const put = () => { if (col < 0) return; const x = b.left + col / 2; if (up) g.lineTo(x, Y(a0)); else g.moveTo(x, Y(a0)); g.lineTo(x, Y(mn)); g.lineTo(x, Y(mx)); g.lineTo(x, Y(z0)); up = true; };
      for (let j = s; j < e; j++) { const v = t.y[j], x = t.x[j]; if (!Number.isFinite(v) || x - prev > k.pause[i]) { put(); col = -1; up = false; if (!Number.isFinite(v)) { continue; } } prev = x; const at = Math.floor((X(x) - b.left) * 2); if (at !== col) { put(); col = at; mn = mx = a0 = z0 = v; } else { if (v < mn) mn = v; if (v > mx) mx = v; z0 = v; } }
      put();
    } else for (let j = s; j < e; j++) {
      const v = t.y[j], x = t.x[j]; if (!Number.isFinite(v) || !Number.isFinite(x)) { up = false; continue; }
      const gap = k.rising[i] && x - prev > k.pause[i], px = X(x), py = Y(v); prev = x;
      if (up && !gap) g.lineTo(px, py); else { g.moveTo(px, py); const next = t.y[j + 1]; if (!Number.isFinite(next) || (k.rising[i] && t.x[j + 1] - x > k.pause[i])) { g.lineTo(px + 0.01, py); } }
      up = true;
    }
    g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
  });
  // Where nothing arrived, say so instead of leaving a hole to guess about.
  if (c.x.kind === 'time') { const t = c.traces.findIndex((x, i) => !x.dots && k.pause[i] < Infinity); if (t >= 0) { const x = c.traces[t].x, [s, e] = part[t], dim = env.ink('hsl(var(--muted-fg))'); g.fillStyle = dim; g.textAlign = 'center'; let words = 0; for (let j = s + 1; j < e && words < 40; j++) { if (x[j] - x[j - 1] <= k.pause[t]) continue; const p = X(x[j - 1]), q = X(x[j]); if (q - p < 66) continue; g.fillText(q - p > 160 ? `No signal for ${formatDuration(x[j] - x[j - 1])}` : 'No signal', (Math.max(p, b.left) + Math.min(q, b.right)) / 2, (b.top + b.bottom) / 2); words++; } } }
  for (const l of c.levels ?? []) { const y = Math.round(Y(l.y)) + 0.5; if (y < b.top - 2 || y > b.bottom + 1) continue; g.strokeStyle = toneOf(l.tone, env); g.setLineDash(l.label ? [5, 4] : []); g.lineWidth = 1; g.beginPath(); g.moveTo(b.left, y); g.lineTo(b.right, y); g.stroke(); g.setLineDash([]); if (l.label) { g.fillStyle = env.ink('hsl(var(--fg))'); g.textAlign = 'right'; halo(g, l.label, b.right - 4, y < b.top + 14 ? y + 12 : y - 4, env); } }
  /* The first marks matter most, so they are named first. A name that would cross another name or line is left to the pointer. */
  const marks = (c.marks ?? []).map(m => ({ m, x: X(m.x) })).filter(q => q.x >= b.left - 1 && q.x <= b.right + 1), taken: Array<{ row: number; from: number; to: number }> = [];
  g.lineWidth = 1; g.setLineDash([3, 3]); for (const { m, x } of marks) { g.strokeStyle = toneOf(m.tone, env); g.globalAlpha = 0.5; g.beginPath(); g.moveTo(x, b.top); g.lineTo(x, b.bottom); g.stroke(); } g.setLineDash([]); g.globalAlpha = 1;
  marks.forEach(({ m, x }, n) => {
    if (!m.label) return; const w = g.measureText(m.label).width, spots = [0, 1].flatMap(row => [{ row, from: x + 4, to: x + 4 + w }, { row, from: x - 4 - w, to: x - 4 }]).filter(q => q.from >= b.left && q.to <= b.right && !taken.some(t => t.row === q.row && t.from < q.to + 8 && t.to > q.from - 8));
    const spot = spots.find(q => !marks.some((o, k) => k !== n && o.x > q.from - 3 && o.x < q.to + 3)) ?? (n ? undefined : spots[0]); if (!spot) return;
    taken.push(spot); g.fillStyle = env.ink('hsl(var(--fg))'); g.textAlign = 'left'; halo(g, m.label, spot.from, b.top + 10 + spot.row * 14, env);
  });
  g.restore();

  const span = win.to - win.from, yspan = y1 - y0;
  const hit = (px: number, py: number): Tip | null => {
    if (px < b.left - 6 || px > b.right + 6 || py < b.top - 6 || py > b.bottom + 6) return null;
    const mark = c.marks?.find(m => m.label && Math.abs(X(m.x) - px) < 5);
    const dots = c.traces.findIndex((t, i) => t.dots && !k.rising[i]);
    if (dots >= 0) {
      const t = c.traces[dots]; let near = -1, far = 26 ** 2; for (let j = 0; j < t.x.length; j++) { const d = (X(t.x[j]) - px) ** 2 + (Y(t.y[j]) - py) ** 2; if (d < far) { far = d; near = j; } }
      return near < 0 ? null : { x: X(t.x[near]), y: Y(t.y[near]), head: sayX(c.x, t.x[near], env.tz, span), rows: [{ color: inks[dots], name: c.y.label, text: `${formatValue(t.y[near], yspan / 20)}${c.y.unit ? ` ${c.y.unit}` : ''}` }] };
    }
    const v = (f === Math.log10 ? 10 ** (a + ((px - b.left) / wide) * (z - a)) : a + ((px - b.left) / wide) * (z - a)); let at: number | null = null;
    const found = c.traces.map((t, i) => { if (!k.rising[i] || !t.x.length) return null; let j = first(t.x, v); if (j > 0 && (j === t.x.length || Math.abs(f(t.x[j - 1]) - f(v)) < Math.abs(f(t.x[j]) - f(v)))) j--; return Math.abs(X(t.x[j]) - px) > 30 || !Number.isFinite(t.y[j]) ? null : { t, i, j }; }).filter((q): q is NonNullable<typeof q> => !!q);
    for (const q of found) if (at === null || Math.abs(X(q.t.x[q.j]) - px) < Math.abs(X(at) - px)) at = q.t.x[q.j];
    if (at === null) return mark ? { x: X(mark.x), y: py, head: mark.label, rows: [] } : null;
    const rows = found.filter(q => Math.abs(X(q.t.x[q.j]) - X(at!)) < 8).slice(0, 10).map(q => ({ color: inks[q.i], name: q.t.name, text: `${formatValue(q.t.y[q.j], yspan / 20)}${c.y.unit ? ` ${c.y.unit}` : ''}${q.t.lo && q.t.hi ? ` (${formatValue(q.t.lo[q.j], yspan / 20)} to ${formatValue(q.t.hi[q.j], yspan / 20)})` : ''}` }));
    return { x: X(at), y: Y(found[0].t.y[found[0].j]), head: `${sayX(c.x, at, env.tz, span)}${mark ? `, ${mark.label}` : ''}`, rows, at: c.x.kind === 'time' ? at : undefined };
  };
  return { ...b, full: k.full, win, scale: f === Math.log10 ? 'log' : 'line', zooms: true, hit };
}
function halo(g: CanvasRenderingContext2D, text: string, x: number, y: number, env: Env) { g.save(); g.strokeStyle = env.ink('hsl(var(--bg))'); g.lineWidth = 3; g.setLineDash([]); g.strokeText(text, x, y); g.restore(); g.fillText(text, x, y); }

function bars(g: CanvasRenderingContext2D, W: number, H: number, c: Extract<Chart, { type: 'bars' }>, env: Env): Geo {
  const b = frame(W, H, 58, c.x.label ? 40 : 24), n = c.edges ? c.edges.length - 1 : c.labels!.length, wide = b.right - b.left, inks = colorsOf(c);
  let lo = 0, hi = 0; for (const s of c.sets) for (const v of s.y) { if (v < lo) lo = v; if (v > hi) hi = v; } for (const l of c.levels ?? []) if (l.y < hi * 2) hi = Math.max(hi, l.y); for (const v of c.curve?.y ?? []) if (v > hi) hi = v; if (hi === lo) hi = 1;
  const y1 = hi + (hi - lo) * 0.06, y0 = lo < 0 ? lo - (hi - lo) * 0.06 : 0, Y = (v: number) => b.bottom - ((v - y0) / (y1 - y0)) * (b.bottom - b.top), e = c.edges, X = e ? (v: number) => b.left + ((v - e[0]) / (e[n] - e[0] || 1)) * wide : (v: number) => b.left + ((v + 0.5) / n) * wide;
  const win = e ? { from: e[0], to: e[n] } : { from: 0, to: n };
  axes(g, b, e ? c.x : { label: c.x.label, unit: c.x.unit, kind: 'none' }, c.y, win, X, { from: y0, to: y1 }, Y, env);
  if (!e) { g.save(); g.fillStyle = env.ink('hsl(var(--muted-fg))'); g.textAlign = 'center'; let end = -Infinity; c.labels!.forEach((l, i) => { const w = g.measureText(l).width / 2, x = X(i); if (x - w > end + 8) { g.fillText(l, x, b.bottom + 16); end = x + w; } }); g.restore(); }
  const slot = wide / n, gap = slot > 8 ? 2 : slot > 3 ? 1 : 0, each = Math.min(e ? Infinity : 56, (slot - gap) / c.sets.length);
  c.sets.forEach((s, k) => { g.fillStyle = env.ink(inks[k]); s.y.forEach((v, i) => { if (!Number.isFinite(v) || !v) return; const x = b.left + slot * i + (slot - each * c.sets.length) / 2 + each * k, y = Y(Math.max(0, v)), h = Math.max(1, Math.abs(Y(v) - Y(0))), r = Math.min(4, each / 2, h); g.beginPath(); if (v > 0) g.roundRect(x, y, Math.max(1, each - (c.sets.length > 1 && each > 5 ? 2 : 0)), h, [r, r, 0, 0]); else g.roundRect(x, y, Math.max(1, each), h, [0, 0, r, r]); g.fill(); }); });
  if (c.curve && e) { g.strokeStyle = env.ink(inks[c.sets.length]); g.lineWidth = 2; g.beginPath(); c.curve.x.forEach((v, i) => g.lineTo(X(v), Y(c.curve!.y[i]))); g.stroke(); g.lineWidth = 1; }
  for (const l of c.levels ?? []) { const y = Y(l.y); if (y < b.top) continue; g.strokeStyle = toneOf(l.tone, env); g.setLineDash([5, 4]); g.beginPath(); g.moveTo(b.left, y); g.lineTo(b.right, y); g.stroke(); g.setLineDash([]); g.fillStyle = env.ink('hsl(var(--fg))'); g.textAlign = 'right'; halo(g, l.label, b.right - 4, y - 4, env); }
  return { ...b, full: win, win, scale: 'line', zooms: false, hit: (px, py) => {
    const i = Math.floor((px - b.left) / slot); if (i < 0 || i >= n || py < b.top - 6 || py > b.bottom + 6) return null; const span = e ? e[1] - e[0] : 1;
    return { x: b.left + slot * (i + 0.5), y: Y(Math.max(0, ...c.sets.map(s => s.y[i] || 0))), head: e ? `${formatValue(e[i], span)} to ${formatValue(e[i + 1], span)}${c.x.unit ? ` ${c.x.unit}` : ''}` : `${c.x.label === 'Day' ? '' : `${c.x.label} `}${c.labels![i]}`, rows: c.sets.map((s, k) => ({ color: inks[k], name: c.sets.length > 1 ? s.name : c.y.label, text: `${formatValue(s.y[i])}${c.y.unit ? ` ${c.y.unit}` : ''}` })) };
  } };
}

function heat(g: CanvasRenderingContext2D, W: number, H: number, c: Extract<Chart, { type: 'heat' }>, zoom: Win | null, env: Env): Geo {
  const nx = c.xs.length, ny = c.ys.length, names = !!c.xNames, longest = c.yNames ? Math.min(W * 0.3, 14 + Math.max(...c.yNames.map(s => g.measureText(s).width))) : 58, square = names && c.xNames === c.yNames;
  const label = names ? Math.max(...c.xNames!.map(s => g.measureText(s).width)) : 0, tilt = label > 30 && label > (W - longest - 14) / nx - 6, b = { ...frame(W, H, longest, names ? (tilt ? 78 : c.x.label ? 40 : 24) : 24), top: 34 }, wide = b.right - b.left, tall = b.bottom - b.top;
  const step = (v: number[]) => { const d = v.slice(1).map((x, i) => x - v[i]).sort((p, q) => p - q); return d[d.length >> 1] || 1; }, sx = names ? 1 : step(c.xs), full = names ? { from: -0.5, to: nx - 0.5 } : { from: c.xs[0] - sx / 2, to: c.xs[nx - 1] + sx / 2 }, win = names ? full : zoom ?? full;
  const y0 = c.yNames ? -0.5 : c.ys[0] - (c.ys[1] - c.ys[0] || 1) / 2, y1 = c.yNames ? ny - 0.5 : c.ys[ny - 1] + (c.ys[1] - c.ys[0] || 1) / 2;
  const X = (v: number) => b.left + ((v - win.from) / (win.to - win.from)) * wide, Y = (v: number) => (c.yNames ? b.top + ((v - y0) / (y1 - y0)) * tall : b.bottom - ((v - y0) / (y1 - y0)) * tall);
  let lo = Infinity, hi = -Infinity; for (const v of c.z) { if (v < lo) lo = v; if (v > hi) hi = v; } if (c.diverging) { hi = Math.max(Math.abs(lo), Math.abs(hi), c.label === 'Correlation' ? 1 : 0) || 1; lo = -hi; } if (!(hi > lo)) { lo = Number.isFinite(lo) ? lo - 0.5 : 0; hi = lo + 1; }
  const stops = c.diverging ? POLES[env.dark ? 'dark' : 'light'] : RAMP[env.dark ? 'dark' : 'light'], look = Array.from({ length: 256 }, (_, i) => mix(stops, i / 255));
  /** The column at a moment, or −1 where there was no signal. */
  const col = (v: number) => { if (names) return Math.min(nx - 1, Math.max(0, Math.round(v))); let j = first(c.xs, v); if (j > 0 && (j === nx || v - c.xs[j - 1] < c.xs[j] - v)) j--; return Math.abs(c.xs[j] - v) <= sx * 0.76 ? j : -1; };
  const ratio = g.getTransform().a || 1, pw = Math.max(1, Math.round(wide * ratio)), ph = Math.max(1, Math.round(tall * ratio));
  if (names) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const v = c.z[y * nx + x]; if (!Number.isFinite(v)) continue; const q = look[Math.round(((v - lo) / (hi - lo)) * 255)]; g.fillStyle = `rgb(${q})`; const w = wide / nx, h = tall / ny; g.fillRect(b.left + x * w + 1, b.top + y * h + 1, Math.max(1, w - 2), Math.max(1, h - 2)); if (c.write && w > 34 && h > 15) { g.fillStyle = 0.299 * q[0] + 0.587 * q[1] + 0.114 * q[2] > 140 ? '#111' : '#fff'; g.textAlign = 'center'; g.fillText(v.toFixed(2), b.left + (x + 0.5) * w, b.top + (y + 0.5) * h + 4); } }
  else {
    const pic = new ImageData(pw, ph), rows = Array.from({ length: ph }, (_, p) => { const v = y1 - ((p + 0.5) / ph) * (y1 - y0); let j = first(c.ys, v); if (j > 0 && (j === ny || v - c.ys[j - 1] < c.ys[j] - v)) j--; return Math.min(ny - 1, j); });
    // Columns narrower than a pixel share one: the strongest is kept, so a short event stays visible.
    for (let p = 0; p < pw; p++) { const va = win.from + (p / pw) * (win.to - win.from), vb = win.from + ((p + 1) / pw) * (win.to - win.from); let ja = first(c.xs, va), jb = first(c.xs, vb); if (jb <= ja) { ja = col((va + vb) / 2); if (ja < 0) continue; jb = ja + 1; } let seen = -1, q = look[0], some = false; for (let r = 0; r < ph; r++) { if (rows[r] !== seen) { seen = rows[r]; let v = -Infinity; for (let j = ja; j < jb; j++) { const u = c.z[seen * nx + j]; if (u > v) v = u; } some = v > -Infinity; if (some) q = look[Math.max(0, Math.min(255, Math.round(((v - lo) / (hi - lo)) * 255)))]; } if (!some) continue; const o = (r * pw + p) * 4; pic.data[o] = q[0]; pic.data[o + 1] = q[1]; pic.data[o + 2] = q[2]; pic.data[o + 3] = 255; } }
    const sheet = document.createElement('canvas'); sheet.width = pw; sheet.height = ph; sheet.getContext('2d')!.putImageData(pic, 0, 0); g.drawImage(sheet, b.left, b.top, wide, tall);
    if (c.x.kind === 'time') { g.fillStyle = env.ink('hsl(var(--muted-fg))'); g.textAlign = 'center'; for (let j = 1; j < nx; j++) if (c.xs[j] - c.xs[j - 1] > sx * 3) { const p = X(c.xs[j - 1]), q = X(c.xs[j]); if (q - p > 66 && q > b.left && p < b.right) g.fillText('No signal', (Math.max(p, b.left) + Math.min(q, b.right)) / 2, (b.top + b.bottom) / 2); } }
  }
  const dim = env.ink('hsl(var(--muted-fg))'); g.fillStyle = dim;
  if (names) { g.textAlign = 'center'; let end = -Infinity; c.xNames!.forEach((s, i) => { const x = X(i); if (tilt) { if (x < end + 12) return; end = x; g.save(); g.translate(x + 3, b.bottom + 10); g.rotate(-Math.PI / 5); g.textAlign = 'right'; g.fillText(cut(g, s, 92), 0, 0); g.restore(); } else { const w = g.measureText(s).width / 2; if (x - w > end + 4) { g.fillText(s, x, b.bottom + 16); end = x + w; } } }); if (c.x.label) { g.textAlign = 'right'; g.fillText(c.x.label, b.right, H - 6); } }
  axes(g, b, names ? { label: '', kind: 'none' } : c.x, c.yNames ? null : c.y, win, X, { from: y0, to: y1 }, Y, env, c.yNames ? thinOut(c.yNames.map((text, v) => ({ v, text })), Math.max(1, Math.floor(tall / 13))) : niceTicks(y0, y1, Math.max(2, Math.floor(tall / 46))).map(v => ({ v, text: formatValue(v) })));
  const kw = Math.min(150, wide * 0.4), kx = b.right - kw; for (let i = 0; i < kw; i++) { g.fillStyle = `rgb(${look[Math.round((i / kw) * 255)]})`; g.fillRect(kx + i, 17, 1.2, 7); }
  g.fillStyle = dim; g.textAlign = 'left'; g.fillText(formatValue(lo), kx, 12); g.textAlign = 'right'; g.fillText(`${formatValue(hi)}${c.unit ? ` ${c.unit}` : ''}`, b.right, 12); g.textAlign = 'right'; if (kx - 8 > 120) g.fillText(c.label, kx - 8, 24);
  return { ...b, full, win, scale: 'line', zooms: !names, hit: (px, py) => {
    if (px < b.left || px > b.right || py < b.top || py > b.bottom) return null; const x = col(win.from + ((px - b.left) / wide) * (win.to - win.from)); if (x < 0) return { x: px, y: py, head: 'No signal', rows: [] };
    let y: number; if (c.yNames) y = Math.min(ny - 1, Math.max(0, Math.floor(((py - b.top) / tall) * ny))); else { const v = y0 + ((b.bottom - py) / tall) * (y1 - y0); y = first(c.ys, v); if (y > 0 && (y === ny || v - c.ys[y - 1] < c.ys[y] - v)) y--; }
    const v = c.z[y * nx + x], head = names ? (square ? `${c.yNames![y]} and ${c.xNames![x]}` : `${c.yNames![y]} ${c.xNames![x]}${c.x.label.startsWith('Hour') ? ':00' : ''}`) : `${sayX(c.x, c.xs[x], env.tz, win.to - win.from)}, ${formatValue(c.ys[y])}${c.y.unit ? ` ${c.y.unit}` : ''}`;
    return { x: names ? X(x) : px, y: names ? Y(y) : py, head, rows: [{ name: c.label, text: Number.isFinite(v) ? `${formatValue(v)}${c.unit ? ` ${c.unit}` : ''}` : 'No readings' }], at: c.x.kind === 'time' ? c.xs[x] : undefined };
  } };
}

function ridge(g: CanvasRenderingContext2D, W: number, H: number, c: Extract<Chart, { type: 'ridge' }>, zoom: Win | null, env: Env): Geo {
  const by = Math.max(1, Math.ceil(c.rows.length / 48)), rows = by > 1 ? Array.from({ length: Math.ceil(c.rows.length / by) }, (_, i) => c.rows[Math.min(c.rows.length - 1, i * by)]) : c.rows, n = rows.length, b = frame(W, H, 14), skew = Math.min(90, W * 0.12), bg = env.ink('hsl(var(--bg))');
  const full = { from: c.xs[0], to: c.xs[c.xs.length - 1] }, win = zoom ?? full, wide = b.right - b.left - skew - 74, tall = b.bottom - b.top, height = tall * 0.38, s = Math.max(0, first(c.xs, win.from)), e = Math.min(c.xs.length, first(c.xs, win.to) + 1); let hi = 0; for (const r of rows) for (let i = s; i < e; i++) if (r.y[i] > hi) hi = r.y[i];
  const off = (k: number) => ({ x: b.left + skew * (1 - k / Math.max(1, n - 1)), y: b.bottom - (tall - height) * (1 - k / Math.max(1, n - 1)) }), X = (v: number) => ((v - win.from) / (win.to - win.from)) * wide, stops = RAMP[env.dark ? 'dark' : 'light'], per = Math.max(1, Math.floor((e - s) / (wide * 1.5)));
  rows.forEach((r, k) => { const o = off(k); g.beginPath(); g.moveTo(o.x, o.y); for (let i = s; i < e; i += per) { let v = 0; for (let j = i; j < Math.min(e, i + per); j++) if (r.y[j] > v) v = r.y[j]; g.lineTo(o.x + X(c.xs[i]), o.y - (v / (hi || 1)) * height); } g.lineTo(o.x + wide, o.y); g.fillStyle = bg; g.globalAlpha = 0.86; g.fill(); g.globalAlpha = 1; g.strokeStyle = `rgb(${mix(stops, 0.3 + 0.62 * (k / Math.max(1, n - 1)))})`; g.lineWidth = 1.3; g.stroke(); });
  g.fillStyle = env.ink('hsl(var(--muted-fg))'); const front = off(n - 1), span = rows[n - 1].t - rows[0].t; g.textAlign = 'center'; for (const t of ticksOf(c.x, win, wide, env.tz)) g.fillText(t.text, front.x + X(t.v), b.bottom + 16);
  g.textAlign = 'left'; for (const k of n > 1 ? [0, n >> 1, n - 1] : [0]) { const o = off(k), t = formatMoment(rows[k].t, env.tz, exactly(span)); g.fillText(cut(g, t.replace(/^\w+ /, ''), W - o.x - wide - 8), o.x + wide + 6, o.y + 3); }
  g.fillText(nameOf(c.x), front.x, b.bottom + 32); g.fillText(`${c.label}, highest ${formatValue(hi)}${c.unit ? ` ${c.unit}` : ''}`, 4, 12);
  return { ...b, right: b.left + wide, full, win, scale: 'line', zooms: true, hit: (px, py) => {
    let k = -1, far = 1e9; for (let i = 0; i < n; i++) { const o = off(i), v = win.from + ((px - o.x) / wide) * (win.to - win.from); if (v < win.from || v > win.to) continue; const y = rows[i].y[Math.min(c.xs.length - 1, first(c.xs, v))], d = Math.abs(o.y - (y / (hi || 1)) * height - py); if (d < far) { far = d; k = i; } }
    if (k < 0 || far > 24) return null; const o = off(k), j = Math.min(c.xs.length - 1, first(c.xs, win.from + ((px - o.x) / wide) * (win.to - win.from)));
    return { x: px, y: o.y - (rows[k].y[j] / (hi || 1)) * height, head: formatMoment(rows[k].t, env.tz, exactly(span)), rows: [{ name: sayX(c.x, c.xs[j], env.tz, win.to - win.from), text: `${formatValue(rows[k].y[j])}${c.unit ? ` ${c.unit}` : ''}` }], at: rows[k].t };
  } };
}

function cloud(g: CanvasRenderingContext2D, W: number, H: number, c: Extract<Chart, { type: 'cloud' }>, env: Env): Geo {
  const n = c.points.length / 3, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < c.points.length; i++) { const v = c.points[i], k = i % 3; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  const inks = colorsOf(c).map(env.ink), size = Math.min(W, H) * 0.255 * (env.turn.near ?? 1), ca = Math.cos(env.turn.a), sa = Math.sin(env.turn.a), cb = Math.cos(env.turn.b), sb = Math.sin(env.turn.b), at = (p: number[]) => { const x = p[0] * ca - p[1] * sa, y = p[0] * sa + p[1] * ca, up = p[2] * cb - y * sb, deep = p[2] * sb + y * cb, s = 4.2 / (4.2 + deep); return { x: W / 2 + x * size * s, y: H / 2 - up * size * s, deep, s }; }, unit = (i: number) => [0, 1, 2].map(k => ((c.points[i * 3 + k] - lo[k]) / (hi[k] - lo[k] || 1)) * 2 - 1);
  g.strokeStyle = env.ink('hsl(var(--border-strong))'); g.lineWidth = 1; g.globalAlpha = 0.7; for (let a = 0; a < 8; a++) for (let k = 0; k < 3; k++) if (!(a >> k & 1)) { const p = [0, 1, 2].map(q => (a >> q & 1 ? 1 : -1)), q = [...p]; q[k] = 1; const u = at(p), v = at(q); g.beginPath(); g.moveTo(u.x, u.y); g.lineTo(v.x, v.y); g.stroke(); } g.globalAlpha = 1;
  const odd = new Set(c.odd), list = Array.from({ length: n }, (_, i) => ({ i, ...at(unit(i)) })).filter(p => Number.isFinite(p.x)).sort((p, q) => q.deep - p.deep), stops = RAMP[env.dark ? 'dark' : 'light'], r = n > 3000 ? 1.8 : n > 500 ? 2.8 : 4;
  for (const p of list) { g.fillStyle = c.groups ? inks[c.groups.of[p.i]] : `rgb(${mix(stops, 0.25 + (0.75 * p.i) / Math.max(1, n - 1))})`; g.beginPath(); g.arc(p.x, p.y, r * p.s, 0, 7); g.fill(); if (odd.has(p.i)) { g.strokeStyle = env.ink(TONE.bad); g.lineWidth = 1.6; g.beginPath(); g.arc(p.x, p.y, r * p.s + 3.5, 0, 7); g.stroke(); } }
  g.fillStyle = env.ink('hsl(var(--fg))'); g.textAlign = 'center'; c.axes.forEach((name, k) => { const p = [-1, -1, -1]; p[k] = 0; const q = at(p), away = Math.hypot(q.x - W / 2, q.y - H / 2) || 1, t = cut(g, name, W * 0.34), w = g.measureText(t).width / 2; halo(g, t, Math.min(W - w - 4, Math.max(w + 4, q.x + ((q.x - W / 2) / away) * 22)), Math.min(H - 6, Math.max(12, q.y + ((q.y - H / 2) / away) * 16 + 4)), env); });
  const span = c.times[n - 1] - c.times[0]; const full = { from: 0, to: 1 };
  return { left: 0, right: W, top: 0, bottom: H, full, win: full, scale: 'line', zooms: false, hit: (px, py) => { let best: (typeof list)[number] | null = null, far = 14 ** 2; for (const p of list) { const d = (p.x - px) ** 2 + (p.y - py) ** 2; if (d <= far) { far = d; best = p; } } if (!best) return null; const i = best.i; return { x: best.x, y: best.y, head: `${formatMoment(c.times[i], env.tz, exactly(span))}${odd.has(i) ? ', unusual' : ''}`, dot: i, rows: c.axes.map((name, k) => ({ name, text: formatValue(c.points[i * 3 + k]) })), at: c.times[i] }; } };
}
