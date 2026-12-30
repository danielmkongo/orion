import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Download, Pencil, Plus, Search, Sigma, X } from 'lucide-react';
import toast from 'react-hot-toast';
import type { Analysis } from '@/api/views';
import { exactly, formatDuration, formatMoment } from '@/components/charts/time';
import type { FieldInfo } from '@/components/charts/TelemetryExplorer';
import { Select } from '@/components/ui/Select';
import { FUNCTIONS, parse } from '@/lib/analysis/formula';
import { KINDS, kindName, recognise, shapeOf, type Shape } from '@/lib/analysis/kinds';
import { hz } from '@/lib/analysis/tools/common';
import { TOOLS, match, toolOf } from '@/lib/analysis/tools';
import { GROUPS, type Ctx, type Info, type Kind, type Series, type Setting } from '@/lib/analysis/types';
import { FORMULA, sourcesOf, useReadings } from './data';
import { readingsCsv, save } from './export';
import { ToolCard } from './ToolCard';

const MOST = 12;
const shapes = new WeakMap<Float64Array, Shape>();
const shapeOnce = (s: Series) => { let x = shapes.get(s.v); if (!x) shapes.set(s.v, (x = shapeOf(s.v))); return x; };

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

export function Workbench({ devices, owned, waves, chosen, nameOf, from, to, live, step, tz, value, onChange, onShow, more }: {
  devices: string[]; owned: Record<string, FieldInfo[]>; waves: Record<string, Record<string, number>>;
  /** Parameters on the graph, as `device|key`. */
  chosen: string[]; nameOf: (id: string) => string; from: number; to: number; live: boolean; step: number; tz: string;
  value: Analysis; onChange: (next: Partial<Analysis>) => void; onShow: (t: number) => void; more?: ReactNode;
}) {
  const period = usePeriod(from, to, live), [search, setSearch] = useState(''), [editing, setEditing] = useState<number | 'new' | null>(null), [allKinds, setAllKinds] = useState(false), cards = useRef<HTMLDivElement>(null);
  const sources = useMemo(() => sourcesOf(devices, owned, waves, value.formulas, nameOf), [devices, owned, waves, value.formulas, nameOf]);
  const picked = useMemo(() => [...chosen.filter(id => sources.has(id)), ...[...sources.values()].filter(s => s.tree).map(s => s.id)], [chosen, sources]);
  /* Slow parameters a tool may ask for are loaded together, once. */
  const slow = useMemo(() => {
    const out: Record<string, Set<string>> = {}, add = (id: unknown) => { const s = typeof id === 'string' ? sources.get(id) : undefined; if (s && !s.tree && !s.rate) (out[s.device] ??= new Set()).add(s.key); };
    picked.forEach(add); value.tools.forEach(t => Object.entries(t.params).forEach(([k, v]) => k[0] === '@' && add(v))); return Object.fromEntries(Object.entries(out).map(([d, s]) => [d, [...s].sort()]));
  }, [picked, sources, value.tools]);
  const { series, pending, stale, failed, again, wrong } = useReadings(picked, sources, slow, period.from, period.to, null);

  const infos = useMemo(() => {
    const out = new Map<string, Info>(), on = new Set(picked);
    for (const s of sources.values()) {
      const got = series.get(s.id), shape = got?.v.length ? shapeOnce(got) : undefined, said = value.kinds[`${s.device}:${s.key}`], own = KINDS.find(k => k.kind === said)?.kind, auto = recognise({ key: s.key.replace(FORMULA, ''), label: s.label, unit: s.unit }, !!s.rate, shape);
      out.set(s.id, { id: s.id, device: s.device, key: s.key, label: s.label, unit: s.unit, kind: own ?? auto.kind, why: own ? 'set by you' : auto.why, chosen: !!own, step: s.rate ? 1000 / s.rate : got && got.v.length > 1 ? got.step : step, fast: !!s.rate, selected: on.has(s.id), binary: !!shape?.binary });
    }
    return out;
  }, [sources, series, picked, value.kinds, step]);
  const ctx = useMemo<Ctx>(() => ({ all: [...infos.values()], chosen: picked.map(id => infos.get(id)!).filter(Boolean), from: period.from, to: period.to }), [infos, picked, period]);
  const matches = useMemo(() => match(ctx), [ctx]);
  const good = useMemo(() => matches.filter(m => m.fit.state === 'best').sort((a, b) => a.fit.rank - b.fit.rank).slice(0, 8), [matches]);
  const known = !pending || series.size > 0;
  const open = useMemo(() => (value.auto ? (known ? good.slice(0, 2).map(m => ({ id: m.tool.id, params: {} as Record<string, Setting> })) : []) : value.tools.filter(t => toolOf(t.id))), [value.auto, value.tools, good, known]);

  const put = useCallback((tools: Analysis['tools']) => onChange({ tools, auto: false }), [onChange]);
  const add = (id: string) => {
    if (open.length >= MOST) { toast(`${MOST} tools can be open at once. Close one first.`); return; }
    put([...open, { id, params: {} }]); requestAnimationFrame(() => requestAnimationFrame(() => cards.current?.lastElementChild?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })));
  };
  const words = search.toLowerCase().split(/\s+/).filter(Boolean), listed = matches.filter(m => { const text = `${m.tool.name} ${m.tool.words ?? ''} ${m.tool.line} ${m.tool.group}`.toLowerCase(); return words.every(w => text.includes(w)); });
  const row = (m: (typeof matches)[number]) => { const no = m.fit.state === 'no', on = open.some(t => t.id === m.tool.id); return (
    <li key={m.tool.id} className={no ? 'is-no' : ''}><div><b>{m.tool.name}</b>{m.fit.state === 'best' && <em>Suits this data</em>}<p>{m.tool.line} {m.tool.when}</p>{no && <p className="bench-needs">{m.fit.why}</p>}</div>
      <button type="button" className="btn btn-sm" disabled={no} onClick={() => add(m.tool.id)} aria-label={`Add ${m.tool.name}`}>{on ? <><Plus size={13} /> Again</> : <><Plus size={13} /> Add</>}</button></li>); };
  const strip = allKinds ? ctx.chosen : ctx.chosen.slice(0, 6), span = period.to - period.from;

  if (!picked.length) return <div className="bench"><p className="bench-note">Choose a parameter above and the tools that suit it appear here.</p></div>;
  return (
    <div className="bench">
      <div className="bench-head"><p className="explore-showing">Analysing <b>{formatMoment(period.from, tz, exactly(span))} to {formatMoment(period.to, tz, exactly(span))}</b> <span>{pending || stale ? 'Loading readings' : `${formatDuration(span)}, the part on screen`}</span></p>
        <div className="explorer-tools"><button type="button" className="btn btn-sm" onClick={() => setEditing(editing === 'new' ? null : 'new')} aria-expanded={editing === 'new'}><Sigma size={13} /> New formula</button>
          <button type="button" className="btn btn-sm" disabled={!series.size} title="Every reading the tools work from, as CSV" onClick={() => save(readingsCsv([...series.values()], tz), `Readings ${formatMoment(period.from, tz)}.csv`)}><Download size={13} /> Readings</button>{more}</div></div>
      {failed && <p className="explorer-flat" role="status">Some readings could not be loaded. <button type="button" className="over-link" onClick={again}>Try again</button></p>}

      <ul className="bench-kinds" aria-label="What Orion takes each parameter for">{strip.map(x => { const f = value.formulas.findIndex(q => `${FORMULA}${q.key}` === x.key); return (
        <li key={x.id}><b>{x.label}</b><Select size="sm" title="Not right? Choose what it is" value={x.chosen ? x.kind : 'auto'} menuMinWidth={220} onChange={v => { const kinds = { ...value.kinds }, k = `${x.device}:${x.key}`; if (v === 'auto') delete kinds[k]; else kinds[k] = v as Kind; onChange({ kinds }); }}
          options={[{ value: 'auto', label: x.chosen ? 'Let Orion decide' : kindName(x.kind) }, ...KINDS.filter(k => x.chosen || k.kind !== x.kind).map(k => ({ value: k.kind, label: k.name }))]} />
          <small>{x.why}{x.fast ? `, ${hz(1000 / x.step)}` : series.get(x.id)?.v.length ? `, every ${formatDuration(x.step)}` : ''}</small>
          {f >= 0 && <span className="bench-own"><button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Change the formula of ${x.label}`} title="Change the formula" onClick={() => setEditing(f)}><Pencil size={12} /></button><button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Delete ${x.label}`} title="Delete" onClick={() => { onChange({ formulas: value.formulas.filter((_, i) => i !== f) }); setEditing(null); }}><X size={13} /></button></span>}
          {wrong.has(x.id) && <small className="is-bad">{wrong.get(x.id)}</small>}</li>); })}
        {ctx.chosen.length > 6 && <li><button type="button" className="over-link" onClick={() => setAllKinds(!allKinds)}>{allKinds ? 'Show fewer' : `${ctx.chosen.length - 6} more`}</button></li>}</ul>
      {editing !== null && <FormulaForm key={editing} old={editing === 'new' ? undefined : value.formulas[editing]} fields={owned[devices[0]] ?? []} taken={value.formulas.map(f => f.key)} onClose={() => setEditing(null)} onSave={f => { onChange({ formulas: editing === 'new' ? [...value.formulas, f] : value.formulas.map((o, i) => (i === editing ? f : o)) }); setEditing(null); }} />}

      <h2 className="bench-title">Recommended for this data</h2>
      {!known ? <div className="skeleton" style={{ height: 84 }} /> : <ol className="bench-best">{good.map(m => { const on = open.some(t => t.id === m.tool.id); return (
        <li key={m.tool.id}><button type="button" className={on ? 'is-on' : ''} aria-pressed={on} onClick={() => (on ? put(open.filter(t => t.id !== m.tool.id)) : add(m.tool.id))}><b>{on ? <Check size={13} /> : <Plus size={13} />}{m.tool.name}</b><span>{m.fit.why.charAt(0).toUpperCase() + m.fit.why.slice(1)}{ctx.chosen.length > 1 && m.tool.takes === 'one' && m.on ? <small>{m.on.label}</small> : null}</span></button></li>); })}</ol>}

      <div className="bench-cards" ref={cards}>{open.map((t, i) => <ToolCard key={`${t.id}${open.slice(0, i).filter(o => o.id === t.id).length}`} tool={toolOf(t.id)!} params={t.params} ctx={ctx} infos={infos} sources={sources} slow={slow} tz={tz} onShow={onShow} onRemove={() => put(open.filter((_, k) => k !== i))} onParams={params => put(open.map((o, k) => (k === i ? { ...o, params } : o)))} />)}</div>

      <h2 className="bench-title">All tools</h2>
      <label className="bench-search"><Search size={14} /><input className="input" type="search" value={search} placeholder={`Search ${TOOLS.length} tools, for example trend, spectrum or energy`} aria-label="Search the tools" onChange={e => setSearch(e.target.value)} /></label>
      {words.length ? (listed.length ? <ul className="bench-list">{[...listed].sort((a, b) => Number(a.fit.state === 'no') - Number(b.fit.state === 'no')).map(row)}</ul> : <p className="bench-note">No tool matches “{search}”.</p>)
        : <div className="bench-groups">{GROUPS.map(g => { const own = matches.filter(m => m.tool.group === g).sort((a, b) => a.fit.rank - b.fit.rank), fits = own.filter(m => m.fit.state !== 'no').length; return <details key={g}><summary><b>{g}</b><span>{fits ? `${fits} of ${own.length} fit this data` : 'Needs other data'}</span></summary><ul className="bench-list">{own.map(row)}</ul></details>; })}</div>}
    </div>
  );
}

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
