import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Activity, BarChart3, Check, ChevronRight, Factory, GitCompare, Repeat, Search, Sparkles, TriangleAlert, Waves, Wand2, Zap, type LucideIcon } from 'lucide-react';
import { STEPS, type StepType } from '@/lib/analysis/steps';
import { SAME, type Match } from '@/lib/analysis/tools';
import { GROUPS, type Group } from '@/lib/analysis/types';
import { Glyph } from './glyphs';

const ICONS: Record<Group, LucideIcon> = { Overview: BarChart3, 'Unusual and limits': TriangleAlert, 'Patterns over time': Repeat, 'Between parameters': GitCompare, Frequency: Waves, Vibration: Activity, Electrical: Zap, Process: Factory };
const NAMES: Partial<Record<Group, string>> = { Overview: 'Describe it', 'Unusual and limits': 'Find what is unusual', 'Patterns over time': 'Find patterns', 'Between parameters': 'Compare parameters', Frequency: 'Frequencies', Process: 'Reach a target' };
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const order = (a: Match, b: Match) => Number(a.fit.state === 'no') - Number(b.fit.state === 'no') || a.fit.rank - b.fit.rank;
/** Long enough that passing over a tool on the way to another one draws nothing. */
const REST = 220;
/** Suggestions shown at first, so that the work on the signal is in sight below them. */
const FEW = 3;

