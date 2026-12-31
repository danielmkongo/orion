import { useMemo } from 'react';
import { Copy, CornerDownRight, FileSpreadsheet, X } from 'lucide-react';
import { exactly, formatMoment, formatValue } from '@/components/charts/time';
import { Select } from '@/components/ui/Select';
import { gapLimit, moments } from '@/lib/analysis/core';
import { stepOf, type Step } from '@/lib/analysis/steps';
import type { Info, Series } from '@/lib/analysis/types';
import { readingsCsv, save } from './export';
import { Glyph } from './glyphs';
import { Field } from './ToolCard';

export interface Pair { name: string; before?: Series; after?: Series; ink?: string; from?: string }

/** How far one reading usually is from the next. */
export function jump(s: Series): number { const most = gapLimit(s); let sum = 0, n = 0; for (let i = 1; i < s.v.length; i++) if (s.t[i] - s.t[i - 1] <= most) { sum += Math.abs(s.v[i] - s.v[i - 1]); n++; } return n ? sum / n : NaN; }
/** What the work did to the signal, in one sentence. */
export function outcome(type: Step['type'], a: Series, b: Series, tz: string): string {
  if (!b.v.length) return 'There were too few readings here to work with. Show a longer period.';
  const m = moments(b.v), unit = b.unit ? ` ${b.unit}` : '', say = (v: number) => `${formatValue(v, m.max - m.min)}${unit}`, when = (i: number) => formatMoment(b.t[i], tz, exactly(b.t[b.t.length - 1] - b.t[0]));
  if (type === 'int') return `It adds up to ${say(b.v[b.v.length - 1] - b.v[0])} over this period.`;
  if (type === 'diff') { let hi = 0, lo = 0; b.v.forEach((v, i) => { if (v > b.v[hi]) hi = i; if (v < b.v[lo]) lo = i; }); return m.max <= 0 ? `It never rises here. It falls fastest at ${when(lo)}, by ${say(-m.min)}.` : m.min >= 0 ? `It never falls here. It rises fastest at ${when(hi)}, by ${say(m.max)}.` : `It rises fastest at ${when(hi)}, by ${say(m.max)}, and falls fastest at ${when(lo)}, by ${say(-m.min)}.`; }
  if (type === 'high' || type === 'band') return `What is left moves between ${say(m.min)} and ${say(m.max)}.`;
  const was = jump(a), is = jump(b); if (!(was > 0) || !Number.isFinite(is)) return 'The signal hardly moved, so there was little to smooth.';
  if (is < was * 0.005) return b.v.length < 30 ? `The result is flat, because there ${a.v.length === 1 ? 'is 1 reading' : `are only ${a.v.length} readings`} here. Show a longer period, or use a weaker setting.` : 'The result is almost flat. Use a weaker setting to keep more of the movement.';
  return is < was * 0.99 ? `From one reading to the next it now moves ${formatValue(is)}${unit} on average, instead of ${formatValue(was)}${unit}. That is ${Math.round((1 - is / was) * 100)}% calmer.` : 'It made almost no difference here. Try a stronger setting.';
}

