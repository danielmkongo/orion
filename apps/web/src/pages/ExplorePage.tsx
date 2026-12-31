import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ChevronDown, Download, FlaskConical, Hand, Image as ImageIcon, Link2, Maximize2, Minimize2, Minus, Plus, Radar, SlidersHorizontal, SquareDashedMousePointer, Star, Table2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import apiClient from '@/api/client';
import { devicesApi } from '@/api/devices';
import { telemetryApi } from '@/api/telemetry';
import { viewsApi, type Analysis, type ExploreState, type SavedView } from '@/api/views';
import { NONE, analysisFrom } from '@/components/analysis/data';
import { save } from '@/components/analysis/export';
import { Glyph } from '@/components/analysis/glyphs';
import { Layers, WORKED } from '@/components/analysis/layers';
import type { Lit, Overlay } from '@/components/analysis/Workbench';
import { RangePicker, type FieldInfo } from '@/components/charts/TelemetryExplorer';
import type { ChartMarker } from '@/components/charts/LineChart';
import { dashes, distinctColors, fieldColors, seriesColor } from '@/components/charts/colors';
import { DAY, HOUR, MINUTE, RANGES, exactly, findAnomalies, formatDuration, formatMoment, formatValue } from '@/components/charts/time';
import { Working } from '@/components/Working';
import { Facts, RunFacts, usePeriod } from '@/components/explore/Facts';
import { Overview, Showing } from '@/components/explore/Overview';
import { Timeline, type TimeLine } from '@/components/explore/Timeline';
import { ViewsMenu } from '@/components/explore/ViewsMenu';
import type { Run } from '@/components/explore/runs';
import { pictureOf } from '@/components/explore/picture';
import { TileStore } from '@/components/explore/tiles';
import { TimeView } from '@/components/explore/view';
import { useSocket } from '@/hooks/useSocket';
import { deviceFields, startWith } from '@/lib/fields';
import { reportLink } from '@/lib/report-link';
import { useFmtTs } from '@/lib/use-fmt-ts';
import { getCategoryIconInfo, timeAgo } from '@/lib/utils';
import { useUIStore } from '@/store/ui.store';

const Workbench = lazy(() => import('@/components/analysis/Workbench').then(m => ({ default: m.Workbench })));

const MAX_DEVICES = 8, MAX_LINES = 20, MAX_RUNS = 8;
const SPANS = [{ id: '100ms', label: '0.1 s', ms: 100 }, { id: '1s', label: '1 s', ms: 1000 }, { id: '10s', label: '10 s', ms: 10_000 }, { id: '1m', label: '1 min', ms: MINUTE }, { id: '10m', label: '10 min', ms: 10 * MINUTE }, ...RANGES, { id: '1y', label: '1Y', ms: 365 * DAY }];
/** Lengths worth a button for a sensor this fast: from about fifty readings to a year. */
const spansFor = (step: number) => { const near = SPANS.filter(s => s.ms < HOUR && s.ms >= step * 50); return [...near.slice(0, 4), ...SPANS.filter(s => s.ms >= HOUR && !(near.length > 1 && (s.id === '6h' || s.id === '90d')))]; };
const KEPT = 'orion_explore', LINK = 'orion_explore_link', TABLE = 'orion_explore_table'; // the table is open until someone closes it, and then stays closed
const EMPTY: ExploreState = { devices: [], fields: [], runs: [], comparing: false, stacked: false, normalize: false, area: false, span: DAY };

