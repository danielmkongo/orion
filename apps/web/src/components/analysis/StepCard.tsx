import { useMemo } from 'react';
import { Copy, CornerDownRight, FileSpreadsheet, X } from 'lucide-react';
import { exactly, formatMoment, formatValue } from '@/components/charts/time';
import { Select } from '@/components/ui/Select';
import { gapLimit, moments, type Moments } from '@/lib/analysis/core';
import { stepOf, unitMs, type Step } from '@/lib/analysis/steps';
import type { Info, Series, Setting } from '@/lib/analysis/types';
import { readingsCsv, save } from './export';
import { Glyph } from './glyphs';
import { Field } from './ToolCard';

export interface Pair { id: string; name: string; before?: Series; after?: Series; ink?: string; from?: string; wrong?: string }
type Full = Pair & { before: Series; after: Series };
const ALL = '*all', THESE = '*these';

/** How far one reading usually is from the next. */
export function jump(s: Series): number { const most = gapLimit(s); let sum = 0, n = 0; for (let i = 1; i < s.v.length; i++) if (s.t[i] - s.t[i - 1] <= most) { sum += Math.abs(s.v[i] - s.v[i - 1]); n++; } return n ? sum / n : NaN; }
/** How much calmer it became, from 0 to 1. */
export function calmer(a: Series, b: Series): number { const was = jump(a), is = jump(b); return was > 0 && Number.isFinite(is) ? 1 - is / was : NaN; }
const ends = (v: ArrayLike<number>) => { let hi = 0, lo = 0; for (let i = 1; i < v.length; i++) { if (v[i] > v[hi]) hi = i; if (v[i] < v[lo]) lo = i; } return { hi, lo }; };
const whenIn = (s: Series, i: number, tz: string) => formatMoment(s.t[i], tz, exactly(s.t[s.t.length - 1] - s.t[0]));
/** What the work did to the signal, in one sentence. */
export function outcome(type: Step['type'], a: Series, b: Series, tz: string): string {
  if (!b.v.length) return 'There were too few readings here to work with. Show a longer period.';
  const m = moments(b.v), unit = b.unit ? ` ${b.unit}` : '', say = (v: number) => `${formatValue(v, m.max - m.min)}${unit}`;
  if (type === 'int') return `It adds up to ${say(b.v[b.v.length - 1] - b.v[0])} over this period.`;
  if (type === 'diff') { const { hi, lo } = ends(b.v); return m.max <= 0 ? `It never rises here. It falls fastest at ${whenIn(b, lo, tz)}, by ${say(-m.min)}.` : m.min >= 0 ? `It never falls here. It rises fastest at ${whenIn(b, hi, tz)}, by ${say(m.max)}.` : `It rises fastest at ${whenIn(b, hi, tz)}, by ${say(m.max)}, and falls fastest at ${whenIn(b, lo, tz)}, by ${say(-m.min)}.`; }
  if (type === 'high' || type === 'band') return `What is left moves between ${say(m.min)} and ${say(m.max)}.`;
  const was = jump(a), is = jump(b); if (!(was > 0) || !Number.isFinite(is)) return 'The signal hardly moved, so there was little to smooth.';
  if (is < was * 0.005) return b.v.length < 30 ? `The result is flat, because there ${a.v.length === 1 ? 'is 1 reading' : `are only ${a.v.length} readings`} here. Show a longer period, or use a weaker setting.` : 'The result is almost flat. Use a weaker setting to keep more of the movement.';
  return is < was * 0.99 ? `From one reading to the next it now moves ${formatValue(is)}${unit} on average, instead of ${formatValue(was)}${unit}. That is ${Math.round((1 - is / was) * 100)}% calmer.` : 'It made almost no difference here. Try a stronger setting.';
}
/** The same for several lines: what they have in common, or which one stands out. */
export function together(type: Step['type'], all: Array<{ name: string; before: Series; after: Series }>, tz: string): string {
  const some = all.filter(p => p.after.v.length); if (!some.length) return 'There were too few readings here to work with. Show a longer period.';
  if (type === 'int') return `Here is what each of the ${some.length} lines adds up to over this period.`;
  if (type === 'diff') {
    const units = new Set(some.map(p => p.after.unit)); if (units.size > 1) return `Here is how fast each of the ${some.length} lines changed.`;
    const top = some.map(p => { const { hi } = ends(p.after.v); return { p, hi, v: p.after.v[hi] }; }).reduce((a, b) => (b.v > a.v ? b : a)); return top.v > 0 ? `${top.p.name} rose fastest of all: ${formatValue(top.v)}${top.p.after.unit ? ` ${top.p.after.unit}` : ''}, ${whenIn(top.p.after, top.hi, tz)}.` : 'None of them rises here.';
  }
  if (type === 'high' || type === 'band') return `Here is what is left of each of the ${some.length} lines.`;
  const got = some.map(p => calmer(p.before, p.after)).filter(Number.isFinite).map(v => Math.round(Math.max(0, v) * 100)).sort((a, b) => a - b); if (!got.length) return 'These lines hardly moved, so there was little to smooth.';
  return got[got.length - 1] < 1 ? 'It made almost no difference here. Try a stronger setting.' : got[0] === got[got.length - 1] ? `All ${got.length} lines are ${got[0]}% calmer.` : `The ${got.length} lines are ${got[0]}% to ${got[got.length - 1]}% calmer.`;
}

