import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Circle, List, Pause, Pentagon, Play, Route, Search, Trash2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { devicesApi } from '@/api/devices';
import { telemetryApi } from '@/api/telemetry';
import { geofenceApi, type Geofence, type GeofenceCreate } from '@/api/geofence';
import { errorMessage } from '@/api/client';
import { OrionMap, type MapPin, type MapTrack, type MapZone } from '@/components/map';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { formatMoment, formatValue, preset, resolveRange, type TimeRange } from '@/components/charts/time';
import { RangePicker } from '@/components/charts/TelemetryExplorer';
import { useSocket } from '@/hooks/useSocket';
import { useDeviceFields } from '@/lib/fields';
import { distance, formatDistance, readLocation, type LatLng, type Zone } from '@/lib/geo';
import { useFmtTs } from '@/lib/use-fmt-ts';
import { getCategoryIconInfo, timeAgo } from '@/lib/utils';

const ZONE_COLORS = ['#FF5B1F', '#257de0', '#00a888', '#d28e05', '#e24d8b', '#6a4ce2'];
const PIN_COLORS: Record<string, string> = {
  tracker: '#FF5B1F', environmental: '#10B981', energy: '#FACC15', water: '#3B82F6', industrial: '#F97316', gateway: '#06B6D4',
  research: '#EC4899', telemetry: '#8B5CF6', pump: '#14B8A6', mobile: '#F59E0B', fixed: '#6366F1', custom: '#8B5CF6',
};
const PIN_ICONS: Record<string, string> = {
  tracker: '◉', environmental: '◈', energy: '◆', water: '◇', industrial: '▣', gateway: '◎',
  research: '◍', telemetry: '◌', pump: '◐', mobile: '◑', fixed: '▪', custom: '◦',
};
const TRAIL_COLORS = ['#FF5B1F', '#3B82F6', '#10B981', '#FACC15', '#EC4899', '#8B5CF6', '#06B6D4', '#F97316'];
const NO_POINTS: TrackPoint[] = [];
const POSITION_KEYS = /^(lat|latitude|lng|lon|long|longitude|alt|altitude|accuracy)$/i;

interface MapDevice { _id: string; name: string; category: string; status: string; lastSeenAt?: string; location?: any; meta?: any }
interface TrackPoint extends LatLng { t: number; speed?: number }

