import { useMemo, useRef, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { telemetryApi, type SeriesPoint, type Timeseries } from '@/api/telemetry';
import { describeSeries, type FieldInfo } from '@/components/charts/TelemetryExplorer';
import { answers } from '@/components/charts/answers';
import { DAY, MINUTE, exactly, formatDuration, formatMoment, formatValue, type Point } from '@/components/charts/time';
import { compareRuns, type Run } from './runs';
import type { TimeLine } from './Timeline';

const toPoint = ([ts, value, min, max]: SeriesPoint): Point => ({ ts, value, min, max });
const Key = ({ line }: { line: TimeLine }) => <span className="chart-key" style={{ background: line.color }} />;

/** The figures behind the part on screen, for each device. */
export function usePeriod(devices: string[], fields: string[], from: number, to: number) {
  const keys = [...fields].sort();
  // Several queries at once do not hand on what they had before, so it is kept here: the figures stay until the new ones arrive.
  const kept = useRef<Record<string, Timeseries | undefined>>({});
  const got = useQueries({
    queries: devices.map(id => ({
      queryKey: ['explore-period', id, keys.join(), from, to], enabled: keys.length > 0 && to > from,
      queryFn: () => telemetryApi.timeseries(id, keys, from, to, 400), staleTime: MINUTE,
    })),
    combine: r => ({ data: Object.fromEntries(devices.map((id, i) => [id, r[i].data])) as Record<string, Timeseries | undefined>, stale: r.some(x => x.isPending) }),
  });
  for (const id of devices) if (got.data[id]) kept.current[id] = got.data[id];
  const missing = devices.some(id => !got.data[id]);
  return useMemo(() => (missing ? { stale: got.stale, data: Object.fromEntries(devices.map(id => [id, got.data[id] ?? kept.current[id]])) as Record<string, Timeseries | undefined> } : got), [got, missing, devices]);
}

export function Facts({ lines, period, stale, fields, device, alerts, tz, table, onShow }: {
  lines: TimeLine[]; period: Record<string, Timeseries | undefined>; stale: boolean; fields: FieldInfo[];
  /** Set when one device is on screen: then its story and questions fit. */
  device?: string; alerts: any[]; tz: string; table: boolean; onShow: (t: number) => void;
}) {
  const [asked, setAsked] = useState<string | null>(null);
  const [wantBefore, setWantBefore] = useState(false);
  const data = device ? period[device] : undefined, keys = lines.map(l => l.field).sort();
  const { data: before } = useQuery({
    queryKey: ['explore-before', device, keys.join(), Math.round((data?.from ?? 0) / 1000), Math.round((data?.to ?? 0) / 1000)], enabled: !!data && wantBefore,
    queryFn: () => telemetryApi.timeseries(device!, keys, data!.from - (data!.to - data!.from), data!.from, 400), staleTime: 5 * MINUTE,
  });
  const drawn = useMemo(() => !data ? [] : lines.flatMap(l => { const f = fields.find(x => x.key === l.field); return f ? [{ field: f, points: (data.series[l.field] ?? []).map(toPoint) }] : []; }), [data, lines, fields]);
  const replies = useMemo(() => (data ? answers(drawn, data, before, alerts, tz) : []), [data, drawn, before, alerts, tz]);
  const reply = replies.find(r => r.ask === asked);
  const rows = useMemo(() => {
    if (!table) return [];
    const at = new Map<number, Record<string, number>>();
    for (const l of lines) for (const p of period[l.device]?.series[l.field] ?? []) { const row = at.get(p[0]) ?? {}; row[l.id] = p[1]; at.set(p[0], row); }
    return [...at].sort((a, b) => b[0] - a[0]);
  }, [table, lines, period]);
  const some = lines.some(l => period[l.device]?.stats[l.field]);
  if (!some) return null;
  const window = lines.map(l => period[l.device]).find(Boolean)!;
  return (
    <div className={stale ? 'facts is-stale' : 'facts'} aria-busy={stale}>
      <p className="explore-showing">Figures for <b>{formatMoment(window.from, tz, exactly(window.to - window.from))} to {formatMoment(window.to, tz, exactly(window.to - window.from))}</b> <span>the part on screen</span></p>
      <div className="explorer-stats">{lines.map(l => {
        const s = period[l.device]?.stats[l.field], spread = s ? s.max - s.min : 0;
        return <div key={l.id} className="explorer-stat"><div className="explorer-stat-name"><Key line={l} />{l.label}</div>
          {s ? <dl><div><dt>Last</dt><dd>{formatValue(s.last, spread)} <small>{l.unit}</small></dd></div><div><dt>Average</dt><dd>{formatValue(s.avg, spread)}</dd></div><div><dt>Lowest</dt><dd>{formatValue(s.min, spread)}</dd></div><div><dt>Highest</dt><dd>{formatValue(s.max, spread)}</dd></div></dl> : <span className="faint">No readings here</span>}</div>;
      })}</div>
      {data && <p className="explorer-story">{drawn.slice(0, 2).map(d => describeSeries(d.field, d.points, data.bucketMs, data, undefined, tz)).filter(Boolean).join(' ')}</p>}
      {replies.length > 0 && <div className="explorer-asks" role="group" aria-label="Ask about this data">{replies.map(r => <button key={r.ask} type="button" className={`btn btn-sm ${asked === r.ask ? 'btn-on' : ''}`} aria-pressed={asked === r.ask} onClick={() => { setAsked(asked === r.ask ? null : r.ask); if (r.needsBefore) setWantBefore(true); }}>{r.ask}</button>)}</div>}
      {reply && <ul className="explorer-answer" aria-live="polite">{reply.lines.map(l => <li key={l.text}>{l.text}{l.t != null && <button type="button" className="over-link" onClick={() => onShow(l.t!)}>Show me</button>}</li>)}</ul>}
      {table && <div className="table-responsive explorer-table"><table className="table"><thead><tr><th>Time</th>{lines.map(l => <th key={l.id}>{l.label}{l.unit && ` (${l.unit})`}</th>)}</tr></thead>
        <tbody>{rows.slice(0, 200).map(([t, row]) => <tr key={t}><td className="mono">{formatMoment(t, tz, exactly(Math.min(20_000, window.to - window.from)))}</td>{lines.map(l => <td key={l.id} className="mono num">{formatValue(row[l.id])}</td>)}</tr>)}</tbody></table>
        {rows.length > 200 && <p className="faint" style={{ fontSize: 12, padding: '10px 0' }}>Showing the latest 200 of {rows.length}. Export for all of them.</p>}</div>}
    </div>
  );
}

/** What sets the runs apart, in words, and the figures it rests on. */
export function RunFacts({ runs, fields, lines, tz }: { runs: Run[]; fields: FieldInfo[]; lines: TimeLine[]; tz: string }) {
  const keys = fields.map(f => f.key).sort();
  const found = useQueries({ queries: runs.map(r => ({
    queryKey: ['explore-run', r.device, r.from, r.to, keys.join()], enabled: keys.length > 0, staleTime: 5 * MINUTE,
    queryFn: () => telemetryApi.timeseries(r.device, keys, r.from, r.to, 1000),
  })) });
  if (runs.length < 2) return <p className="explorer-flat">Add a second run to see what sets them apart.</p>;
  if (found.some(f => f.isError)) return <p className="explorer-flat">The runs could not be compared. <button type="button" className="over-link" onClick={() => found.forEach(f => f.isError && f.refetch())}>Try again</button></p>;
  if (found.some(f => f.isPending)) return <p className="explorer-flat" role="status">Comparing the runs</p>;
  return (
    <div className="facts">{fields.map(f => (
      <section key={f.key} className="run-facts">
        <h3>{f.label}</h3>
        <ul>{compareRuns(runs, found.map(x => x.data?.series[f.key]), f).map(t => <li key={t}>{t}</li>)}</ul>
        <div className="table-responsive"><table className="table"><thead><tr><th>Run</th><th>Started</th><th>Length</th><th>Average</th><th>Lowest</th><th>Highest</th></tr></thead><tbody>{runs.map((r, i) => {
          const s = found[i].data?.stats[f.key], spread = s ? s.max - s.min : 0, line = lines.find(l => l.id === `${i}|${f.key}`);
          return <tr key={i}><td>{line && <Key line={line} />} {r.name}</td><td>{formatMoment(r.from, tz)}</td><td>{formatDuration(Math.round((r.to - r.from) / (r.to - r.from > DAY ? 3_600_000 : 60_000)) * (r.to - r.from > DAY ? 3_600_000 : 60_000))}</td>
            {s ? <><td className="num">{formatValue(s.avg, spread)} {f.unit}</td><td className="num">{formatValue(s.min, spread)}</td><td className="num">{formatValue(s.max, spread)}</td></> : <td colSpan={3} className="faint">No readings</td>}</tr>;
        })}</tbody></table></div>
      </section>))}</div>
  );
}
