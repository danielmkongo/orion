import { useMemo, useState, type ReactNode } from 'react';
import { Activity, BarChart3, Check, CircleSlash, Factory, GitCompare, Info as InfoIcon, LayoutGrid, Plus, Repeat, Search, Sparkles, TriangleAlert, Waves, Zap, type LucideIcon } from 'lucide-react';
import { STEPS, type StepType } from '@/lib/analysis/steps';
import type { Match } from '@/lib/analysis/tools';
import { GROUPS, type Group } from '@/lib/analysis/types';
import { Glyph } from './glyphs';

const ICONS: Record<Group, LucideIcon> = { Overview: BarChart3, 'Unusual and limits': TriangleAlert, 'Patterns over time': Repeat, 'Between parameters': GitCompare, Frequency: Waves, Vibration: Activity, Electrical: Zap, Process: Factory };
/** Short enough for all of them to stand in one row. */
const SHORT: Partial<Record<Group, string>> = { 'Unusual and limits': 'Unusual', 'Patterns over time': 'Patterns', 'Between parameters': 'Compare' };
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const order = (a: Match, b: Match) => Number(a.fit.state === 'no') - Number(b.fit.state === 'no') || a.fit.rank - b.fit.rank;

/** Every tool as a tile: what it draws, what it says, and whether it suits the data on screen. */
export function Library({ matches, good, ready, open, first, onOpen, onStep }: { matches: Match[]; good: Match[]; ready: boolean; open: string[]; /** The parameter at the front, which needs no naming. */ first?: string; onOpen: (id: string) => void; onStep: (type: StepType) => void }) {
  const [tab, setTab] = useState<'best' | 'all' | Group>('best'), [search, setSearch] = useState(''), [tip, setTip] = useState<string | null>(null);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean), has = (text: string) => words.every(w => text.toLowerCase().includes(w));
  const found = useMemo(() => (words.length ? matches.filter(m => has(`${m.tool.name} ${m.tool.words ?? ''} ${m.tool.line} ${m.tool.group}`)).sort(order) : []), [search, matches]); // eslint-disable-line react-hooks/exhaustive-deps
  const steps = words.length ? STEPS.filter(s => has(`${s.name} ${s.words} ${s.line} ${s.group}`)) : [];
  const tile = (m: Match) => {
    const { tool, fit } = m, no = fit.state === 'no', on = open.includes(tool.id);
    return <Tile key={tool.id} id={tool.id} name={tool.name} line={fit.state === 'best' && tab === 'best' && !words.length ? `${capital(fit.why)}${tool.takes === 'one' && m.on && m.on.id !== first ? `, for ${m.on.label}` : ''}` : tool.line} on={on} no={no} tip={tip === tool.id} setTip={v => setTip(v ? tool.id : null)} onClick={() => onOpen(tool.id)}
      foot={no ? <><CircleSlash size={12} /> {fit.why}</> : on ? <><Check size={12} /> Open, see the result</> : fit.state === 'best' && (tab !== 'best' || words.length) ? <><Check size={12} /> Suits this data</> : null}
      more={<><b>{tool.line}</b><p>{tool.when}</p><b>How it is worked out</b><p>{tool.method}</p>{no ? <><b>Why not now</b><p>{fit.why}.</p></> : fit.state === 'ok' && fit.why ? <><b>Good to know</b><p>{fit.why}</p></> : null}</>} />;
  };
  const tabs: Array<{ id: typeof tab; name: string; icon: LucideIcon; n: number }> = [{ id: 'best', name: 'Recommended', icon: Sparkles, n: good.length }, { id: 'all', name: 'All tools', icon: LayoutGrid, n: matches.length }, ...GROUPS.map(g => ({ id: g, name: SHORT[g] ?? g, icon: ICONS[g], n: matches.filter(m => m.tool.group === g).length }))];
  return (
    <section className="lib">
      <div className="lib-head"><h2 className="bench-title">Tools</h2>
        <label className="bench-search"><Search size={14} /><input className="input" type="search" value={search} placeholder="Search, for example PSD or trend" aria-label="Search the tools" onChange={e => setSearch(e.target.value)} /></label></div>
      {!words.length && <div className="lib-tabs" role="tablist" aria-label="Kinds of tools">{tabs.map(t => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'is-on' : ''} onClick={() => { setTab(t.id); setTip(null); }}><t.icon size={14} />{t.name}<small>{t.id === 'best' && !ready ? '' : t.n}</small></button>)}</div>}
      {words.length ? (found.length + steps.length ? <ul className="tiles">{steps.map(s => <Tile key={`+${s.type}`} id={`+${s.type}`} name={s.name} line={s.line} on={false} no={false} tip={tip === `+${s.type}`} setTip={v => setTip(v ? `+${s.type}` : null)} onClick={() => onStep(s.type)} foot={<><Plus size={12} /> Draws on the graph</>} more={<><b>{s.line}</b><p>{s.when}</p></>} />)}{found.map(tile)}</ul> : <p className="bench-note">No tool matches “{search}”.</p>)
        : tab === 'best' ? (ready ? <ul className="tiles">{good.map(tile)}</ul> : <div className="skeleton" style={{ height: 150 }} />)
        : tab === 'all' ? GROUPS.map(g => { const Icon = ICONS[g]; return <div key={g}><h3 className="lib-group"><Icon size={14} /> {g}</h3><ul className="tiles">{matches.filter(m => m.tool.group === g).sort(order).map(tile)}</ul></div>; })
        : <ul className="tiles">{matches.filter(m => m.tool.group === tab).sort(order).map(tile)}</ul>}
    </section>
  );
}

function Tile({ id, name, line, foot, more, on, no, tip, setTip, onClick }: { id: string; name: string; line: string; foot: ReactNode; more: ReactNode; on: boolean; no: boolean; tip: boolean; setTip: (v: boolean) => void; onClick: () => void }) {
  return (
    <li className={`tile ${on ? 'is-on' : ''} ${no ? 'is-no' : ''}`} onPointerLeave={e => e.pointerType === 'mouse' && setTip(false)} onKeyDown={e => e.key === 'Escape' && setTip(false)}>
      <button type="button" className="tile-main" onClick={() => (no ? setTip(!tip) : onClick())}><Glyph id={id} /><span className="tile-text"><b>{name}</b><span>{line}</span>{foot && <small>{foot}</small>}</span></button>
      <button type="button" className="tile-info" aria-expanded={tip} aria-label={`About ${name}`} onPointerEnter={e => e.pointerType === 'mouse' && setTip(true)} onClick={e => setTip((e.nativeEvent as unknown as { pointerType?: string }).pointerType === 'mouse' ? true : !tip)}><InfoIcon size={14} /></button>
      {tip && <div className="tile-tip" role="note">{more}</div>}
    </li>
  );
}
