import { Plus, X } from 'lucide-react';
import { MAX_PAIRS, nextPair, samePair, type Pair, type PairMode } from '@/export/links';

export interface PairOption { key: string; label: string }

/** How "What moves together" gets its pairs: found by Orion, or chosen here. */
export function PairPicker({ mode, pairs, options, measuring, suggestion, shared, onChange, onSelect }: {
  mode: PairMode;
  pairs: Pair[];
  /** Every parameter that can be compared, selected under Measurements or not. */
  options: PairOption[];
  measuring: string[];
  /** The strongest pair, offered first. */
  suggestion?: Pair;
  /** Whether at least one chosen device sent both. */
  shared: (p: Pair) => boolean;
  onChange: (next: { pairMode?: PairMode; pairs?: Pair[] }) => void;
  /** Select parameters under Measurements again. */
  onSelect: (keys: string[]) => void;
}) {
  const open = options.filter(o => measuring.includes(o.key));
  const next = nextPair(open.map(o => o.key), pairs, suggestion);
  const name = (key: string) => options.find(o => o.key === key)?.label ?? key;
  const add = () => { if (next && pairs.length < MAX_PAIRS) onChange({ pairs: [...pairs, next] }); };

  const choice = (row: number, side: 0 | 1) => {
    const now = pairs[row][side], other = pairs[row][side ? 0 : 1];
    const list = open.some(o => o.key === now) ? open : [{ key: now, label: `${name(now)} (not available)` }, ...open];
    return (
      <select className="input" aria-label={`Pair ${row + 1}, ${side ? 'second' : 'first'} parameter`} value={now}
        onChange={e => onChange({ pairs: pairs.map((p, i) => (i === row ? (side ? [p[0], e.target.value] : [e.target.value, p[1]]) as Pair : p)) })}>
        {list.map(o => (
          <option key={o.key} value={o.key} disabled={o.key !== now && (o.key === other || pairs.some((p, i) => i !== row && samePair(p, [o.key, other])))}>{o.label}</option>
        ))}
      </select>
    );
  };

  return (
    <div className="rep-pairs">
      <div className="seg" role="group" aria-label="Which pairs to compare">
        <button type="button" aria-pressed={mode === 'auto'} className={mode === 'auto' ? 'on' : ''} onClick={() => onChange({ pairMode: 'auto' })}>Automatic</button>
        <button type="button" aria-pressed={mode === 'mine'} className={mode === 'mine' ? 'on' : ''}
          onClick={() => onChange({ pairMode: 'mine', ...(!pairs.length && next ? { pairs: [next] } : {}) })}>My pairs</button>
      </div>
      {mode === 'auto' ? <small>Orion compares every parameter and shows the strongest links.</small> : <>
        {pairs.map((p, i) => {
          const off = p.filter(k => options.some(o => o.key === k) && !measuring.includes(k));
          return (
            <div key={i} className="rep-pair" role="group" aria-label={`Pair ${i + 1}`}>
              <span>Compare</span>{choice(i, 0)}
              <button type="button" className="btn btn-ghost btn-sm btn-icon" aria-label={`Remove ${name(p[0])} with ${name(p[1])}`} onClick={() => onChange({ pairs: pairs.filter((_, n) => n !== i) })}><X size={14} /></button>
              <span>with</span>{choice(i, 1)}
              {off.length > 0 ? (
                <p role="status">Not in the report: {off.map(name).join(' and ')} {off.length > 1 ? 'are' : 'is'} not selected under Measurements. <button type="button" className="over-link" onClick={() => onSelect(off)}>Select {off.length > 1 ? 'them' : 'it'} again</button></p>
              ) : options.length > 0 && !shared(p) && <p role="status">Not in the report: none of these devices sent both in this period.</p>}
            </div>
          );
        })}
        {!pairs.length && <small>{next ? 'Add a pair to compare.' : 'Comparing needs at least two selected parameters with numbers.'}</small>}
        <div className="rep-row-all">
          <button type="button" className="btn btn-sm" disabled={!next || pairs.length >= MAX_PAIRS} onClick={add}><Plus size={13} /> Add a pair</button>
          <small>{pairs.length >= MAX_PAIRS ? `${MAX_PAIRS} of ${MAX_PAIRS}, the most a report can hold` : `${pairs.length} of ${MAX_PAIRS}`}</small>
        </div>
      </>}
    </div>
  );
}
