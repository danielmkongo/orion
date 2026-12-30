import { useState } from 'react';
import { Eye, EyeOff, X } from 'lucide-react';
import { Select } from '@/components/ui/Select';
import { STEPS, stepOf, type Step, type StepType } from '@/lib/analysis/steps';
import type { Info } from '@/lib/analysis/types';
import { STEP } from './data';
import { Glyph } from './glyphs';
import { Field } from './ToolCard';

export const MOST_STEPS = 12;
const GROUPS = [...new Set(STEPS.map(s => s.group))];

/** Work on the signal itself, drawn with it: smoothing, differentiating, integrating and filters. */
export function Signal({ steps, choices, target, setTarget, colors, wrong, infoOf, onAdd, onChange }: {
  steps: Step[]; choices: Array<{ key: string; label: string }>; target: string; setTarget: (key: string) => void; colors: Record<string, string>; wrong: (key: string) => string | undefined; infoOf: (key: string) => Info | undefined;
  onAdd: (type: StepType) => void; onChange: (steps: Step[]) => void;
}) {
  const [about, setAbout] = useState<StepType | null>(null), told = about && stepOf(about);
  const set = (i: number, next: Partial<Step>) => onChange(steps.map((s, k) => (k === i ? { ...s, ...next } : s)));
  /* Whatever was built on a removed step goes with it. */
  const drop = (id: string) => { const gone = new Set([`${STEP}${id}`]); onChange(steps.filter(s => { if (s.id === id || gone.has(s.on)) { gone.add(`${STEP}${s.id}`); return false; } return true; })); };
  return (
    <section className="sig">
      <div className="lib-head"><div className="sig-head"><h2 className="bench-title">Process the signal</h2>
        <p className="sig-about">{told ? <><b>{told.line}</b> {told.when}</> : 'Smooth, differentiate, integrate or filter. The result is drawn under the graph and every tool can use it.'}</p></div>
        {choices.length > 1 && <label className="sig-on"><span>Apply to</span><Select size="sm" value={target} menuMinWidth={260} onChange={setTarget} options={choices.map(c => ({ value: c.key, label: c.label }))} /></label>}</div>
      <div className="sig-ops" onPointerLeave={() => setAbout(null)}>{GROUPS.map(g => <div key={g} role="group" aria-label={g}><span>{g}</span><div>{STEPS.filter(s => s.group === g).map(s => (
        <button key={s.type} type="button" aria-label={`${s.name}. ${s.line}`} disabled={steps.length >= MOST_STEPS || !choices.length} onPointerEnter={() => setAbout(s.type)} onFocus={() => setAbout(s.type)} onBlur={() => setAbout(null)} onClick={() => onAdd(s.type)}><Glyph id={`+${s.type}`} /><b>{s.name}</b></button>))}</div></div>)}</div>
      {steps.length > 0 && <ul className="sig-steps">{steps.map((s, i) => {
        const def = stepOf(s.type)!, key = `${STEP}${s.id}`, x = infoOf(key), base = infoOf(s.on), color = colors[key];
        return (
          <li key={s.id} className={s.hidden ? 'is-off' : ''}>
            <div className="sig-name"><i style={{ background: s.hidden || !color ? 'transparent' : color }} /><b>{def.name}</b><small>{x ? `${base?.label ?? ''}${x.unit ? `, in ${x.unit}` : ''}` : 'This device does not have the parameter'}</small>{wrong(key) && <small className="is-bad">{wrong(key)}</small>}</div>
            {x && <div className="bench-set">{def.params(x, s.params).map(p => <Field key={p.id} param={p} value={s.params[p.id] ?? p.value} onChange={v => set(i, { params: { ...s.params, [p.id]: v } })} />)}</div>}
            <div className="sig-tools">
              {def.sameUnit && <div className="seg" role="group" aria-label="Where to draw it"><button type="button" aria-pressed={!s.below} className={s.below ? '' : 'on'} onClick={() => set(i, { below: undefined })}>Over it</button><button type="button" aria-pressed={!!s.below} className={s.below ? 'on' : ''} onClick={() => set(i, { below: true })}>Below</button></div>}
              <button type="button" className="btn btn-ghost btn-sm btn-icon" title={s.hidden ? 'Draw it' : 'Hide it. Tools can still use it'} aria-label={`${s.hidden ? 'Draw' : 'Hide'} ${def.name}`} onClick={() => set(i, { hidden: s.hidden ? undefined : true })}>{s.hidden ? <EyeOff size={14} /> : <Eye size={14} />}</button>
              <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Remove" aria-label={`Remove ${def.name}`} onClick={() => drop(s.id)}><X size={14} /></button></div>
          </li>);
      })}</ul>}
    </section>
  );
}
