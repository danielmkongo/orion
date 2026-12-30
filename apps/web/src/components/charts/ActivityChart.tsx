import { useRef, useState } from 'react';
import { useWidth } from './LineChart';
import { formatDuration, formatMoment, formatTick, niceTicks, timeTicks } from './time';

const H = 180, TOP = 22, BOTTOM = 24, LEFT = 44;

/** Readings received per interval, with alerts marked above the bars. Choosing a bar zooms into it. */
export function ActivityChart({ from, to, bucketMs, buckets, alerts, tz, onZoom }: {
  from: number; to: number; bucketMs: number; tz: string;
  buckets: Array<{ t: number; count: number }>;
  alerts: Array<{ t: number; severity: string }>;
  onZoom?: (from: number, to: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const w = useWidth(ref);
  const [hover, setHover] = useState<number | null>(null);

  const start = buckets[0]?.t ?? from;
  const end = Math.max(to, (buckets[buckets.length - 1]?.t ?? to) + bucketMs);
  const x = (t: number) => LEFT + ((t - start) / (end - start)) * (w - LEFT);
  const ticksY = niceTicks(0, Math.max(1, ...buckets.map(b => b.count)), 3).filter(Number.isInteger);
  const top = Math.max(ticksY[ticksY.length - 1] ?? 1, ...buckets.map(b => b.count), 1);
  const y = (v: number) => H - BOTTOM - (v / top) * (H - TOP - BOTTOM);
  const { ticks, step } = timeTicks(start, end, tz, Math.max(2, Math.floor(w / 90)));
  const slot = (w - LEFT) / Math.max(1, buckets.length);
  const inBucket = (b: { t: number }) => alerts.filter(a => a.t >= b.t && a.t < b.t + bucketMs);
  const at = hover === null ? null : buckets[hover];
  const atAlerts = at ? inBucket(at).length : 0;
  const zoomable = !!onZoom && bucketMs >= 5 * 60_000;

  return (
    <div className="chart" ref={ref} style={{ position: 'relative', height: H }}>
      {w > 0 && (
        <svg width={w} height={H} role="img" aria-label={`Readings received per ${formatDuration(bucketMs)}. ${alerts.length} alerts in this period.`}
          style={{ display: 'block', cursor: zoomable && hover !== null ? 'zoom-in' : 'default' }}
          onPointerMove={e => {
            const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
            const i = Math.floor((px - LEFT) / slot);
            setHover(px >= LEFT && i < buckets.length ? i : null);
          }}
          onPointerLeave={() => setHover(null)}
          onClick={() => { if (zoomable && at) onZoom!(at.t, at.t + bucketMs); }}>
          {ticksY.map(v => (
            <g key={v}><line className="chart-grid" x1={LEFT} x2={w} y1={y(v)} y2={y(v)} /><text className="chart-tick" x={LEFT - 8} y={y(v) + 4} textAnchor="end">{v.toLocaleString()}</text></g>
          ))}
          {buckets.map((b, i) => b.count > 0 && (
            <rect key={b.t} x={x(b.t) + 1} width={Math.max(1, slot - 2)} y={y(b.count)} height={H - BOTTOM - y(b.count)}
              fill="hsl(var(--primary))" opacity={hover === null || hover === i ? 0.9 : 0.4} />
          ))}
          {alerts.map((a, i) => (
            <path key={i} d={`M ${x(a.t)} 14 l -5 -9 h 10 z`} fill={`hsl(var(--${a.severity === 'critical' || a.severity === 'error' ? 'bad' : a.severity === 'warning' ? 'warn' : 'info'}))`} />
          ))}
          <line className="chart-axis" x1={LEFT} x2={w} y1={H - BOTTOM} y2={H - BOTTOM} />
          {ticks.map(t => { const px = x(t); return px > LEFT + 12 && px < w - 18 && <text key={t} className="chart-tick" x={px} y={H - 7} textAnchor="middle">{formatTick(t, step, tz)}</text>; })}
        </svg>
      )}
      {at && (
        <div className="chart-tip" style={x(at.t) > w / 2 ? { right: w - x(at.t) + 10 } : { left: x(at.t) + slot + 10 }}>
          <div className="chart-tip-time">{formatMoment(at.t, tz)}, {formatDuration(bucketMs)}</div>
          <b>{at.count.toLocaleString()}</b> readings
          {atAlerts > 0 && <div>{atAlerts} alert{atAlerts === 1 ? '' : 's'}</div>}
        </div>
      )}
    </div>
  );
}
