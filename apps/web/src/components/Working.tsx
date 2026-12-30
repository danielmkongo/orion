import { useEffect, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';

export interface WorkStep { name: string; done: boolean }

/** Laid over something that is being replaced, so a long wait never looks like nothing is happening. */
export function Working({ title, steps = [], note = 'This can take a minute. It appears here by itself.' }: { title: string; steps?: WorkStep[]; note?: string }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const began = Date.now(), t = setInterval(() => setSeconds(Math.floor((Date.now() - began) / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="working">
      <div className="working-card">
        <p className="working-title"><Loader2 size={18} className="animate-spin" aria-hidden="true" /><b role="status">{title}</b>{seconds > 1 && <span className="tnum">{seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`}</span>}</p>
        <div className="working-bar" aria-hidden="true"><i /></div>
        {steps.length > 0 && <ul>{steps.map((s, i) => <li key={i} className={s.done ? 'done' : ''}>{s.done ? <Check size={13} aria-label="Done" /> : <i aria-hidden="true" />}{s.name}</li>)}</ul>}
        {seconds >= 5 && <small>{note}</small>}
      </div>
    </div>
  );
}
