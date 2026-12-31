import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { spreadLabels, useWidth, type ChartMarker } from '@/components/charts/LineChart';
import { DAY, HOUR, MINUTE, exactly, formatDuration, formatMoment, formatTick, formatValue, niceTicks, silences, silenceWords, timeTicks, breaksAt } from '@/components/charts/time';
import { elapsed } from './runs';
import { lastBefore, pickLevel, type Piece, type PointStore } from './tiles';
import type { TimeView } from './view';

export interface TimeLine {
  id: string; device: string; field: string; label: string; unit: string; color: string; dash?: string;
  /** Sent as blocks of fast samples: the time between blocks is a pause, not a lost signal. */
  fast?: boolean;
  /** In a comparison: the moment this run began, and how long it lasted. The axis then counts from zero. */
  start?: number; length?: number;
}
export interface TimeArea { from: number; to: number; label: string }

const PAD = { top: 14, left: 52, right: 16 }, GAP = 16;
export const ELAPSED = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 30_000, MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 90 * DAY];

/** The scrolling graph. Drawn on a canvas, so it keeps up with a finger while many lines are on screen. */
export function Timeline({ lines, view, store, height, tz, normalize = false, area = false, markers = [], areas = [], front = null, beside = null, select = false, focus = null, onSelect, onPick, showXAxis = true, names = true, runs = false, label }: {
  lines: TimeLine[]; view: TimeView; store: PointStore; height: number; tz: string;
  normalize?: boolean; area?: boolean; markers?: ChartMarker[]; areas?: TimeArea[];
  /** Line to keep forward, by id. */
  front?: string | null; /** The line the front one is compared with. It steps back less than the others. */ beside?: string | null;
  /** Dragging marks a stretch instead of scrolling. Holding Shift does the same. */
  select?: boolean; onSelect?: (from: number, to: number) => void;
  /** A line was clicked, not dragged. */ onPick?: (id: string) => void;
  /** The chosen part. Its edges can always be dragged; while marking, the whole of it can be moved. */
  focus?: { from: number; to: number } | null;
  showXAxis?: boolean; names?: boolean; runs?: boolean; label: string;
}) {
  const wrap = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), probe = useRef<HTMLSpanElement>(null);
  const width = useWidth(wrap);
  const named = names && lines.length > 1 && width >= 560 && lines.length * GAP <= height - 40;
  const chars = Math.min(24, Math.max(4, ...lines.map(l => l.label.length)));
  const right = named ? Math.round(chars * 6.6 + 30) : PAD.right;
  const innerW = Math.max(1, width - PAD.left - right), innerH = height - PAD.top - (showXAxis ? 26 : 8);

  const s = useRef({ y0: NaN, y1: NaN, request: 0, level: 0, levelAt: 0, from: 0, to: 0, movedAt: -Infinity, rest: 0, inks: new Map<string, string>(), near: null as string | null, close: null as string | null, tip: '', pointerY: null as number | null, drag: null as null | { from: number; to: number; fresh?: boolean; held?: { at: number; from: number; to: number } } });
  const [tip, setTip] = useState<{ t: number; x: number; rows: Array<{ line: TimeLine; v: number; lo: number; hi: number; range: number; at: number }>; note: string } | null>(null);

  // Everything the drawing needs, always the newest, without tearing down the listeners.
  const now = useRef({ lines, normalize, area, markers, areas, front, beside, focus, width, height, innerW, innerH, named, chars, tz, showXAxis, runs });
  now.current = { lines, normalize, area, markers, areas, front, beside, focus, width, height, innerW, innerH, named, chars, tz, showXAxis, runs };

  const ink = (c: string) => {
    let known = s.current.inks.get(c);
    if (!known && probe.current) { probe.current.style.color = ''; probe.current.style.color = c; known = getComputedStyle(probe.current).color; s.current.inks.set(c, known); }
    return known ?? '#888';
  };

  const draw = () => {
    const el = canvas.current, p = now.current, m = s.current; m.request = 0;
    if (!el || p.width < 10) return;
    const { from, to } = view, W = p.width, H = p.height, dpr = Math.min(3, devicePixelRatio || 1);
    if (el.width !== Math.round(W * dpr) || el.height !== Math.round(H * dpr)) { el.width = Math.round(W * dpr); el.height = Math.round(H * dpr); }
    const g = el.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const X = (t: number) => PAD.left + ((t - from) / (to - from)) * p.innerW, base = PAD.top + p.innerH, edge = PAD.left + p.innerW;
    const fg = ink('hsl(var(--fg))'), dim = ink('hsl(var(--muted-fg))'), rule = ink('hsl(var(--border))'), strong = ink('hsl(var(--border-strong))'), hot = ink('hsl(var(--primary))');
    const font = getComputedStyle(el).fontFamily; g.font = `11px ${font}`;

    // Load what is on screen and one window to each side. While the zoom is still changing, wait for it to settle.
    const span = to - from, level = pickLevel(span, p.innerW), clock = performance.now();
    if (level !== m.level) { m.level = level; m.levelAt = clock; }
    const settling = view.moving && clock - m.levelAt < 120;
    if (!settling) {
      const by = new Map<string, { device: string; start: number; length: number; fields: string[] }>();
      for (const l of p.lines) { const k = `${l.device}|${l.start ?? ''}`, x = by.get(k); if (x) x.fields.push(l.field); else by.set(k, { device: l.device, start: l.start ?? 0, length: l.length ?? Infinity, fields: [l.field] }); }
      for (const b of by.values()) store.want(b.device, [...new Set(b.fields)], level, b.start + Math.max(from - span, p.runs ? 0 : view.min - span * 0.25), b.start + Math.min(to + span, b.length));
    }

    // Many lines take a computer without a strong graphics card too long to paint in full sixty times a second. While
    // they move they are drawn lighter: fewer points, no dashes. Everything is back the moment the graph stops.
    if (Math.abs(from - m.from) + Math.abs(to - m.to) > span * 0.0005) { m.movedAt = m.from ? clock : -Infinity; m.from = from; m.to = to; }
    const light = p.lines.length > 4 && clock - m.movedAt < 110, stride = light ? Math.max(1, Math.round((p.lines.length * span) / level / 1800)) : 1;
    if (light) { clearTimeout(m.rest); m.rest = window.setTimeout(again, 120); }

    /* readings, and the scale they need */
    const single = p.lines.length === 1;
    const parts = p.lines.map(l => {
      const o = l.start ?? 0, piece: Piece = store.points(l.device, l.field, level, o + from, o + Math.min(to, l.length ?? Infinity)), pts = piece.points;
      const stop = o + (l.length ?? Infinity), begin = l.start ?? -Infinity;
      let a = Math.max(0, lastBefore(pts, o + from)), b = Math.min(pts.length - 1, lastBefore(pts, o + to) + 1);
      while (a <= b && pts[a][0] < begin) a++; while (b >= a && pts[b][0] > stop) b--;
      let lo = Infinity, hi = -Infinity;
      for (let i = a; i <= b; i++) { const q = pts[i]; if (q[0] < o + from || q[0] > o + to) continue; lo = Math.min(lo, single || l.fast ? q[2] : q[1]); hi = Math.max(hi, single || l.fast ? q[3] : q[1]); }
      const segs: Array<[number, number]> = []; let open = a;
      const quiet = l.fast ? piece.pause : piece.quiet, when = (i: number) => pts[i][0];
      for (let i = a + 1; i <= b; i++) if (l.fast ? pts[i][0] - pts[i - 1][0] > quiet : breaksAt(when, i, quiet, 0, pts.length - 1)) { segs.push([open, i - 1]); open = i; }
      if (b >= a) segs.push([open, b]);
      // Time that is still loading is not silence.
      const heard = [...segs.map(([i, j]) => [pts[i][0] - o, pts[j][0] - o] as [number, number]), ...piece.missing.map(([i, j]) => [i - o, j - o] as [number, number])];
      return { l, o, pts, a, b, lo, hi, piece, segs, heard, quiet };
    });
    let lo = Math.min(...parts.map(x => x.lo)), hi = Math.max(...parts.map(x => x.hi));
    const any = Number.isFinite(lo);
    if (p.normalize) { lo = 0; hi = 100; } else if (!any) { lo = Number.isNaN(m.y0) ? 0 : m.y0; hi = Number.isNaN(m.y1) ? 1 : m.y1; }
    else { const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1; lo = lo >= 0 && lo - pad < 0 ? 0 : lo - pad; hi += pad; }
    // The scale follows the readings gently instead of jumping at every new high.
    const calm = Number.isNaN(m.y0) || matchMedia('(prefers-reduced-motion: reduce)').matches, k = calm ? 1 : 0.22;
    m.y0 = calm ? lo : m.y0 + (lo - m.y0) * k; m.y1 = calm ? hi : m.y1 + (hi - m.y1) * k;
    const easing = Math.abs(m.y0 - lo) + Math.abs(m.y1 - hi) > (hi - lo) * 0.002; if (!easing) { m.y0 = lo; m.y1 = hi; }
    const y = (v: number) => PAD.top + (1 - (v - m.y0) / (m.y1 - m.y0 || 1)) * p.innerH;
    const yOf = (x: typeof parts[number]) => (v: number) => y(p.normalize ? (x.hi > x.lo ? ((v - x.lo) / (x.hi - x.lo)) * 100 : 50) : v);

    /* grid and axis */
    g.lineWidth = 1; g.textBaseline = 'middle'; g.textAlign = 'right';
    for (const v of niceTicks(m.y0, m.y1, Math.max(3, Math.floor(p.innerH / 48)))) {
      const at = Math.round(y(v)) + 0.5; if (at < PAD.top - 2 || at > base + 1) continue;
      g.globalAlpha = 0.6; g.strokeStyle = rule; g.beginPath(); g.moveTo(PAD.left, at); g.lineTo(edge, at); g.stroke(); g.globalAlpha = 1;
      g.fillStyle = dim; g.fillText(p.normalize ? `${v}%` : formatValue(v, m.y1 - m.y0), PAD.left - 10, at);
    }
    g.strokeStyle = strong; g.beginPath(); g.moveTo(PAD.left, base + 0.5); g.lineTo(edge, base + 0.5); g.stroke();
    if (p.showXAxis) {
      g.textAlign = 'center'; g.fillStyle = dim; const most = Math.max(2, Math.floor(p.innerW / 84));
      const put = (t: number, text: string) => { const x = X(t); if (x > PAD.left + 14 && x < edge - 10) g.fillText(text, x, base + 15); };
      if (p.runs) { const step = ELAPSED.find(e => span / e <= most) ?? 90 * DAY; for (let t = Math.ceil(from / step) * step; t <= to; t += step) if (t >= 0) put(t, elapsed(t)); }
      else { const { ticks, step } = timeTicks(from, to, p.tz, most); for (const t of ticks) put(t, formatTick(t, step, p.tz)); }
    }

    g.save(); g.beginPath(); g.rect(PAD.left, PAD.top - 6, p.innerW, p.innerH + 12); g.clip();
    for (const r of p.areas) if (r.to > from && r.from < to) {
      const a = Math.max(PAD.left, X(r.from)), b = X(r.to);
      g.fillStyle = hot; g.globalAlpha = 0.07; g.fillRect(a, PAD.top, b - a, p.innerH); g.globalAlpha = 1;
      g.fillRect(X(r.from), PAD.top, 1.5, p.innerH); g.fillRect(b - 1.5, PAD.top, 1.5, p.innerH);
      g.textAlign = 'left'; if (b - a > 50) g.fillText(r.label, a + 7, PAD.top + 9, b - a - 12);
    }
    /* time in which nothing arrived */
    const last = Math.min(to, p.runs ? Math.max(...p.lines.map(l => l.length ?? 0)) : Date.now()), begin = p.runs ? Math.max(from, 0) : from, word = p.lines.every(l => l.fast) ? 'samples' : 'signal';
    for (const q of silences(parts, begin, last)) {
      const a = Math.max(PAD.left, X(q.from)), b = Math.min(edge, X(q.to)); if (b <= a) continue;
      g.fillStyle = fg; g.globalAlpha = 0.04; g.fillRect(a, PAD.top, b - a, p.innerH); g.globalAlpha = 1;
      const words = silenceWords(p.runs && q.open ? { from: q.from, to: q.to } : q, b - a, p.innerH, p.tz, word); if (!words) continue;
      g.save(); g.translate((a + b) / 2, PAD.top + p.innerH / 2); if (words.upright) g.rotate(-Math.PI / 2);
      g.fillStyle = dim; g.textAlign = 'center'; g.fillText(q.open === 'start' && !p.runs && q.to > view.min + Math.min(MINUTE, view.least) ? `No ${word}` : words.text, 0, 0); g.restore();
    }
    /* time that is still loading */
    const holes = parts.filter(x => !x.piece.idle).flatMap(x => x.piece.missing.map(([a, b]) => [Math.max(from, a - x.o), Math.min(to, b - x.o, x.l.length ?? Infinity)] as const)).filter(([a, b]) => b > a);
    if (holes.length) {
      const a = X(Math.max(Math.min(...holes.map(h => h[0])), p.runs ? 0 : view.min)), b = X(Math.max(...holes.map(h => h[1])));
      if (b - a > 2) {
        g.fillStyle = fg; g.globalAlpha = 0.045; g.fillRect(a, PAD.top, b - a, p.innerH); g.globalAlpha = 1;
        // Words only where there is nothing else to look at: they must not cover readings while scrolling.
        if (b - a > p.innerW * 0.9 || parts.some(x => x.piece.failed)) { g.fillStyle = dim; g.textAlign = 'center'; g.fillText(parts.some(x => x.piece.failed) ? 'Could not load this part. Trying again' : 'Loading readings', (Math.max(a, PAD.left) + Math.min(b, edge)) / 2, PAD.top + p.innerH / 2); }
      }
    }

    /* the line nearest the pointer, or the pinned one, comes forward */
    const c = view.cursor, reach = Math.max(span / 40, level * 1.5);
    const read = parts.map(x => {
      if (c == null) return null;
      const t = c + x.o; let i = lastBefore(x.pts, t); if (i < x.b && x.pts[i + 1] && (i < 0 || x.pts[i + 1][0] - t < t - x.pts[i][0])) i++;
      const q = x.pts[i]; if (!q || i < x.a || i > x.b || Math.abs(q[0] - t) > reach || q[0] - x.o < from || q[0] - x.o > to) return null;
      return { q, x: X(q[0] - x.o), y: yOf(x)(q[1]) };
    });
    m.close = null;
    if (p.lines.length > 1 && m.pointerY != null) { let best = 18; read.forEach((r, i) => { if (r && Math.abs(r.y - m.pointerY!) < best) { best = Math.abs(r.y - m.pointerY!); m.close = p.lines[i].id; } }); }
    const lead = p.lines.length > 1 ? p.front ?? m.close : null;

    for (const x of parts) {
      const Y = yOf(x), color = ink(x.l.color), ahead = lead === x.l.id;
      g.globalAlpha = !lead || ahead ? 1 : p.beside === x.l.id && lead === p.front ? 0.5 : 0.16; g.strokeStyle = g.fillStyle = color;
      for (const [a, b] of x.segs) {
        if (a === b) { g.beginPath(); g.arc(X(x.pts[a][0] - x.o), Y(x.pts[a][1]), 3, 0, 7); g.fill(); continue; }
        // The average of a wave is a flat line, so a fast sensor is drawn by its height until single samples fit on screen.
        const wave = !!x.l.fast && x.pts[a][3] > x.pts[a][2];
        if (single || ahead || wave) { // lowest to highest inside each point
          const keep = g.globalAlpha; g.globalAlpha = wave ? keep * 0.6 : 0.18; g.beginPath();
          for (let i = a; i <= b; i++) g.lineTo(X(x.pts[i][0] - x.o), Y(x.pts[i][3])); for (let i = b; i >= a; i--) g.lineTo(X(x.pts[i][0] - x.o), Y(x.pts[i][2]));
          g.fill(); g.globalAlpha = keep;
        }
        if (wave) continue;
        // Skipped points are chosen by their time, not their place on screen, so the shape holds still while it moves.
        g.beginPath(); for (let i = a; i <= b; i++) if (stride === 1 || i === a || i === b || Math.round(x.pts[i][0] / level) % stride === 0) g.lineTo(X(x.pts[i][0] - x.o), Y(x.pts[i][1]));
        g.lineWidth = ahead ? 3 : 2; g.lineJoin = light ? 'bevel' : 'round'; g.lineCap = light ? 'butt' : 'round'; g.setLineDash(x.l.dash && !light ? x.l.dash.split(' ').map(Number) : []); g.stroke(); g.setLineDash([]);
        if (p.area) { const keep = g.globalAlpha; g.globalAlpha = keep * 0.1; g.lineTo(X(x.pts[b][0] - x.o), base); g.lineTo(X(x.pts[a][0] - x.o), base); g.fill(); g.globalAlpha = keep; }
      }
    }
    g.globalAlpha = 1;
    for (const k of p.markers) if (k.ts >= from && k.ts <= to) {
      const x = X(k.ts); g.strokeStyle = g.fillStyle = ink(`hsl(var(--${k.tone ?? 'warn'}))`); g.lineWidth = 1;
      g.globalAlpha = 0.45; g.beginPath(); g.moveTo(x, PAD.top); g.lineTo(x, base); g.stroke(); g.globalAlpha = 1;
      g.beginPath(); g.moveTo(x - 5, PAD.top - 4); g.lineTo(x + 5, PAD.top - 4); g.lineTo(x, PAD.top + 4); g.fill();
    }
    const chosen = m.drag ?? p.focus;
    if (chosen) { // the rest steps back, so the chosen part stands out without being painted over
      const t0 = Math.min(chosen.from, chosen.to), t1 = Math.max(chosen.from, chosen.to), a = Math.max(PAD.left, Math.min(edge, X(t0))), b = Math.max(PAD.left, Math.min(edge, X(t1)));
      g.fillStyle = ink('hsl(var(--bg))'); g.globalAlpha = 0.62; g.fillRect(PAD.left, PAD.top - 6, a - PAD.left, p.innerH + 6); g.fillRect(b, PAD.top - 6, edge - b, p.innerH + 6);
      g.fillStyle = hot; g.globalAlpha = 0.05; g.fillRect(a, PAD.top, b - a, p.innerH); g.globalAlpha = 1;
      for (const [t, x] of [[t0, X(t0)], [t1, X(t1)]]) if (t >= from && t <= to) { g.fillRect(x - 1, PAD.top, 2, p.innerH); g.beginPath(); g.roundRect(x - 4, PAD.top + p.innerH / 2 - 15, 8, 30, 2); g.fill(); g.fillStyle = ink('hsl(var(--bg))'); g.fillRect(x - 1.5, PAD.top + p.innerH / 2 - 6, 1, 12); g.fillRect(x + 0.5, PAD.top + p.innerH / 2 - 6, 1, 12); g.fillStyle = hot; }
      const words = formatDuration(t1 - t0), w = g.measureText(words).width + 14; if (b - a > w + 14) { const x = (a + b) / 2; g.fillRect(x - w / 2, PAD.top, w, 18); g.fillStyle = '#fff'; g.textAlign = 'center'; g.fillText(words, x, PAD.top + 9.5); }
    }
    const first = read.find(Boolean);
    if (c != null && c >= from && c <= to && !m.drag) {
      const x = first ? first.x : X(c);
      g.strokeStyle = fg; g.globalAlpha = 0.45; g.lineWidth = 1; g.beginPath(); g.moveTo(Math.round(x) + 0.5, PAD.top); g.lineTo(Math.round(x) + 0.5, base); g.stroke(); g.globalAlpha = 1;
      read.forEach((r, i) => { if (!r) return; g.globalAlpha = !lead || lead === p.lines[i].id ? 1 : 0.2; g.beginPath(); g.arc(r.x, r.y, 4.5, 0, 7); g.fillStyle = ink(p.lines[i].color); g.fill(); g.strokeStyle = ink('hsl(var(--surface))'); g.lineWidth = 2; g.stroke(); });
      g.globalAlpha = 1;
    }
    g.restore();

    if (p.named) {
      const ends = parts.map((x, i) => { let b = x.b; while (b >= x.a && x.pts[b][0] - x.o > to) b--; return b >= x.a ? { i, x: X(x.pts[b][0] - x.o), y: yOf(x)(x.pts[b][1]) } : null; }).filter((e): e is { i: number; x: number; y: number } => !!e);
      const at = spreadLabels(ends.map(e => e.y), GAP, PAD.top + 4, base - 4);
      g.textAlign = 'left';
      ends.forEach((e, n) => {
        const l = p.lines[e.i]; g.globalAlpha = !lead || lead === l.id ? 1 : 0.25; g.strokeStyle = g.fillStyle = ink(l.color); g.lineWidth = 1.5;
        if (edge - e.x < 60) { g.beginPath(); g.moveTo(e.x, e.y); g.lineTo(edge + 6, at[n]); g.lineTo(edge + 14, at[n]); g.stroke(); }
        g.beginPath(); g.arc(edge + 16, at[n], 3.5, 0, 7); g.fill();
        g.fillStyle = fg; g.font = `${lead === l.id ? '600 ' : ''}12px ${font}`; g.fillText(l.label.length > p.chars ? `${l.label.slice(0, p.chars - 1)}…` : l.label, edge + 24, at[n]);
      });
      g.globalAlpha = 1;
    }

    // Drawing again must not make React draw again, or the two would keep each other busy.
    const same = c == null || m.drag ? '' : `${c}|${from}|${to}|${lead}|${store.version}|${W}|${p.lines.map(l => l.id + l.color)}`;
    const news = same !== m.tip; m.tip = same;
    const silent = c == null ? [] : parts.filter((x, i) => !read[i] && silences([x], begin, last).some(q => c > q.from && c < q.to)).map(x => x.l.label);
    if (news && (c == null || m.drag || !(first || silent.length || p.markers.length))) setTip(null);
    else if (news && c != null) {
      const here = p.markers.filter(k => Math.abs(k.ts - c) <= span / 80).slice(0, 3).map(k => k.label);
      if (silent.length) here.unshift(silent.length === parts.length ? `No ${word}` : `No ${word}: ${silent.slice(0, 3).join(', ')}${silent.length > 3 ? ` and ${silent.length - 3} more` : ''}`);
      const order = parts.map((x, i) => ({ x, r: read[i] })).filter(o => o.r).sort((a, b) => a.r!.y - b.r!.y);
      const shown = lead && order.length > 8 ? [...order.filter(o => o.x.l.id === lead), ...order.filter(o => o.x.l.id !== lead)].slice(0, 8) : order;
      setTip(order.length || here.length ? { t: first ? first.q[0] - parts[read.indexOf(first)].o : c, x: first ? first.x : X(c), note: here.join('. '), rows: shown.map(({ x, r }) => ({ line: x.l, v: r!.q[1], lo: r!.q[2], hi: r!.q[3], range: x.hi - x.lo, at: r!.q[0] })) } : null);
    }
    m.near = lead;
    if (easing) again(); else if (settling) setTimeout(again, 130);
  };
  const latest = useRef(draw); latest.current = draw;
  const again = () => { if (!s.current.request) s.current.request = requestAnimationFrame(() => latest.current()); };

  useEffect(() => { again(); });
  useEffect(() => {
    const stops = [view.subscribe(again), store.subscribe(again)];
    const theme = new MutationObserver(() => { s.current.inks.clear(); again(); }); theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    document.fonts?.ready.then(again);
    return () => { stops.forEach(f => f()); theme.disconnect(); cancelAnimationFrame(s.current.request); clearTimeout(s.current.rest); s.current.request = 0; };
  }, [view, store]);
  useEffect(() => { s.current.y0 = s.current.y1 = NaN; }, [normalize, lines.map(l => l.id).join()]);

  /* ── hands ── */
  const hands = useRef(new Map<number, { x: number; y: number }>());
  const hold = useRef<null | { x: number; from: number; to: number; moved: boolean; trail: Array<[number, number]>; gap: number }>(null);
  const timeAt = (clientX: number) => { const box = canvas.current!.getBoundingClientRect(); return view.from + ((Math.min(Math.max(clientX - box.left, PAD.left), PAD.left + innerW) - PAD.left) / innerW) * view.span; };
  const gapOf = () => { const [a, b] = [...hands.current.values()]; return Math.max(20, Math.abs(a.x - b.x)); };

  /** Which part of the chosen stretch is under the pointer. */
  const grip = (e: PointerEvent): 'from' | 'to' | 'all' | null => {
    if (!focus || !onSelect) return null; const x = e.clientX - canvas.current!.getBoundingClientRect().left, at = (t: number) => PAD.left + ((t - view.from) / view.span) * innerW, near = e.pointerType === 'touch' ? 18 : 8, a = Math.abs(x - at(focus.from)), b = Math.abs(x - at(focus.to));
    return Math.min(a, b) <= near ? (a < b ? 'from' : 'to') : select && x > at(focus.from) && x < at(focus.to) ? 'all' : null;
  };
  const down = (e: PointerEvent) => {
    if (e.button) return;
    view.halt(); hands.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.current!.setPointerCapture(e.pointerId);
    if (hands.current.size === 2) { s.current.drag = null; hold.current = { x: 0, from: view.from, to: view.to, moved: true, trail: [], gap: gapOf() }; return; }
    const held = e.shiftKey ? null : grip(e), t = timeAt(e.clientX);
    if (held && focus) { s.current.drag = held === 'all' ? { ...focus, held: { at: t, ...focus } } : { from: held === 'from' ? focus.to : focus.from, to: t }; return again(); }
    if (onSelect && (select || e.shiftKey)) { s.current.drag = { from: t, to: t, fresh: true }; return again(); }
    hold.current = { x: e.clientX, from: view.from, to: view.to, moved: false, trail: [[performance.now(), e.clientX]], gap: 0 };
  };
  const move = (e: PointerEvent) => {
    if (hands.current.has(e.pointerId)) hands.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const h = hold.current;
    const g = s.current.drag;
    if (g) { const t = timeAt(e.clientX); if (g.held) { g.from = g.held.from + t - g.held.at; g.to = g.held.to + t - g.held.at; } else g.to = t; return again(); }
    if (!h) { const over = grip(e); canvas.current!.style.cursor = over === 'all' ? 'move' : over ? 'ew-resize' : onPick && s.current.close ? 'pointer' : ''; }
    if (h?.gap && hands.current.size === 2) {
      const [a, b] = [...hands.current.values()], span = (h.to - h.from) * (h.gap / gapOf()), box = canvas.current!.getBoundingClientRect(), share = ((a.x + b.x) / 2 - box.left - PAD.left) / innerW, mid = h.from + share * (h.to - h.from);
      return view.set(mid - share * span, mid + (1 - share) * span);
    }
    if (h && !h.gap) {
      const dx = e.clientX - h.x;
      if (!h.moved && Math.abs(dx) < 4) return;
      h.moved = true; view.cursor = null; h.trail.push([performance.now(), e.clientX]); if (h.trail.length > 6) h.trail.shift();
      const by = (-dx / innerW) * (h.to - h.from); return view.set(h.from + by, h.to + by);
    }
    s.current.pointerY = e.clientY - canvas.current!.getBoundingClientRect().top; view.cursor = NaN; view.point(timeAt(e.clientX));
  };
  const up = (e: PointerEvent) => {
    hands.current.delete(e.pointerId); const d = s.current.drag, h = hold.current;
    if (d) { s.current.drag = null; again(); if (Math.abs(d.to - d.from) > view.span * (d.fresh ? 0.01 : 0.002) || d.held) onSelect?.(Math.min(d.from, d.to), Math.max(d.from, d.to)); else if (s.current.close) onPick?.(s.current.close); return; }
    if (hands.current.size) { const [rest] = hands.current.values(); hold.current = { x: rest.x, from: view.from, to: view.to, moved: true, trail: [[performance.now(), rest.x]], gap: 0 }; return; }
    hold.current = null; if (!h) return;
    if (!h.moved) { if (s.current.close) onPick?.(s.current.close); s.current.pointerY = null; return view.point(timeAt(e.clientX)); }
    const [t0, x0] = h.trail[0] ?? [0, 0], [t1, x1] = h.trail[h.trail.length - 1] ?? [0, 0];
    view.roll(t1 - t0 > 5 && performance.now() - t1 < 60 ? (-(x1 - x0) / (t1 - t0) / innerW) * view.span : 0);
  };
  const leave = () => { if (hands.current.size) return; s.current.pointerY = null; view.point(null); };

  // Sideways scrolls the time, pinch or Ctrl zooms, and up and down still scrolls the page.
  useEffect(() => {
    const el = canvas.current; if (!el) return;
    const wheel = (e: WheelEvent) => {
      const unit = e.deltaMode === 1 ? 16 : 1;
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); view.halt(); view.zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY * unit)) * 0.008), view.live && e.deltaY > 0 ? view.to : timeAt(e.clientX)); }
      else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { e.preventDefault(); view.halt(); view.pan((((e.deltaX || e.deltaY) * unit) / innerW) * view.span); }
    };
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel);
  }, [view, innerW]);

  const keys = (e: KeyboardEvent) => {
    const step = view.span * (e.shiftKey ? 0.5 : 0.1);
    const jobs: Record<string, () => void> = {
      ArrowLeft: () => view.go(view.from - step, view.to - step), ArrowRight: () => view.go(view.from + step, view.to + step),
      '+': () => view.zoom(0.7), '=': () => view.zoom(0.7), '-': () => view.zoom(1.4),
      Home: () => Number.isFinite(view.min) && view.go(view.min, view.min + view.span), End: () => view.go(view.max() - view.span, view.max()), Escape: () => view.point(null),
    };
    if (jobs[e.key]) { e.preventDefault(); jobs[e.key](); }
  };

  const leftSide = tip && tip.x > PAD.left + innerW * 0.6;
  return (
    <div ref={wrap} className="chart timeline" style={{ height, position: 'relative' }}>
      <span ref={probe} hidden />
      <canvas ref={canvas} tabIndex={0} role="img" aria-label={`${label}. Arrow keys scroll through time, plus and minus zoom.`} className={select ? 'is-selecting' : ''} style={{ width, height }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={e => { hands.current.delete(e.pointerId); hold.current = null; s.current.drag = null; again(); }} onPointerLeave={leave}
        onDoubleClick={e => { const t = timeAt(e.clientX), span = view.span / 2, share = (t - view.from) / view.span; view.go(t - share * span, t + (1 - share) * span); }} onKeyDown={keys} />
      {tip && (
        <div className="chart-tip" style={leftSide ? { right: width - tip.x + 14 } : { left: tip.x + 14 }}>
          <div className="chart-tip-time">{runs ? `${elapsed(tip.t)}${Math.abs(tip.t) < 1e-6 ? '' : ' into the run'}` : formatMoment(tip.t, tz, exactly(view.span))}</div>
          {tip.rows.map(r => (
            <div key={r.line.id} className={`chart-tip-row ${s.current.near === r.line.id ? 'is-front' : ''}`}>
              <span className="chart-key" style={{ background: r.line.color }} />
              <b>{formatValue(r.v, r.range)}{r.line.unit && <small> {r.line.unit}</small>}</b><span>{r.line.label}</span>
              {(lines.length < 3 || s.current.near === r.line.id) && r.lo !== r.hi && <em>{formatValue(r.lo, r.range)} to {formatValue(r.hi, r.range)}</em>}
              {runs && <em>{formatMoment(r.at, tz)}</em>}
            </div>
          ))}
          {tip.note && <div className="chart-tip-note">{tip.note}</div>}
        </div>
      )}
    </div>
  );
}
