import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { devicesApi } from '@/api/devices';
import { telemetryApi } from '@/api/telemetry';
import { TelemetryExplorer } from '@/components/charts/TelemetryExplorer';
import { fieldColors } from '@/components/charts/colors';
import { formatValue, preset, type TimeRange } from '@/components/charts/time';
import { useSocket } from '@/hooks/useSocket';
import { useDeviceFields } from '@/lib/fields';
import { getCategoryIconInfo, timeAgo } from '@/lib/utils';

export function TelemetryPage() {
  const queryClient = useQueryClient();
  const { on } = useSocket();
  const [params, setParams] = useSearchParams();
  const [range, setRange] = useState<TimeRange>(preset('24h'));
  const [chosen, setChosen] = useState<Record<string, string[]>>({}); // remembered per device
  const [area, setArea] = useState(false);
  const [filter, setFilter] = useState('');

  const { data: list, isLoading } = useQuery({ queryKey: ['devices', 'telemetry-page'], queryFn: () => devicesApi.list({ limit: 500 }) });
  const devices = (list?.devices ?? []) as any[];
  const deviceId: string | undefined = params.get('device') ?? devices.find(d => d.status === 'online')?._id ?? devices[0]?._id;
  const device = devices.find(d => d._id === deviceId);

  const { data: latest } = useQuery({
    queryKey: ['telemetry', 'latest', deviceId], queryFn: () => telemetryApi.latest(deviceId!), enabled: !!deviceId, refetchInterval: 30_000,
  });
  const values = (latest?.fields ?? {}) as Record<string, unknown>;
  const fields = useDeviceFields(device, values);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = on<any>('telemetry.update', e => {
      if (e?.deviceId === deviceId) timer ??= setTimeout(() => { timer = null; queryClient.invalidateQueries({ queryKey: ['telemetry', 'latest', deviceId] }); }, 1500);
    });
    return () => { stop(); if (timer) clearTimeout(timer); };
  }, [deviceId, on, queryClient]);

  const selected = useMemo(() => {
    const own = (chosen[deviceId ?? ''] ?? []).filter(k => fields.some(f => f.key === k));
    return own.length ? own : fields.slice(0, 1).map(f => f.key);
  }, [chosen, deviceId, fields]);

  const colors = useMemo(() => fieldColors(fields, selected), [fields, selected]);

  const toggle = (key: string) => {
    const next = selected.includes(key) ? selected.filter(k => k !== key) : [...selected, key].slice(-6);
    if (next.length) setChosen(c => ({ ...c, [deviceId!]: next }));
  };

  const shown = devices.filter(d => d.name.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1><em>Telemetry</em>.</h1>
          <p className="lede">Choose a device and up to six parameters. Drag across the chart to look closer.</p>
        </div>
        {device && <div className="meta"><Link className="btn btn-sm" to={`/devices/${deviceId}`}>Open {device.name} <ArrowRight size={13} /></Link></div>}
      </div>

      <div className="telemetry-layout">
        <aside>
          {devices.length > 8 && <input className="input" placeholder="Find a device" value={filter} onChange={e => setFilter(e.target.value)} style={{ marginBottom: 10 }} />}
          <div className="telemetry-devices">
            {isLoading && [0, 1, 2].map(i => <div key={i} className="skeleton" style={{ height: 46, marginBottom: 6 }} />)}
            {shown.map(d => {
              const { Icon } = getCategoryIconInfo(d.category);
              return (
                <button key={d._id} className={`map-row ${d._id === deviceId ? 'is-on' : ''}`} onClick={() => setParams({ device: d._id }, { replace: true })}>
                  <Icon size={15} />
                  <span><b>{d.name}</b><small>{d.lastSeenAt ? timeAgo(d.lastSeenAt) : 'Never seen'}</small></span>
                  <span className={`dot dot-${d.status}`} title={d.status} />
                </button>
              );
            })}
            {!isLoading && !devices.length && <p className="dim" style={{ fontSize: 13 }}>No devices yet. <Link className="acc" to="/devices">Add the first one</Link>.</p>}
          </div>
        </aside>

        <div style={{ minWidth: 0 }}>
          {fields.length > 0 && (
            <div className="telemetry-fields" role="group" aria-label="Parameters">
              {fields.map(f => {
                const active = selected.includes(f.key);
                const v = values[f.key];
                return (
                  <button key={f.key} aria-pressed={active} className={active ? 'is-on' : ''} onClick={() => toggle(f.key)}>
                    <span><i style={{ background: active ? colors[f.key] : 'transparent' }} />{f.label}</span>
                    <b>{typeof v === 'boolean' ? (v ? 'On' : 'Off') : formatValue(v as number)} <small>{f.unit}</small></b>
                  </button>
                );
              })}
            </div>
          )}
          <TelemetryExplorer deviceId={deviceId} deviceName={device?.name} fields={fields} selected={selected} range={range} onRangeChange={setRange}
            height={380} showArea={area}
            extra={<button className={`btn btn-sm ${area ? 'btn-on' : ''}`} aria-pressed={area} onClick={() => setArea(a => !a)}>Fill</button>} />
        </div>
      </div>
    </div>
  );
}
