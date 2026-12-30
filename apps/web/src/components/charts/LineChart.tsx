import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import {
  formatDuration, formatMoment, formatTick, formatValue, nearest, niceTicks, silences, silenceWords, splitGaps, timeTicks, wallToUtc,
  HOUR, type Point,
} from './time';
import { dashes, distinctColors, seriesColor } from './colors';

export { seriesColor };

export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(entries => setWidth(Math.round(entries[0].contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

export interface ChartSeries {
  name: string;
  data: Array<{ ts: number | string; value: number | null; min?: number; max?: number }>;
  color?: string;
  unit?: string;
  /** The same field one period earlier, already shifted onto this window. */
  previous?: Point[];
}

export interface ChartMarker { ts: number; label: string; tone?: 'bad' | 'warn' | 'info' }

export interface LineChartProps {
  series: ChartSeries[];
  height?: number;
  showArea?: boolean;
  /** Draw every series as a percentage of its own range, to compare shapes across units. */
  normalize?: boolean;
  theme?: 'light' | 'dark';
  /** Set when `ts` holds the device's local clock digits instead of real time. */
  storedTz?: string;
  displayTz?: string;
  clockOffsetMin?: number;
  /** The window the reader asked for. The axis always spans it, whatever data arrived. */
  from?: number;
  to?: number;
  bucketMs?: number;
  markers?: ChartMarker[];
  /** Called when the reader drags across the plot. Without it the chart zooms into the data it has. */
  onZoom?: (from: number, to: number) => void;
  onReset?: () => void;
  /** Shared crosshair for charts stacked above each other. */
  hoverTs?: number | null;
  onHover?: (ts: number | null) => void;
  showXAxis?: boolean;
  label?: string;
  /** Names written at the end of each line when there are several. */
  names?: boolean;
  /** Line to bring forward, by position. Without it the line under the pointer comes forward. */
  focus?: number | null;
  /** The data covers the whole window, so an empty start or end is silence too. */
  whole?: boolean;
}

/** Spread labels so none overlap, moving each as little as possible while staying inside the plot. */
export function spreadLabels(wanted: number[], gap: number, top: number, bottom: number): number[] {
  const order = wanted.map((_, i) => i).sort((a, b) => wanted[a] - wanted[b]);
  const at = [...wanted];
  let floor = top;
  for (const i of order) { at[i] = Math.max(at[i], floor); floor = at[i] + gap; }
  let ceiling = bottom;
  for (const i of [...order].reverse()) { at[i] = Math.min(at[i], ceiling); ceiling = at[i] - gap; }
  return at;
}

/** Monotone cubic (Fritsch–Carlson): smooth, and never beyond the readings themselves. */
export function linePath(p: Array<{ x: number; y: number }>): string {
  const n = p.length;
  if (!n) return '';
  let d = `M${p[0].x.toFixed(1)},${p[0].y.toFixed(1)}`;
  if (n < 3 || n > 400) {
    for (let i = 1; i < n; i++) d += `L${p[i].x.toFixed(1)},${p[i].y.toFixed(1)}`;
    return d;
  }
  const dx: number[] = [], slope: number[] = [], t: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = p[i + 1].x - p[i].x || 1e-6;
    slope[i] = (p[i + 1].y - p[i].y) / dx[i];
  }
  t[0] = slope[0];
  t[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    t[i] = slope[i - 1] * slope[i] <= 0 ? 0
      : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / slope[i - 1] + (dx[i] + 2 * dx[i - 1]) / slope[i]);
  }
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${(p[i].x + h).toFixed(1)},${(p[i].y + t[i] * h).toFixed(1)} ${(p[i + 1].x - h).toFixed(1)},${(p[i + 1].y - t[i + 1] * h).toFixed(1)} ${p[i + 1].x.toFixed(1)},${p[i + 1].y.toFixed(1)}`;
  }
  return d;
}

const PAD = { top: 14, right: 16, left: 52 };
const LABEL_GAP = 16;

export function LineChart({
  series, height = 260, showArea = false, normalize = false, theme, storedTz, displayTz, clockOffsetMin = 0,
  from, to, bucketMs = 0, markers = [], onZoom, onReset, hoverTs, onHover, showXAxis = true, label, names = true, focus, whole = false,
}: LineChartProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const width = useWidth(wrap);
  const clip = `clip${useId().replace(/\W/g, '')}`;
  const tz = displayTz || Intl.DateTimeFormat().resolvedOptions().timeZone;

  const [ownHover, setOwnHover] = useState<number | null>(null);
  const [pointerY, setPointerY] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ start: number; end: number } | null>(null);
  const [ownZoom, setOwnZoom] = useState<{ from: number; to: number } | null>(null);
  const cursor = hoverTs !== undefined ? hoverTs : ownHover;
  const setCursor = (ts: number | null) => { setOwnHover(ts); onHover?.(ts); };

  useEffect(() => { setOwnZoom(null); }, [from, to]);

  const lines = useMemo(() => { const colors = distinctColors(series.map((s, i) => s.color ?? seriesColor(i))), dash = dashes(colors); return series.map((s, i) => {
    const points: Point[] = [];
    for (const raw of s.data) {
      if (raw.value == null || !Number.isFinite(raw.value)) continue; // missing is not zero
      let ts = typeof raw.ts === 'string' ? Date.parse(raw.ts) : raw.ts;
      if (storedTz) ts = wallToUtc(ts + clockOffsetMin * 60_000, storedTz);
      if (Number.isFinite(ts)) points.push({ ts, value: raw.value, min: raw.min, max: raw.max });
    }
    points.sort((a, b) => a.ts - b.ts);
    return { name: s.name, unit: s.unit ?? '', color: colors[i], dash: dash[i] || undefined, points, previous: s.previous ?? [], ...splitGaps(points, bucketMs) };
  }); }, [series, storedTz, clockOffsetMin, bucketMs]);

  const times = lines.flatMap(l => (l.points.length ? [l.points[0].ts, l.points[l.points.length - 1].ts] : []));
  let x0 = ownZoom?.from ?? from ?? Math.min(...times);
  let x1 = ownZoom?.to ?? to ?? Math.max(...times);
  if (!Number.isFinite(x0) || !Number.isFinite(x1)) { x1 = Date.now(); x0 = x1 - HOUR; }
  if (x1 <= x0) { x0 -= 30 * 60_000; x1 += 30 * 60_000; }

  const visible = lines.map(l => l.points.filter(p => p.ts >= x0 && p.ts <= x1));
  const extent = visible.map((points, i) => {
    let lo = Infinity, hi = -Infinity;
    for (const p of points) { lo = Math.min(lo, p.min ?? p.value); hi = Math.max(hi, p.max ?? p.value); }
    for (const p of lines[i].previous) { lo = Math.min(lo, p.value); hi = Math.max(hi, p.value); }
    return { lo, hi };
  });

  let y0 = Math.min(...extent.map(e => e.lo)), y1 = Math.max(...extent.map(e => e.hi));
  const empty = !Number.isFinite(y0) || !Number.isFinite(y1);
  if (normalize) { y0 = 0; y1 = 100; }
  else if (empty) { y0 = 0; y1 = 1; }
  else {
    const pad = (y1 - y0) * 0.08 || Math.abs(y1) * 0.05 || 1;
    // A quantity that is never negative should not get a negative axis because of padding.
    y0 = y0 >= 0 && y0 - pad < 0 ? 0 : y0 - pad;
    y1 += pad;
  }

  const bottom = showXAxis ? 26 : 8;
  const innerH = Math.max(0, height - PAD.top - bottom);
  const named = names && lines.length > 1 && width >= 560 && lines.length * LABEL_GAP <= innerH;
  const nameChars = Math.min(22, Math.max(...lines.map(l => l.name.length)));
  const padRight = named ? Math.round(nameChars * 6.8 + 30) : PAD.right;
  const innerW = Math.max(0, width - PAD.left - padRight);
  const x = (ts: number) => PAD.left + ((ts - x0) / (x1 - x0)) * innerW;
  const yOf = (i: number) => (v: number) => {
    const value = normalize ? ((v - extent[i].lo) / (extent[i].hi - extent[i].lo || 1)) * 100 : v;
    return PAD.top + innerH - ((value - y0) / (y1 - y0)) * innerH;
  };

  const yTicks = niceTicks(y0, y1, Math.max(2, Math.floor(innerH / 48)));
  const { ticks: xTicks, step } = timeTicks(x0, x1, tz, Math.max(2, Math.floor(innerW / 84)));

  const paths = useMemo(() => {
    if (!innerW) return [];
    return lines.map((l, i) => {
      const y = yOf(i);
      const base = (PAD.top + innerH).toFixed(1);
      return {
        lines: l.segments.map(s => linePath(s.map(p => ({ x: x(p.ts), y: y(p.value) })))),
        dots: l.segments.filter(s => s.length === 1).map(s => ({ x: x(s[0].ts), y: y(s[0].value) })),
        areas: showArea ? l.segments.filter(s => s.length > 1).map(s =>
          `${linePath(s.map(p => ({ x: x(p.ts), y: y(p.value) })))}L${x(s[s.length - 1].ts).toFixed(1)},${base}L${x(s[0].ts).toFixed(1)},${base}Z`) : [],
        bands: l.segments.filter(s => s.length > 1 && s.some(p => p.max != null && p.max !== p.min)).map(s =>
          `M${s.map(p => `${x(p.ts).toFixed(1)},${y(p.max ?? p.value).toFixed(1)}`).join('L')}L${[...s].reverse().map(p => `${x(p.ts).toFixed(1)},${y(p.min ?? p.value).toFixed(1)}`).join('L')}Z`),
        previous: splitGaps(l.previous, bucketMs).segments.map(s => linePath(s.map(p => ({ x: x(p.ts), y: y(p.value) })))),
      };
    });
    // The scale functions depend only on the values listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, x0, x1, y0, y1, innerW, innerH, showArea, normalize, bucketMs]);

  /* ── Reading values ── */
  const reach = Math.max((x1 - x0) / 40, bucketMs * 1.5);
  const readings = cursor == null ? [] : lines.map((l, i) => {
    const p = l.points[nearest(l.points, cursor)];
    const inReach = p && Math.abs(p.ts - cursor) <= reach && p.ts >= x0 && p.ts <= x1;
    const before = l.previous[nearest(l.previous, cursor)];
    return {
      name: l.name, unit: l.unit, color: l.color, point: inReach ? p : null, y: inReach ? yOf(i)(p.value) : 0,
      before: before && Math.abs(before.ts - cursor) <= reach ? before.value : null,
      range: extent[i].hi - extent[i].lo,
    };
  });
  // The line nearest the pointer comes forward, so it can be followed through the others.
  let front: number | null = lines.length > 1 && focus != null ? focus : null;
  if (front == null && lines.length > 1 && pointerY != null && !drag) {
    let best = 18;
    readings.forEach((r, i) => { const d = Math.abs(r.y - pointerY); if (r.point && d < best) { best = d; front = i; } });
  }
  const fade = (i: number) => (front == null || front === i ? 1 : 0.18);
  const inOrder = readings.map((r, i) => ({ ...r, i })).filter(r => r.point).sort((a, b) => a.y - b.y); // same order as on the plot
  const ends = !named ? [] : visible.map((points, i) => {
    const p = points[points.length - 1];
    return p ? { i, x: x(p.ts), y: yOf(i)(p.value) } : null;
  }).filter((e): e is { i: number; x: number; y: number } => !!e);
  const endY = spreadLabels(ends.map(e => e.y), LABEL_GAP, PAD.top + 4, PAD.top + innerH - 4);

  const snapped = readings.find(r => r.point)?.point?.ts ?? cursor;
  // Before the first and after the last reading only counts as silence when the caller has asked for the whole window.
  const silent = silences(lines.map(l => ({ heard: l.segments.map(s => [s[0].ts, s[s.length - 1].ts] as [number, number]), quiet: l.quiet })), x0, Math.min(x1, Date.now())).filter(s => whole || !s.open);
  const gap = cursor == null ? null : silent.find(g => cursor > g.from && cursor < g.to);
  const missing = cursor == null || gap ? [] : lines.filter((l, i) => !readings[i].point && l.gaps.some(g => cursor > g.from && cursor < g.to));
  const markerHere = cursor == null ? [] : markers.filter(m => Math.abs(m.ts - cursor) <= (x1 - x0) / 80);

  const toTime = (e: { clientX: number }) => {
    const box = wrap.current!.getBoundingClientRect();
    const px = Math.min(Math.max(e.clientX - box.left, PAD.left), PAD.left + innerW);
    return x0 + ((px - PAD.left) / (innerW || 1)) * (x1 - x0);
  };

  const zoomTo = (a: number, b: number) => {
    if (b - a < 5000) return;
    if (onZoom) onZoom(a, b); else setOwnZoom({ from: a, to: b });
  };
  const reset = () => { setOwnZoom(null); onReset?.(); };

  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const t = toTime(e);
    setCursor(t);
    if (e.pointerType === 'mouse') { // a finger reads values; it would otherwise fight with scrolling
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setDrag({ start: t, end: t });
    }
  };
  const move = (e: PointerEvent) => {
    const t = toTime(e);
    setCursor(t);
    setPointerY(e.clientY - wrap.current!.getBoundingClientRect().top);
    if (drag) setDrag({ ...drag, end: t });
  };
  const up = () => {
    if (drag && Math.abs(x(drag.end) - x(drag.start)) > 8) {
      zoomTo(Math.min(drag.start, drag.end), Math.max(drag.start, drag.end));
    }
    setDrag(null);
  };

  const keys = (e: KeyboardEvent) => {
    const all = lines[0]?.points.filter(p => p.ts >= x0 && p.ts <= x1) ?? [];
    if (e.key === 'Escape') { setCursor(null); reset(); return; }
    if (!all.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const at = cursor == null ? all.length - 1 : nearest(all, cursor);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1
      : at + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1);
    setCursor(all[Math.min(Math.max(next, 0), all.length - 1)].ts);
  };

  const cursorX = snapped == null ? 0 : x(snapped);
  const tipLeft = cursorX > PAD.left + innerW * 0.6;
  const summary = label ?? `Line chart of ${series.map(s => s.name).join(', ')}, ${formatMoment(x0, tz)} to ${formatMoment(x1, tz)}`;

  return (
    <div ref={wrap} className={`chart ${theme ?? ''}`} style={{ height, position: 'relative', color: 'hsl(var(--fg))' }}>
      {width > 0 && (
        <svg
          width={width} height={height} tabIndex={0} role="img" aria-label={summary}
          style={{ display: 'block', touchAction: 'pan-y', cursor: drag ? 'ew-resize' : 'crosshair', userSelect: 'none' }}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)}
          onPointerLeave={() => { setPointerY(null); if (!drag) setCursor(null); }}
          onDoubleClick={reset} onKeyDown={keys} onBlur={() => setCursor(null)}
        >
          <defs><clipPath id={clip}><rect x={PAD.left} y={PAD.top - 6} width={innerW} height={innerH + 12} /></clipPath></defs>

          {yTicks.map(v => {
            const ty = PAD.top + innerH - ((v - y0) / (y1 - y0)) * innerH;
            return (
              <g key={v}>
                <line x1={PAD.left} x2={PAD.left + innerW} y1={ty} y2={ty} className="chart-grid" />
                <text x={PAD.left - 10} y={ty} dy="0.32em" textAnchor="end" className="chart-tick">{normalize ? `${v}%` : formatValue(v, y1 - y0)}</text>
              </g>
            );
          })}
          {showXAxis && xTicks.map(t => (
            <text key={t} x={Math.min(x(t), PAD.left + innerW - 12)} y={height - 6} textAnchor="middle" className="chart-tick">{formatTick(t, step, tz)}</text>
          ))}
          <line x1={PAD.left} x2={PAD.left + innerW} y1={PAD.top + innerH} y2={PAD.top + innerH} className="chart-axis" />

          <g clipPath={`url(#${clip})`}>
            {silent.map(g => {
              const a = Math.max(PAD.left, x(g.from)), b = Math.min(PAD.left + innerW, x(g.to)), words = silenceWords(g, b - a, innerH, tz), mx = (a + b) / 2, my = PAD.top + innerH / 2;
              return <g key={g.from}><rect x={a} width={Math.max(0, b - a)} y={PAD.top} height={innerH} className="chart-gap" />
                {words && <text x={mx} y={my} dy="0.32em" textAnchor="middle" className="chart-tick" transform={words.upright ? `rotate(-90 ${mx} ${my})` : undefined}>{words.text}</text>}</g>;
            })}
            {paths.map((p, i) => (
              <g key={lines[i].name + i} className="chart-line" style={{ color: lines[i].color, opacity: fade(i) }}>
                {p.areas.map((d, k) => <path key={`a${k}`} d={d} fill="currentColor" opacity={0.1} />)}
                {/* Bands of several lines would cover each other, so only the one in front shows its own. */}
                {(lines.length === 1 || front === i) && p.bands.map((d, k) => <path key={`b${k}`} d={d} fill="currentColor" opacity={0.18} />)}
                {p.previous.map((d, k) => <path key={`p${k}`} d={d} fill="none" stroke="currentColor" strokeWidth={1.5} strokeDasharray="2 4" opacity={0.6} />)}
                {p.lines.map((d, k) => <path key={k} d={d} fill="none" stroke="currentColor" strokeWidth={front === i ? 3 : 2} strokeDasharray={lines[i].dash} strokeLinejoin="round" strokeLinecap="round" />)}
                {p.dots.map((d, k) => <circle key={`d${k}`} cx={d.x} cy={d.y} r={3} fill="currentColor" />)}
              </g>
            ))}
            {markers.filter(m => m.ts >= x0 && m.ts <= x1).map((m, i) => (
              <g key={`${m.ts}-${i}`} style={{ color: `hsl(var(--${m.tone ?? 'warn'}))` }}>
                <line x1={x(m.ts)} x2={x(m.ts)} y1={PAD.top} y2={PAD.top + innerH} stroke="currentColor" strokeWidth={1} opacity={0.45} />
                <path d={`M${x(m.ts) - 5},${PAD.top - 4}h10l-5,8z`} fill="currentColor" />
              </g>
            ))}
            {drag && <rect x={Math.min(x(drag.start), x(drag.end))} width={Math.abs(x(drag.end) - x(drag.start))} y={PAD.top} height={innerH} className="chart-brush" />}
          </g>

          {ends.map((e, n) => (
            <g key={e.i} className="chart-line" style={{ opacity: fade(e.i) }} pointerEvents="none">
              <path d={`M${e.x.toFixed(1)},${e.y.toFixed(1)}L${PAD.left + innerW + 6},${endY[n].toFixed(1)}h8`} fill="none" stroke={lines[e.i].color} strokeWidth={1.5}
                strokeDasharray={PAD.left + innerW - e.x > 24 ? '1 4' : undefined} />
              <circle cx={PAD.left + innerW + 16} cy={endY[n]} r={3.5} fill={lines[e.i].color} />
              <text x={PAD.left + innerW + 24} y={endY[n]} dy="0.34em" className={`chart-name ${front === e.i ? 'is-front' : ''}`}>
                {lines[e.i].name.length > nameChars ? `${lines[e.i].name.slice(0, nameChars - 1)}…` : lines[e.i].name}
              </text>
            </g>
          ))}

          {cursor != null && !drag && (
            <g pointerEvents="none">
              <line x1={cursorX} x2={cursorX} y1={PAD.top} y2={PAD.top + innerH} className="chart-cross" />
              {readings.map((r, i) => r.point && (
                <circle key={i} cx={x(r.point.ts)} cy={r.y} r={4.5} fill={r.color} stroke="hsl(var(--surface))" strokeWidth={2} opacity={fade(i)} />
              ))}
            </g>
          )}
        </svg>
      )}

      {empty && width > 0 && <div className="chart-empty">No readings in this window</div>}

      {ownZoom && <button type="button" className="btn btn-sm btn-primary chart-reset" onClick={reset}>Zoom out</button>}

      {cursor != null && !drag && width > 0 && (readings.some(r => r.point) || gap || missing.length > 0 || markerHere.length > 0) && (
        <div className="chart-tip" role="status" style={tipLeft ? { right: width - cursorX + 14 } : { left: cursorX + 14 }}>
          <div className="chart-tip-time">{formatMoment(snapped!, tz, x1 - x0 < 6 * HOUR)}</div>
          {inOrder.map(r => r.point && (
            <div key={r.i} className={`chart-tip-row ${front === r.i ? 'is-front' : ''}`}>
              <span className="chart-key" style={{ background: r.color }} />
              <b>{formatValue(r.point.value, r.range)}{r.unit && <small> {r.unit}</small>}</b>
              <span>{r.name}</span>
              {(lines.length < 3 || front === r.i) && r.point.max != null && r.point.max !== r.point.min && (
                <em>{formatValue(r.point.min, r.range)} to {formatValue(r.point.max, r.range)}</em>
              )}
              {r.before != null && <em>was {formatValue(r.before, r.range)} one period earlier</em>}
            </div>
          ))}
          {gap && <div className="chart-tip-note">{silenceWords(gap, Infinity, 0, tz)!.text}</div>}
          {missing.length > 0 && <div className="chart-tip-note">No signal: {missing.slice(0, 3).map(l => l.name).join(', ')}{missing.length > 3 ? ` and ${missing.length - 3} more` : ''}</div>}
          {markerHere.slice(0, 3).map((m, i) => <div key={i} className="chart-tip-note">{m.label}</div>)}
        </div>
      )}
    </div>
  );
}
