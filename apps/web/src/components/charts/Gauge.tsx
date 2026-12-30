/** Three-quarter dial for one live value. */
export function Gauge({ value, min = 0, max = 100, label, color = 'hsl(var(--primary))', track = 'hsl(var(--border))', ink = 'hsl(var(--fg))', faint = 'hsl(var(--muted-fg))' }: {
  value?: number; min?: number; max?: number; label?: string; color?: string; track?: string; ink?: string; faint?: string;
}) {
  const share = value === undefined || max <= min ? 0 : Math.min(1, Math.max(0, (value - min) / (max - min)));
  // One circle, rotated so its 270 degrees open at the bottom; the dash length is the value.
  const arc = (stroke: string, part: number) => (
    <circle cx={70} cy={66} r={54} fill="none" stroke={stroke} strokeWidth={10} strokeLinecap="round" pathLength={360}
      strokeDasharray={`${270 * part} 360`} transform="rotate(135 70 66)" style={{ transition: 'stroke-dasharray 0.6s ease' }} />
  );
  return (
    <svg viewBox="0 0 140 118" role="img" aria-label={`${label ?? 'Value'}: ${value ?? 'no data'}`} style={{ display: 'block', width: '100%', height: '100%', minHeight: 0 }}>
      {arc(track, 1)}
      {share > 0 && arc(color, share)}
      <text x={70} y={72} textAnchor="middle" fill={ink} style={{ fontFamily: 'var(--font-display)', fontSize: 27 }}>{value === undefined ? '–' : value.toFixed(1)}</text>
      {label && <text x={70} y={113} textAnchor="middle" fill={faint} style={{ fontSize: 10.5 }}>{label}</text>}
    </svg>
  );
}