/** Something tools can work on: a line of the graph, or a result, which may be several lines. */
export interface Chip { keys: string[]; label: string; ink?: string; art?: string; line: string | null }
interface About { name: string; line: string; more: string }
/** Every tool in one list beside the graph. Resting on one says what it does, and work on the signal is shown on the graph before it is chosen. */
export function Library({ matches, good, ready, open, done, full, first, chips, every, targets, setTargets, onPoint, onOpen, onStep, onTry }: {
  matches: Match[]; good: Match[]; ready: boolean; /** Tools and steps that have a result. */ open: string[]; done: StepType[]; /** No room for another step. */ full: boolean;
  /** The parameter at the front, which needs no naming. */ first?: string; chips: Chip[]; /** The lines of the graph. */ every: string[]; targets: string[]; setTargets: (keys: string[]) => void; onPoint: (id: string | null) => void;
  onOpen: (id: string) => void; onStep: (type: StepType) => void; onTry: (type: StepType | null) => void;
}) {
  const [search, setSearch] = useState(''), [shut, setShut] = useState<Record<string, boolean>>({ best: false, clean: false }), [about, setAbout] = useState<About | null>(null), [more, setMore] = useState(false), timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean), has = (text: string) => words.every(w => text.toLowerCase().includes(w));
  const found = useMemo(() => (words.length ? matches.filter(m => !SAME[m.tool.id] && has(`${m.tool.name} ${m.tool.words ?? ''} ${m.tool.line} ${m.tool.group}`)).sort(order) : []), [search, matches]); // eslint-disable-line react-hooks/exhaustive-deps
  const steps = words.length ? STEPS.filter(s => has(`${s.name} ${s.words} ${s.line} ${s.group}`)) : STEPS;
  const same = (keys: string[]) => keys.length === targets.length && keys.every(k => targets.includes(k));
  const leave = () => { clearTimeout(timer.current); setAbout(null); onTry(null); };

  const step = (s: (typeof STEPS)[number]) => {
    const told = { name: s.name, line: s.line, more: `${s.when} ${full ? 'There is no room for more signals. Remove one first.' : 'Click to keep it.'}` };
    return <button key={s.type} type="button" className={`rail-step ${done.includes(s.type) ? 'is-on' : ''}`} disabled={full && !done.includes(s.type)} onClick={() => { clearTimeout(timer.current); onStep(s.type); }}
      onPointerEnter={e => { if (e.pointerType !== 'mouse') return; setAbout(told); clearTimeout(timer.current); timer.current = window.setTimeout(() => onTry(s.type), REST); }} onPointerLeave={leave} onFocus={() => setAbout(told)} onBlur={leave}><Glyph id={`+${s.type}`} /><span>{s.name}</span></button>;
  };
  const tool = (m: Match, suggested = false) => {
    const { tool: t, fit } = m, as = SAME[t.id] && STEPS.find(s => s.type === SAME[t.id]);
    if (as) { // the same thing, as work on the signal
      const told = { name: as.name, line: as.line, more: `${as.when} Click to keep it.` }, on = done.includes(as.type);
      return <button key={t.id} type="button" className={`rail-tool ${on ? 'is-on' : ''}`} onClick={() => { clearTimeout(timer.current); onStep(as.type); }} onPointerEnter={e => { if (e.pointerType !== 'mouse') return; setAbout(told); clearTimeout(timer.current); timer.current = window.setTimeout(() => onTry(as.type), REST); }} onPointerLeave={leave} onFocus={() => setAbout(told)} onBlur={leave}><Glyph id={`+${as.type}`} /><span><b>{as.name}</b><small>{capital(fit.why)}</small></span>{on && <Check size={13} aria-label="Has a result" />}</button>;
    }
    const no = fit.state === 'no', on = open.includes(t.id), told = { name: t.name, line: t.line, more: no ? `Not now: ${fit.why}.` : t.when };
    return <button key={t.id} type="button" className={`rail-tool ${on ? 'is-on' : ''} ${no ? 'is-no' : ''}`} aria-disabled={no} onClick={() => (no ? setAbout(told) : onOpen(t.id))}
      onPointerEnter={e => e.pointerType === 'mouse' && setAbout(told)} onPointerLeave={e => e.pointerType === 'mouse' && setAbout(null)} onFocus={() => setAbout(told)} onBlur={() => setAbout(null)}>
      <Glyph id={t.id} /><span><b>{t.name}</b>{suggested && <small>{capital(fit.why)}{t.takes === 'one' && m.on && m.on.id !== first ? `, for ${m.on.label}` : ''}</small>}{no && words.length > 0 && <small>{capital(fit.why)}</small>}</span>{on && <Check size={13} aria-label="Has a result" />}</button>;
  };
  const part = (id: string, name: string, Icon: LucideIcon, n: number | '', body: () => ReactNode) => {
    const closed = shut[id] ?? true;
    return <section key={id}><h3><button type="button" aria-expanded={!closed} onClick={() => setShut({ ...shut, [id]: !closed })}><Icon size={14} />{name}<small>{n}</small><ChevronRight size={13} className="rail-arrow" /></button></h3>{!closed && body()}</section>;
  };
  return (
    <div className="rail" role="region" aria-label="Tools">
      <div className="rail-top">
        <label className="bench-search"><Search size={14} /><input className="input" type="search" value={search} placeholder="Find a tool" aria-label="Find a tool" onChange={e => setSearch(e.target.value)} /></label>
        <div className="rail-on" role="group" aria-label="What the tools work on"><b>Tools work on</b>
          <div>{every.length > 1 && <button type="button" aria-pressed={same(every)} className={same(every) ? 'is-on' : ''} onClick={() => setTargets(every)}><span>{every.length === 2 ? 'Both lines' : `All ${every.length} lines`}</span></button>}
            {chips.map(c => { const on = !(every.length > 1 && same(every)) && c.keys.every(k => targets.includes(k)); return <button key={c.keys[0]} type="button" aria-pressed={on} className={on ? 'is-on' : ''} onPointerEnter={e => e.pointerType === 'mouse' && onPoint(c.line)} onPointerLeave={() => onPoint(null)}
              onClick={e => { onPoint(null); if (!(e.ctrlKey || e.metaKey || e.shiftKey)) return setTargets(c.keys); const next = on ? targets.filter(k => !c.keys.includes(k)) : [...targets, ...c.keys]; if (next.length) setTargets(next); }}>{c.art ? <Glyph id={c.art} /> : <i style={{ background: c.ink ?? 'currentColor' }} />}<span>{c.label}</span></button>; })}</div>
          {every.length > 1 && <small>{targets.length > 1 && !same(every) && targets.every(k => every.includes(k)) ? `${targets.length} lines chosen.` : every.length > 2 ? 'Ctrl+click for several, or click a line on the graph.' : 'Or click a line on the graph.'}</small>}</div>
      </div>
      <div className="rail-list">
        {words.length > 0 ? (found.length + steps.length ? <>{steps.length > 0 && <div className="rail-steps">{steps.map(step)}</div>}{found.map(m => tool(m))}</> : <p className="bench-small">No tool matches “{search}”.</p>) : <>
          {part('best', 'Suggested', Sparkles, ready ? good.length : '', () => (ready ? <>{good.slice(0, more ? good.length : FEW).map(m => tool(m, true))}{good.length > FEW && <button type="button" className="over-link rail-more" onClick={() => setMore(!more)}>{more ? 'Show fewer' : `${good.length - FEW} more`}</button>}</> : <div className="skeleton" style={{ height: 220 }} />))}
          {part('clean', 'Smooth and filter', Wand2, STEPS.length, () => <div className="rail-steps">{steps.map(step)}</div>)}
          {GROUPS.map(g => { const own = matches.filter(m => m.tool.group === g && !SAME[m.tool.id]).sort(order); return part(g, NAMES[g] ?? g, ICONS[g], own.length, () => own.map(m => tool(m))); })}</>}
      </div>
      <div className="rail-about" aria-live="polite">{about ? <><b>{about.name}</b> {about.line} <span>{about.more}</span></> : <span>Choose a tool and its result opens under the graph.</span>}</div>
    </div>
  );
}
