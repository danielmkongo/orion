import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import apiClient from '@/api/client';
import { devicesApi } from '@/api/devices';
import { telemetryApi } from '@/api/telemetry';
import { ActivityChart } from '@/components/charts/ActivityChart';
import { RangePicker, TelemetryExplorer } from '@/components/charts/TelemetryExplorer';
import { preset, refreshEvery, resolveRange, type TimeRange } from '@/components/charts/time';
import { useSocket } from '@/hooks/useSocket';
import { useDeviceFields } from '@/lib/fields';
import { useFmtTs } from '@/lib/use-fmt-ts';
import { getCategoryIconInfo, timeAgo } from '@/lib/utils';
import { useAuthStore } from '@/store/auth.store';

interface Overview {
  from: number; to: number; bucketMs: number;
  devices: { total: number; online: number; offline: number };
  messages: { total: number; buckets: Array<{ t: number; count: number }> };
  busiest: Array<{ deviceId: string; name: string; count: number }>;
  alerts: { active: Record<string, number>; times: Array<{ t: number; severity: string }> };
}

const RANGES = ['1h', '6h', '24h', '7d', '30d'];
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function greeting(tz: string) {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date()));
  return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/** The greeting as Orion wrote it, with the name set apart. */
function Hello({ line, name }: { line: string; name: string }) {
  const i = line.indexOf(name);
  return i < 0 ? <>{line}</> : <>{line.slice(0, i)}<em>{name}</em>{line.slice(i + name.length)}</>;
}

interface Greeting { hello: string; name: string; calm: string | null; news: { text: string; deviceId: string; device: string } | null }

