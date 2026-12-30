import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { FileDown, Image, Loader2, Printer, Save, Sheet, Table2, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import apiClient, { errorMessage } from '@/api/client';
import { orgApi } from '@/api/auth';
import { devicesApi } from '@/api/devices';
import { RangePicker } from '@/components/charts/TelemetryExplorer';
import { DAY, preset, resolveRange, type TimeRange } from '@/components/charts/time';
import { MAX_DEVICES, fonts, loadReport, pickFields, reportHtml, toPng, type Graphs, type ReportData, type Sections } from '@/export/build';
import { PairPicker, type PairOption } from '@/components/reports/PairPicker';
import { cleanPairs, rankPairs, type Pair, type PairMode } from '@/export/links';
import { useFmtTs } from '@/lib/use-fmt-ts';
import { saveBlob } from '@/lib/utils';
import { useUIStore } from '@/store/ui.store';

const ALL: Sections = { compare: true, side: true, together: true, reliability: true, rhythm: true, track: true, readings: true };
const NONE: Sections = { compare: false, side: false, together: false, reliability: false, rhythm: false, track: false, readings: false };
const SECTIONS: Array<[keyof Sections, string, string]> = [
  ['compare', 'The period before', 'A dashed line behind each stacked graph'],
  ['reliability', 'Who was reporting', 'Hours with and without data'],
  ['side', 'Devices side by side', 'The same measurement, ranked'],
  ['together', 'What moves together', 'How your measurements relate'],
  ['rhythm', 'Hour by hour', 'The daily pattern'],
  ['track', 'Where it went', 'Routes, for devices that move'],
  ['readings', 'Every reading', 'A table to look things up in'],
];
const KINDS: Array<{ name: string; about: string; show: Sections; range: string }> = [
  { name: 'Full story', about: 'Everything worth knowing', show: ALL, range: '7d' },
  { name: 'Brief', about: 'The findings and the charts', show: { ...NONE, compare: true }, range: '24h' },
  { name: 'Research', about: 'Patterns, links and raw data', show: { ...ALL, track: false }, range: '30d' },
  { name: 'Reliability', about: 'Which devices kept reporting', show: { ...NONE, reliability: true }, range: '30d' },
  { name: 'Journeys', about: 'Where vehicles went', show: { ...NONE, track: true, compare: true }, range: '24h' },
];

interface Setup { title: string; note: string; devices: string[]; fields: string[]; range: TimeRange; show: Sections; graphs: Graphs; pairMode: PairMode; pairs: Pair[] }
/** Stands for "no measurement", because an empty list means all of them. */
const NO_FIELD = '-';
interface Saved extends Setup { id: string }
const STORE = 'orion_saved_reports';
function readSaved(): Saved[] {
  try {
    const list = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    return (Array.isArray(list) ? list : []).filter(r => r?.id && Array.isArray(r.devices)).map(r => ({
      note: '', fields: [], graphs: 'stacked' as const, ...r, pairMode: r.pairMode === 'mine' ? 'mine' : 'auto', pairs: cleanPairs(r.pairs), // setups from before pairs could be chosen use Automatic
      show: { ...ALL, ...r.show },
      range: typeof r.range === 'string' ? preset(r.range) : r.range ?? preset('7d'), // saved before reports had sections
    }));
  } catch { return []; }
}

/** `/reports?devices=…&range=24h` or `&from=…&to=…`, with optional `&fields=…`: how other pages open an export. */
function fromLink(q: URLSearchParams): Partial<Setup> {
  const list = (k: string) => (q.get(k) ?? '').split(',').filter(Boolean);
  const from = Number(q.get('from')), to = Number(q.get('to'));
  return {
    ...(q.get('devices') ? { devices: list('devices').slice(0, MAX_DEVICES) } : {}),
    ...(q.get('fields') ? { fields: list('fields') } : {}),
    ...(from && to > from ? { range: { id: 'custom', from, to } as TimeRange } : q.get('range') ? { range: preset(q.get('range')!) } : {}),
  };
}
const slug = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').trim().slice(0, 80) || 'Report';

export function ReportsPage() {
  const { displayTz: tz } = useFmtTs();
  const dark = useUIStore(s => s.theme) === 'dark', still = !useUIStore(s => s.animationsEnabled);
  const [query] = useSearchParams();
  const [setup, setSetup] = useState<Setup>(() => ({ title: '', note: '', devices: [], fields: [], range: preset('7d'), show: ALL, graphs: 'stacked', pairMode: 'auto', pairs: [], ...fromLink(query) }));
  const [saved, setSaved] = useState(readSaved);
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  const change = (next: Partial<Setup>) => setSetup(s => ({ ...s, ...next }));

  const { data: list } = useQuery({ queryKey: ['devices', 'report'], queryFn: () => devicesApi.list({ limit: 500 }) });
  const { data: org } = useQuery({ queryKey: ['org'], queryFn: orgApi.get, staleTime: 300_000 });
  const devices = useMemo(() => [...((list?.devices ?? []) as unknown as Array<{ _id: string; name: string; lastSeenAt?: string }>)].sort((a, b) => a.name.localeCompare(b.name)), [list]);

  // Start with something to look at: the device heard from most recently.
  useEffect(() => {
    if (setup.devices.length || !devices.length) return;
    const latest = [...devices].sort((a, b) => +new Date(b.lastSeenAt ?? 0) - +new Date(a.lastSeenAt ?? 0))[0];
    change({ devices: [latest._id] });
  }, [devices, setup.devices.length]);

  // A window ending now is pinned for five minutes, so typing a title does not fetch everything again.
  const [pinned, setPinned] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setPinned(Date.now()), 5 * 60_000); return () => clearInterval(t); }, []);
  const { from, to } = useMemo(() => resolveRange(setup.range, pinned), [setup.range, pinned]);
  const chosen = useDeferredValue(setup.devices);
  const loaded = useQuery({
    queryKey: ['report', chosen, from, to, tz, setup.show.compare],
    queryFn: () => loadReport({ deviceIds: chosen, from, to, tz, compare: setup.show.compare }),
    enabled: chosen.length > 0, staleTime: Infinity, gcTime: 60_000, retry: 1,
    placeholderData: previous => previous,
  });

  const names = devices.filter(d => setup.devices.includes(d._id)).map(d => d.name);
  const title = setup.title.trim() || (names.length === 1 ? names[0] : names.length === 2 ? names.join(' and ') : names.length ? `${names.length} devices` : 'Report');
  const note = useDeferredValue(setup.note), shownTitle = useDeferredValue(title);
  const parameters = useMemo(() => {
    const all = new Map<string, string>();
    for (const d of loaded.data?.devices ?? []) for (const f of d.fields) if (!all.has(f.key)) all.set(f.key, f.label);
    return [...all];
  }, [loaded.data]);
  const report = useMemo<ReportData | null>(() => {
    if (!loaded.data?.devices.length || setup.fields[0] === NO_FIELD) return null;
    const keep = setup.fields.filter(k => parameters.some(([key]) => key === k));
    const story = loaded.data.story;
    return {
      title: shownTitle, note: note.trim(), org: org?.name ?? '', tz, from: loaded.data.devices[0].from, to: loaded.data.devices[0].to, show: setup.show, graphs: setup.graphs, pairMode: setup.pairMode, pairs: setup.pairs,
      devices: loaded.data.devices.map(d => pickFields(d, keep)),
      story: story && keep.length ? { ...story, highlights: story.highlights.filter(h => !h.field || keep.includes(h.field)) } : story,
    };
  }, [loaded.data, shownTitle, note, org?.name, tz, setup.show, setup.graphs, setup.pairMode, setup.pairs, setup.fields, parameters]);
  const html = useMemo(() => (report ? reportHtml(report, { preview: true, dark, still }) : ''), [report, dark, still]);
  const picked = parameters.map(([key]) => key).filter(k => setup.fields.includes(k));
  const measuring = setup.fields[0] === NO_FIELD ? [] : picked.length ? picked : parameters.map(([key]) => key);
  // Only numbers can be compared. Parameters that share a name also show the name the device uses.
  const comparable = useMemo<PairOption[]>(() => {
    const numbers = new Set((loaded.data?.devices ?? []).flatMap(d => d.fields.filter(f => f.kind === 'number').map(f => f.key)));
    const list = parameters.filter(([key]) => numbers.has(key));
    return list.map(([key, label]) => ({ key, label: list.filter(o => o[1] === label).length > 1 ? `${label} (${key})` : label }));
  }, [loaded.data, parameters]);
  const suggestion = useMemo<Pair | undefined>(() => {
    if (!setup.show.together || setup.pairMode !== 'mine' && setup.pairs.length) return undefined;
    for (const d of report?.devices ?? []) { const top = rankPairs(d).pairs[0]; if (top) return [top.a.key, top.b.key]; }
    return undefined;
  }, [report, setup.show.together, setup.pairMode, setup.pairs.length]);
  const sentBoth = (p: Pair) => (loaded.data?.devices ?? []).some(d => p.every(k => d.fields.some(f => f.key === k && f.kind === 'number')));
  const held = setup.show.together && setup.pairMode === 'mine' ? setup.pairs.filter(p => p.some(k => comparable.some(o => o.key === k) && !measuring.includes(k))).length : 0;
  const updating = loaded.isFetching || !!busy;
  const total = report?.devices.reduce((n, d) => n + d.total, 0) ?? 0;

  const ask = (message: object) => frame.current?.contentWindow?.postMessage(message, '*');
  const drawn = (id: string, face: string) => new Promise<{ svg: string; w: number; h: number }>((done, fail) => {
    const stop = setTimeout(() => { removeEventListener('message', hear); fail(new Error('The picture took too long')); }, 15_000);
    const hear = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.data?.orion !== 'picture' || e.data.id !== id) return;
      clearTimeout(stop); removeEventListener('message', hear); done(e.data);
    };
    addEventListener('message', hear);
    ask({ orion: 'picture', id, dark, face });
  });

  const file = `${slug(title)} ${new Date().toISOString().slice(0, 10)}`;
  const JOBS: Record<string, () => Promise<unknown> | unknown> = {
    html: async () => saveBlob(new Blob([reportHtml(report!, { preview: false, dark, faces: await fonts() })], { type: 'text/html' }), `${file}.html`),
    pdf: () => ask({ orion: 'print' }),
    xlsx: async () => saveBlob(await (await import('@/export/workbook')).makeWorkbook(report!), `${file}.xlsx`),
    png: async () => saveBlob(await toPng(await drawn(String(Date.now()), await fonts())), `${file}.png`),
    csv: async () => {
      const res = await apiClient.get('/export/telemetry-csv', { params: { deviceIds: setup.devices.join(','), from: Math.round(from), to: Math.round(to), tz }, responseType: 'blob', timeout: 600_000 });
      saveBlob(res.data, `${file}.csv`);
    },
  };
  async function take(kind: string) {
    setBusy(kind);
    try { await JOBS[kind](); } catch (e: any) { toast.error(e?.isAxiosError ? errorMessage(e, 'The export failed') : 'The export failed. Please try again.'); console.error(e); } finally { setBusy(''); }
  }
  const store = (next: Saved[]) => { setSaved(next); localStorage.setItem(STORE, JSON.stringify(next)); };
  const toggle = (id: string) => change({ devices: setup.devices.includes(id) ? setup.devices.filter(x => x !== id) : [...setup.devices, id].slice(0, MAX_DEVICES) });

  const take5: Array<[string, string, string, typeof Sheet]> = [
    ['pdf', 'PDF', 'Still pages for printing and signing', Printer], ['xlsx', 'Excel', 'Live charts and formulas', Sheet],
    ['png', 'Picture', 'For chats and slides', Image], ['csv', 'CSV', 'Every reading, untouched', Table2],
  ];
  const kind = KINDS.find(k => JSON.stringify(k.show) === JSON.stringify(setup.show));

  return (
    <div className="page rep">
      <div className="ph"><div>
        <h1><em>Reports</em>.</h1>
        <p className="lede">Choose what it is about. The report writes itself, and you can take it anywhere.</p>
      </div></div>

      {list && !devices.length ? <p className="dim">Register a device and its story can be told here.</p> : (
        <div className="rep-desk">
          <form className="rep-side" onSubmit={e => e.preventDefault()}>
            {saved.length > 0 && <fieldset><legend>Saved</legend>
              {saved.map(s => <div key={s.id} className="rep-row">
                <button type="button" onClick={() => { const { id: _, ...rest } = s; setSetup({ ...rest, devices: rest.devices.length ? rest.devices.slice(0, MAX_DEVICES) : devices.slice(0, MAX_DEVICES).map(d => d._id) }); }}>{s.title}</button>
                <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Delete ${s.title}`} onClick={() => store(saved.filter(x => x.id !== s.id))}><Trash2 size={13} /></button>
              </div>)}
            </fieldset>}

            <fieldset className="rep-kinds"><legend>Kind</legend>
              {KINDS.map(k => <button key={k.name} type="button" aria-pressed={kind === k} onClick={() => change({ show: k.show, range: preset(k.range) })}><b>{k.name}</b><small>{k.about}</small></button>)}
            </fieldset>

            <fieldset><legend>Devices <small>{setup.devices.length} of {Math.min(MAX_DEVICES, devices.length)}</small></legend>
              {devices.length > 8 && <input className="input" value={find} onChange={e => setFind(e.target.value)} placeholder="Find a device" aria-label="Find a device" />}
              <div className="rep-list">
                {devices.filter(d => d.name.toLowerCase().includes(find.toLowerCase())).map(d => (
                  <label key={d._id}><input type="checkbox" checked={setup.devices.includes(d._id)} disabled={!setup.devices.includes(d._id) && setup.devices.length >= MAX_DEVICES} onChange={() => toggle(d._id)} /> {d.name}</label>
                ))}
              </div>
            </fieldset>

            <fieldset><legend>Period</legend><RangePicker value={setup.range} onChange={range => change({ range })} ids={['24h', '7d', '30d', '90d']} tz={tz} /></fieldset>

            {parameters.length > 1 && <fieldset><legend>Measurements <small>{measuring.length} of {parameters.length}</small></legend>
              <div className="rep-row-all">
                <button type="button" className="btn btn-sm" disabled={measuring.length === parameters.length} onClick={() => change({ fields: [] })}>Select all</button>
                <button type="button" className="btn btn-sm" disabled={!measuring.length} onClick={() => change({ fields: [NO_FIELD] })}>Clear</button>
              </div>
              <div className="rep-chips">
              {parameters.map(([key, label]) => { const on = measuring.includes(key); return (
                <button key={key} type="button" aria-pressed={on} onClick={() => {
                  const next = on ? measuring.filter(k => k !== key) : [...measuring, key];
                  change({ fields: !next.length ? [NO_FIELD] : next.length === parameters.length ? [] : next });
                }}>{label}</button>); })}
              </div>
              {held > 0 && <p className="rep-held" role="status">{held === 1 ? 'One of your pairs uses' : `${held} of your pairs use`} a parameter that is not selected, so {held === 1 ? 'it is' : 'they are'} not in the report. See What moves together.</p>}
            </fieldset>}

            <fieldset><legend>Graphs</legend>
              <div className="rep-row-all">
                <div className="seg" role="group" aria-label="How graphs are drawn">
                  <button type="button" aria-pressed={setup.graphs === 'stacked'} className={setup.graphs === 'stacked' ? 'on' : ''} onClick={() => change({ graphs: 'stacked' })}>Stacked</button>
                  <button type="button" aria-pressed={setup.graphs !== 'stacked'} className={setup.graphs !== 'stacked' ? 'on' : ''} onClick={() => change({ graphs: setup.graphs === 'stacked' ? 'overlaid' : setup.graphs })}>Overlaid</button>
                </div>
              </div>
              {setup.graphs !== 'stacked' && <label className="rep-check"><input type="checkbox" checked={setup.graphs === 'normalized'} onChange={e => change({ graphs: e.target.checked ? 'normalized' : 'overlaid' })} /> Normalize, to compare shapes when the sizes are very different</label>}
            </fieldset>

            <fieldset><legend>Title and your own words</legend>
              <input className="input" maxLength={80} value={setup.title} onChange={e => change({ title: e.target.value })} placeholder={title} aria-label="Title" />
              <textarea className="input" rows={3} maxLength={1500} value={setup.note} onChange={e => change({ note: e.target.value })} placeholder="A conclusion, a method, a thank you" aria-label="Your own words" />
            </fieldset>

            <fieldset><legend>Include</legend><div className="rep-parts">
              {SECTIONS.map(([key, name, about]) => <Fragment key={key}><label><input type="checkbox" checked={setup.show[key]} onChange={() => change({ show: { ...setup.show, [key]: !setup.show[key] } })} /><span>{name}<small>{about}</small></span></label>
                {key === 'together' && setup.show.together && <PairPicker mode={setup.pairMode} pairs={setup.pairs} options={comparable} measuring={measuring} suggestion={suggestion} shared={sentBoth}
                  onChange={change} onSelect={keys => { const next = [...measuring, ...keys]; change({ fields: next.length === parameters.length ? [] : next }); }} />}
              </Fragment>)}
            </div></fieldset>

            <button type="button" className="btn btn-sm" disabled={!setup.devices.length} onClick={() => { store([...saved.filter(s => s.title !== title), { ...setup, title, id: String(Date.now()) }]); toast.success('Saved in this browser. It always opens with fresh data.'); }}><Save size={13} /> Save this setup</button>
          </form>

          <section className="rep-paper">
            <div className="rep-take">
              <button type="button" className="rep-main" disabled={!report || updating} onClick={() => take('html')}>
                {busy === 'html' ? <Loader2 size={18} className="animate-spin" /> : <FileDown size={18} />}<span><b>Living report</b><small>Interactive web file. Press Play, even offline</small></span>
              </button>
              {take5.map(([id, name, about, Icon]) => <button key={id} type="button" disabled={!report || updating} onClick={() => take(id)}>
                {busy === id ? <Loader2 size={16} className="animate-spin" /> : <Icon size={16} />}<span><b>{name}</b><small>{about}</small></span>
              </button>)}
            </div>
            <div className={`rep-frame ${loaded.isFetching ? 'is-loading' : ''}`} aria-busy={loaded.isFetching}>
              {loaded.isError ? <div className="explorer-empty"><strong>The report could not be made</strong><button className="btn btn-sm" onClick={() => loaded.refetch()}>Try again</button></div>
                : html ? <iframe ref={frame} title={`Preview of ${title}`} srcDoc={html} sandbox="allow-scripts allow-modals allow-downloads" />
                  : <div className="explorer-empty">{setup.fields[0] === NO_FIELD && loaded.data ? <span>Choose at least one measurement</span> : setup.devices.length ? <><Loader2 size={18} className="animate-spin" /><span>Reading the data</span></> : <span>Choose a device</span>}</div>}
            </div>
            {report && <p className="rep-foot">{report.devices.some(d => d.bucketMs) ? `${total.toLocaleString()} readings, grouped to keep the file light. Every low and high is kept, and the CSV has each single reading.` : `${total.toLocaleString()} readings, all inside the file.`} {to - from > 85 * DAY && 'Readings are kept for 90 days.'}</p>}
          </section>
        </div>
      )}
    </div>
  );
}