/** The result of work on the signal. Its line is in the graph right above; here is what it did, and its settings. */
export function StepCard({ step, info, inputs, pairs, wrong, waiting, tz, onChange, onInput, onAgain, onNext, onRemove }: {
  step: Step; info?: Info; inputs: Array<{ key: string; label: string }>; pairs: Pair[]; wrong?: string; waiting: boolean; tz: string;
  onChange: (next: Partial<Step>) => void; onInput: (key: string) => void; onAgain: () => void; onNext: () => void; onRemove: () => void;
}) {
  const def = stepOf(step.type)!, under = !!step.below || !def.sameUnit, ready = pairs.filter((p): p is Pair & { before: Series; after: Series } => !!p.before && !!p.after);
  const told = useMemo(() => ready.map(p => ({ p, says: outcome(step.type, p.before, p.after, tz), rows: [{ name: 'Before', s: p.before, ink: p.from }, { name: 'After', s: p.after, ink: p.ink }].map(r => ({ ...r, m: r.s.v.length ? moments(r.s.v) : null })) })), [ready.map(p => p.after), step.type, tz]); // eslint-disable-line react-hooks/exhaustive-deps
  const ink = pairs[0]?.ink, was = pairs[0]?.from;
  return (
    <section className="bench-card">
      <header><Glyph id={`+${step.type}`} /><div><h3>{def.name}</h3><p>{def.line}</p></div>
        <div className="bench-card-tools">{ready.length > 0 && <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Save the result as a spreadsheet (CSV)" aria-label={`Save as CSV: ${def.name}`} onClick={() => save(readingsCsv(ready.map(p => p.after), tz), `${def.name} ${pairs[0].name}.csv`)}><FileSpreadsheet size={14} /></button>}
          <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Add another one, to compare settings" aria-label={`Add another ${def.name}`} onClick={onAgain}><Copy size={13} /></button>
          <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Remove" aria-label={`Remove ${def.name}`} onClick={onRemove}><X size={14} /></button></div></header>
      <div className="bench-set">
        <label><span>Parameter</span><Select size="sm" value={step.on} menuMinWidth={240} onChange={onInput} options={inputs.map(c => ({ value: c.key, label: c.label }))} /></label>
        {info && def.params(info, step.params).map(p => <Field key={p.id} param={p} value={step.params[p.id] ?? p.value} onChange={v => onChange({ params: { ...step.params, [p.id]: v } })} />)}
        <label><span>Draw it</span><Select size="sm" value={step.hidden ? 'no' : under ? 'under' : 'over'} onChange={v => onChange({ hidden: v === 'no' ? true : undefined, ...(def.sameUnit && v !== 'no' ? { below: v === 'under' ? true : undefined } : {}) })}
          options={[...(def.sameUnit ? [{ value: 'over', label: 'Over the signal' }] : []), { value: 'under', label: 'In its own graph' }, { value: 'no', label: 'Not at all' }]} /></label>
      </div>
      {!info ? <p className="bench-note">This device does not have the parameter it works on. Choose another one.</p> : wrong ? <p className="bench-note" role="status">{wrong}</p>
        : waiting && !ready.length ? <div className="bench-wait"><div className="skeleton" style={{ height: 18, width: '70%' }} /></div> : <>
          <p className="step-where">{step.hidden ? 'The result is not drawn. Tools can still use it.' : <>{under ? 'The result has its own graph above:' : 'The result is in the graph above:'} <span><i style={{ background: ink }} />after</span>{!under && <span><i style={{ background: was }} />before</span>}</>}</p>
          {told.map(({ p, says, rows }) => <div key={p.name} className="step-told">
            <p className="bench-answer" aria-live="polite">{told.length > 1 && <b>{p.name}: </b>}{says}</p>
            <div className="table-responsive"><table className="table"><thead><tr><th />{['Average', 'Std dev', 'Lowest', 'Highest', 'Peak to peak'].map(h => <th key={h}>{h}</th>)}</tr></thead>
              <tbody>{rows.map(({ name, s, m, ink: c }) => <tr key={name}><th scope="row"><i style={{ background: c ?? 'hsl(var(--muted-fg))' }} />{name}{s.unit && <small> {s.unit}</small>}</th>{m ? [m.mean, m.sd, m.min, m.max, m.max - m.min].map((v, i) => <td key={i} className="num">{formatValue(v, i === 1 ? undefined : m.max - m.min)}</td>) : <td colSpan={5}>No readings</td>}</tr>)}</tbody></table></div></div>)}
          <button type="button" className="btn btn-sm step-next" onClick={onNext}><CornerDownRight size={13} /> Use this result in another tool</button></>}
      <details className="bench-how"><summary>When to use it</summary><p>{def.when}</p></details>
    </section>
  );
}
