import React, { useRef, useState } from 'react';
import { LineChart, linePath, useWidth } from './LineChart';

export { LineChart };
export type { ChartSeries } from './LineChart';

// ─── Sparkline ──────────────────────────────────────────────────────────────
export function Sparkline({
  data,
  color = '#FF6A30',
  height = 32,
  fill = true,
}: {
  data: number[];
  color?: string;
  height?: number;
  fill?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const w = useWidth(ref);
  const uid = useRef(`sp-${Math.random().toString(36).slice(2)}`).current;

  const isEmpty = !w || data.length < 2;
  const minV = isEmpty ? 0 : Math.min(...data);
  const maxV = isEmpty ? 0 : Math.max(...data);
  const range = isEmpty ? 1 : (maxV - minV || 1);
  const pts = isEmpty ? [] : data.map((v, i) => ({
    x: (i / (data.length - 1)) * w,
    y: (height - 2) - ((v - minV) / range) * (height - 4) + 1,
  }));
  const path = isEmpty ? '' : linePath(pts);
  const area = isEmpty ? '' : `${path} L ${pts[pts.length - 1].x.toFixed(1)} ${height} L 0 ${height} Z`;

  return (
    <div ref={ref} style={{ height }}>
      {!isEmpty && (
        <svg width={w} height={height} style={{ overflow: 'hidden', display: 'block' }}>
          {fill && (
            <>
              <defs>
                <linearGradient id={uid} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%"   stopColor={color} stopOpacity="0.3" />
                  <stop offset="100%" stopColor={color} stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={area} fill={`url(#${uid})`} />
            </>
          )}
          <path d={path} fill="none" stroke={color} strokeWidth={1.5}
            strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      )}
    </div>
  );
}

// ─── BarChart ───────────────────────────────────────────────────────────────
export function BarChart({
  data,
  height = 200,
  color = '#FF6A30',
  horizontal = false,
}: {
  data: Array<{ label: string; value: number; color?: string }>;
  height?: number;
  color?: string;
  horizontal?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const w = useWidth(ref);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const isEmpty = !w || data.length === 0;
  const maxV = isEmpty ? 1 : Math.max(...data.map(d => d.value)) || 1;
  const PAD = { top: 8, right: horizontal ? 52 : 8, bottom: horizontal ? 8 : 28, left: horizontal ? 96 : 8 };
  const innerW = w - PAD.left - PAD.right;
  const innerH = height - PAD.top - PAD.bottom;
  const RADIUS = 3;

  if (horizontal) {
    const slotH = innerH / data.length;
    const barH = Math.max(4, slotH * 0.52);
    return (
      <div ref={ref} style={{ height }}>
        {!isEmpty && (
          <svg width={w} height={height} style={{ overflow: 'visible', display: 'block' }}>
            {data.map((_, i) => {
              const y = PAD.top + i * slotH + (slotH - barH) / 2 + barH / 2;
              return <line key={i} x1={PAD.left} x2={w - PAD.right} y1={y} y2={y}
                stroke="currentColor" strokeOpacity={0.05} strokeWidth={barH} />;
            })}
            {data.map((d, i) => {
              const bc = d.color ?? color;
              const y = PAD.top + i * slotH + (slotH - barH) / 2;
              const bw = Math.max(0, (d.value / maxV) * innerW);
              const isHov = hoveredIdx === i;
              return (
                <g key={i}
                  onMouseEnter={() => setHoveredIdx(i)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  style={{ cursor: 'default' }}>
                  <text x={PAD.left - 8} y={y + barH / 2} textAnchor="end" dominantBaseline="middle"
                    fill="currentColor" fillOpacity={0.5} fontSize={10}
                    fontFamily="var(--font-mono, monospace)">
                    {d.label.length > 14 ? `${d.label.slice(0, 13)}…` : d.label}
                  </text>
                  <rect x={PAD.left} y={y} width={bw} height={barH}
                    rx={RADIUS} ry={RADIUS}
                    fill={bc} opacity={isHov ? 1 : 0.82} />
                  <text x={PAD.left + bw + 6} y={y + barH / 2} dominantBaseline="middle"
                    fill="currentColor" fillOpacity={0.5} fontSize={10}
                    fontFamily="var(--font-mono, monospace)">
                    {d.value.toFixed(1)}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
    );
  }

  const slotW = innerW / data.length;
  const barW = Math.max(3, slotW * 0.55);
  const baselineY = PAD.top + innerH;

  return (
    <div ref={ref} style={{ height }}>
      {!isEmpty && (
        <svg width={w} height={height} style={{ overflow: 'visible', display: 'block' }}>
          {[0.25, 0.5, 0.75, 1.0].map((f, i) => {
            const y = PAD.top + innerH - f * innerH;
            return (
              <g key={i}>
                <line x1={PAD.left} x2={w - PAD.right} y1={y} y2={y}
                  stroke="currentColor" strokeOpacity={0.07} strokeWidth={1} strokeDasharray="3 4" />
                <text x={PAD.left - 4} y={y} textAnchor="end" dominantBaseline="middle"
                  fill="currentColor" fillOpacity={0.38} fontSize={9}
                  fontFamily="var(--font-mono, monospace)">
                  {(maxV * f).toFixed(0)}
                </text>
              </g>
            );
          })}
          <line x1={PAD.left} x2={w - PAD.right} y1={baselineY} y2={baselineY}
            stroke="currentColor" strokeOpacity={0.14} strokeWidth={1} />
          {data.map((d, i) => {
            const bc = d.color ?? color;
            const x = PAD.left + i * slotW + (slotW - barW) / 2;
            const bh = Math.max(1, (d.value / maxV) * innerH);
            const y = baselineY - bh;
            const isHov = hoveredIdx === i;
            return (
              <g key={i}
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
                style={{ cursor: 'default' }}>
                <rect x={x} y={y} width={barW} height={bh}
                  rx={RADIUS} ry={RADIUS}
                  fill={bc} opacity={isHov ? 1 : 0.8} />
                {isHov && (
                  <text x={x + barW / 2} y={y - 5} textAnchor="middle"
                    fill={bc} fontSize={10} fontFamily="var(--font-mono, monospace)">
                    {d.value.toFixed(1)}
                  </text>
                )}
                <text x={x + barW / 2} y={height - 8} textAnchor="middle"
                  fill="currentColor" fillOpacity={0.4} fontSize={9.5}
                  fontFamily="var(--font-mono, monospace)">
                  {d.label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

// ─── Donut ──────────────────────────────────────────────────────────────────
export function Donut({
  segments,
  size = 120,
  thickness = 14,
  centerText,
  gap = 1.5,
}: {
  segments: Array<{ name: string; value: number; color: string }>;
  size?: number;
  thickness?: number;
  centerText?: React.ReactNode;
  gap?: number;
}) {
  const total = segments.reduce((s, seg) => s + seg.value, 0);
  const cx = size / 2;
  const cy = size / 2;
  const r = (size - thickness) / 2;
  const circ = 2 * Math.PI * r;
  const gapAngle = (gap / 360) * circ;

  if (total === 0) {
    return (
      <div style={{ position: 'relative', width: size, height: size }}>
        <svg width={size} height={size}>
          <circle cx={cx} cy={cy} r={r} fill="none" stroke="currentColor" strokeOpacity={0.08} strokeWidth={thickness} />
        </svg>
        {centerText && (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {centerText}
          </div>
        )}
      </div>
    );
  }

  let cumulative = 0;
  const arcs = segments.map(seg => {
    const frac = seg.value / total;
    const dashLen = Math.max(0, frac * circ - gapAngle);
    const dashGap = circ - dashLen;
    const rotation = (cumulative / total) * 360 - 90;
    cumulative += seg.value;
    return { ...seg, dashLen, dashGap, rotation };
  });

  return (
    <div style={{ position: 'relative', width: size, height: size }}>
      <svg width={size} height={size}>
        <circle cx={cx} cy={cy} r={r} fill="none" stroke="currentColor" strokeOpacity={0.07} strokeWidth={thickness} />
        {arcs.map((arc, i) => (
          <circle key={i} cx={cx} cy={cy} r={r}
            fill="none" stroke={arc.color} strokeWidth={thickness}
            strokeDasharray={`${arc.dashLen.toFixed(2)} ${arc.dashGap.toFixed(2)}`}
            transform={`rotate(${arc.rotation.toFixed(2)} ${cx} ${cy})`}
            strokeLinecap="butt"
          />
        ))}
      </svg>
      {centerText && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {centerText}
        </div>
      )}
    </div>
  );
}
