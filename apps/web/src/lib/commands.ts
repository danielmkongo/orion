/** One command as the server keeps it, newest first in every list. */
export interface SentCommand {
  _id: string;
  name: string;
  payload?: unknown;
  status: 'pending' | 'sent' | 'acknowledged' | 'executed' | 'failed' | 'timeout' | 'cancelled';
  createdAt: string;
  executedAt?: string;
  errorMessage?: string;
}

export interface CommandState {
  /** What the device was last told, leaving out orders it never carried out. Undefined when nothing is known. */
  value: unknown;
  /** False while the device has not confirmed `value`. */
  confirmed: boolean;
  /** The most recent order, whatever became of it. */
  last: SentCommand | null;
}

const LOST = new Set(['failed', 'timeout', 'cancelled']);

function valueOf(c: SentCommand): unknown {
  const p = c.payload;
  return p && typeof p === 'object' ? (p as Record<string, unknown>)[c.name] : undefined;
}

export function commandState(sent: SentCommand[], name: string): CommandState {
  const mine = sent.filter(c => c.name === name);
  const standing = mine.find(c => !LOST.has(c.status));
  return { value: standing && valueOf(standing), confirmed: standing?.status === 'executed', last: mine[0] ?? null };
}

/** Text typed as a payload. Throws rather than quietly sending something else. */
export function readPayload(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('The payload is not valid JSON, so nothing was sent.'); }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : { value };
}
