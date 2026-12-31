import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Download, Radar, Table2, Undo2, ZoomOut } from 'lucide-react';
import { telemetryApi, type SeriesPoint, type Timeseries } from '@/api/telemetry';
import apiClient from '@/api/client';
import { useSocket } from '@/hooks/useSocket';
import { useFmtTs } from '@/lib/use-fmt-ts';
import { reportLink } from '@/lib/report-link';
import { Working } from '@/components/Working';
import { answers } from './answers';
import { fieldColors } from './colors';
import { LineChart, type ChartMarker, type ChartSeries } from './LineChart';
import {
  RANGES, findAnomalies, formatDuration, formatMoment, formatValue, fromInput, preset, rangeSpan, refreshEvery,
  resolveRange, splitGaps, toInput, DAY, MINUTE, type Point, type TimeRange,
} from './time';

/** `main`: what is being studied, as starred on the device. */
export interface FieldInfo { key: string; label: string; unit: string; color?: string; main?: boolean }

const toPoint = ([ts, value, min, max]: SeriesPoint): Point => ({ ts, value, min, max });

/** Chart data for a device. The previous picture stays up while a new range loads. */
export function useTimeseries(deviceId: string | undefined, fields: string[], range: TimeRange, opts: { points?: number; compare?: boolean } = {}) {
  const queryClient = useQueryClient();
  const { on, subscribeDevice } = useSocket();
  const { points = 400, compare = false } = opts;
  const list = [...fields].sort().join(',');
  const enabled = !!deviceId && fields.length > 0;

  const query = useQuery({
    queryKey: ['timeseries', deviceId, list, range, points],
    queryFn: () => {
      const { from, to } = resolveRange(range);
      return telemetryApi.timeseries(deviceId!, list.split(','), from, to, points);
    },
    enabled,
    staleTime: 5_000,
    refetchInterval: refreshEvery(range),
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === deviceId ? previous : undefined),
  });

  const previous = useQuery({
    queryKey: ['timeseries-previous', deviceId, list, range, points],
    queryFn: () => {
      const { from, to } = resolveRange(range);
      return telemetryApi.timeseries(deviceId!, list.split(','), from - (to - from), from, points);
    },
    enabled: enabled && compare,
    staleTime: 5 * MINUTE,
    placeholderData: keepPreviousData,
  });

  // A device may send several times a second; redrawing every five seconds is plenty.
  const live = !('from' in range) && rangeSpan(range) <= DAY;
  useEffect(() => {
    if (!deviceId || !live) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stopWatching = subscribeDevice(deviceId);
    const stopListening = on<any>('telemetry.update', e => {
      if ((e?.deviceId ?? e?.data?.deviceId) !== deviceId || timer) return;
      timer = setTimeout(() => {
        timer = null;
        queryClient.invalidateQueries({ queryKey: ['timeseries', deviceId] });
      }, 5_000);
    });
    return () => { stopWatching(); stopListening(); if (timer) clearTimeout(timer); };
  }, [deviceId, live, on, subscribeDevice, queryClient]);

  return { ...query, previous: compare ? previous.data : undefined };
}