/** `/explore?device=…`, or the whole picture as made by Copy link: `devices`, `fields`, `from` and `to`. */
export function stateFromLink(q: URLSearchParams): ExploreState | null {
  let analysis: Analysis | undefined; try { analysis = analysisFrom(JSON.parse(q.get('a') ?? 'null')); } catch { /* a broken link opens without it */ }
  const list = (k: string) => (q.get(k) ?? '').split(',').filter(Boolean);
  const devices = [...new Set([...list('device'), ...list('devices')])].slice(0, MAX_DEVICES);
  if (!devices.length) return null;
  const from = Number(q.get('from')), to = Number(q.get('to')), span = SPANS.find(s => s.id === q.get('range'))?.ms;
  return { ...EMPTY, ...(analysis ? { analysis } : {}), devices, fields: list('fields'), stacked: q.has('stacked'), normalize: q.has('normalize'), ...(from > 0 && to > from ? { from, to } : { span: span ?? DAY }) };
}
function kept(): ExploreState | null {
  try { const s = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null'); return s && Array.isArray(s.devices) && Array.isArray(s.fields) && Array.isArray(s.runs) ? { ...EMPTY, ...s } : null; } catch { return null; }
}

/** The address this tab was refreshed at, until another one is opened. Work done after opening a link would otherwise be lost by a refresh. */
let refreshed = typeof performance !== 'undefined' && (performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload' ? location.pathname + location.search : null;
const again = (): ExploreState | null => {
  const here = location.pathname + location.search; if (refreshed !== here) { refreshed = null; return null; }
  try { return sessionStorage.getItem(LINK) === here ? kept() : null; } catch { return null; }
};

/** Explore and Analytics are one page: the same devices, dates and scrolling graph, with the tools closed or open below it. */
export function ExplorePage({ full = false }: { full?: boolean }) {
  const [query] = useSearchParams(), id = query.get('view');
  const { data: views, isPending, isError } = useQuery({ queryKey: ['views'], queryFn: viewsApi.list, enabled: !!id, staleTime: 60_000 });
  const [chosen, setChosen] = useState<{ n: number; view: SavedView } | null>(null);
  if (id && isPending) return <div className="page"><div className="skeleton" style={{ height: 320, marginTop: 40 }} /></div>;
  const linked = id ? views?.find(v => v.id === id) ?? null : null, view = chosen?.view ?? linked;
  return <Explore key={`${full}${query}#${chosen?.n ?? ''}`} full={full} opened={view} start={view?.state ?? again() ?? stateFromLink(query) ?? kept() ?? EMPTY}
    notice={id && !linked ? (isError ? 'Saved views could not be loaded.' : 'That view was deleted, or its owner has not shared it.') : ''}
    onOpen={v => setChosen(c => ({ n: (c?.n ?? 0) + 1, view: v }))} />;
}

/** Whole milliseconds, unless so little time is on screen that they would move the picture. */
const whole = (t: number, span: number) => (span < 10_000 ? Number(t.toFixed(3)) : Math.round(t));

/** Too narrow for the tools to stand beside the graph. */
function useNarrow() {
  const [q] = useState(() => matchMedia('(max-width: 900px)')), [yes, set] = useState(q.matches);
  useEffect(() => { const f = () => set(q.matches); q.addEventListener('change', f); return () => q.removeEventListener('change', f); }, [q]);
  return yes;
}

/** React hears about a scroll once it rests, so the figures below the graph are fetched once and not on every step. */
function useResting(view: TimeView) {
  const [rest, setRest] = useState({ from: view.from, to: view.to });
  useEffect(() => {
    let timer = 0;
    return view.subscribe(() => {
      clearTimeout(timer);
      timer = window.setTimeout(() => setRest(r => {
        const moved = Math.abs(r.to - view.to) + Math.abs(r.from - view.from);
        return moved > view.span * (view.live ? 0.03 : 0.0005) ? { from: view.from, to: view.to } : r; // a live view creeps along; that is not a scroll
      }), 280);
    });
  }, [view]);
  return [rest, useCallback(() => setRest({ from: view.from, to: view.to }), [view])] as const;
}

function Explore({ full, start, opened, notice, onOpen }: { full: boolean; start: ExploreState; opened: SavedView | null; notice: string; onOpen: (v: SavedView) => void }) {
  const queryClient = useQueryClient();
  const { displayTz: tz } = useFmtTs();
  const { on, subscribeDevice } = useSocket();
  const [state, setState] = useState(start);
  const [saved, setSaved] = useState(opened);
  const change = useCallback((next: Partial<ExploreState>) => setState(s => ({ ...s, ...next })), []);
  const analysis = useMemo<Analysis>(() => ({ ...NONE, ...state.analysis }), [state.analysis]), analysing = full || analysis.open; // views saved earlier lack what came later
  const setAnalysis = useCallback((next: Partial<Analysis>) => setState(s => ({ ...s, analysis: { ...NONE, ...s.analysis, ...next } })), []);
  const [filter, setFilter] = useState(''), [table, setTable] = useState(() => { try { return localStorage.getItem(TABLE) !== 'off'; } catch { return true; } }), [unusual, setUnusual] = useState(false);
  const [pinned, setPinned] = useState<string | null>(null), [pointed, setPointed] = useState<string | null>(null);
  // On the Analytics page a mouse drag chooses an area, as it always did there. A finger scrolls until told otherwise.
  const [select, setSelect] = useState(() => full && matchMedia('(pointer: fine)').matches), [loose, setLoose] = useState<{ from: number; to: number } | null>(null);
  /* One chosen part: while analysing it belongs to the analysis, so links and saved views carry it. */
  const marked = analysing ? analysis.focus ?? null : loose;
  const setMarked = useCallback((part: { from: number; to: number } | null) => { if (analysing) setAnalysis({ focus: part ?? undefined }); else setLoose(part); }, [analysing, setAnalysis]);
  const [overlays, setOverlays] = useState<Overlay[]>([]), [lit, setLit] = useState<Lit | null>(null), [rail, setRail] = useState<HTMLDivElement | null>(null), narrow = useNarrow(), [options, setOptions] = useState(false), [listed, setListed] = useState(false), [every, setEvery] = useState(false), [clicked, setClicked] = useState<{ id: string } | null>(null), pickLine = useCallback((id: string) => setClicked({ id }), []), [wide, setWide] = useState(false);
  useEffect(() => { if (!wide) return; const ui = useUIStore.getState(), was = ui.sidebarCollapsed; ui.setSidebarCollapsed(true); return () => useUIStore.getState().setSidebarCollapsed(was); }, [wide]);
  const remembered = useRef<Record<string, string[]>>({}); // parameters last chosen for each device

  const [store] = useState(() => new TileStore(telemetryApi.timeseries)), [layers] = useState(() => new Layers(store));
  const [view] = useState(() => { const now = Date.now(); return new TimeView(start.from ?? now - (start.span ?? DAY), start.to ?? now); });
  const [runView] = useState(() => { const v = new TimeView(0, start.runs.length ? Math.max(...start.runs.map(r => r.to - r.from)) : HOUR); v.min = 0; return v; });

  /* ── devices and parameters ── */
  const { data: list, isLoading } = useQuery({ queryKey: ['devices', 'explore'], queryFn: () => devicesApi.list({ limit: 500 }) });
  const all = useMemo(() => (list?.devices ?? []) as any[], [list]);
  const first = all.find(d => d.status === 'online')?._id ?? all[0]?._id;
  const devices = useMemo(() => { const own = state.devices.filter(id => all.some(d => d._id === id)); return own.length || !first ? own : [first as string]; }, [state.devices, all, first]);
  const shownDevices = useMemo(() => (state.comparing ? [...new Set([...devices, ...state.runs.map(r => r.device)])].filter(id => all.some(d => d._id === id)) : devices), [devices, state.comparing, state.runs, all]);
  const nameOf = useCallback((id: string) => all.find(d => d._id === id)?.name ?? 'Device', [all]);

  const latest = useQueries({
    queries: shownDevices.map(id => ({ queryKey: ['telemetry', 'latest', id], queryFn: () => telemetryApi.latest(id), refetchInterval: 30_000 })),
    combine: r => ({ ready: r.every(x => !x.isPending), values: Object.fromEntries(shownDevices.map((id, i) => [id, (r[i].data?.fields ?? {}) as Record<string, unknown>])) as Record<string, Record<string, unknown>>, waves: Object.fromEntries(shownDevices.map((id, i) => [id, (r[i].data?.waves ?? {}) as Record<string, number>])) as Record<string, Record<string, number>> }),
  });
  const signature = JSON.stringify(shownDevices.map(id => [id, Object.keys(latest.values[id] ?? {}), latest.waves[id] ?? {}]));
  // The values change with every reading; which parameters there are rarely does.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const owned = useMemo(() => Object.fromEntries(shownDevices.map(id => [id, deviceFields({ ...all.find(d => d._id === id), waves: latest.waves[id] }, latest.values[id])])) as Record<string, FieldInfo[]>, [signature, all]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const waves = useMemo(() => latest.waves, [signature]);
  const fields = useMemo(() => { const out: FieldInfo[] = []; for (const id of shownDevices) for (const f of owned[id] ?? []) if (!out.some(o => o.key === f.key)) out.push(f); return out; }, [owned, shownDevices]);
  const selected = useMemo(() => { const own = state.fields.filter(k => fields.some(f => f.key === k)); return own.length ? own : startWith(fields, Math.min(4, Math.floor(MAX_LINES / Math.max(1, shownDevices.length)))); }, [state.fields, fields, shownDevices.length]);

  const only = (id: string) => {
    if (devices.length === 1) remembered.current[devices[0]] = state.fields; // empty while nobody chose, so each device opens with its own main measurements
    setPinned(null); if (id !== devices[0]) setMarked(null); change({ devices: [id], fields: remembered.current[id] ?? state.fields, comparing: false });
  };
  const also = (id: string) => {
    if (devices.includes(id)) { if (devices.length > 1) change({ devices: devices.filter(d => d !== id) }); return; }
    if (devices.length >= MAX_DEVICES) { toast(`A graph can hold ${MAX_DEVICES} devices.`); return; }
    if ((devices.length + 1) * selected.length > MAX_LINES) { toast(`That would be more than ${MAX_LINES} lines. Choose fewer parameters first.`); return; }
    change({ devices: [...devices, id], fields: state.fields.length ? selected : [], comparing: false });
  };
  const toggle = (key: string) => {
    const next = selected.includes(key) ? selected.filter(k => k !== key) : [...selected, key];
    if (!next.length) return;
    if (next.length > selected.length && next.length * (state.comparing ? state.runs.length : devices.length) > MAX_LINES) { toast(`A graph can hold ${MAX_LINES} lines. Remove a parameter or a device first.`); return; }
    change({ fields: next });
  };

  /* ── lines ── */
  const colors = useMemo(() => fieldColors(fields, selected), [fields, selected]);
  const lines = useMemo<TimeLine[]>(() => {
    const many = devices.length > 1;
    const raw = devices.flatMap(id => selected.flatMap(k => { const f = owned[id]?.find(x => x.key === k); return f ? [{ id: `${id}|${k}`, device: id, field: k, unit: f.unit, fast: !!waves[id]?.[k], label: many ? (selected.length > 1 ? `${nameOf(id)}, ${f.label}` : nameOf(id)) : f.label }] : []; }));
    const inks = many ? distinctColors(raw.map((_, i) => seriesColor(i))) : raw.map(l => colors[l.field]), dash = dashes(inks);
    return raw.map((l, i) => ({ ...l, color: inks[i], dash: dash[i] }));
  }, [devices, selected, owned, waves, colors, nameOf]);
  const runLines = useMemo<TimeLine[]>(() => {
    const raw = state.runs.flatMap((r, i) => selected.flatMap(k => { const f = owned[r.device]?.find(x => x.key === k); return f ? [{ id: `${i}|${k}`, device: r.device, field: k, unit: f.unit, fast: !!waves[r.device]?.[k], start: r.from, length: r.to - r.from, label: selected.length > 1 ? `${r.name}, ${f.label}` : r.name }] : []; }));
    const inks = distinctColors(raw.map((_, i) => seriesColor(i))), dash = dashes(inks);
    return raw.map((l, i) => ({ ...l, color: inks[i], dash: dash[i] }));
  }, [state.runs, selected, owned, waves]);
  const many = full && fields.length > 8;
  const chosenFields = useMemo(() => selected.map(k => fields.find(f => f.key === k)!).filter(Boolean), [selected, fields]);
  const comparing = state.comparing && state.runs.length > 0;
  const over = useMemo(() => (comparing ? [] : overlays.filter(o => state.stacked || !o.below).map(o => o.line)), [comparing, overlays, state.stacked]), under = useMemo(() => (comparing || state.stacked ? [] : overlays.filter(o => o.below && (o.trial || !lit || lit.under === 'all' || lit.under.split(',').includes(o.line.field.slice(o.line.field.lastIndexOf('|') + 1)))).map(o => o.line)), [comparing, overlays, state.stacked, lit]);
  /* Lines worked out together, in the same unit, share one graph. */
  const lanes = useMemo(() => { const out = new Map<string, { what: string; unit: string; own: Array<{ line: TimeLine; of: string }> }>(); for (const o of overlays) if (under.includes(o.line)) { const k = `${o.group}|${o.line.unit}`; if (!out.has(k)) out.set(k, { what: o.what, unit: o.line.unit, own: [] }); out.get(k)!.own.push({ line: o.line, of: o.of }); } return [...out.values()]; }, [overlays, under]);
  const drawn = useMemo(() => (comparing ? runLines : over.length ? [...lines, ...over] : lines), [comparing, runLines, lines, over]), active = comparing ? runView : view;
  const front = pointed ?? pinned ?? (lit?.trial ? overlays.find(o => o.trial && !o.below)?.line.id : over.some(l => l.id === lit?.line) ? lit!.line : null) ?? null;
  const settled = drawn.length - (comparing ? 0 : overlays.filter(o => o.trial && over.includes(o.line)).length); // a preview comes and goes, and must not move the page

  /* ── how far back it goes ── */
  const extents = useQueries({
    queries: devices.map(id => ({ queryKey: ['extent', id], queryFn: () => telemetryApi.extent(id), staleTime: 5 * MINUTE })),
    combine: r => { const firsts = r.map(x => x.data?.first).filter((x): x is number => x != null), lasts = r.map(x => x.data?.last).filter((x): x is number => x != null); return { ready: r.length > 0 && r.every(x => !x.isPending), min: firsts.length ? Math.min(...firsts) : null, last: lasts.length ? Math.max(...lasts) : null, step: Math.min(...r.map(x => x.data?.step ?? Infinity)) }; },
  });
  // The closest zoom follows the fastest sensor: twenty of its readings, from microseconds to two minutes.
  const least = Number.isFinite(extents.step) ? Math.min(2 * MINUTE, Math.max(0.01, extents.step * 20)) : 2 * MINUTE, buttons = useMemo(() => spansFor(extents.step), [extents.step]);
  useEffect(() => { view.least = runView.least = least; }, [least, view, runView]);
  const [rest, settle] = useResting(view), [ready, setReady] = useState(false);
  const landed = useRef(start.from != null);
  const [away, setAway] = useState<number | null>(null);
  useEffect(() => {
    if (!extents.ready) return;
    view.min = extents.min ?? -Infinity;
    // A device that has been quiet for a while opens on its last readings, not on an empty graph.
    if (!landed.current && extents.last != null && (extents.last < view.from || (view.span <= 10 * MINUTE && extents.last < view.to - view.span * 0.3))) { const span = view.span; view.set(extents.last - span * 0.95, extents.last + span * 0.05); setAway(extents.last); }
    landed.current = true; view.tell(); settle(); setReady(true);
  }, [extents.ready, extents.min, extents.last, view, settle]);
  useEffect(() => { const v = state.runs.length ? Math.max(...state.runs.map(r => r.to - r.from)) : HOUR; runView.max = () => v; runView.set(0, v); }, [state.runs, runView]);

  /* ── the present ── */
  useEffect(() => {
    const follow = setInterval(() => { if (view.live && !view.moving && !document.hidden) { const now = Date.now(); view.set(now - view.span, now); } }, view.span <= DAY ? 2000 : 30_000);
    const refetch = setInterval(() => { if (view.live && !document.hidden) devices.forEach(id => store.refresh(id)); }, MINUTE);
    const waiting = new Map<string, ReturnType<typeof setTimeout>>();
    const stops = devices.map(id => subscribeDevice(id));
    stops.push(on<any>('telemetry.update', e => {
      const id = e?.deviceId ?? e?.data?.deviceId; if (!devices.includes(id) || waiting.has(id)) return;
      waiting.set(id, setTimeout(() => { waiting.delete(id); store.refresh(id); queryClient.invalidateQueries({ queryKey: ['telemetry', 'latest', id] }); if (view.least < 1000) queryClient.invalidateQueries({ queryKey: ['extent', id], exact: true }); }, 3000));
    }));
    return () => { clearInterval(follow); clearInterval(refetch); stops.forEach(f => f()); waiting.forEach(clearTimeout); };
  }, [devices, view, store, on, subscribeDevice, queryClient]);

  const where = useSyncExternalStore(view.subscribe, () => `${view.live ? 1 : 0}|${SPANS.find(s => Math.abs(view.span / s.ms - 1) < 0.01)?.id ?? ''}`);
  const live = where[0] === '1', spanId = where.slice(2);
  
  // Fast samples come in blocks a moment late, so a short window ends at the newest sample and not in the empty present.
  const toSpan = (ms: number) => { const now = Date.now(), end = view.live ? (ms <= 10 * MINUTE && extents.last != null && extents.last > now - DAY ? Math.min(now, extents.last) : now) : view.to; view.go(end - ms, end); };
  const everything = () => { if (Number.isFinite(view.min)) { const now = Date.now(); view.go(view.min - (now - view.min) * 0.01, now); } };
  const zoom = (k: number) => { const v = active, span = v.span * k, end = v.live ? v.to : (v.from + v.to) / 2 + span / 2; v.go(end - span, end); };
  const showMoment = (t: number) => { const span = Math.max(view.span / 8, least * 5); view.go(t - span / 2, t + span / 2); };

  /* ── figures, alerts, and what to do when there is nothing here ── */
  const period = usePeriod(comparing ? [] : devices, selected, rest.from, rest.to);
  const single = devices.length === 1 ? devices[0] : undefined;
  const { data: alerts } = useQuery({ queryKey: ['alerts', 'device', single], queryFn: () => apiClient.get('/alerts', { params: { deviceId: single, limit: 50 } }).then(r => r.data.data as any[]), enabled: !!single && !comparing, staleTime: MINUTE });
  const markers = useMemo<ChartMarker[]>(() => {
    if (comparing) return [];
    const out: ChartMarker[] = single ? (alerts ?? []).map(a => ({ ts: Date.parse(a.triggeredAt ?? a.createdAt), label: a.title ?? 'Alert', tone: a.severity === 'critical' || a.severity === 'error' ? 'bad' : 'warn' })) : [];
    if (unusual) for (const l of lines) for (const p of findAnomalies((period.data[l.device]?.series[l.field] ?? []).map(([ts, value]) => ({ ts, value }))).slice(0, 25)) out.push({ ts: p.ts, label: `Unusual ${l.label}: ${formatValue(p.value)}${l.unit ? ` ${l.unit}` : ''}`, tone: 'info' });
    return out;
  }, [comparing, single, alerts, unusual, lines, period.data]);
  const nothing = !comparing && !period.stale && devices.length > 0 && selected.length > 0 && devices.every(id => { const d = period.data[id]; return d && Object.values(d.series).every(s => !s.length); });
  const { data: near } = useQuery({ queryKey: ['extent', devices[0], 'around', Math.round((rest.from + rest.to) / 2)], queryFn: () => telemetryApi.extent(devices[0], (rest.from + rest.to) / 2), enabled: nothing });
  const flat = useMemo(() => {
    if (comparing || state.normalize || state.stacked || lines.length < 2) return [];
    const spans = lines.map(l => ({ l, s: period.data[l.device]?.stats[l.field] })).filter(x => x.s), axis = Math.max(...spans.map(x => x.s!.max)) - Math.min(...spans.map(x => x.s!.min));
    return spans.filter(x => x.s!.max > x.s!.min && x.s!.max - x.s!.min < axis * 0.04).map(x => x.l.label);
  }, [comparing, state.normalize, state.stacked, lines, period.data]);

  /* ── runs ── */
  const addRuns = (from: number, to: number) => {
    const room = MAX_RUNS - state.runs.length; if (room <= 0) { toast(`You can compare ${MAX_RUNS} runs.`); return; }
    const day = (t: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: tz }).format(t);
    const next: Run[] = devices.slice(0, room).map(device => ({ device, from: whole(from, to - from), to: whole(Math.min(to, Date.now()), to - from), name: devices.length > 1 || state.runs.some(r => r.device !== device) ? `${nameOf(device)}, ${day(from)}` : `Run ${state.runs.length + 1}, ${day(from)}` }));
    change({ runs: [...state.runs, ...next] }); if (!analysing) { setMarked(null); setSelect(false); }
    if (!state.runs.length && next.length === 1) toast('Run added. Mark another one, then compare them.');
  };
  const editRun = (i: number, next: Partial<Run>) => change({ runs: state.runs.map((r, n) => (n === i ? { ...r, ...next } : r)) });
  const dropRun = (i: number) => { const runs = state.runs.filter((_, n) => n !== i); change({ runs, comparing: state.comparing && runs.length > 0 }); };
  const areas = useMemo(() => state.runs.filter(r => devices.includes(r.device)).map(r => ({ from: r.from, to: r.to, label: r.name })), [state.runs, devices]);

  /* ── keeping and sharing ── */
  const current = useCallback((): ExploreState => ({ ...state, ...(full ? { analysis: { ...(state.analysis ?? NONE), open: true } } : {}), devices, fields: selected, comparing, ...(view.live ? { span: whole(view.span, view.span), from: undefined, to: undefined } : { from: whole(view.from, view.span), to: whole(view.to, view.span), span: undefined }) }), [state, devices, selected, comparing, view, full]);
  useEffect(() => { if (!devices.length || !selected.length) return; try { sessionStorage.setItem(KEPT, JSON.stringify({ ...current(), fields: state.fields, analysis: state.analysis && { ...state.analysis, open: !full && state.analysis.open } })); sessionStorage.setItem(LINK, location.pathname + location.search); } catch { /* private window */ } }, [current, state.fields, state.analysis, full, rest, devices.length, selected.length]);
  const linkOf = (where: 'explore' | 'analytics', open?: string) => {
    const s = current(), q = new URLSearchParams();
    if (open) q.set('view', open);
    else { q.set('devices', s.devices.join()); q.set('fields', s.fields.join()); if (s.from) { q.set('from', String(s.from)); q.set('to', String(s.to)); } else if (spanId) q.set('range', spanId); else { q.set('from', String(whole(view.from, view.span))); q.set('to', String(whole(view.to, view.span))); } if (s.stacked) q.set('stacked', '1'); if (s.normalize) q.set('normalize', '1');
      const a = s.analysis; if (a && (a.open || where === 'analytics') && (!a.auto || Object.keys(a.kinds).length || a.formulas.length)) q.set('a', JSON.stringify(a)); }
    return `/${where}?${q}`;
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(`${location.origin}${linkOf(full ? 'analytics' : 'explore', saved?.id)}`); toast.success(saved && !saved.shared ? 'Link copied. The view is private, so only you can open it.' : 'Link copied. It opens for people in your workspace.'); }
    catch { toast.error('The browser did not allow copying.'); }
  };

  const shown = all.filter(d => d.name.toLowerCase().includes(filter.trim().toLowerCase()));
  // The card covers the graph, so it is only for the very first readings. After that a note below the graph is enough.
  const blank = useSyncExternalStore(store.subscribe, () => store.loading && !lines.some(l => store.has(l.device, l.field)));
  const loading = !comparing && devices.length > 0 && (!latest.ready || lines.length > 0 && blank);
  const graph = { view: active, store: layers, tz, normalize: state.normalize, area: state.area, runs: comparing, markers, areas: comparing ? [] : areas, front, onPick: analysing && !comparing ? pickLine : undefined, beside: pointed || pinned ? null : lit?.trial ? lines[0]?.id ?? null : lit?.from ?? null, select, focus: comparing ? null : marked, onSelect: comparing ? undefined : (from: number, to: number) => { setMarked({ from: whole(from, view.span), to: whole(to, view.span) }); if (!full) setSelect(false); } };
  const plot = useRef<HTMLDivElement>(null), seeGraph = useCallback(() => plot.current?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }), []);
  const height = full ? (lit?.tool ? 200 : Math.max(240, Math.min(400, 160 + settled * 12))) : Math.max(380, Math.min(560, 200 + drawn.length * 18));

  const zooms = <span className="explorer-zoom"><button type="button" className="btn btn-sm btn-icon" title="Zoom out" aria-label="Zoom out" onClick={() => zoom(1.6)}><Minus size={14} /></button><button type="button" className="btn btn-sm btn-icon" title="Zoom in" aria-label="Zoom in" onClick={() => zoom(0.625)}><Plus size={14} /></button></span>;
  const layout = settled > 1 && <>{settled > 1 && <div className="seg" role="group" aria-label="Graph layout">
      <button type="button" aria-pressed={!state.stacked} className={state.stacked ? '' : 'on'} onClick={() => change({ stacked: false })}>Overlaid</button>
      <button type="button" aria-pressed={state.stacked} className={state.stacked ? 'on' : ''} onClick={() => change({ stacked: true })}>Stacked</button>
      </div>}
      {settled > 1 && !state.stacked && <button type="button" className={`btn btn-sm ${state.normalize ? 'btn-on' : ''}`} aria-pressed={state.normalize} onClick={() => change({ normalize: !state.normalize })} title="Draw each line from its own lowest (0%) to its own highest (100%), to compare shapes">Normalize</button>}</>;
  const area = marked && !comparing && <div className="explore-marked" role="status"><span><b>{formatDuration(marked.to - marked.from)}</b> {formatMoment(marked.from, tz, exactly(marked.to - marked.from))} to {formatMoment(marked.to, tz, exactly(marked.to - marked.from))}</span>
            {!analysing && <button type="button" className="btn btn-sm btn-primary" onClick={() => { setAnalysis({ open: true, focus: marked }); setLoose(null); }}><FlaskConical size={13} /> Analyze this area</button>}
            <button type="button" className="btn btn-sm" title="Keep it as a run, to compare with others from the start" onClick={() => addRuns(marked.from, marked.to)}>Add as a run</button>
            <button type="button" className="btn btn-sm" onClick={() => { const pad = analysing ? (marked.to - marked.from) * 0.05 : 0; view.go(marked.from - pad, marked.to + pad); if (!analysing) setMarked(null); }}>Zoom in</button>
            <button type="button" className="btn btn-sm" onClick={() => setMarked(null)}><X size={13} /> {analysing ? 'Use everything on screen' : 'Clear'}</button></div>;
  const bench = analysing && !comparing && lines.length > 0 && ready && (!full || narrow || rail) && <Suspense fallback={<div className="skeleton" style={{ height: 220, marginTop: 24 }} />}>
    <Workbench devices={devices} owned={owned} waves={waves} lines={lines} layers={layers} onOverlays={setOverlays} onLit={setLit} onSee={seeGraph} onPoint={setPointed} pick={clicked} rail={full && !narrow ? rail : null} nameOf={nameOf} from={rest.from} to={rest.to} live={live} step={Number.isFinite(extents.step) ? extents.step : MINUTE} tz={tz} value={analysis} onChange={setAnalysis}
      onShow={t => { showMoment(t); plot.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }} more={!full && <Link className="btn btn-sm" to={linkOf('analytics')}>Open in Analytics <ArrowRight size={13} /></Link>} />
  </Suspense>;

  return (
    <div className={`page explore ${full ? 'is-analytics' : ''}`}>
      <div className="ph"><div>
        <h1><em>{full ? 'Analytics' : 'Explore'}</em>.</h1>
        {!full && <p className="lede">Drag the graph sideways to go back in time. Pinch, or hold Ctrl and scroll, to zoom.</p>}
      </div>
        <div className="meta explore-meta">
          <ViewsMenu current={current} open={saved} onOpen={v => (v && v.id !== saved?.id ? onOpen(v) : setSaved(v))} />
          <button type="button" className="btn btn-sm" onClick={copy}><Link2 size={13} /> Copy link</button>
          {single && <Link className="btn btn-sm" to={`/devices/${single}`}>Open {nameOf(single)} <ArrowRight size={13} /></Link>}
        </div>
      </div>
      {notice && <p className="explorer-flat" role="status">{notice}</p>}

      <div className={`telemetry-layout ${wide ? 'is-wide' : ''}`}>
        <aside>
          <div className="explore-devs">
          {all.length > 8 && (!full || listed) && <input className="input" placeholder="Find a device" value={filter} onChange={e => setFilter(e.target.value)} style={{ marginBottom: 10 }} />}
          <div className="telemetry-devices">
            {isLoading && [0, 1, 2].map(i => <div key={i} className="skeleton" style={{ height: 46, marginBottom: 6 }} />)}
            {(full && !listed ? all.filter(d => devices.includes(d._id)) : shown).map(d => {
              const { Icon } = getCategoryIconInfo(d.category), isOn = devices.includes(d._id);
              return (
                <div key={d._id} className={`map-row explore-device ${isOn ? 'is-on' : ''}`}>
                  <button type="button" className="map-row-main" aria-current={isOn} onClick={() => { if (full && !listed) return setListed(true); only(d._id); setListed(false); }}><Icon size={15} /><span><b>{d.name}</b><small>{d.lastSeenAt ? timeAgo(d.lastSeenAt) : 'Never seen'}</small></span></button>
                  {all.length > 1 && (!full || listed) && <label title={isOn ? 'Take off the graph' : 'Add to the graph'}><input type="checkbox" checked={isOn} disabled={isOn && devices.length === 1} aria-label={`Show ${d.name} on the graph too`} onChange={() => also(d._id)} /></label>}
                </div>
              );
            })}
            {!isLoading && !all.length && <p className="dim" style={{ fontSize: 13 }}>No devices yet. <Link className="acc" to="/devices">Add the first one</Link>.</p>}
          </div>
          {all.length > 1 && (!full || listed) && <p className="explore-hint">Tick more devices to put them on one graph.</p>}
          {full && all.length > 1 && <button type="button" className="over-link explore-other" aria-expanded={listed} onClick={() => setListed(!listed)}>{listed ? 'Done' : 'Change or add a device'}</button>}
          </div>
          {full && !narrow && !comparing && <div className="rail-slot" ref={setRail} />}
        </aside>

        <div style={{ minWidth: 0 }}>
          {!full && single && !comparing && fields.length > 0 && (() => { const seen = all.find(d => d._id === single)?.lastSeenAt; return <p className="explore-showing">Newest reading <b>{seen ? timeAgo(seen) : 'none yet'}</b></p>; })()}
          {fields.length > 0 && <div className="telemetry-fields" role="group" aria-label="Parameters">{(many && !every ? chosenFields : fields).map(f => {
            const isOn = selected.includes(f.key), v = single ? latest.values[single]?.[f.key] : undefined;
            return <button key={f.key} type="button" aria-pressed={isOn} className={isOn ? 'is-on' : ''} onClick={() => toggle(f.key)}>
              <span><i style={{ background: isOn ? (single && !comparing ? colors[f.key] : 'hsl(var(--fg))') : 'transparent' }} />{f.label}{f.main && <Star className="main-star" size={11} fill="currentColor" aria-label="Main measurement" />}</span>
              {single && !comparing && <b>{typeof v === 'boolean' ? (v ? 'On' : 'Off') : formatValue(v as number)} <small>{f.unit}</small></b>}
            </button>;
          })}{many && (every || chosenFields.length < fields.length) && <button type="button" className="is-more" aria-expanded={every} onClick={() => setEvery(!every)}><span>{every ? 'Show only the chosen ones' : `Choose from all ${fields.length}`}</span></button>}</div>}

          <div className="explorer-bar">
            {comparing ? <button type="button" className="btn btn-sm" onClick={() => change({ comparing: false })}>Back to the timeline</button> : (
              <div className="explorer-tools">
                <div className="seg" role="group" aria-label="How much time to show">
                  {buttons.map(s => <button key={s.id} type="button" aria-pressed={spanId === s.id} className={spanId === s.id ? 'on' : ''} onClick={() => toSpan(s.ms)}>{s.label}</button>)}
                  <button type="button" onClick={everything}>All</button>
                </div>
                <RangePicker quiet ids={[]} tz={tz} value={{ id: 'custom', from: rest.from, to: rest.to }} onChange={r => 'from' in r && view.go(r.from, r.to)} />
                {!live && <button type="button" className="btn btn-sm btn-primary" onClick={() => { const now = Date.now(); setAway(null); view.go(now - view.span, now); }}>Now <ArrowRight size={13} /></button>}
                {zooms}
                {full && <span className="explorer-out"><button type="button" className={`btn btn-sm ${options ? 'btn-on' : ''}`} aria-expanded={options} title="More ways to show and save the graph" onClick={() => setOptions(!options)}><SlidersHorizontal size={13} /> Options</button></span>}
              </div>)}
            {(!full || options || comparing) && <div className="explorer-tools is-second">
              {comparing && zooms}
              {comparing && <button type="button" className="btn btn-sm" onClick={() => runView.go(0, runView.max())}><Maximize2 size={13} /> Whole runs</button>}
              {!comparing && <>
                <div className="seg seg-icons" role="group" aria-label="What dragging on the graph does">
                  <button type="button" aria-pressed={!select} className={select ? '' : 'on'} title="Dragging scrolls through time" onClick={() => setSelect(false)}><Hand size={13} /> Scroll</button>
                  <button type="button" aria-pressed={select} className={select ? 'on' : ''} title="Dragging chooses an area. Holding Shift does the same." onClick={() => setSelect(true)}><SquareDashedMousePointer size={13} /> Select area</button></div>
                {!full && <button type="button" className={`btn btn-sm ${analysing ? 'btn-on' : ''}`} aria-pressed={analysing} onClick={() => { setAnalysis({ open: !analysing, ...(!analysing && loose ? { focus: loose } : {}) }); setLoose(null); }} title="Tools that suit this data, below the graph"><FlaskConical size={13} /> Analyze</button>}
                <button type="button" className={`btn btn-sm ${unusual ? 'btn-on' : ''}`} aria-pressed={unusual} onClick={() => setUnusual(v => !v)} title="Mark readings that do not fit their surroundings"><Radar size={13} /> Unusual</button>
                {!full && <button type="button" className={`btn btn-sm ${table ? 'btn-on' : ''}`} aria-pressed={table} onClick={() => { setTable(!table); try { localStorage.setItem(TABLE, table ? 'off' : 'on'); } catch { /* private window */ } }}><Table2 size={13} /> Table</button>}
                {!full && devices.length > 0 && <Link className="btn btn-sm btn-icon" title="Export the readings or a report" aria-label="Export" to={reportLink(devices, { id: 'custom', from: rest.from, to: rest.to }, selected)}><Download size={14} /></Link>}
              </>}
              {(!full || comparing) && layout}
              <button type="button" className={`btn btn-sm is-fill ${state.area ? 'btn-on' : ''}`} aria-pressed={state.area} title="Colour the space under each line" onClick={() => change({ area: !state.area })}>Fill</button>
              {full && !comparing && <div className="explorer-out">
                {devices.length > 0 && <Link className="btn btn-sm btn-icon" title="Export the readings or a report" aria-label="Export" to={reportLink(devices, { id: 'custom', from: rest.from, to: rest.to }, selected)}><Download size={14} /></Link>}
                {drawn.length > 0 && <button type="button" className="btn btn-sm btn-icon" title="Save the graph as a picture" aria-label="Picture" onClick={() => void pictureOf(plot.current!, [...drawn, ...under], `${devices.map(nameOf).join(', ')}, ${formatMoment(view.from, tz)} to ${formatMoment(view.to, tz)}`).then(b => b && save(b, `Signal ${formatMoment(view.from, tz)}.png`))}><ImageIcon size={14} /></button>}
                <button type="button" className={`btn btn-sm btn-icon hide-sm ${wide ? 'btn-on' : ''}`} aria-pressed={wide} aria-label={wide ? 'Leave focus' : 'Focus'} title={wide ? 'Bring back the menu and the devices' : 'Hide the menu and the devices for a larger graph'} onClick={() => setWide(!wide)}>{wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
              </div>}
            </div>}
          </div>

          {!comparing && away != null && !live && Date.now() - away > 10 * MINUTE && <p className="explorer-flat" role="status">Nothing has arrived since {formatMoment(away, tz)}, so this opened on the last readings.</p>}

          {settled > 1 && !state.stacked && (!full || comparing || (narrow && !under.length)) && <div className="explorer-legend" role="group" aria-label="Bring one line forward">{drawn.filter(l => !overlays.some(o => o.trial && o.line === l)).map(l => (
            <button key={l.id} type="button" aria-pressed={pinned === l.id} className={pinned === l.id ? 'on' : ''} title={analysing && !comparing ? (l.device === WORKED ? 'Open this result' : `Use the tools on ${l.label}`) : pinned === l.id ? 'Show all equally' : `Keep ${l.label} in front`} onClick={() => (analysing && !comparing ? pickLine(l.id) : setPinned(p => (p === l.id ? null : l.id)))}
              onPointerEnter={() => setPointed(l.id)} onPointerLeave={() => setPointed(null)} onFocus={() => setPointed(l.id)} onBlur={() => setPointed(null)}><i style={{ background: l.color }} />{l.device === WORKED && <Glyph id={`+${analysis.steps.find(p => l.field.endsWith(`|~${p.id}`))?.type}`} />}{l.label}{l.unit && <small>{l.unit}</small>}</button>))}</div>}

          {!comparing && drawn.length > 0 && (analysing && marked ? area : <div className="explore-line"><Showing view={view} tz={tz} />{analysing && <span>{lit?.trial ? <b className="is-trial">Preview: {lit.trial}. Click to keep it.</b> : select ? 'Drag to choose an area.' : full && <button type="button" className="over-link" onClick={() => setSelect(true)}>Choose an area</button>}</span>}{full && layout}</div>)}
          <div className={`explore-plot ${full ? 'is-full' : ''}`} ref={plot}>
            {loading && <Working title="Loading the graph" />}
            {!drawn.length ? <div className="explorer-empty" style={{ height: 380 }}><span>{!all.length && !isLoading ? 'Add a device to see its readings here' : loading || isLoading ? '' : comparing ? 'These runs have none of the chosen parameters' : 'This device has not sent any readings yet'}</span></div>
              : state.stacked && drawn.length > 1 ? (comparing ? chosenFields.map(f => ({ key: f.key, name: f.label, unit: f.unit, own: drawn.filter(l => l.field === f.key) })) : drawn.map(l => ({ key: l.id, name: l.label, unit: l.unit, own: [l] }))).map((lane, i, lanes) => (
                <div key={lane.key} className="explorer-lane"><div className="explorer-lane-name">{lane.own.length === 1 && <span className="chart-key" style={{ background: lane.own[0].color }} />}{lane.name}{lane.unit && <span className="faint">{lane.unit}</span>}</div>
                  <Timeline {...graph} normalize={false} lines={lane.own} height={comparing ? 220 : 140} showXAxis={i === lanes.length - 1 || comparing} label={lane.name} /></div>))
              : <><Timeline {...graph} lines={drawn} height={height} names={!under.length && settled > 1} label={drawn.map(l => l.label).join(', ')} />
                {lanes.map((lane, i) => <div key={lane.own[0].line.id} className="explorer-lane is-under"><div className="explorer-lane-name">{lane.own.length === 1 && <span className="chart-key" style={{ background: lane.own[0].line.color }} />}<b>{lane.what}</b>{lane.own.length === 1 && <span>{lane.own[0].of}</span>}{lane.unit && <span className="faint">{lane.unit}</span>}
                  {lane.own.length > 1 && <span className="lane-keys">{lane.own.map(o => <button key={o.line.id} type="button" onPointerEnter={() => setPointed(o.line.id)} onPointerLeave={() => setPointed(null)} onClick={() => pickLine(o.line.id)}><i style={{ background: o.line.color }} />{o.of}</button>)}</span>}</div>
                  <Timeline {...graph} normalize={state.normalize && lane.own.length > 1} front={lane.own.some(o => o.line.id === pointed) ? pointed : null} beside={null} areas={[]} markers={[]} lines={lane.own.map(o => o.line)} names={false} height={(lane.own.length > 1 ? 190 : 136) + (i === lanes.length - 1 && i ? 24 : 0)} showXAxis={i > 0 && i === lanes.length - 1} label={`${lane.what}, ${lane.own.map(o => o.of).join(', ')}`} /></div>)}</>}
            {nothing && !loading && <div className="explore-none"><strong>No readings here</strong>
              {near?.before != null && <button type="button" className="btn btn-sm btn-primary" onClick={() => view.go(near.before! - view.span * 0.95, near.before! + view.span * 0.05)}>Earlier: {formatMoment(near.before, tz)}</button>}
              {near?.after != null && <button type="button" className="btn btn-sm" onClick={() => view.go(near.after! - view.span * 0.05, near.after! + view.span * 0.95)}>Later: {formatMoment(near.after, tz)}</button>}</div>}
          </div>
          {!comparing && extents.min != null && <Overview line={lines[0]} store={store} view={view} min={extents.min} tz={tz} />}

          {select && !marked && !comparing && !analysing && <p className="explorer-flat" role="status">Drag across the graph to choose an area, for example one batch or one start of the motor.</p>}
          {!analysing && area}

          {(state.runs.length > 0 || comparing) && <div className="explore-runs"><div className="explore-runs-head"><h3>Runs</h3>
            {!comparing && <button type="button" className="btn btn-sm btn-primary" disabled={state.runs.length < 2} title={state.runs.length < 2 ? 'Mark at least two runs' : undefined} onClick={() => { if (state.runs.length * selected.length > MAX_LINES) change({ comparing: true, fields: selected.slice(0, Math.max(1, Math.floor(MAX_LINES / state.runs.length))) }); else change({ comparing: true }); setMarked(null); }}>Compare from the start</button>}</div>
            {state.runs.map((r, i) => <div key={i} className="explore-run">
              <input className="input" value={r.name} maxLength={60} aria-label={`Name of run ${i + 1}`} onChange={e => editRun(i, { name: e.target.value })} onBlur={e => { if (!e.target.value.trim()) editRun(i, { name: `Run ${i + 1}` }); }} />
              <span>{nameOf(r.device)}, {formatMoment(r.from, tz)}, {formatDuration(r.to - r.from)}</span>
              {!comparing && <button type="button" className="btn btn-sm" onClick={() => { if (!devices.includes(r.device)) change({ devices: [r.device] }); const pad = (r.to - r.from) * 0.1; view.go(r.from - pad, r.to + pad); }}>Show</button>}
              <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Remove ${r.name}`} onClick={() => dropRun(i)}><X size={14} /></button></div>)}</div>}

          {flat.length > 0 && !nothing && <p className="explorer-flat">{flat.length > 1 ? `${flat.slice(0, -1).join(', ')} and ${flat[flat.length - 1]} look` : `${flat[0]} looks`} flat because everything shares one scale. <button type="button" className="over-link" onClick={() => change({ normalize: true })}>Normalize</button> or <button type="button" className="over-link" onClick={() => change({ stacked: true })}>stack them</button> to see the changes.</p>}

          {bench}
          {comparing ? <RunFacts runs={state.runs} fields={chosenFields} lines={runLines} tz={tz} />
            : !full && <Facts lines={lines} period={period.data} stale={period.stale} fields={fields} device={single} alerts={alerts ?? []} tz={tz} table={table} onShow={showMoment} />}
        </div>
      </div>
    </div>
  );
}

export const AnalyticsPage = () => <ExplorePage full />;
