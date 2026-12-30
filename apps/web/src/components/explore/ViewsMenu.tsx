import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, Lock, Trash2, Users } from 'lucide-react';
import toast from 'react-hot-toast';
import { errorMessage } from '@/api/client';
import { viewsApi, type ExploreState, type SavedView } from '@/api/views';

/** Saved views: open one with a click, keep the current one, and say who can see it. */
export function ViewsMenu({ current, open: opened, onOpen }: { current: () => ExploreState; open: SavedView | null; onOpen: (v: SavedView | null) => void }) {
  const queryClient = useQueryClient();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false), [name, setName] = useState(''), [shared, setShared] = useState(false), [sure, setSure] = useState<string | null>(null);
  const { data: views, isError } = useQuery({ queryKey: ['views'], queryFn: viewsApi.list, staleTime: 60_000 });
  const fresh = () => queryClient.invalidateQueries({ queryKey: ['views'] });
  const failed = (e: unknown) => toast.error(errorMessage(e, 'That did not work. Please try again.'));

  const create = useMutation({ mutationFn: () => viewsApi.create({ name: name.trim(), shared, state: current() }), onError: failed,
    onSuccess: v => { fresh(); onOpen(v); setName(''); setShared(false); setOpen(false); toast.success(v.shared ? 'Saved. Everyone in your workspace can open it.' : 'Saved. Only you can see it.'); } });
  const update = useMutation({ mutationFn: ({ id, ...body }: { id: string; shared?: boolean; state?: ExploreState }) => viewsApi.update(id, body), onError: failed,
    onSuccess: (v, asked) => { fresh(); if (opened?.id === v.id) onOpen(v); toast.success(asked.state ? `“${v.name}” updated.` : v.shared ? 'Everyone in your workspace can open it now.' : 'Only you can see it now.'); } });
  const remove = useMutation({ mutationFn: (id: string) => viewsApi.remove(id), onError: failed, onSuccess: (_, id) => { fresh(); setSure(null); if (opened?.id === id) onOpen(null); } });

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key); };
  }, [open]);

  const list = (title: string, items: SavedView[]) => items.length > 0 && <>
    <h3>{title}</h3>
    {items.map(v => (
      <div key={v.id} className="views-row">
        <button type="button" className={`views-open ${opened?.id === v.id ? 'is-on' : ''}`} onClick={() => { onOpen(v); setOpen(false); }}><b>{v.name}</b><small>{v.mine ? (v.shared ? 'Everyone in the workspace' : 'Only you') : `From ${v.owner || 'a colleague'}`}</small></button>
        {v.mine && (sure === v.id ? <button type="button" className="btn btn-sm" disabled={remove.isPending} onClick={() => remove.mutate(v.id)}>Delete?</button> : <>
          <button type="button" className="btn btn-ghost btn-sm btn-icon" disabled={update.isPending} title={v.shared ? 'Make private' : 'Share with everyone in the workspace'} aria-label={`${v.shared ? 'Make private' : 'Share'}: ${v.name}`} onClick={() => update.mutate({ id: v.id, shared: !v.shared })}>{v.shared ? <Users size={14} /> : <Lock size={14} />}</button>
          <button type="button" className="btn btn-ghost btn-sm btn-icon" title="Delete" aria-label={`Delete ${v.name}`} onClick={() => setSure(v.id)}><Trash2 size={14} /></button>
        </>)}
      </div>
    ))}
  </>;

  return (
    <div className="views" ref={box}>
      <button type="button" className="btn btn-sm" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(o => !o)}><Bookmark size={13} /> {opened?.name ?? 'Views'}</button>
      {open && (
        <div className="views-panel" role="dialog" aria-label="Saved views">
          {opened?.mine && <button type="button" className="btn btn-sm btn-primary" disabled={update.isPending} onClick={() => { update.mutate({ id: opened.id, state: current() }); setOpen(false); }}>Update “{opened.name}”</button>}
          {isError && <p className="dim">Saved views could not be loaded.</p>}
          {list('Yours', (views ?? []).filter(v => v.mine))}
          {list('Shared with you', (views ?? []).filter(v => !v.mine))}
          <form onSubmit={e => { e.preventDefault(); if (name.trim() && !create.isPending) create.mutate(); }}>
            <h3>Save what is on screen</h3>
            <input className="input" value={name} maxLength={80} placeholder="Drying, first week" aria-label="Name of the view" onChange={e => setName(e.target.value)} />
            <label><input type="checkbox" checked={shared} onChange={e => setShared(e.target.checked)} /> Share with everyone in the workspace</label>
            <button className="btn btn-sm btn-primary" disabled={!name.trim() || create.isPending}>Save</button>
          </form>
        </div>
      )}
    </div>
  );
}