export function RangePicker({ value, onChange, ids, tz, quiet = false }: { value: TimeRange; onChange: (r: TimeRange) => void; ids?: string[]; tz: string;
  /** Only a button that opens the dates, not a sign that dates are in use. */
  quiet?: boolean }) {
  const custom = 'from' in value;
  const [draft, setDraft] = useState<{ from: string; to: string } | null>(null);
  const bounds = resolveRange(value);
  const shown = draft ?? { from: toInput(bounds.from, tz), to: toInput(bounds.to, tz) };
  const a = fromInput(shown.from, tz), b = fromInput(shown.to, tz);
  const problem = !(Number.isFinite(a) && Number.isFinite(b)) ? 'Choose both dates' : a >= b ? 'The start must be before the end' : '';
  const apply = () => { if (!problem) { onChange({ id: 'custom', from: a, to: b }); setDraft(null); } };

  return (
    <div className="range-picker">
      <div className="seg" role="group" aria-label="Time range">
        {RANGES.filter(r => !ids || ids.includes(r.id)).map(r => (
          <button key={r.id} type="button" aria-pressed={!custom && value.id === r.id} className={!custom && value.id === r.id ? 'on' : ''}
            onClick={() => { setDraft(null); onChange(preset(r.id)); }}>{r.label}</button>
        ))}
        <button type="button" aria-pressed={quiet ? !!draft : custom} className={(custom && !quiet) || draft ? 'on' : ''}
          onClick={() => setDraft(draft ? null : { from: toInput(bounds.from, tz), to: toInput(bounds.to, tz) })}>Dates</button>
      </div>
      {draft && (
        // Not a <form>: Reports holds this picker inside its own form, and a form within a form reloads the page.
        <div className="range-dates" role="group" aria-label="Choose dates" onKeyDown={e => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); apply(); } }}>
          <input type="datetime-local" className="input" aria-label="From" value={shown.from} onChange={e => setDraft({ ...shown, from: e.target.value })} />
          <span className="faint">to</span>
          <input type="datetime-local" className="input" aria-label="To" value={shown.to} onChange={e => setDraft({ ...shown, to: e.target.value })} />
          <button type="button" className="btn btn-sm btn-primary" disabled={!!problem} title={problem} onClick={apply}>Show</button>
        </div>
      )}
    </div>
  );
}

/** What the data says, in a sentence or two. Only facts computed from the readings on screen. */
export function describeSeries(field: FieldInfo, points: Point[], bucketMs: number, data: Timeseries, previous: Timeseries | undefined, tz: string): string {
  const s = data.stats[field.key];
  if (!s || !points.length) return '';
  const spread = s.max - s.min;
  const unit = field.unit ? ` ${field.unit}` : '';
  const f = (v: number) => `${formatValue(v, spread)}${unit}`;
  if (!spread) return `${field.label} stayed at ${f(s.last ?? s.avg)} throughout.`;

  let peak = points[0];
  for (const p of points) if ((p.max ?? p.value) > (peak.max ?? peak.value)) peak = p;
  const parts = [`${field.label} averaged ${f(s.avg)} and peaked at ${f(s.max)} on ${formatMoment(peak.ts, tz)}.`];

  const before = previous?.stats[field.key];
  if (before && before.count > 5) {
    const diff = s.avg - before.avg;
    parts.push(Math.abs(diff) < spread * 0.02 ? 'That is the same as the period before.'
      : `That is ${f(Math.abs(diff))} ${diff > 0 ? 'higher' : 'lower'} than the period before.`);
  }
  const { gaps } = splitGaps(points, bucketMs);
  if (gaps.length) {
    const longest = gaps.reduce((x, g) => (g.to - g.from > x.to - x.from ? g : x));
    parts.push(`The device was silent ${gaps.length === 1 ? 'once' : `${gaps.length} times`}, for up to ${formatDuration(longest.to - longest.from)}.`);
  }
  return parts.join(' ');
}

type Layout = 'overlay' | 'lanes';

