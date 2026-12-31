import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Columns2, Download, Pencil, Sigma, Table2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import type { Analysis } from '@/api/views';
import { distinctColors, seriesColor } from '@/components/charts/colors';
import { exactly, formatDuration, formatMoment, formatValue } from '@/components/charts/time';
import type { FieldInfo } from '@/components/charts/TelemetryExplorer';
import type { TimeLine } from '@/components/explore/Timeline';
import { Select } from '@/components/ui/Select';
import { moments, type Moments } from '@/lib/analysis/core';
import { FUNCTIONS, parse } from '@/lib/analysis/formula';
import { KINDS, kindName, recognise, shapeOf, type Shape } from '@/lib/analysis/kinds';
import { startWith, stepOf, type Step, type StepType } from '@/lib/analysis/steps';
import { hz } from '@/lib/analysis/tools/common';
import { match, toolOf } from '@/lib/analysis/tools';
import type { Ctx, Info, Kind, Series, Setting } from '@/lib/analysis/types';
import { FORMULA, STEP, sourcesOf, useReadings } from './data';
import { readingsCsv, save } from './export';
import { WORKED, type Layers } from './layers';
import { Library } from './Library';
import { Glyph } from './glyphs';
import { StepCard } from './StepCard';
import { ToolCard } from './ToolCard';

const MOST = 12, MOST_STEPS = 12, TRIAL = 'trial';
const once = <T,>(make: (s: Series) => T) => { const known = new WeakMap<Float64Array, T>(); return (s: Series) => { let x = known.get(s.v); if (!x) known.set(s.v, (x = make(s))); return x; }; };
const shapeOnce = once<Shape & object>(s => shapeOf(s.v)), momentsOnce = once<Moments>(s => moments(s.v));
export interface Overlay { line: TimeLine; /** Has its own graph under the signal. */ below: boolean; /** Only while the pointer rests on its tool. */ trial?: boolean }
/** What the graph should bring forward: the open result, and the signal it came from. */
export interface Lit { line: string | null; from: string | null; trial: string | null; /** A tool is open, so its own graphs need the room. */ tool: boolean; /** Which of the graphs under the signal to show: every one, those of one step (`~id`), or none. */ under: string }
export const UNLIT: Lit = { line: null, from: null, trial: null, tool: false, under: 'all' };

/** A live graph creeps along all the time. The tools follow it in steps, so results do not change while you read them. */
function usePeriod(from: number, to: number, live: boolean) {
  const [p, setP] = useState({ from, to }), at = useRef(Date.now()), next = useRef({ from, to }); next.current = { from, to };
  useEffect(() => {
    const span = to - from, moved = Math.abs(to - p.to), same = Math.abs(span / (p.to - p.from) - 1) < 0.001; if (from === p.from && to === p.to) return;
    const wait = live && same && moved < span ? Math.max(0, at.current + Math.max(15_000, Math.min(300_000, span / 20)) - Date.now()) : 0;
    const t = setTimeout(() => { at.current = Date.now(); setP(next.current); }, wait); return () => clearTimeout(t);
  }, [from, to, live, p]);
  return p;
}