export function DashboardPage() {
  const navigate = useNavigate();
  const user = useAuthStore(s => s.user);
  const { displayTz: tz } = useFmtTs();
  const { on } = useSocket();
  const [range, setRange] = useState<TimeRange>(preset('24h'));
  const [before, setBefore] = useState<TimeRange | null>(null); // the view a bar was opened from
  const [featured, setFeatured] = useState('');
  const [field, setField] = useState<Record<string, string>>({});
  const live = useRef(new Map<string, HTMLElement>());

  const { data: overview, isPending } = useQuery({
    queryKey: ['overview', range],
    queryFn: () => {
      const { from, to } = resolveRange(range);
      return apiClient.get<Overview>('/dashboard/overview', { params: { from, to } }).then(r => r.data);
    },
    refetchInterval: refreshEvery(range),
    placeholderData: keepPreviousData,
  });
  const { data: list, isPending: loadingDevices } = useQuery({ queryKey: ['devices', 'dashboard'], queryFn: () => devicesApi.list({ limit: 200 }), refetchInterval: 30_000 });
  const { data: alertList } = useQuery({
    queryKey: ['alerts', 'active', 6],
    queryFn: () => apiClient.get<{ data: any[]; total: number }>('/alerts', { params: { status: 'active', limit: 6 } }).then(r => r.data),
    refetchInterval: 30_000,
  });

  const devices = (list?.devices ?? []) as any[];
  const names = useMemo(() => new Map(devices.map(d => [d._id, d.name])), [devices]);
  const troubled = alertList?.data.find(a => a.deviceId && names.has(a.deviceId))?.deviceId;
  const deviceId: string | undefined = featured || troubled || overview?.busiest[0]?.deviceId || devices[0]?._id;
  const device = devices.find(d => d._id === deviceId);
  const { data: latest } = useQuery({
    queryKey: ['telemetry', 'latest', deviceId], queryFn: () => telemetryApi.latest(deviceId!), enabled: !!deviceId, refetchInterval: 30_000,
  });
  const fields = useDeviceFields(device, latest?.fields as Record<string, unknown> | undefined);
  const chosen = fields.find(f => f.key === field[deviceId ?? '']) ?? fields[0];

  // A device's tile flashes when its reading arrives. Done on the element: a busy fleet would re-render the page constantly.
  useEffect(() => on<any>('telemetry.update', e => {
    const el = live.current.get(e?.deviceId ?? e?.data?.deviceId);
    if (!el || document.documentElement.classList.contains('no-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.animate([{ backgroundColor: 'hsl(var(--primary) / 0.28)' }, { backgroundColor: 'transparent' }], { duration: 1400, easing: 'ease-out' });
  }), [on]);

  const { data: hello } = useQuery({
    queryKey: ['greeting', tz], queryFn: () => apiClient.get<Greeting>('/insights/greeting', { params: { tz } }).then(r => r.data), staleTime: 15 * 60_000, retry: false,
  });

  const total = overview?.devices.total ?? 0;
  const quiet = overview?.devices.offline ?? 0;
  const active = alertList?.total ?? 0;
  const severe = (overview?.alerts.active.critical ?? 0) + (overview?.alerts.active.error ?? 0);
  const busiestMax = overview?.busiest[0]?.count ?? 1;

  // Trouble first, then whoever spoke last.
  const wall = [...devices].sort((a, b) => Number(b.status === 'error') - Number(a.status === 'error') || +new Date(b.lastSeenAt ?? 0) - +new Date(a.lastSeenAt ?? 0));

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1>{hello ? <Hello line={hello.hello} name={hello.name} /> : <>{greeting(tz)}, <em>{user?.name?.split(' ')[0] ?? 'there'}</em>.</>}</h1>
          {hello?.news && <p className="hello-news">{hello.news.text} <Link to={`/devices/${hello.news.deviceId}`}>{hello.news.device}</Link></p>}
          {hello?.calm && active === 0 && quiet === 0 && <p className="hello-news">{hello.calm}</p>}
          {overview && (
            <p className="lede">
              {total === 0 ? 'Three steps to your first chart.'
                : <>{quiet === 0 ? `All ${plural(total, 'device')} are reporting.` : `${overview.devices.online} of ${plural(total, 'device')} are reporting; ${quiet} ${quiet === 1 ? 'is' : 'are'} silent.`}
                  {' '}{active === 0 ? 'Nothing needs attention.' : <Link to="/alerts" className="acc">{severe ? `${severe} serious of ${plural(active, 'active alert')}` : plural(active, 'active alert')}</Link>}</>}
            </p>
          )}
        </div>
      </div>

      {total === 0 && overview ? (
        <ol className="dash-start">
          <li><b>Register a device</b><p>Give it a name and choose how it connects: HTTP, MQTT, WebSocket or CoAP.</p><Link to="/devices" className="btn btn-primary">Register a device</Link></li>
          <li><b>Send the first reading</b><p>The device page writes the code for your board, with its key filled in.</p></li>
          <li><b>Watch it arrive</b><p>Charts, the map and alerts start with the first message. Nothing to set up.</p></li>
        </ol>
      ) : <>
      <section className="dash-activity">
        <div className="dash-head">
          <div>
            <h2>{overview ? <>{overview.messages.total.toLocaleString()} <span>readings received</span></> : <span>Counting readings…</span>}</h2>
          </div>
          {before && range.id === 'custom' && <button type="button" className="btn btn-sm btn-primary" onClick={() => { setRange(before); setBefore(null); }}>Zoom out</button>}
          <RangePicker value={range} onChange={r => { setBefore(null); setRange(r); }} ids={RANGES} tz={tz} />
        </div>
        {isPending ? <div className="skeleton" style={{ height: 180 }} />
          : overview && <ActivityChart {...overview} buckets={overview.messages.buckets} alerts={overview.alerts.times} tz={tz} onZoom={(from, to) => { setBefore(b => b ?? range); setRange({ id: 'custom', from, to }); }} />}
      </section>

      <div className="dash-split">
        <section>
          <div className="dash-head">
            <h2>Up close</h2>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select className="select" aria-label="Device" value={deviceId ?? ''} onChange={e => setFeatured(e.target.value)}>
                {devices.map(d => <option key={d._id} value={d._id}>{d.name}</option>)}
              </select>
              <select className="select" aria-label="Parameter" value={chosen?.key ?? ''} disabled={!fields.length} onChange={e => setField(f => ({ ...f, [deviceId!]: e.target.value }))}>
                {fields.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
              </select>
            </div>
          </div>
          <TelemetryExplorer compact deviceId={deviceId} deviceName={device?.name} fields={fields} selected={chosen ? [chosen.key] : []} range={range} onRangeChange={setRange} ranges={[]} height={280} showArea />
        </section>

        <aside>
          <div className="dash-head"><h2>Needs attention</h2>{active > 0 && <Link to="/alerts" className="acc">All {active}</Link>}</div>
          {(alertList?.data ?? []).map(a => (
            <Link key={a._id} className="dash-alert" to={a.deviceId ? `/devices/${a.deviceId}` : '/alerts'}>
              <i className={`dot ${a.severity === 'critical' || a.severity === 'error' ? 'dot-error' : a.severity === 'warning' ? 'dot-warn' : 'dot-info'}`} />
              <span><b>{a.title ?? a.message}</b><small>{names.get(a.deviceId) ? `${names.get(a.deviceId)}, ` : ''}{timeAgo(a.createdAt)}</small></span>
            </Link>
          ))}
          {alertList && active === 0 && <p className="dim" style={{ fontSize: 13.5 }}>No active alerts.</p>}

          {!!overview?.busiest.length && (
            <>
              <div className="dash-head" style={{ marginTop: 28 }}><h2>Most talkative</h2></div>
              {overview.busiest.map(b => (
                <button key={b.deviceId} className="dash-busy" onClick={() => setFeatured(b.deviceId)}>
                  <span>{b.name}</span><b>{b.count.toLocaleString()}</b>
                  <i style={{ width: `${(b.count / busiestMax) * 100}%` }} />
                </button>
              ))}
            </>
          )}
        </aside>
      </div>

      <section>
        <div className="dash-head"><h2>The fleet</h2><Link to="/devices" className="btn btn-sm">All devices <ArrowRight size={13} /></Link></div>
        {loadingDevices && <div className="skeleton" style={{ height: 120 }} />}
        <div className="dash-wall">
          {wall.slice(0, 24).map(d => {
            const { Icon } = getCategoryIconInfo(d.category);
            return (
              <button key={d._id} ref={el => { if (el) live.current.set(d._id, el); else live.current.delete(d._id); }} onClick={() => navigate(`/devices/${d._id}`)}>
                <Icon size={16} />
                <span><b>{d.name}</b><small>{d.lastSeenAt ? timeAgo(d.lastSeenAt) : 'Never seen'}</small></span>
                <i className={`dot dot-${d.status}`} title={d.status} />
              </button>
            );
          })}
        </div>
      </section>
      </>}
    </div>
  );
}