export function MapPage() {
  const queryClient = useQueryClient();
  const { on } = useSocket();
  const [params, setParams] = useSearchParams();
  const selectedId = params.get('device');
  const select = (id: string | null) => setParams(id ? { device: id } : {}, { replace: true });

  const [tab, setTab] = useState<'devices' | 'zones'>('devices');
  const [text, setText] = useState('');
  const [status, setStatus] = useState('all');
  const [panel, setPanel] = useState(false); // small screens only
  const [draw, setDraw] = useState<'circle' | 'polygon' | null>(null);
  const [draft, setDraft] = useState<(Zone & { name: string; color: string; alertOnEnter: boolean; alertOnExit: boolean }) | null>(null);
  const [zoneFocus, setZoneFocus] = useState<{ key: string; zone: Zone } | null>(null);
  const [removing, setRemoving] = useState<Geofence | null>(null);
  const [routeOn, setRouteOn] = useState(false);
  const [trailColor, setTrailColor] = useState(() => localStorage.getItem('orion-trail-color') ?? TRAIL_COLORS[0]);
  const [zonesOn, setZonesOn] = useState(true);
  const [routeAt, setRouteAt] = useState<TrackPoint | null>(null);
  const [routePoints, setRoutePoints] = useState<TrackPoint[]>([]);

  const { data, isLoading } = useQuery({ queryKey: ['devices', 'map'], queryFn: () => devicesApi.list({ limit: 500 }), refetchInterval: 60_000 });
  const { data: zones = [] } = useQuery({ queryKey: ['geofences'], queryFn: () => geofenceApi.list(), staleTime: 30_000 });
  const devices = (data?.devices ?? []) as unknown as MapDevice[];

  // Positions arrive over the socket; one refresh every few seconds covers any number of moving devices.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => { timer ??= setTimeout(() => { timer = null; queryClient.invalidateQueries({ queryKey: ['devices', 'map'] }); }, 3000); };
    const stops = ['telemetry.update', 'device.online', 'device.offline'].map(e => on(e, refresh));
    return () => { stops.forEach(s => s()); if (timer) clearTimeout(timer); };
  }, [on, queryClient]);

  const changed = () => queryClient.invalidateQueries({ queryKey: ['geofences'] });
  const failed = (err: unknown) => toast.error(errorMessage(err, 'The zone could not be saved'));
  const create = useMutation({ mutationFn: (z: GeofenceCreate) => geofenceApi.create(z), onSuccess: () => { changed(); setDraft(null); toast.success('Zone saved'); }, onError: failed });
  const toggle = useMutation({ mutationFn: (id: string) => geofenceApi.toggle(id), onSuccess: changed, onError: failed });
  const remove = useMutation({ mutationFn: (id: string) => geofenceApi.remove(id), onSuccess: () => { changed(); toast.success('Zone deleted'); }, onError: failed });

  const selected = devices.find(d => d._id === selectedId) ?? null;
  const located = devices.filter(d => readLocation(d.location));
  const shown = devices.filter(d => (status === 'all' || d.status === status) && `${d.name} ${d.category}`.toLowerCase().includes(text.trim().toLowerCase()));
  const shownIds = new Set(shown.map(d => d._id));

  // The trail stays switched on while you go from one device to the next.
  useEffect(() => { if (!routeOn || !selectedId) { setRoutePoints(NO_POINTS); setRouteAt(null); } }, [routeOn, selectedId]);

  const pins = useMemo<MapPin[]>(() => devices.flatMap(d => {
    const position = readLocation(d.location);
    if (!position || !shownIds.has(d._id)) return [];
    const isSelected = d._id === selectedId;
    return [{
      id: d._id, position: isSelected && routeAt ? routeAt : position, label: d.name, color: d.status === 'error' ? '#C21D1D' : PIN_COLORS[d.category] ?? '#FF5B1F', icon: PIN_ICONS[d.category] ?? '●',
      live: d.status === 'online' && !routeAt, muted: d.status === 'offline' && !isSelected, selected: isSelected,
      heading: !routeAt && d.status === 'online' && Number(d.location?.speed) > 1 ? Number(d.location?.heading) || undefined : undefined,
    }];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [devices, selectedId, routeAt, text, status]);

  const mapZones = useMemo<MapZone[]>(() => [
    ...(zonesOn ? zones : []).map(z => ({ id: z._id, type: z.type, center: z.center, radius: z.radius, coordinates: z.coordinates, color: z.color, muted: !z.active })),
    ...(draft ? [{ ...draft, id: 'draft' }] : []),
  ], [zones, draft, zonesOn]);
  const tracks = useMemo<MapTrack[]>(() => (routePoints.length ? [{ id: 'route', points: routePoints, color: trailColor }] : []), [routePoints, trailColor]);

  const focus = zoneFocus
    ?? (routePoints.length > 1 ? { key: `route-${selectedId}-${routePoints[0].t}-${routePoints.length}`, points: routePoints } : null)
    ?? (selected && readLocation(selected.location) ? { key: selected._id, at: readLocation(selected.location)! } : null);

  const pick = (d: MapDevice) => {
    setZoneFocus(null);
    if (!readLocation(d.location)) { toast('This device has not reported a position yet'); return; }
    select(d._id === selectedId ? null : d._id);
    setPanel(false);
  };

  const save = () => {
    if (!draft) return;
    const { name, type, center, radius, coordinates, color, alertOnEnter, alertOnExit } = draft;
    create.mutate({ name: name.trim(), type, center, radius, coordinates, color, alertOnEnter, alertOnExit, active: true, deviceIds: [] });
  };
  const begin = (type: 'circle' | 'polygon') => { setDraft(null); setZoneFocus(null); setDraw(type); setPanel(false); };

  return (
    <div className="map-page">
      <OrionMap
        pins={pins} zones={mapZones} tracks={tracks} focus={focus} search switcher draw={draw}
        tools={<label className="orion-map-check"><input type="checkbox" checked={zonesOn} onChange={e => setZonesOn(e.target.checked)} /> Zones</label>}
        onPinClick={id => { const d = devices.find(x => x._id === id); if (d) pick(d); }}
        onClick={() => { if (selectedId && !routeOn) select(null); }}
        onZoneClick={id => { setTab('zones'); setPanel(true); const z = zones.find(x => x._id === id); if (z) setZoneFocus({ key: `${id}-${Date.now()}`, zone: z }); }}
        onDraw={z => { setDraw(null); setZonesOn(true); setTab('zones'); setPanel(true); setDraft({ ...z, name: '', color: ZONE_COLORS[zones.length % ZONE_COLORS.length], alertOnEnter: true, alertOnExit: true }); }}
        onDrawCancel={() => setDraw(null)}
      >
        <button type="button" className="btn map-panel-button" onClick={() => setPanel(true)}><List size={14} /> Devices and zones</button>
        {!isLoading && !located.length && <div className="map-none">No device has reported a position yet. Positions appear here as soon as one does.</div>}
        {selected && (
          <DeviceCard device={selected} onClose={() => select(null)} routeOn={routeOn} onRoute={setRouteOn} onPoints={setRoutePoints} onCursor={setRouteAt}
            color={trailColor} onColor={c => { setTrailColor(c); localStorage.setItem('orion-trail-color', c); }} />
        )}
      </OrionMap>

      <aside className={`map-panel ${panel ? 'is-open' : ''}`}>
        <div className="map-panel-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'devices'} onClick={() => setTab('devices')}>Devices <span>{devices.length}</span></button>
          <button role="tab" aria-selected={tab === 'zones'} onClick={() => setTab('zones')}>Zones <span>{zones.length}</span></button>
          <button className="map-panel-close" aria-label="Close" onClick={() => setPanel(false)}><X size={16} /></button>
        </div>

        {tab === 'devices' ? <>
          <div className="map-panel-filters">
            <label className="orion-map-search" style={{ flex: '1 1 100%' }}><Search size={13} /><input value={text} onChange={e => setText(e.target.value)} placeholder="Find a device" /></label>
            <div className="seg">
              {['all', 'online', 'idle', 'error', 'offline'].map(s => <button key={s} className={status === s ? 'on' : ''} aria-pressed={status === s} onClick={() => setStatus(s)}>{s}</button>)}
            </div>
            <dl className="map-counts">
              {[['online', '--good'], ['idle', '--warn'], ['error', '--bad'], ['offline', '--muted-fg']].map(([s, c]) => (
                <div key={s} style={{ color: `hsl(var(${c}))` }}><dd>{devices.filter(d => d.status === s).length}</dd><dt>{s}</dt></div>
              ))}
            </dl>
          </div>
          <div className="map-panel-list">
            {isLoading && [0, 1, 2, 3].map(i => <div key={i} className="skeleton" style={{ height: 44, margin: '8px 16px' }} />)}
            {shown.map(d => {
              const { Icon } = getCategoryIconInfo(d.category);
              return (
                <button key={d._id} className={`map-row ${d._id === selectedId ? 'is-on' : ''}`} onClick={() => pick(d)}>
                  <Icon size={15} />
                  <span><b>{d.name}</b><small>{readLocation(d.location) ? (d.lastSeenAt ? timeAgo(d.lastSeenAt) : 'Never seen') : 'No position yet'}</small></span>
                  <span className={`dot dot-${d.status}`} title={d.status} />
                </button>
              );
            })}
            {!isLoading && !shown.length && <p className="map-panel-note">No device matches.</p>}
          </div>
        </> : <>
          <div className="map-panel-filters">
            <button className="btn btn-sm" onClick={() => begin('circle')}><Circle size={12} /> Draw a circle</button>
            <button className="btn btn-sm" onClick={() => begin('polygon')}><Pentagon size={12} /> Draw a shape</button>
          </div>
          {draft && (
            <form className="map-zone-form" onSubmit={e => { e.preventDefault(); if (draft.name.trim()) save(); }}>
              <input className="input" autoFocus placeholder="Name this zone" value={draft.name} maxLength={80} onChange={e => setDraft({ ...draft, name: e.target.value })} />
              {draft.type === 'circle' && (
                <label className="row"><span>Radius</span>
                  <input type="range" min={50} max={20000} step={50} value={draft.radius} style={{ flex: 1, accentColor: draft.color }} onChange={e => setDraft({ ...draft, radius: Number(e.target.value) })} />
                  <span className="num">{formatDistance(draft.radius ?? 0)}</span>
                </label>
              )}
              <div className="row">{ZONE_COLORS.map(c => <button type="button" key={c} aria-label={`Colour ${c}`} className="map-swatch" data-on={c === draft.color} style={{ background: c }} onClick={() => setDraft({ ...draft, color: c })} />)}</div>
              <label className="row"><input type="checkbox" checked={draft.alertOnEnter} onChange={e => setDraft({ ...draft, alertOnEnter: e.target.checked })} /> Alert when a device enters</label>
              <label className="row"><input type="checkbox" checked={draft.alertOnExit} onChange={e => setDraft({ ...draft, alertOnExit: e.target.checked })} /> Alert when a device leaves</label>
              <div className="row">
                <button className="btn btn-sm btn-primary" disabled={!draft.name.trim() || create.isPending}>Save zone</button>
                <button type="button" className="btn btn-sm" onClick={() => setDraft(null)}>Discard</button>
              </div>
            </form>
          )}
          <div className="map-panel-list">
            {zones.map(z => (
              <div key={z._id} className="map-row">
                <button className="map-row-main" onClick={() => { setZoneFocus({ key: `${z._id}-${Date.now()}`, zone: z }); setPanel(false); }}>
                  <i style={{ background: z.color }} />
                  <span><b>{z.name}</b><small>{z.type === 'circle' ? `${formatDistance(z.radius ?? 0)} around a point` : `${z.coordinates?.length ?? 0} corners`}{!z.alertOnEnter && !z.alertOnExit ? ', no alerts' : ''}</small></span>
                </button>
                <label className="switch" title={z.active ? 'On' : 'Off'}><input type="checkbox" checked={z.active} onChange={() => toggle.mutate(z._id)} aria-label={`${z.name} is active`} /><span /></label>
                <button className="btn btn-sm btn-icon btn-ghost" aria-label={`Delete ${z.name}`} onClick={() => setRemoving(z)}><Trash2 size={13} /></button>
              </div>
            ))}
            {!zones.length && !draft && <p className="map-panel-note">Draw a zone to get an alert when a device enters or leaves it.</p>}
          </div>
        </>}
      </aside>

      {removing && (
        <ConfirmModal title={`Delete ${removing.name}?`} message="Devices will no longer trigger alerts for this zone." confirmLabel="Delete zone" danger
          onConfirm={() => { remove.mutate(removing._id); setRemoving(null); }} onCancel={() => setRemoving(null)} />
      )}
    </div>
  );
}

function DeviceCard({ device, onClose, routeOn, onRoute, onPoints, onCursor, color, onColor }: {
  device: MapDevice; onClose: () => void; routeOn: boolean; onRoute: (v: boolean) => void; color: string; onColor: (c: string) => void;
  onPoints: (p: TrackPoint[]) => void; onCursor: (p: TrackPoint | null) => void;
}) {
  const { data: latest } = useQuery({ queryKey: ['telemetry', 'latest', device._id], queryFn: () => telemetryApi.latest(device._id), refetchInterval: 30_000 });
  const values = (latest?.fields ?? {}) as Record<string, unknown>;
  const fields = useDeviceFields(device, values).filter(f => !POSITION_KEYS.test(f.key) && values[f.key] != null).slice(0, 6);
  const at = readLocation(device.location)!;

  return (
    <div className="map-card">
      <div className="map-card-head">
        <div><h2>{device.name}</h2><small><span className={`dot dot-${device.status}`} /> {device.status}{device.lastSeenAt && `, seen ${timeAgo(device.lastSeenAt)}`}</small></div>
        <button className="btn btn-sm btn-icon btn-ghost" aria-label="Close" onClick={onClose}><X size={14} /></button>
      </div>
      {routeOn ? <>
        <RoutePlayer key={device._id} deviceId={device._id} onPoints={onPoints} onCursor={onCursor} />
        <div className="map-trail-colors" role="group" aria-label="Trail colour">
          {TRAIL_COLORS.map(c => <button type="button" key={c} aria-label={`Trail colour ${c}`} aria-pressed={c === color} className="map-swatch" data-on={c === color} style={{ background: c }} onClick={() => onColor(c)} />)}
        </div>
      </> : (
        <dl className="map-card-values">
          {fields.map(f => <div key={f.key}><dt>{f.label}</dt><dd>{typeof values[f.key] === 'boolean' ? (values[f.key] ? 'On' : 'Off') : formatValue(values[f.key] as number)} <small>{f.unit}</small></dd></div>)}
          {at && <div style={{ gridColumn: '1 / -1' }}><dt>Position</dt><dd className="mono" style={{ fontSize: 12 }}>{at.lat.toFixed(5)}, {at.lng.toFixed(5)}</dd></div>}
        </dl>
      )}
      <div className="map-card-foot">
        <button className={`btn btn-sm ${routeOn ? 'btn-on' : ''}`} aria-pressed={routeOn} onClick={() => onRoute(!routeOn)}><Route size={13} /> Trail</button>
        <Link className="btn btn-sm btn-primary" to={`/devices/${device._id}`}>Open device <ArrowRight size={13} /></Link>
      </div>
    </div>
  );
}

/** Where a device has been: draws the route and plays it back. */
function RoutePlayer({ deviceId, onPoints, onCursor }: { deviceId: string; onPoints: (p: TrackPoint[]) => void; onCursor: (p: TrackPoint | null) => void }) {
  const { displayTz: tz } = useFmtTs();
  const [range, setRange] = useState<TimeRange>(preset('24h'));
  const [index, setIndex] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);

  const { data: points = NO_POINTS, isPending, isError } = useQuery({
    queryKey: ['route', deviceId, range],
    queryFn: async () => {
      const { from, to } = resolveRange(range);
      const res = await telemetryApi.locationHistory(deviceId, new Date(from).toISOString(), new Date(to).toISOString(), 1000);
      return (res.data as any[]).flatMap((p): TrackPoint[] => {
        const at = readLocation(p.location);
        return at ? [{ ...at, t: p.t ?? Date.parse(p.timestamp), speed: p.location?.speed }] : [];
      }).sort((a, b) => a.t - b.t);
    },
    staleTime: 60_000,
  });

  const report = useRef({ onPoints, onCursor });
  report.current = { onPoints, onCursor };
  useEffect(() => { report.current.onPoints(points); setIndex(null); setPlaying(false); }, [points]);
  useEffect(() => { report.current.onCursor(index == null ? null : points[index] ?? null); }, [index, points]);
  useEffect(() => {
    if (!playing) return;
    // Any route plays in about twelve seconds.
    const tick = Math.max(30, 12_000 / Math.max(points.length, 1));
    const timer = setInterval(() => setIndex(i => {
      const next = (i ?? -1) + 1;
      if (next >= points.length - 1) setPlaying(false);
      return Math.min(next, points.length - 1);
    }), tick);
    return () => clearInterval(timer);
  }, [playing, points.length]);

  const total = useMemo(() => points.reduce((sum, p, i) => (i ? sum + distance(points[i - 1], p) : 0), 0), [points]);
  const current = index == null ? points[points.length - 1] : points[index];

  return (
    <div className="map-route">
      <RangePicker value={range} onChange={setRange} ids={['1h', '6h', '24h', '7d', '30d']} tz={tz} />
      {isError ? <p>The route could not be loaded.</p>
        : isPending ? <div className="skeleton" style={{ height: 40 }} />
        : points.length < 2 ? <p>No movement recorded in this period.</p>
        : <>
          <div className="row">
            <button className="btn btn-sm btn-icon" aria-label={playing ? 'Pause' : 'Play the route'} onClick={() => { if (!playing && (index == null || index >= points.length - 1)) setIndex(0); setPlaying(p => !p); }}>{playing ? <Pause size={13} /> : <Play size={13} />}</button>
            <input type="range" min={0} max={points.length - 1} value={index ?? points.length - 1} aria-label="Moment on the route" style={{ flex: 1, accentColor: 'hsl(var(--primary))' }}
              onChange={e => { setPlaying(false); setIndex(Number(e.target.value)); }} />
          </div>
          <p><b>{formatMoment(current.t, tz)}</b>{current.speed != null && `, ${formatValue(current.speed)} km/h`}<br />{formatDistance(total)} travelled in this period</p>
        </>}
    </div>
  );
}
