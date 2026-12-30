import { useEffect, useState, type ReactNode } from 'react';
import { Send, Minus, Plus } from 'lucide-react';
import { commandState, type SentCommand } from '@/lib/commands';
import { timeAgo } from '@/lib/utils';

export interface DeviceCommand {
  name: string;
  label?: string;
  type: 'action' | 'boolean' | 'number' | 'enum' | 'string';
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  values?: string[];
}

interface CommandWidgetProps {
  cmd: DeviceCommand;
  /** Recent commands of this device, newest first. */
  sent: SentCommand[];
  onSend: (name: string, payload: Record<string, unknown>) => Promise<boolean>;
  compact?: boolean;
}

/** What became of the last order, in words. */
function outcome(last: SentCommand | null): { text: string; tone: string } {
  if (!last) return { text: 'Not used yet', tone: '--muted-fg' };
  const when = timeAgo(last.executedAt ?? last.createdAt);
  switch (last.status) {
    case 'executed': return { text: `Done ${when}`, tone: '--good' };
    case 'acknowledged': return { text: 'Received, working on it', tone: '--info' };
    case 'sent': return { text: `Sent ${when}, no answer yet`, tone: '--info' };
    case 'pending': return { text: 'Waiting for the device to collect it', tone: '--warn' };
    case 'failed': return { text: `Failed ${when}${last.errorMessage ? `: ${last.errorMessage}` : ''}`, tone: '--bad' };
    case 'timeout': return { text: `Not delivered: the device was away too long (${when})`, tone: '--bad' };
    case 'cancelled': return { text: `Cancelled ${when}`, tone: '--muted-fg' };
  }
}

export function CommandWidget({ cmd, sent, onSend, compact = false }: CommandWidgetProps) {
  const { value, last } = commandState(sent, cmd.name);
  const [busy, setBusy] = useState(false);
  const label = cmd.label || cmd.name;
  const status = outcome(last);

  const send = async (next: unknown) => {
    setBusy(true);
    try { return await onSend(cmd.name, { [cmd.name]: next }); } finally { setBusy(false); }
  };

  let side: ReactNode = null;
  let below: ReactNode = null;
  if (cmd.type === 'action') {
    side = <button type="button" disabled={busy} onClick={() => send(null)} className="btn btn-primary btn-sm"><Send size={11} /> Send</button>;
  } else if (cmd.type === 'boolean') {
    // Two buttons, not a switch: a switch would have to claim a position before the device has confirmed one.
    side = (
      <div className="seg" role="group" aria-label={label}>
        {([['Off', false], ['On', true]] as const).map(([text, v]) => (
          <button type="button" key={text} disabled={busy} className={value === v ? 'on' : ''} aria-pressed={value === v} onClick={() => send(v)}>{text}</button>
        ))}
      </div>
    );
  } else if (cmd.type === 'number') {
    below = <NumberControl cmd={cmd} label={label} current={typeof value === 'number' ? value : undefined} busy={busy} onSet={send} />;
  } else if (cmd.type === 'enum') {
    below = cmd.values?.length ? (
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} role="group" aria-label={label}>
        {cmd.values.map(v => (
          <button type="button" key={v} disabled={busy} className={`btn btn-sm ${value === v ? 'btn-primary' : ''}`} aria-pressed={value === v} onClick={() => send(v)}>{v}</button>
        ))}
      </div>
    ) : <span className="dim" style={{ fontSize: 12 }}>No options defined</span>;
  } else {
    below = <TextControl label={label} busy={busy} onSet={send} />;
  }

  return (
    <div className="panel" style={{ padding: compact ? '12px 16px' : '16px 20px', display: 'flex', flexDirection: 'column', gap: compact ? 10 : 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: compact ? 13 : 14.5, fontWeight: 500 }}>{label}</div>
          <div className="mono faint" style={{ fontSize: 10.5, marginTop: 2 }}>{cmd.name}</div>
        </div>
        <div style={{ flexShrink: 0 }}>{side}</div>
      </div>
      {below}
      <div role="status" style={{ display: 'flex', alignItems: 'baseline', gap: 7, fontSize: 11.5, color: 'hsl(var(--muted-fg))' }}>
        <i style={{ width: 6, height: 6, borderRadius: '50%', flexShrink: 0, background: `hsl(var(${status.tone}))` }} />
        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{status.text}</span>
      </div>
    </div>
  );
}

function NumberControl({ cmd, label, current, busy, onSet }: { cmd: DeviceCommand; label: string; current?: number; busy: boolean; onSet: (v: number) => Promise<boolean> }) {
  const min = cmd.min ?? 0;
  const max = cmd.max ?? 100;
  const step = cmd.step || 1;
  const [text, setText] = useState(String(current ?? min));
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty && current !== undefined) setText(String(current)); }, [current, dirty]);

  const n = Number(text);
  const valid = text.trim() !== '' && Number.isFinite(n) && n >= min && n <= max;
  const edit = (next: string) => { setText(next); setDirty(true); };
  const nudge = (by: number) => edit(String(Math.min(max, Math.max(min, +((Number.isFinite(n) ? n : min) + by).toFixed(10)))));
  const unit = cmd.unit ? ` ${cmd.unit}` : '';

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input type="range" min={min} max={max} step={step} value={valid ? n : min} aria-label={label}
          onChange={e => edit(e.target.value)} style={{ flex: 1, minWidth: 60, accentColor: 'hsl(var(--primary))' }} />
        <button type="button" onClick={() => nudge(-step)} className="btn btn-ghost btn-sm btn-icon" aria-label={`Lower ${label}`}><Minus size={11} /></button>
        <input type="number" value={text} min={min} max={max} step={step} aria-label={`${label}, exact value`} aria-invalid={!valid}
          onChange={e => edit(e.target.value)} className="input mono" style={{ width: 72, height: 30, textAlign: 'center', fontSize: 13 }} />
        <button type="button" onClick={() => nudge(step)} className="btn btn-ghost btn-sm btn-icon" aria-label={`Raise ${label}`}><Plus size={11} /></button>
      </div>
      <button type="button" disabled={busy || !valid || (!dirty && n === current)} className="btn btn-primary btn-sm" style={{ justifyContent: 'center' }}
        onClick={async () => { if (await onSet(n)) setDirty(false); }}>
        {valid ? `Set to ${n}${unit}` : `Choose a value from ${min} to ${max}${unit}`}
      </button>
    </>
  );
}

function TextControl({ label, busy, onSet }: { label: string; busy: boolean; onSet: (v: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  return (
    <form style={{ display: 'flex', gap: 8 }} onSubmit={async e => { e.preventDefault(); if (text.trim() && await onSet(text)) setText(''); }}>
      <input value={text} onChange={e => setText(e.target.value)} placeholder={`Enter ${label}`} aria-label={label} className="input" style={{ flex: 1, minWidth: 0 }} />
      <button disabled={busy || !text.trim()} className="btn btn-primary btn-sm" aria-label={`Send ${label}`}><Send size={11} /></button>
    </form>
  );
}