export function Workbench({ devices, owned, waves, lines, nameOf, from, to, live, step, tz, value, layers, onOverlays, onLit, onSee, onChange, onShow, rail, pick, more }: {
  devices: string[]; owned: Record<string, FieldInfo[]>; waves: Record<string, Record<string, number>>;
  /** The parameters on the graph. */
  lines: TimeLine[]; nameOf: (id: string) => string; from: number; to: number; live: boolean; step: number; tz: string;
  value: Analysis; layers: Layers; onOverlays: (all: Overlay[]) => void; onLit: (lit: Lit) => void; /** Brings the graph to the top, so it and the result are seen together. */ onSee: () => void;
  /** Where the tools go. Without a place of their own they stand beside the results. */ rail?: HTMLElement | null; /** The line somebody clicked on the graph. */ pick: { id: string } | null; onChange: (next: Partial<Analysis>) => void; onShow: (t: number) => void; more?: ReactNode;
}) {
  const screen = usePeriod(from, to, live), focus = value.focus, period = useMemo(() => (focus ? { from: focus.from, to: focus.to } : screen), [focus, screen]);
  const [editing, setEditing] = useState<number | 'new' | null>(null), [all, setAll] = useState(false), [aim, setAim] = useState(''), [trying, setTrying] = useState<StepType | null>(null), cards = useRef<HTMLDivElement>(null), out = useRef<HTMLDivElement>(null), { steps } = value;
  /* The result on show: `sum`, `all`, a step `s:id` or a tool `t:place`. */
  const [wish, setWish] = useState(() => (steps.length ? `s:${steps[steps.length - 1].id}` : value.tools.length ? 't:0' : 'sum')), [tray, setTray] = useState(false), settle = useRef(0);
  useEffect(() => () => clearTimeout(settle.current), []);
  const sources = useMemo(() => sourcesOf(devices, owned, waves, value.formulas, nameOf, steps), [devices, owned, waves, value.formulas, nameOf, steps]);
  const picked = useMemo(() => [...lines.map(l => l.id).filter(id => sources.has(id)), ...[...sources.values()].filter(s => s.tree).map(s => s.id)], [lines, sources]);
  const worked = useMemo(() => [...sources.values()].filter(s => s.step).map(s => s.id), [sources]);
  /* Slow parameters a tool may ask for are loaded together, once. */
  const slow = useMemo(() => {
    const out: Record<string, Set<string>> = {}, add = (id: unknown): void => { const s = typeof id === 'string' ? sources.get(id) : undefined; if (s?.of) return add(s.of); if (s && !s.tree && !s.rate) (out[s.device] ??= new Set()).add(s.key); };
    [...picked, ...worked].forEach(add); value.tools.forEach(t => Object.entries(t.params).forEach(([k, v]) => k[0] === '@' && add(v))); return Object.fromEntries(Object.entries(out).map(([d, s]) => [d, [...s].sort()]));
  }, [picked, worked, sources, value.tools]);
  const wanted = useMemo(() => [...picked, ...worked], [picked, worked]);
  const { series, pending, stale, failed, again, wrong } = useReadings(wanted, sources, slow, period.from, period.to, null);

  const infos = useMemo(() => {
    const out = new Map<string, Info>(), on = new Set(picked);
    for (const s of sources.values()) {
      const got = series.get(s.id), shape = got?.v.length ? shapeOnce(got) : undefined, said = value.kinds[`${s.device}:${s.key}`], own = KINDS.find(k => k.kind === said)?.kind, same = s.step && stepOf(s.step.type)!.sameUnit ? out.get(s.of!) : undefined;
      const auto = same ? { kind: same.kind, why: 'as the signal it came from' } : recognise(s.step ? { key: '', label: '', unit: s.unit } : { key: s.key.replace(FORMULA, ''), label: s.label, unit: s.unit }, !!s.rate, s.step ? undefined : shape);
      out.set(s.id, { id: s.id, device: s.device, key: s.key, label: s.label, unit: s.unit, kind: own ?? auto.kind, why: own ? 'set by you' : auto.why, chosen: !!own, step: s.rate ? 1000 / s.rate : got && got.v.length > 1 ? got.step : step, fast: !!s.rate, selected: on.has(s.id), binary: !!shape?.binary, main: !s.step && !!owned[s.device]?.some(f => f.key === s.key && f.main) });
    }
    return out;
  }, [sources, series, picked, value.kinds, step, owned]);
  /* What a tool works on unless told otherwise. */
  const choices = useMemo(() => { const out = new Map<string, string>(); for (const id of wanted) { const s = sources.get(id)!; if (!out.has(s.key)) out.set(s.key, devices.length > 1 ? s.label.replace(`${nameOf(s.device)}, `, '') : s.label); } return [...out].map(([key, label]) => ({ key, label })); }, [wanted, sources, devices, nameOf]);
  const target = choices.some(c => c.key === aim) ? aim : choices[0]?.key ?? '', infoOf = (key: string) => devices.map(d => infos.get(`${d}|${key}`)).find(Boolean);

  /* ── what was worked out, drawn with the signal over the whole screen ── */
  const tried = useMemo<Step | null>(() => { const x = trying && steps.length < MOST_STEPS ? infoOf(target) : undefined, p = x && stepFor(trying!, target, x, TRIAL);
    // Under the graph the tools would be pushed away from the pointer by a new graph, so there only a line over the signal is shown.
    return p && (rail || (!p.below && stepOf(p.type)!.sameUnit)) ? p : null; }, [rail, trying, target, steps.length, infos]); // eslint-disable-line react-hooks/exhaustive-deps
  const drawn = useMemo(() => (tried ? sourcesOf(devices, owned, waves, value.formulas, nameOf, [...steps, tried]) : sources), [tried, sources]); // eslint-disable-line react-hooks/exhaustive-deps
  const visible = useMemo(() => [...drawn.values()].filter(s => s.step && !s.step.hidden).map(s => s.id), [drawn]);
  const onScreen = useReadings(visible, drawn, slow, screen.from, screen.to, null);
  const overlays = useMemo<Overlay[]>(() => {
    const own = [...drawn.values()].filter(s => s.step).sort((a, b) => Number(a.step!.id === TRIAL) - Number(b.step!.id === TRIAL)), inks = distinctColors([...lines.map(l => l.color), ...own.map((_, i) => seriesColor(lines.length + i))]).slice(lines.length);
    return own.flatMap((s, i) => { const p = s.step!, trial = p.id === TRIAL; return p.hidden ? [] : [{ below: !!p.below || !stepOf(p.type)!.sameUnit, ...(trial ? { trial } : {}), line: { id: `${WORKED}|${s.id}`, device: WORKED, field: s.id, label: s.label, unit: s.unit, color: inks[i], dash: '7 3', fast: !!s.rate } }]; });
  }, [drawn, lines]);
  useEffect(() => { onOverlays(overlays); }, [overlays, onOverlays]);
  useEffect(() => { if (!onScreen.stale && !onScreen.pending) layers.put([...onScreen.series.values()], screen.from, screen.to); }, [onScreen.series, onScreen.stale, onScreen.pending, screen, layers]);
  useEffect(() => () => { layers.put([], 0, 0); onOverlays([]); onLit(UNLIT); }, [layers, onOverlays, onLit]);

  const ctx = useMemo<Ctx>(() => ({ all: [...infos.values()], chosen: picked.map(id => infos.get(id)!).filter(Boolean), from: period.from, to: period.to }), [infos, picked, period]);
  const matches = useMemo(() => match(ctx), [ctx]);
  const good = useMemo(() => matches.filter(m => m.fit.state === 'best').sort((a, b) => a.fit.rank - b.fit.rank).slice(0, 8), [matches]);
  const known = !pending || series.size > 0;
  const open = useMemo(() => value.tools.filter(t => toolOf(t.id)), [value.tools]);

  const put = useCallback((tools: Analysis['tools']) => onChange({ tools, auto: false }), [onChange]);
  /* ── which result is on show ── */
  const count = steps.length + open.length, there = wish === 'sum' || (wish === 'all' && count > 1) || steps.some(p => `s:${p.id}` === wish) || !!open[Number(/^t:(\d+)$/.exec(wish)?.[1] ?? -1)], shown = there ? wish : 'sum', active = steps.find(p => `s:${p.id}` === shown);
  /* Whatever was asked for has to be in sight, together with the graph it belongs to. */
  const see = (id: string) => { setWish(id); setTray(false); const look = () => { const top = out.current?.getBoundingClientRect().top ?? 0; if (top < (id[0] === 's' && id !== 'sum' ? 330 : 60) || top > innerHeight * 0.6) onSee(); out.current?.querySelector('[role=tab][aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); };
    // A new line can still move the page while it scrolls, so it looks once more when things have settled.
    requestAnimationFrame(() => requestAnimationFrame(look)); clearTimeout(settle.current); settle.current = window.setTimeout(look, 700); };
  const add = (id: string, params: Record<string, Setting> = {}) => {
    if (open.length >= MOST) { toast(`${MOST} tools can be open at once. Close one first.`); return; }
    put([...open, { id, params }]); see(`t:${open.length}`);
  };
  const openTool = (id: string) => {
    const tool = toolOf(id)!, x = infoOf(target), on = matches.find(m => m.tool.id === id)?.on, fit = x && tool.takes === 'one' ? tool.fit(x, ctx) : null;
    // The parameter to work on, unless the tool suits another one far better and nobody chose.
    const params: Record<string, Setting> = x && fit && fit.state !== 'no' && (aim || fit.state === 'best' || !on) ? { '@x': x.id } : {}, at = open.findIndex(t => t.id === id && (tool.takes !== 'one' || t.params['@x'] === params['@x']));
    if (at >= 0) see(`t:${at}`); else add(id, params);
  };
  const close = (i: number) => { put(open.filter((_, k) => k !== i)); const at = /^t:(\d+)$/.exec(shown); if (at && Number(at[1]) >= i) setWish(Number(at[1]) > i ? `t:${Number(at[1]) - 1}` : i > 0 ? `t:${i - 1}` : steps.length ? `s:${steps[steps.length - 1].id}` : open.length > 1 ? 't:0' : 'sum'); };
  /* Cards differ in height. Each takes as many thin rows as it needs, so the next one closes up under it. */
  const names = `${shown}|${steps.map(p => p.id)}|${open.map(t => t.id)}`;
  useLayoutEffect(() => {
    const all = [...(cards.current?.children ?? [])] as HTMLElement[], fit = (el: HTMLElement) => { el.style.gridRowEnd = `span ${Math.ceil(el.offsetHeight) + 14}`; };
    all.forEach(fit); const seen = new ResizeObserver(list => list.forEach(e => fit(e.target as HTMLElement))); all.forEach(el => seen.observe(el)); return () => seen.disconnect();
  }, [names]);
  const span = period.to - period.from;

  /* ── work on the signal ── */
  const keep = (p: Step) => { if (steps.length >= MOST_STEPS) { toast(`${MOST_STEPS} signals fit here. Remove one first.`); return; } setTrying(null); onChange({ steps: [...steps, p] }); see(`s:${p.id}`); };
  /* Asking for the same thing twice opens the one there is. Another one is a button on its card. */
  const addStep = (type: StepType) => { const x = infoOf(target), old = steps.find(p => p.type === type && p.on === target); if (old) { setTrying(null); see(`s:${old.id}`); } else if (x) keep(stepFor(type, target, x)); };
  const setStep = (id: string, next: Partial<Step>) => onChange({ steps: steps.map(p => (p.id === id ? { ...p, ...next } : p)) });
  /* The settings stay, unless the other parameter has a very different pace and they would mean something else. */
  const feed = (p: Step, on: string) => { const was = infoOf(p.on), x = infoOf(on); if (x) setStep(p.id, { on, ...(was && was.fast === x.fast && Math.abs(Math.log(was.step / x.step)) < 0.7 ? {} : { params: startWith(p.type, x) }) }); };
  /* Whatever was built on a removed step goes with it. */
  const drop = (id: string) => { const gone = new Set([`${STEP}${id}`]), left = steps.filter(p => { if (p.id === id || gone.has(p.on)) { gone.add(`${STEP}${p.id}`); return false; } return true; }); onChange({ steps: left }); if (gone.has(aim)) setAim(''); if (active && !left.includes(active)) setWish(left.length ? `s:${left[left.length - 1].id}` : open.length ? 't:0' : 'sum'); };
  const inkOf = (id: string) => lines.find(l => l.id === id)?.color ?? overlays.find(o => o.line.field === id)?.line.color;
  const onTool = shown.startsWith('t:') || shown === 'all', alone = devices.length === 1 && active && !active.hidden, front = alone ? `${WORKED}|${devices[0]}|${STEP}${active.id}` : null;
  const base = alone ? overlays.find(o => o.line.field === `${devices[0]}|${active.on}`)?.line.id ?? `${devices[0]}|${active.on}` : null, trial = tried ? stepOf(tried.type)!.name : null;
  const lanes = active ? `${STEP}${active.id}` : shown.startsWith('t:') ? 'none' : 'all';
  useEffect(() => { onLit({ line: front, from: base, trial, tool: onTool, under: lanes }); }, [front, base, trial, onTool, lanes, onLit]);
  /* A clicked line is what the tools work on next. One that was worked out shows how. */
  useEffect(() => {
    if (!pick) return; const own = pick.id.startsWith(`${WORKED}|`), key = pick.id.split('|').pop()!;
    if (own) { const id = key.slice(STEP.length); if (steps.some(p => p.id === id)) see(`s:${id}`); } else setAim(key);
  }, [pick]); // eslint-disable-line react-hooks/exhaustive-deps
  const wrongOf = (key: string) => devices.map(d => onScreen.wrong.get(`${d}|${key}`) ?? wrong.get(`${d}|${key}`)).find(Boolean);

  if (!picked.length) return <div className="bench"><p className="bench-note">Choose a parameter above and its tools and results appear here.</p></div>;
  const stepCard = (p: Step) => {
    const key = `${STEP}${p.id}`, at = steps.indexOf(p);
    return <StepCard key={p.id} step={p} info={infoOf(key)} inputs={choices.filter(c => !steps.slice(at).some(q => `${STEP}${q.id}` === c.key))} waiting={pending || stale} wrong={wrongOf(key)} tz={tz}
      pairs={devices.filter(d => sources.has(`${d}|${key}`)).map(d => ({ name: devices.length > 1 ? nameOf(d) : sources.get(`${d}|${p.on}`)?.label ?? '', before: series.get(`${d}|${p.on}`), after: series.get(`${d}|${key}`), ink: inkOf(`${d}|${key}`), from: inkOf(`${d}|${p.on}`) }))}
      onChange={next => setStep(p.id, next)} onInput={on => feed(p, on)} onAgain={() => keep({ ...p, id: Date.now().toString(36) })} onRemove={() => drop(p.id)} onNext={() => { setAim(key); setTray(true); toast('The tools now work on this result. Choose one.'); }} />;
  };
  const toolCard = (t: Analysis['tools'][number], i: number) => <ToolCard key={`${t.id}${open.slice(0, i).filter(o => o.id === t.id).length}`} tool={toolOf(t.id)!} params={t.params} ctx={ctx} infos={infos} sources={sources} slow={slow} tz={tz} onShow={onShow} onAgain={() => add(t.id, t.params)} onRemove={() => close(i)} onParams={params => put(open.map((o, k) => (k === i ? { ...o, params } : o)))} />;
  const tabs = [...steps.map(p => ({ id: `s:${p.id}`, name: stepOf(p.type)!.name, of: infoOf(p.on)?.label, art: `+${p.type}`, ink: devices.map(d => inkOf(`${d}|${STEP}${p.id}`)).find(Boolean), shut: () => drop(p.id) })), ...open.map((t, i) => ({ id: `t:${i}`, name: toolOf(t.id)!.name, of: infos.get(String(t.params['@x'] ?? ''))?.label, art: t.id, ink: undefined, shut: () => close(i) }))];
  const tools = <Library matches={matches} good={good} ready={known} open={open.map(t => t.id)} done={steps.filter(p => p.on === target).map(p => p.type)} full={steps.length >= MOST_STEPS} first={picked[0]} choices={choices.map(c => ({ ...c, ink: devices.length === 1 ? inkOf(`${devices[0]}|${c.key}`) : undefined, art: c.key.startsWith(STEP) ? `+${steps.find(p => `${STEP}${p.id}` === c.key)?.type}` : undefined }))} target={target} setTarget={setAim} onOpen={openTool} onStep={addStep} onTry={setTrying} />;
  return (
    <div className={`bench ${rail ? '' : 'has-rail'}`}>
      {rail ? createPortal(tools, rail) : <div className={`bench-tray ${tray ? 'is-open' : ''}`}><button type="button" className="btn btn-primary bench-pick" aria-expanded={tray} onClick={() => setTray(!tray)}>Choose a tool <ChevronDown size={14} /></button>{tools}</div>}
      <div className="out" ref={out}>
        <div className="out-tabs"><div role="tablist" aria-label="Results">
          <button type="button" role="tab" aria-selected={shown === 'sum'} className={`out-tab ${shown === 'sum' ? 'is-on' : ''}`} onClick={() => see('sum')}><Table2 size={15} /><span><b>Summary</b></span></button>
          {tabs.map(t => <div key={t.id} role="presentation" className={`out-tab ${shown === t.id ? 'is-on' : ''}`}><button type="button" role="tab" aria-selected={shown === t.id} onClick={() => see(t.id)}><Glyph id={t.art} /><span><b>{t.ink && <i style={{ background: t.ink }} />}{t.name}</b>{t.of && choices.length > 1 && <small>{t.of}</small>}</span></button><button type="button" aria-label={`Close ${t.name}`} title="Close" onClick={t.shut}><X size={13} /></button></div>)}</div>
          {count > 1 && <button type="button" className={`btn btn-sm ${shown === 'all' ? 'btn-on' : ''}`} aria-pressed={shown === 'all'} title="Show every result next to the others" onClick={() => see(shown === 'all' ? tabs[tabs.length - 1].id : 'all')}><Columns2 size={13} /> All</button>}</div>
        <p className="explore-showing out-period">{focus ? 'From the area you chose' : 'From everything on screen'}, <b>{formatMoment(period.from, tz, exactly(span))} to {formatMoment(period.to, tz, exactly(span))}</b> <span>{pending || stale ? 'Loading readings' : formatDuration(span)}</span></p>
      {failed && <p className="explorer-flat" role="status">Some readings could not be loaded. <button type="button" className="over-link" onClick={again}>Try again</button></p>}
      {shown === 'sum' ? <>
      {editing !== null && <FormulaForm key={editing} old={editing === 'new' ? undefined : value.formulas[editing]} fields={owned[devices[0]] ?? []} taken={value.formulas.map(f => f.key)} onClose={() => setEditing(null)} onSave={f => { onChange({ formulas: editing === 'new' ? [...value.formulas, f] : value.formulas.map((o, i) => (i === editing ? f : o)) }); setEditing(null); }} />}
      <div className={`table-responsive sums ${stale ? 'is-stale' : ''}`}><table className="table"><thead><tr><th>Parameter</th><th title="Not right? Choose what it is, and the tools follow">Taken as</th>{SUMS.map(q => <th key={q.name} title={q.hint}>{q.name}</th>)}</tr></thead><tbody>
        {(all ? wanted : wanted.slice(0, 6)).map(id => infos.get(id)!).map(x => { const s = series.get(x.id), m = s?.v.length ? momentsOnce(s) : null, f = value.formulas.findIndex(q => `${FORMULA}${q.key}` === x.key), ink = inkOf(x.id); return (
          <tr key={x.id}><th scope="row"><i style={{ background: ink ?? 'hsl(var(--muted-fg))' }} /><span>{x.label}{x.unit && <small> {x.unit}</small>}
            {f >= 0 && <><button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Change the formula of ${x.label}`} title="Change the formula" onClick={() => setEditing(f)}><Pencil size={12} /></button><button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Delete ${x.label}`} title="Delete" onClick={() => { onChange({ formulas: value.formulas.filter((_, i) => i !== f) }); setEditing(null); }}><X size={13} /></button></>}
            {wrong.has(x.id) && <small className="is-bad"> {wrong.get(x.id)}</small>}</span></th>
            <td title={`${x.why}${x.fast ? `, ${hz(1000 / x.step)}` : ''}`}><Select size="sm" value={x.chosen ? x.kind : 'auto'} menuMinWidth={220} onChange={v => { const kinds = { ...value.kinds }, k = `${x.device}:${x.key}`; if (v === 'auto') delete kinds[k]; else kinds[k] = v as Kind; onChange({ kinds }); }}
              options={[{ value: 'auto', label: x.chosen ? 'Let Orion decide' : kindName(x.kind) }, ...KINDS.filter(k => x.chosen || k.kind !== x.kind).map(k => ({ value: k.kind, label: k.name }))]} /></td>
            {SUMS.map(q => <td key={q.name} className="num">{m ? q.say(m, x) : '…'}</td>)}</tr>); })}</tbody></table></div>
      {wanted.length > 6 && <button type="button" className="over-link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${wanted.length}`}</button>}
        <div className="out-foot"><button type="button" className="btn btn-sm" onClick={() => setEditing(editing === 'new' ? null : 'new')} aria-expanded={editing === 'new'}><Sigma size={13} /> New formula</button>
          <button type="button" className="btn btn-sm" disabled={!series.size} title="Every reading the tools work from, and the signals worked out from them, as CSV" onClick={() => save(readingsCsv([...series.values()], tz), `Readings ${formatMoment(period.from, tz)}.csv`)}><Download size={13} /> Readings</button>{more}</div>
        {!count && <p className="bench-note">Choose a tool {rail ? 'on the left' : 'from the list'} and its result opens here, under the graph.</p>}
      </> : <div className={`bench-cards ${shown === 'all' ? '' : 'is-one'}`} ref={cards}>{shown === 'all' ? <>{steps.map(stepCard)}{open.map(toolCard)}</> : active ? stepCard(active) : open.map((t, i) => (`t:${i}` === shown ? toolCard(t, i) : null))}</div>}
      </div>
    </div>
  );
}
/** A new step on a parameter. Fast signals are too dense to lie on top of each other, so they get their own graph. */
const stepFor = (type: StepType, on: string, x: Info, id = Date.now().toString(36)): Step => ({ id, type, on, params: startWith(type, x), ...(x.fast && stepOf(type)!.sameUnit ? { below: true } : {}) });
const SUMS: Array<{ name: string; hint?: string; say: (m: Moments, x: Info) => string }> = [
  { name: 'Average', say: m => formatValue(m.mean, m.max - m.min) }, { name: 'RMS', hint: 'Root of the average square, measured from zero', say: m => formatValue(m.rms, m.max - m.min) }, { name: 'Std dev', hint: 'How far readings usually are from the average', say: m => formatValue(m.sd) },
  { name: 'Lowest', say: m => formatValue(m.min, m.max - m.min) }, { name: 'Highest', say: m => formatValue(m.max, m.max - m.min) }, { name: 'Peak to peak', hint: 'Highest minus lowest', say: m => formatValue(m.max - m.min) }, { name: 'Crest', hint: 'Peak divided by RMS. 1.41 for a pure wave', say: m => formatValue(m.crest) },
  { name: 'Skewness', hint: '0 when both sides are alike', say: m => formatValue(m.skew) }, { name: 'Kurtosis', hint: '3 is normal, 1.5 a pure wave, above 4 spiky', say: m => formatValue(m.kurt) }, { name: 'Readings', say: m => m.n.toLocaleString('en-GB') },
];

function FormulaForm({ old, fields, taken, onSave, onClose }: { old?: Analysis['formulas'][number]; fields: FieldInfo[]; taken: string[]; onSave: (f: Analysis['formulas'][number]) => void; onClose: () => void }) {
  const [label, setLabel] = useState(old?.label ?? ''), [unit, setUnit] = useState(old?.unit ?? ''), [expr, setExpr] = useState(old?.expr ?? ''), area = useRef<HTMLInputElement>(null);
  const error = useMemo(() => { if (!expr.trim()) return ''; try { parse(expr, fields); return null; } catch (e) { return (e as Error).message; } }, [expr, fields]);
  const insert = (f: FieldInfo) => { const el = area.current, name = /^[\p{L}_][\p{L}\p{N}_]*$/u.test(f.key) ? f.key : `[${f.label}]`, a = el?.selectionStart ?? expr.length, b = el?.selectionEnd ?? a; setExpr(expr.slice(0, a) + name + expr.slice(b)); requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(a + name.length, a + name.length); }); };
  const done = () => { if (error !== null || !label.trim()) return; let key = old?.key ?? (label.trim().toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'formula'); if (!/^[a-z_]/.test(key)) key = `f_${key}`; if (!old) { const base = key; for (let i = 2; taken.includes(key); i++) key = `${base}_${i}`; } onSave({ key, label: label.trim(), unit: unit.trim(), expr: expr.trim() }); };
  return (
    <form className="bench-formula" onSubmit={e => { e.preventDefault(); done(); }}>
      <label><span>Name</span><input className="input" autoFocus value={label} maxLength={60} placeholder="Real power" onChange={e => setLabel(e.target.value)} /></label>
      <label><span>Unit</span><input className="input" value={unit} maxLength={20} placeholder="kW" onChange={e => setUnit(e.target.value)} /></label>
      <label className="is-wide"><span>Formula</span><input ref={area} className="input mono" value={expr} maxLength={500} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="voltage * current / 1000" aria-invalid={!!error} onChange={e => setExpr(e.target.value)} /></label>
      <div className="bench-insert is-wide">{fields.slice(0, 24).map(f => <button key={f.key} type="button" onClick={() => insert(f)}>{f.label}</button>)}</div>
      <p className="bench-small is-wide" role="status">{error || `+ − * / ^ and ${FUNCTIONS.join(', ')}. The result can be analysed like any other parameter.`}</p>
      <div className="is-wide explorer-tools"><button className="btn btn-sm btn-primary" disabled={error !== null || !label.trim()}>{old ? 'Save the formula' : 'Add the formula'}</button><button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button></div>
    </form>
  );
}
