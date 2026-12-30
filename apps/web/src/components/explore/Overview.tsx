import { useEffect, useRef, useSyncExternalStore, type PointerEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { telemetryApi } from '@/api/telemetry';
import { useWidth } from '@/components/charts/LineChart';
import { DAY, dtf, exactly, formatDuration, formatMoment, paceOf } from '@/components/charts/time';
import type { TimeLine } from './Timeline';
import type { TileStore } from './tiles';
import type { TimeView } from './view';

/** The dates on screen, following every step of a scroll. Written straight to the page, so scrolling stays smooth. */
export function Showing({ view, tz }: { view: TimeView; tz: string }) {
  const text = useRef<HTMLElement>(null), length = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const write = () => {
      if (text.current) text.current.textContent = `${formatMoment(view.from, tz, exactly(view.span))} to ${view.live ? 'now' : formatMoment(view.to, tz, exactly(view.span))}`;
      if (length.current) length.current.textContent = formatDuration(view.span);
    };
    write(); return view.subscribe(write);
  }, [view, tz]);
  return <p className="explore-showing">On screen <b ref={text} /> <span ref={length} /></p>;
}

/** All the readings there are, small, with the part on screen marked. Drag the mark, or press anywhere, to go there. */
export function Overview({ line, store, view, min, tz }: { line?: TimeLine; store: TileStore; view: TimeView; min: number; tz: string }) {
  const box = useRef<HTMLDivElement>(null), mark = useRef<HTMLDivElement>(null), width = useWidth(box);
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000 + 3_600_000; // the whole picture is worth fetching once an hour
  const { data } = useQuery({
    queryKey: ['explore-overview', line?.device, line?.field, min, hour], enabled: !!line && Number.isFinite(min),
    queryFn: () => telemetryApi.timeseries(line!.device, [line!.field], min, Date.now(), 600), staleTime: Infinity, placeholderData: p => p,
  });
  const loading = useSyncExternalStore(store.subscribe, () => store.loading);
  const span = Math.max(1, Date.now() - min);
  useEffect(() => {
    const place = () => {
      const el = mark.current; if (!el) return;
      const a = Math.max(0, (view.from - min) / (Date.now() - min)), b = Math.min(1, (view.to - min) / (Date.now() - min));
      el.style.left = `${Math.min(a * 100, 99.5)}%`; el.style.width = `${Math.max(0.5, (b - a) * 100)}%`;
    };
    place(); return view.subscribe(place);
  }, [view, min, width]);

  const grip = useRef<number | null>(null);
  const at = (e: PointerEvent) => { const r = box.current!.getBoundingClientRect(); return min + ((e.clientX - r.left) / r.width) * (Date.now() - min); };
  const down = (e: PointerEvent) => {
    view.halt(); box.current!.setPointerCapture(e.pointerId); const t = at(e);
    grip.current = t >= view.from && t <= view.to ? t - view.from : view.span / 2;
    if (t < view.from || t > view.to) view.go(t - view.span / 2, t + view.span / 2);
  };
  const move = (e: PointerEvent) => { if (grip.current == null || view.moving) return; const a = at(e) - grip.current; view.set(a, a + view.span); };

  const pts = line ? data?.series[line.field] ?? [] : [];
  let lo = Infinity, hi = -Infinity; for (const p of pts) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }
  let d = '', last = 0; const quiet = Math.max((data?.bucketMs ?? 0) * 2.5, span / 60, paceOf(pts.slice(1).map((p, i) => p[0] - pts[i][0]).sort((a, b) => a - b)) * 4);
  for (const p of pts) { d += `${last && p[0] - last < quiet ? 'L' : 'M'}${(((p[0] - min) / span) * width).toFixed(1)} ${(30 - ((p[1] - lo) / (hi - lo || 1)) * 24).toFixed(1)}`; last = p[0]; }
  const day = (t: number) => dtf(tz, { day: 'numeric', month: 'short', ...(span > 300 * DAY ? { year: 'numeric' } : {}) }).format(t);
  return (
    <div className="overview">
      <div ref={box} className="overview-strip" onPointerDown={down} onPointerMove={move} onPointerUp={() => { grip.current = null; }} onPointerCancel={() => { grip.current = null; }}>
        <svg width={width} height={34} aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth={1} /></svg>
        <div ref={mark} className="overview-mark" />
      </div>
      <div className="overview-ends"><span>{day(min)}</span><span role="status" className={loading ? 'is-loading' : ''}>{loading ? 'Loading readings' : 'All readings'}</span><span>Now</span></div>
    </div>
  );
}