export function TelemetryExplorer({
  deviceId, deviceName = 'device', fields, selected, range, onRangeChange, ranges, height = 300, showArea = false, compact = false, extra,
}: {
  deviceId?: string;
  deviceName?: string;
  /** Every field that may be drawn; colours stay tied to the field, not to the order of selection. */
  fields: FieldInfo[];
  selected: string[];
  range: TimeRange;
  onRangeChange: (r: TimeRange) => void;
  ranges?: string[];
  height?: number;
  showArea?: boolean;
  /** Fewer controls, for dashboards. */
  compact?: boolean;
  extra?: ReactNode;
}) {
  const { displayTz: tz } = useFmtTs();
  const history = useRef<TimeRange[]>([]);
  const [before, setBefore] = useState<TimeRange | null>(null); // the view the reader dragged away from
  useEffect(() => { if (range.id !== 'custom') setBefore(null); }, [range.id]);
  const [compare, setCompare] = useState(false);
  const [unusual, setUnusual] = useState(false);
  const [table, setTable] = useState(false);
  const [layoutChoice, setLayout] = useState<Layout>('overlay');
  const [normalizeChoice, setNormalize] = useState(false);
  const [pinned, setPinned] = useState<string | null>(null); // the parameter kept in front
  const [pointed, setPointed] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [asked, setAsked] = useState<string | null>(null);

  const drawn = useMemo(() => {
    const colors = fieldColors(fields, selected);
    return selected.map(k => fields.find(f => f.key === k)).filter((f): f is FieldInfo => !!f).map(f => ({ ...f, color: colors[f.key] }));
  }, [fields, selected]);
  const keys = drawn.map(f => f.key);

  const { data, previous, isPending, isPlaceholderData, isError, refetch } = useTimeseries(deviceId, keys, range, { compare: compare || compact });

  const { data: alerts } = useQuery({
    queryKey: ['alerts', 'device', deviceId],
    queryFn: () => apiClient.get('/alerts', { params: { deviceId, limit: 50 } }).then(r => r.data.data as any[]),
    enabled: !!deviceId && !compact,
    staleTime: 60_000,
  });

  const layout: Layout = drawn.length < 2 ? 'overlay' : layoutChoice;
  const together = drawn.length > 1 && layout === 'overlay';
  const normalize = together && normalizeChoice;
  const inFront = drawn.findIndex(f => f.key === (pointed ?? pinned));

  const series = useMemo(() => {
    if (!data) return [];
    const shift = previous ? data.to - previous.to : 0;
    return drawn.map((f): ChartSeries & { key: string } => ({
      key: f.key, name: f.label, unit: f.unit, color: f.color,
      data: (data.series[f.key] ?? []).map(toPoint),
      previous: compare && previous ? (previous.series[f.key] ?? []).map(([t, v]) => ({ ts: t + shift, value: v })) : undefined,
    }));
  }, [data, previous, compare, drawn]);

  const markers = useMemo<ChartMarker[]>(() => {
    const out: ChartMarker[] = (alerts ?? []).map(a => ({
      ts: Date.parse(a.triggeredAt ?? a.createdAt), label: a.title ?? 'Alert',
      tone: a.severity === 'critical' || a.severity === 'error' ? 'bad' : 'warn',
    }));
    if (unusual) {
      for (const s of series) for (const p of findAnomalies(s.data as Point[]).slice(0, 25)) {
        out.push({ ts: p.ts, label: `Unusual ${s.name}: ${formatValue(p.value)}${s.unit ? ` ${s.unit}` : ''}`, tone: 'info' });
      }
    }
    return out;
  }, [alerts, unusual, series]);

  const go = (next: TimeRange) => { history.current.push(range); onRangeChange(next); };
  const shift = (direction: number) => {
    const { from, to } = resolveRange(range);
    const by = (to - from) * 0.5 * direction;
    if (to + by >= Date.now()) {
      // Reaching the present turns the view live again.
      const live = RANGES.find(r => Math.abs(r.ms - (to - from)) < MINUTE);
      if (live) return go(preset(live.id));
      return go({ id: 'custom', from: Date.now() - (to - from), to: Date.now() });
    }
    go({ id: 'custom', from: from + by, to: to + by });
  };
  const wider = () => {
    const { from, to } = resolveRange(range);
    const half = (to - from) / 2;
    go({ id: 'custom', from: from - half, to: Math.min(to + half, Date.now()) });
  };
  const back = () => { const last = history.current.pop(); setBefore(null); if (last) onRangeChange(last); };
  const zoomOut = () => { if (before) { go(before); setBefore(null); } };

  // On one real scale, a parameter that moves by 2 disappears next to one that moves by 1,000. Say so.
  const flat = useMemo(() => {
    if (!data || !together || normalize) return null;
    const spans = drawn.map(f => ({ f, s: data.stats[f.key] })).filter(x => x.s);
    const axis = Math.max(...spans.map(x => x.s!.max)) - Math.min(...spans.map(x => x.s!.min));
    const hidden = spans.filter(x => x.s!.max > x.s!.min && x.s!.max - x.s!.min < axis * 0.04).map(x => x.f.label);
    return hidden.length ? hidden : null;
  }, [data, drawn, together, normalize]);

  const readings = series.reduce((n, s) => n + s.data.length, 0);
  const nothing = !!data && readings === 0;
  // Weeks before the first reading would squeeze the data into a corner, so the graph starts where the readings do.
  const first = useMemo(() => {
    if (!data || compare || data.to - data.from <= DAY) return null;
    let t = Infinity; for (const s of series) if (s.data.length) t = Math.min(t, +new Date(s.data[0].ts));
    return Number.isFinite(t) && t - data.from > (data.to - data.from) * 0.08 ? t : null;
  }, [data, series, compare]);
  const chart = data && !nothing && {
    from: first == null ? data.from : Math.max(data.from, first - (data.to - first) * 0.02), to: data.to, bucketMs: data.bucketMs, displayTz: tz, showArea, markers, whole: true,
    onZoom: (from: number, to: number) => { setBefore(b => b ?? range); go({ id: 'custom', from, to }); },
    onReset: () => (before ? zoomOut() : back()),
  };

  const rows = useMemo(() => {
    if (!table && !data) return [];
    const byTime = new Map<number, Record<string, Point>>();
    for (const s of series) for (const p of s.data as Point[]) {
      const row = byTime.get(p.ts) ?? {};
      row[s.key] = p;
      byTime.set(p.ts, row);
    }
    return [...byTime].sort((a, b) => b[0] - a[0]);
  }, [series, table, data]);

  return (
    <section className="explorer" aria-busy={isPending || isPlaceholderData}>
      <div className="explorer-bar">
        {ranges?.length !== 0 && <RangePicker value={range} onChange={r => { setBefore(null); go(r); }} ids={ranges} tz={tz} />}
        <div className="explorer-tools">
          <button type="button" className="btn btn-sm btn-icon" title="Earlier" aria-label="Earlier" onClick={() => shift(-1)}><ChevronLeft size={14} /></button>
          <button type="button" className="btn btn-sm btn-icon" title="Later" aria-label="Later" onClick={() => shift(1)} disabled={!('from' in range)}><ChevronRight size={14} /></button>
          <button type="button" className="btn btn-sm btn-icon" title="Show a longer period" aria-label="Show a longer period" onClick={wider}><ZoomOut size={14} /></button>
          {history.current.length > 0 && (
            <button type="button" className="btn btn-sm btn-icon" title="Back to the previous view" aria-label="Back to the previous view" onClick={back}><Undo2 size={14} /></button>
          )}
          {!compact && <>
            <button type="button" className={`btn btn-sm ${compare ? 'btn-on' : ''}`} aria-pressed={compare} onClick={() => setCompare(v => !v)}>Compare</button>
            <button type="button" className={`btn btn-sm ${unusual ? 'btn-on' : ''}`} aria-pressed={unusual} onClick={() => setUnusual(v => !v)} title="Mark readings that do not fit their surroundings"><Radar size={13} /> Unusual</button>
            <button type="button" className={`btn btn-sm ${table ? 'btn-on' : ''}`} aria-pressed={table} onClick={() => setTable(v => !v)}><Table2 size={13} /> Table</button>
            {deviceId && <Link className="btn btn-sm" to={reportLink([deviceId], range, keys)}><Download size={13} /> Export</Link>}
          </>}
          {drawn.length > 1 && (
            <div className="seg" role="group" aria-label="Chart layout">
              <button type="button" aria-pressed={layout === 'overlay'} className={layout === 'overlay' ? 'on' : ''} onClick={() => setLayout('overlay')}>Overlaid</button>
              <button type="button" aria-pressed={layout === 'lanes'} className={layout === 'lanes' ? 'on' : ''} onClick={() => setLayout('lanes')}>Stacked</button>
            </div>
          )}
          {together && (
            <button type="button" className={`btn btn-sm ${normalize ? 'btn-on' : ''}`} aria-pressed={normalize} onClick={() => setNormalize(v => !v)}
              title="Draw each parameter from its own lowest (0%) to its own highest (100%), to compare shapes">Normalize</button>
          )}
          {extra}
        </div>
      </div>

      {together && !!series.length && (
        <div className="explorer-legend" role="group" aria-label="Bring one parameter forward">
          {drawn.map(f => (
            <button key={f.key} type="button" aria-pressed={pinned === f.key} className={pinned === f.key ? 'on' : ''} title={pinned === f.key ? 'Show all equally' : `Keep ${f.label} in front`}
              onClick={() => setPinned(p => (p === f.key ? null : f.key))} onPointerEnter={() => setPointed(f.key)} onPointerLeave={() => setPointed(null)}
              onFocus={() => setPointed(f.key)} onBlur={() => setPointed(null)}>
              <i style={{ background: f.color }} />{f.label}{f.unit && <small>{f.unit}</small>}
            </button>
          ))}
        </div>
      )}

      <div className={`explorer-plot ${isPlaceholderData ? 'is-loading' : ''}`} style={{ minHeight: height, position: 'relative' }}>
        {(isPlaceholderData || isPending && !!deviceId && fields.length > 0) && !isError && <Working key={JSON.stringify(range)} title="Loading the graph" />}
        {before && <button type="button" className="btn btn-sm btn-primary chart-reset" onClick={zoomOut}><ZoomOut size={13} /> Zoom out</button>}
        {isError ? (
          <div className="explorer-empty" style={{ height }}>
            <strong>The chart could not be loaded</strong>
            <button type="button" className="btn btn-sm" onClick={() => refetch()}>Try again</button>
          </div>
        ) : !deviceId || !keys.length ? (
          <div className="explorer-empty" style={{ height }}><span>{deviceId ? 'Choose a parameter to draw' : 'Choose a device'}</span></div>
        ) : isPending ? (
          <div className="skeleton" style={{ height }} />
        ) : nothing ? (
          <div className="explorer-empty" style={{ height }}>
            <strong>No readings between {formatMoment(data.from, tz)} and {formatMoment(data.to, tz)}</strong>
            {data.lastDataAt ? <>
              <span>The last data arrived {formatDuration(Date.now() - data.lastDataAt)} ago.</span>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => {
                const span = rangeSpan(range);
                go({ id: 'custom', from: data.lastDataAt! - span * 0.95, to: data.lastDataAt! + span * 0.05 });
              }}>Show the last data</button>
            </> : <span>This device has not sent any data yet.</span>}
          </div>
        ) : chart && (layout === 'lanes' ? (
          series.map((s, i) => (
            <div key={s.key} className="explorer-lane">
              <div className="explorer-lane-name"><span className="chart-key" style={{ background: s.color }} />{s.name}{s.unit && <span className="faint">{s.unit}</span>}</div>
              <LineChart {...chart} series={[s]} height={Math.max(110, height / series.length + 20)} hoverTs={hover} onHover={setHover} showXAxis={i === series.length - 1} />
            </div>
          ))
        ) : <LineChart {...chart} series={series} height={height} normalize={normalize} focus={inFront < 0 ? null : inFront} />)}
      </div>

      {first != null && !nothing && <p className="explorer-flat">The first reading in this period is from {formatMoment(first, tz)}, so the graph starts there.</p>}
      {flat && !nothing && (
        <p className="explorer-flat">
          {flat.length > 1 ? `${flat.slice(0, -1).join(', ')} and ${flat[flat.length - 1]} look` : `${flat[0]} looks`} flat because everything shares one scale.{' '}
          <button type="button" className="over-link" onClick={() => setNormalize(true)}>Normalize</button> or{' '}
          <button type="button" className="over-link" onClick={() => setLayout('lanes')}>stack them</button> to see the changes.
        </p>
      )}

      {data && !nothing && (
        <div className="explorer-stats">
          {series.map(s => {
            const st = data.stats[s.key];
            const prev = previous?.stats[s.key];
            const spread = st ? st.max - st.min : 0;
            const change = st && prev && prev.count > 5 ? st.avg - prev.avg : null;
            return (
              <div key={s.key} className="explorer-stat">
                <div className="explorer-stat-name"><span className="chart-key" style={{ background: s.color }} />{s.name}</div>
                {st ? <dl>
                  <div><dt>Latest</dt><dd>{formatValue(st.last, spread)} <small>{s.unit}</small></dd></div>
                  <div><dt>Average</dt><dd>{formatValue(st.avg, spread)}{change != null && Math.abs(change) >= spread * 0.005 && (
                    <small title="Compared with the period before"> {change > 0 ? '▲' : '▼'} {formatValue(Math.abs(change), spread)}</small>
                  )}</dd></div>
                  <div><dt>Lowest</dt><dd>{formatValue(st.min, spread)}</dd></div>
                  <div><dt>Highest</dt><dd>{formatValue(st.max, spread)}</dd></div>
                </dl> : <span className="faint">No readings</span>}
              </div>
            );
          })}
        </div>
      )}

      {data && !nothing && !compact && (
        <p className="explorer-story">
          {series.slice(0, 2).map(s => describeSeries(drawn.find(f => f.key === s.key)!, s.data as Point[], data.bucketMs, data, previous, tz)).filter(Boolean).join(' ')}
          <span className="faint"> {data.bucketMs ? `Each point covers ${formatDuration(data.bucketMs)}; the shaded band shows its lowest and highest reading.` : 'Every reading is drawn.'} Drag across the chart to zoom in; the Zoom out button takes you back.</span>
        </p>
      )}

      {data && !nothing && !compact && (() => {
        const replies = answers(drawn.map((f, i) => ({ field: f, points: series[i].data as Point[] })), data, previous, alerts ?? [], tz);
        const reply = replies.find(r => r.ask === asked);
        return <>
          <div className="explorer-asks" role="group" aria-label="Ask about this data">
            {replies.map(r => <button key={r.ask} type="button" className={`btn btn-sm ${asked === r.ask ? 'btn-on' : ''}`} aria-pressed={asked === r.ask}
              onClick={() => { setAsked(asked === r.ask ? null : r.ask); if (r.needsBefore) setCompare(true); }}>{r.ask}</button>)}
          </div>
          {reply && <ul className="explorer-answer" aria-live="polite">{reply.lines.map(l => <li key={l.text}>{l.text}{l.t != null && (
            <button type="button" className="over-link" onClick={() => { const span = Math.max((data.to - data.from) / 8, 10 * MINUTE); go({ id: 'custom', from: l.t! - span / 2, to: Math.min(l.t! + span / 2, Date.now()) }); }}>Show me</button>)}</li>)}</ul>}
        </>;
      })()}

      {table && data && !nothing && (
        <div className="table-responsive explorer-table">
          <table className="table">
            <thead><tr><th>Time</th>{series.map(s => <th key={s.key}>{s.name}{s.unit && ` (${s.unit})`}</th>)}</tr></thead>
            <tbody>
              {rows.slice(0, 200).map(([ts, row]) => (
                <tr key={ts}>
                  <td className="mono">{formatMoment(ts, tz, true)}</td>
                  {series.map(s => <td key={s.key} className="mono num">{formatValue(row[s.key]?.value)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 200 && <p className="faint" style={{ fontSize: 12, padding: '10px 0' }}>Showing the latest 200 of {rows.length}. Export for all of them.</p>}
        </div>
      )}
    </section>
  );
}
