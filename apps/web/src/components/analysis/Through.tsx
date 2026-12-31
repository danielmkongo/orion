import { useState } from 'react';
import { Plus, X } from 'lucide-react';

export interface Way { key: string; label: string; ink?: string; /** It has a line on the graph. */ drawn: boolean; /** Why it cannot be added. */ no?: string }

/** What goes through a tool. Everything in here has the same settings; more can be added with one click each. */
export function Through({ own, more, onAdd, onDrop }: { own: Way[]; more: Way[]; onAdd: (keys: string[]) => void; onDrop: (key: string) => void }) {
  const [open, setOpen] = useState(false), [search, setSearch] = useState(''), fit = more.filter(w => !w.no), drawn = fit.filter(w => w.drawn), word = search.trim().toLowerCase(), listed = more.filter(w => w.label.toLowerCase().includes(word));
  return <div className="through" role="group" aria-label="Parameters in this section">
    <div className="through-own"><b>Parameters</b>{own.map(w => <span key={w.key} className="through-in"><i style={{ background: w.ink ?? 'hsl(var(--muted-fg))' }} />{w.label}{own.length > 1 && <button type="button" title="Take it out" aria-label={`Take out ${w.label}`} onClick={() => onDrop(w.key)}><X size={12} /></button>}</span>)}
      {more.length > 0 && <button type="button" className={`btn btn-sm ${open ? 'btn-on' : ''}`} aria-expanded={open} onClick={() => { setOpen(!open); setSearch(''); }}>{open ? 'Done' : <><Plus size={13} /> Add parameters</>}</button>}</div>
    {open && more.length > 0 && <div className="through-more">
      {more.length > 12 && <input className="input" type="search" value={search} placeholder="Find a parameter" aria-label="Find a parameter" onChange={e => setSearch(e.target.value)} />}
      <div>{drawn.length > 1 && !word && <button type="button" onClick={() => onAdd(drawn.map(w => w.key))}><Plus size={12} /><b>All {drawn.length} on the graph</b></button>}
        {listed.map(w => <button key={w.key} type="button" disabled={!!w.no} title={w.no} onClick={() => onAdd([w.key])}><Plus size={12} />{w.ink && <i style={{ background: w.ink }} />}{w.label}</button>)}{!listed.length && <span className="faint">No parameter matches “{search}”.</span>}</div></div>}
  </div>;
}