const range = (m: Moments) => m.max - m.min;
const COLUMNS: Array<{ name: string; say: (m: Moments, r: number) => string }> = [{ name: 'Average', say: (m, r) => formatValue(m.mean, r) }, { name: 'Std dev', say: m => formatValue(m.sd) }, { name: 'Lowest', say: (m, r) => formatValue(m.min, r) }, { name: 'Highest', say: (m, r) => formatValue(m.max, r) }, { name: 'Peak to peak', say: (m, r) => formatValue(range(m), r) }];

function OneLine({ p, type, tz }: { p: Full; type: Step['type']; tz: string }) {
  const got = useMemo(() => ({ says: outcome(type, p.before, p.after, tz), rows: [{ name: 'Before', s: p.before, ink: p.from }, { name: 'After', s: p.after, ink: p.ink }].map(r => ({ ...r, m: r.s.v.length ? moments(r.s.v) : null })) }), [p.before, p.after, p.ink, p.from, type, tz]);
  return <div className="step-told"><p className="bench-answer" aria-live="polite">{got.says}</p>
    <div className="table-responsive"><table className="table"><thead><tr><th />{COLUMNS.map(h => <th key={h.name}>{h.name}</th>)}</tr></thead>
      <tbody>{got.rows.map(({ name, s, m, ink }) => <tr key={name}><th scope="row"><i style={{ background: ink ?? 'hsl(var(--muted-fg))' }} />{name}{s.unit && <small> {s.unit}</small>}</th>{m ? COLUMNS.map(h => <td key={h.name} className="num">{h.say(m, p.before.unit === p.after.unit ? Math.min(...got.rows.flatMap(o => (o.m ? [range(o.m) || Infinity] : []))) : range(m))}</td>) : <td colSpan={5}>No readings</td>}</tr>)}</tbody></table></div></div>;
}
function ManyLines({ all, type, tz }: { all: Full[]; type: Step['type']; tz: string }) {
  const got = useMemo(() => {
    const smooth = !['int', 'diff', 'high', 'band'].includes(type), head = type === 'int' ? ['Adds up to'] : type === 'diff' ? ['Fastest rise', 'When', 'Fastest fall', 'When'] : smooth ? ['Calmer by', 'Lowest before', 'after', 'Highest before', 'after'] : ['Lowest', 'Highest', 'Std dev'];
    return { says: together(type, all, tz), head, rows: all.map(p => {
      if (!p.after.v.length) return { p, cells: null }; const m = moments(p.after.v), a = moments(p.before.v), v = (x: number) => formatValue(x, smooth ? range(a) : range(m)), at = ends(p.after.v), c = calmer(p.before, p.after);
      return { p, cells: type === 'int' ? [v(p.after.v[p.after.v.length - 1] - p.after.v[0])] : type === 'diff' ? [m.max > 0 ? v(m.max) : '—', m.max > 0 ? whenIn(p.after, at.hi, tz) : '', m.min < 0 ? v(m.min) : '—', m.min < 0 ? whenIn(p.after, at.lo, tz) : ''] : smooth ? [Number.isFinite(c) ? `${Math.max(0, Math.round(c * 100))}%` : '—', formatValue(a.min, range(a)), v(m.min), formatValue(a.max, range(a)), v(m.max)] : [v(m.min), v(m.max), formatValue(m.sd)] };
    }) };
  }, [all.map(p => p.after).concat(all.map(p => p.before)).map(tagOf).join(), type, tz]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="step-told"><p className="bench-answer" aria-live="polite">{got.says}</p>
    <div className="table-responsive"><table className="table"><thead><tr><th>Line</th>{got.head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
      <tbody>{got.rows.map(({ p, cells }, i) => <tr key={p.id}><th scope="row"><i style={{ background: all[i]?.ink ?? 'hsl(var(--muted-fg))' }} />{p.name}{p.after.unit && <small> {p.after.unit}</small>}</th>{cells ? cells.map((c, k) => <td key={k} className="num">{c}</td>) : <td colSpan={got.head.length}>Too few readings</td>}</tr>)}</tbody></table></div></div>;
}
const tags = new WeakMap<object, number>(); let count = 0;
const tagOf = (s: Series) => { let n = tags.get(s); if (!n) tags.set(s, (n = ++count)); return n; };

/** The result of work on one line, or on several at once. The lines are in the graph right above; here is what it did, and its settings. */
export function StepCard({ steps, info, inputs, every, pairs, waiting, tz, onChange, onInput, onAgain, onNext, onRemove }: {
  /** One step, or the steps that were made together. */ steps: Step[]; info?: Info; inputs: Array<{ key: string; label: string }>; /** The lines of the graph. */ every: string[]; pairs: Pair[]; waiting: boolean; tz: string;
  onChange: (next: Partial<Step>) => void; onInput: (keys: string[]) => void; onAgain: () => void; onNext: () => void; onRemove: () => void;
}) {
  const step = steps[0], def = stepOf(step.type)!, many = steps.length > 1, under = !!step.below || !def.sameUnit, ready = pairs.filter((p): p is Full => !!p.before && !!p.after), bad = pairs.filter(p => p.wrong), whole = many && steps.length === every.length && steps.every(s => every.includes(s.on));
  const set = (id: string, v: Setting) => {
    // Another unit says the same length in other words, so the number goes along.
    const was = info && id === 'by' ? def.params(info, step.params).find(p => p.id === 'by')?.value : undefined, n = Number(step.params.n);
    onChange({ params: { ...step.params, [id]: v, ...(info && was !== undefined && Number.isFinite(n) ? { n: v === 'r' ? Math.max(2, Math.round((n * unitMs(was, info.step)) / info.step)) : Number(((n * unitMs(was, info.step)) / unitMs(v, info.step)).toPrecision(3)) } : {}) } });
  };
  return (
    <section className="bench-card">
      <header><Glyph id={`+${step.type}`} /><div><h3>{def.name}{many && <small>, {steps.length} lines</small>}</h3><p>{def.line}</p></div>
        <div className="bench-card-tools">{ready.length > 0 && <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Save the result as a spreadsheet (CSV)" aria-label={`Save as CSV: ${def.name}`} onClick={() => save(readingsCsv(ready.map(p => p.after), tz), `${def.name} ${many ? `${steps.length} lines` : pairs[0].name}.csv`)}><FileSpreadsheet size={14} /></button>}
          <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Add another one, to compare settings" aria-label={`Add another ${def.name}`} onClick={onAgain}><Copy size={13} /></button>
          <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Remove" aria-label={`Remove ${def.name}`} onClick={onRemove}><X size={14} /></button></div></header>
      <div className="bench-set">
        <label><span>Works on</span><Select size="sm" value={many ? THESE : step.on} menuMinWidth={240} onChange={v => v !== THESE && onInput(v === ALL ? every : [v])}
          options={[...(many ? [{ value: THESE, label: whole ? (every.length === 2 ? 'Both lines' : `All ${steps.length} lines`) : `${steps.length} lines` }] : []), ...(every.length > 1 && !whole ? [{ value: ALL, label: every.length === 2 ? 'Both lines' : `All ${every.length} lines` }] : []), ...inputs.map(c => ({ value: c.key, label: c.label }))]} /></label>
        {info && def.params(info, step.params).map(p => <Field key={p.id} param={p} value={step.params[p.id] ?? p.value} onChange={v => set(p.id, v)} />)}
        <label><span>Draw it</span><Select size="sm" value={step.hidden ? 'no' : under ? 'under' : 'over'} onChange={v => onChange({ hidden: v === 'no' ? true : undefined, ...(def.sameUnit && v !== 'no' ? { below: v === 'under' ? true : undefined } : {}) })}
          options={[...(def.sameUnit ? [{ value: 'over', label: many ? 'Over the signals' : 'Over the signal' }] : []), { value: 'under', label: 'In its own graph' }, { value: 'no', label: 'Not at all' }]} /></label>
      </div>
      {!info ? <p className="bench-note">This device does not have the parameter it works on. Choose another one.</p> : bad.length > 0 && bad.length === pairs.length ? <p className="bench-note" role="status">{bad[0].wrong}</p>
        : waiting && !ready.length ? <div className="bench-wait"><div className="skeleton" style={{ height: 18, width: '70%' }} /></div> : <>
          <p className="step-where">{step.hidden ? 'The result is not drawn. Tools can still use it.' : many ? (under ? 'The results have their own graph above. Each line keeps its colour.' : 'The results are the dashed lines in the graph above.') : <>{under ? 'The result has its own graph above:' : 'The result is in the graph above:'} <span><i style={{ background: pairs[0]?.ink }} />after</span>{!under && <span><i style={{ background: pairs[0]?.from }} />before</span>}</>}</p>
          {ready.length > 1 ? <ManyLines all={ready} type={step.type} tz={tz} /> : ready.map(p => <OneLine key={p.id} p={p} type={step.type} tz={tz} />)}
          {bad.length > 0 && <p className="bench-small">{bad.map(p => p.name).join(', ')}: {bad[0].wrong}</p>}
          <button type="button" className="btn btn-sm step-next" onClick={onNext}><CornerDownRight size={13} /> Use {many ? 'these results' : 'this result'} in another tool</button></>}
      <details className="bench-how"><summary>When to use it</summary><p>{def.when}</p></details>
    </section>
  );
}
