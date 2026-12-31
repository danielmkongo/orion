import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Download, Pencil, Sigma, X } from 'lucide-react';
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
import { startWith, stepOf, type StepType } from '@/lib/analysis/steps';
import { hz } from '@/lib/analysis/tools/common';
import { match, toolOf } from '@/lib/analysis/tools';
import type { Ctx, Info, Kind, Series, Setting } from '@/lib/analysis/types';
import { FORMULA, STEP, sourcesOf, useReadings } from './data';
import { readingsCsv, save } from './export';
import { WORKED, type Layers } from './layers';
import { Library } from './Library';
import { MOST_STEPS, Signal } from './Signal';
import { ToolCard } from './ToolCard';

const MOST = 12;
const once = <T,>(make: (s: Series) => T) => { const known = new WeakMap<Float64Array, T>(); return (s: Series) => { let x = known.get(s.v); if (!x) known.set(s.v, (x = make(s))); return x; }; };
const shapeOnce = once<Shape & object>(s => shapeOf(s.v)), momentsOnce = once<Moments>(s => moments(s.v));
export interface Overlay { line: TimeLine; /** Has its own graph under the signal. */ below: boolean }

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

export function Workbench({ devices, owned, waves, lines, nameOf, from, to, live, step, tz, value, layers, onOverlays, onChange, onShow, more }: {
  devices: string[]; owned: Record<string, FieldInfo[]>; waves: Record<string, Record<string, number>>;
  /** The parameters on the graph. */
  lines: TimeLine[]; nameOf: (id: string) => string; from: number; to: number; live: boolean; step: number; tz: string;
  value: Analysis; layers: Layers; onOverlays: (all: Overlay[]) => void; onChange: (next: Partial<Analysis>) => void; onShow: (t: number) => void; more?: ReactNode;
}) {
  const screen = usePeriod(from, to, live), focus = value.focus, period = useMemo(() => (focus ? { from: focus.from, to: focus.to } : screen), [focus, screen]);
  const [editing, setEditing] = useState<number | 'new' | null>(null), [all, setAll] = useState(false), [aim, setAim] = useState(''), cards = useRef<HTMLDivElement>(null), { steps } = value;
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

  /* ── what was worked out, drawn with the signal over the whole screen ── */
  const visible = useMemo(() => worked.filter(id => !sources.get(id)!.step!.hidden), [worked, sources]);
  const onScreen = useReadings(visible, sources, slow, screen.from, screen.to, null);
  const overlays = useMemo<Overlay[]>(() => {
    const inks = distinctColors([...lines.map(l => l.color), ...worked.map((_, i) => seriesColor(lines.length + i))]).slice(lines.length);
    return worked.flatMap((id, i) => { const s = sources.get(id)!, p = s.step!; return p.hidden ? [] : [{ below: !!p.below || !stepOf(p.type)!.sameUnit, line: { id: `${WORKED}|${id}`, device: WORKED, field: id, label: s.label, unit: s.unit, color: inks[i], dash: '7 3', fast: !!s.rate } }]; });
  }, [worked, sources, lines]);
  useEffect(() => { onOverlays(overlays); }, [overlays, onOverlays]);
  useEffect(() => { if (!onScreen.stale && !onScreen.pending) layers.put([...onScreen.series.values()], screen.from, screen.to); }, [onScreen.series, onScreen.stale, onScreen.pending, screen, layers]);
  useEffect(() => () => { layers.put([], 0, 0); onOverlays([]); }, [layers, onOverlays]);

  const infos = useMemo(() => {
    const out = new Map<string, Info>(), on = new Set(picked);
    for (const s of sources.values()) {
      const got = series.get(s.id), shape = got?.v.length ? shapeOnce(got) : undefined, said = value.kinds[`${s.device}:${s.key}`], own = KINDS.find(k => k.kind === said)?.kind, same = s.step && stepOf(s.step.type)!.sameUnit ? out.get(s.of!) : undefined;
      const auto = same ? { kind: same.kind, why: 'as the signal it came from' } : recognise(s.step ? { key: '', label: '', unit: s.unit } : { key: s.key.replace(FORMULA, ''), label: s.label, unit: s.unit }, !!s.rate, s.step ? undefined : shape);
      out.set(s.id, { id: s.id, device: s.device, key: s.key, label: s.label, unit: s.unit, kind: own ?? auto.kind, why: own ? 'set by you' : auto.why, chosen: !!own, step: s.rate ? 1000 / s.rate : got && got.v.length > 1 ? got.step : step, fast: !!s.rate, selected: on.has(s.id), binary: !!shape?.binary, main: !s.step && !!owned[s.device]?.some(f => f.key === s.key && f.main) });
    }
    return out;
  }, [sources, series, picked, value.kinds, step, owned]);
  const ctx = useMemo<Ctx>(() => ({ all: [...infos.values()], chosen: picked.map(id => infos.get(id)!).filter(Boolean), from: period.from, to: period.to }), [infos, picked, period]);
  const matches = useMemo(() => match(ctx), [ctx]);
  const good = useMemo(() => matches.filter(m => m.fit.state === 'best').sort((a, b) => a.fit.rank - b.fit.rank).slice(0, 8), [matches]);
  const known = !pending || series.size > 0;
  const open = useMemo(() => (value.auto ? (known ? good.slice(0, 2).map(m => ({ id: m.tool.id, params: {} as Record<string, Setting> })) : []) : value.tools.filter(t => toolOf(t.id))), [value.auto, value.tools, good, known]);

  const put = useCallback((tools: Analysis['tools']) => onChange({ tools, auto: false }), [onChange]);
  const show = (at: number) => requestAnimationFrame(() => requestAnimationFrame(() => cards.current?.children[at]?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })));
  const add = (id: string, params: Record<string, Setting> = {}) => {
    if (open.length >= MOST) { toast(`${MOST} tools can be open at once. Close one first.`); return; }
    put([...open, { id, params }]); show(open.length);
  };
  /* Cards differ in height. Each takes as many thin rows as it needs, so the next one closes up under it. */
  const names = open.map(t => t.id).join();
  useLayoutEffect(() => {
    const all = [...(cards.current?.children ?? [])] as HTMLElement[], fit = (el: HTMLElement) => { el.style.gridRowEnd = `span ${Math.ceil(el.offsetHeight) + 14}`; };
    all.forEach(fit); const seen = new ResizeObserver(list => list.forEach(e => fit(e.target as HTMLElement))); all.forEach(el => seen.observe(el)); return () => seen.disconnect();
  }, [names]);
  const span = period.to - period.from;

  /* ── work on the signal ── */
  const choices = useMemo(() => { const out = new Map<string, string>(); for (const id of wanted) { const s = sources.get(id)!; if (!out.has(s.key)) out.set(s.key, devices.length > 1 ? s.label.replace(`${nameOf(s.device)}, `, '') : s.label); } return [...out].map(([key, label]) => ({ key, label })); }, [wanted, sources, devices, nameOf]);
  const target = choices.some(c => c.key === aim) ? aim : choices[0]?.key ?? '', infoOf = (key: string) => devices.map(d => infos.get(`${d}|${key}`)).find(Boolean);
  const addStep = (type: StepType) => {
    const x = infoOf(target); if (!x) return; if (steps.length >= MOST_STEPS) { toast(`${MOST_STEPS} steps fit on one signal. Remove one first.`); return; }
    onChange({ steps: [...steps, { id: Date.now().toString(36), type, on: target, params: startWith(type, x), ...(x.fast && stepOf(type)!.sameUnit ? { below: true } : {}) }] });
  };
  const colors = Object.fromEntries(overlays.map(o => [sources.get(o.line.field)!.key, o.line.color]).reverse());
  const wrongOf = (key: string) => devices.map(d => onScreen.wrong.get(`${d}|${key}`) ?? wrong.get(`${d}|${key}`)).find(Boolean);

  if (!picked.length) return <div className="bench"><p className="bench-note">Choose a parameter above and the tools that suit it appear here.</p></div>;
  return (
    <div className="bench">
      <div className="lib-head"><div><h2 className="bench-title">Figures</h2><p className="explore-showing">{focus ? 'The area you chose' : 'Everything on screen'}, <b>{formatMoment(period.from, tz, exactly(span))} to {formatMoment(period.to, tz, exactly(span))}</b> <span>{pending || stale ? 'Loading readings' : formatDuration(span)}</span></p></div>
        <div className="explorer-tools"><button type="button" className="btn btn-sm" onClick={() => setEditing(editing === 'new' ? null : 'new')} aria-expanded={editing === 'new'}><Sigma size={13} /> New formula</button>
          <button type="button" className="btn btn-sm" disabled={!series.size} title="Every reading the tools work from, and the signals worked out from them, as CSV" onClick={() => save(readingsCsv([...series.values()], tz), `Readings ${formatMoment(period.from, tz)}.csv`)}><Download size={13} /> Readings</button>{more}</div></div>
      {failed && <p className="explorer-flat" role="status">Some readings could not be loaded. <button type="button" className="over-link" onClick={again}>Try again</button></p>}
      {editing !== null && <FormulaForm key={editing} old={editing === 'new' ? undefined : value.formulas[editing]} fields={owned[devices[0]] ?? []} taken={value.formulas.map(f => f.key)} onClose={() => setEditing(null)} onSave={f => { onChange({ formulas: editing === 'new' ? [...value.formulas, f] : value.formulas.map((o, i) => (i === editing ? f : o)) }); setEditing(null); }} />}
      <div className={`table-responsive sums ${stale ? 'is-stale' : ''}`}><table className="table"><thead><tr><th>Parameter</th><th title="Not right? Choose what it is, and the tools follow">Taken as</th>{SUMS.map(q => <th key={q.name} title={q.hint}>{q.name}</th>)}</tr></thead><tbody>
        {(all ? wanted : wanted.slice(0, 6)).map(id => infos.get(id)!).map(x => { const s = series.get(x.id), m = s?.v.length ? momentsOnce(s) : null, f = value.formulas.findIndex(q => `${FORMULA}${q.key}` === x.key), ink = lines.find(l => l.id === x.id)?.color ?? overlays.find(o => o.line.field === x.id)?.line.color; return (
          <tr key={x.id}><th scope="row"><i style={{ background: ink ?? 'hsl(var(--muted-fg))' }} /><span>{x.label}{x.unit && <small> {x.unit}</small>}
            {f >= 0 && <><button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Change the formula of ${x.label}`} title="Change the formula" onClick={() => setEditing(f)}><Pencil size={12} /></button><button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Delete ${x.label}`} title="Delete" onClick={() => { onChange({ formulas: value.formulas.filter((_, i) => i !== f) }); setEditing(null); }}><X size={13} /></button></>}
            {wrong.has(x.id) && <small className="is-bad"> {wrong.get(x.id)}</small>}</span></th>
            <td title={`${x.why}${x.fast ? `, ${hz(1000 / x.step)}` : ''}`}><Select size="sm" value={x.chosen ? x.kind : 'auto'} menuMinWidth={220} onChange={v => { const kinds = { ...value.kinds }, k = `${x.device}:${x.key}`; if (v === 'auto') delete kinds[k]; else kinds[k] = v as Kind; onChange({ kinds }); }}
              options={[{ value: 'auto', label: x.chosen ? 'Let Orion decide' : kindName(x.kind) }, ...KINDS.filter(k => x.chosen || k.kind !== x.kind).map(k => ({ value: k.kind, label: k.name }))]} /></td>
            {SUMS.map(q => <td key={q.name} className="num">{m ? q.say(m, x) : '…'}</td>)}</tr>); })}</tbody></table></div>
      {wanted.length > 6 && <button type="button" className="over-link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${wanted.length}`}</button>}

      <Signal steps={steps} choices={choices} target={target} setTarget={setAim} colors={colors} wrong={wrongOf} infoOf={infoOf} onAdd={addStep} onChange={next => onChange({ steps: next })} />

      <Library matches={matches} good={good} ready={known} open={open.map(t => t.id)} first={picked[0]} onOpen={id => { const at = open.findIndex(t => t.id === id); if (at >= 0) show(at); else add(id); }} onStep={addStep} />

      <h2 className="bench-title" id="results">Results</h2>
      {known && !open.length && <p className="bench-note">Choose a tool above and what it finds appears here.</p>}
      <div className="bench-cards" ref={cards}>{open.map((t, i) => <ToolCard key={`${t.id}${open.slice(0, i).filter(o => o.id === t.id).length}`} tool={toolOf(t.id)!} params={t.params} ctx={ctx} infos={infos} sources={sources} slow={slow} tz={tz} onShow={onShow} onAgain={() => add(t.id, t.params)} onRemove={() => put(open.filter((_, k) => k !== i))} onParams={params => put(open.map((o, k) => (k === i ? { ...o, params } : o)))} />)}</div>
    </div>
  );
}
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
