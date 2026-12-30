import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Activity, Bookmark, FlaskConical, Moon, Search, Sun, type LucideIcon } from 'lucide-react';
import { devicesApi } from '@/api/devices';
import { viewsApi } from '@/api/views';
import { getCategoryIconInfo } from '@/lib/utils';
import { useAuthStore } from '@/store/auth.store';
import { useUIStore } from '@/store/ui.store';
import { navFor } from './nav';

interface Command { id: string; label: string; hint: string; icon: LucideIcon; words: string; status?: string; run: () => void }

/** Lower is better; null when a typed word is missing. A match at the start of the name comes first. */
function rank(c: Command, words: string[]): number | null {
  const label = c.label.toLowerCase();
  let score = 0;
  for (const w of words) {
    const at = label.indexOf(w);
    if (at === 0) continue;
    if (at > 0) score += label[at - 1] === ' ' ? 1 : 2;
    else if (c.words.includes(w)) score += 4;
    else return null;
  }
  return score;
}

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const returnTo = useRef(document.activeElement as HTMLElement | null);
  const { theme, toggleTheme } = useUIStore();
  const user = useAuthStore(s => s.user);
  const { data } = useQuery({ queryKey: ['devices', 'palette'], queryFn: () => devicesApi.list({ limit: 500 }), staleTime: 60_000 });

  const { data: views } = useQuery({ queryKey: ['views'], queryFn: viewsApi.list, staleTime: 60_000 });

  useEffect(() => () => returnTo.current?.focus?.(), []);

  const commands = useMemo<Command[]>(() => {
    const go = (to: string) => () => navigate(to);
    const devices = ((data?.devices ?? []) as any[]);
    return [
      ...navFor(user).map(n => ({ id: n.href, label: n.label, hint: n.hint, icon: n.icon, words: n.hint.toLowerCase(), run: go(n.href) })),
      ...devices.map(d => ({
        id: d._id, label: d.name, hint: d.serialNumber ?? d.category, icon: getCategoryIconInfo(d.category).Icon as LucideIcon, status: d.status,
        words: `${d.category} ${d.serialNumber ?? ''} ${(d.tags ?? []).join(' ')} ${d.status}`.toLowerCase(), run: go(`/devices/${d._id}`),
      })),
      { id: 'theme', label: theme === 'dark' ? 'Use the light theme' : 'Use the dark theme', hint: 'Appearance', icon: theme === 'dark' ? Sun : Moon, words: 'mode colour color appearance', run: toggleTheme },
      ...devices.map(d => ({ id: `chart-${d._id}`, label: `Chart ${d.name}`, hint: 'Explore', icon: Activity, words: 'graph telemetry readings explore', run: go(`/explore?device=${d._id}`) })),
      ...(views ?? []).map(v => ({ id: `view-${v.id}`, label: v.name, hint: v.mine ? 'Saved view' : `Shared by ${v.owner || 'a colleague'}`, icon: Bookmark, words: 'saved view explore', run: go(`/explore?view=${v.id}`) })),
      { id: '/analytics', label: 'Engineering tools', hint: 'Spectrum, filters and 3D features', icon: FlaskConical, words: 'analytics advanced fft dsp statistics signal', run: go('/analytics') },
    ];
  }, [data, views, navigate, user, theme, toggleTheme]);

  const results = useMemo(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return commands.filter(c => !c.id.startsWith('chart-') && c.id !== '/analytics').slice(0, 40);
    return commands.map((c, i) => ({ c, i, s: rank(c, words) })).filter(r => r.s !== null)
      .sort((a, b) => a.s! - b.s! || a.i - b.i).slice(0, 40).map(r => r.c);
  }, [commands, text]);

  useEffect(() => { list.current?.children[index]?.scrollIntoView({ block: 'nearest' }); }, [index]);

  const run = (c?: Command) => { if (c) { onClose(); c.run(); } };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'Enter') { e.preventDefault(); run(results[index]); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length) setIndex(i => (i + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
    } else if (e.key === 'Tab') e.preventDefault(); // the field is the only stop
  };

  return (
    <div className="palette-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Go to">
        <label className="palette-field">
          <Search size={16} />
          <input autoFocus value={text} placeholder="Find a device or a page" onKeyDown={onKeyDown}
            onChange={e => { setText(e.target.value); setIndex(0); }}
            role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={results[index] && `cmd-${results[index].id}`} />
        </label>
        <div className="palette-list" id="palette-list" role="listbox" ref={list}>
          {results.map((c, i) => (
            <button key={c.id} id={`cmd-${c.id}`} role="option" aria-selected={i === index} tabIndex={-1} className={i === index ? 'is-on' : ''}
              onMouseMove={() => i !== index && setIndex(i)} onClick={() => run(c)}>
              <c.icon size={15} />
              <span>{c.label}</span>
              {c.status && <i className={`dot dot-${c.status}`} title={c.status} />}
              <small>{c.hint}</small>
            </button>
          ))}
          {!results.length && <p>Nothing is called “{text}”.</p>}
        </div>
      </div>
    </div>
  );
}
