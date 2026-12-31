import { tzOffset } from '@/components/charts/time';
import type { DeviceExport, ReportData } from './build';
import { correlate } from './links';

type Field = DeviceExport['fields'][number];
export interface HourPick { field: Field; why: string }
/** Automatic shows this many. Somebody who chooses gets every one they chose. */
const SHOWN = 3;
const HOUR = 3_600_000;
/** Hours with readings before a daily pattern can be told. */
const PATTERN = 36;
/** Said in place of the picture when there is nothing to compare. */
export const TOO_SHORT = 'All readings fall within one hour, so there are no hours to compare. Choose a longer period.';
/** About the device itself, or without a meaningful average. */
const ASIDE = /(^|_)(battery|batt|vbat|rssi|snr|signal|csq|uptime|heap|counter|seq|id|timestamp|time|heading|bearing|course|direction)(_|$)/i;

/** `tzOffset` for very many times. Clocks only ever change on a quarter of an hour, so a day without a change is looked up once. */
export function offsets(tz: string): (t: number) => number {
  const quarter = HOUR / 4, day = 24 * HOUR, known = new Map<number, number>();
  const look = (at: number) => { let off = known.get(at); if (off === undefined) known.set(at, (off = tzOffset(tz, at))); return off; };
  return t => { const start = Math.floor(t / day) * day, off = look(start); return look(start + day) === off ? off : look(Math.floor(t / quarter) * quarter); };
}
/** The local hour each reading fell in. */
export function hoursOf(t: number[], tz: string): number[] {
  const off = offsets(tz);
  return t.map(x => Math.floor((x + off(x)) / HOUR));
}

/** How much of a parameter's movement follows the hour of the day, from 0 (none) to 1 (all), and how far it moves. */
function daily(d: DeviceExport, key: string, hour: number[]): { follows: number; moves: number } | null {
  const cells = new Map<number, { s: number; n: number }>();
  hour.forEach((k, i) => { const v = d.cols[key]?.[i]; if (typeof v !== 'number') return; const c = cells.get(k); if (c) { c.s += v; c.n++; } else cells.set(k, { s: v, n: 1 }); });
  const n = cells.size; if (n < 2) return null;
  const at = Array.from({ length: 24 }, () => ({ s: 0, n: 0 })); let mean = 0, all = 0, within = 0;
  for (const [k, c] of cells) { const h = at[((k % 24) + 24) % 24], v = c.s / c.n; h.s += v; h.n++; mean += v / n; }
  for (const [k, c] of cells) { const h = at[((k % 24) + 24) % 24], v = c.s / c.n; all += (v - mean) ** 2; within += (v - h.s / h.n) ** 2; }
  if (all <= 1e-12 * Math.max(1, mean * mean) * n) return null; // never moved
  const hours = at.filter(h => h.n).length;
  // A pattern has to come back before it can be called daily, so less than a day and a half says nothing about it.
  return { follows: n >= PATTERN && n > hours ? Math.max(0, 1 - (within / (n - hours)) / (all / (n - 1))) : 0, moves: Math.sqrt(all / n) };
}

/**
 * Which parameters to show hour by hour. What somebody chose for this report comes first, then the main measurements starred
 * on the device. For the rest Orion works it out from the readings:
 * what follows the time of day, moves most among its kind, or had something unusual, and no near copies of each other.
 */
export function hourPicks(d: DeviceExport, r: Pick<ReportData, 'tz' | 'hours' | 'story' | 'pairMode' | 'pairs'>): HourPick[] {
  const numbers = d.fields.filter(f => f.kind === 'number'), mine = numbers.filter(f => r.hours?.includes(f.key));
  if (mine.length) return mine.map(field => ({ field, why: 'Chosen by you.' }));
  const hour = hoursOf(d.t, r.tz), mains = numbers.filter(f => f.main).slice(0, 6), brief = new Set(hour).size < PATTERN, rated = numbers.flatMap(field => { const x = daily(d, field.key, hour); return x ? [{ field, ...x }] : []; });
  const list = rated.map(x => {
    const kin = Math.max(...rated.filter(o => o.field.unit === x.field.unit).map(o => o.moves));
    const odd = !!r.story?.highlights.some(h => h.deviceId === d.device.id && h.field === x.field.key && h.tone);
    const alert = d.alerts.some(a => `${a.title} ${a.message}`.toLowerCase().includes(x.field.label.toLowerCase()));
    const paired = r.pairMode === 'mine' && !!r.pairs?.some(p => p.includes(x.field.key));
    const score = ((0.15 + x.follows) * (0.4 + 0.6 * (x.moves / kin)) + (odd ? 0.35 : 0) + (alert ? 0.5 : 0) + (paired ? 0.5 : 0)) * (ASIDE.test(x.field.key) ? 0.15 : 1);
    const why = alert ? 'it raised an alert' : odd ? 'it had an unusual reading' : paired ? 'you chose it for a pair' : x.follows >= 0.35 ? `${Math.round(x.follows * 100)}% of its movement follows the time of day` : brief ? 'it stands out most; the readings are too few hours to tell a daily pattern' : 'no measurement left has a clear daily pattern, and this one stands out most';
    return { field: x.field, score, why: `Chosen by Orion: ${why}.` };
  });
  const out: Array<HourPick & { score: number }> = mains.map(field => ({ field, score: 0, why: 'A main measurement of this device.' })), step = Math.max(1, Math.ceil(d.t.length / 4000));
  for (const m of mains) { const i = list.findIndex(x => x.field === m); if (i >= 0) list.splice(i, 1); }
  while (out.length < SHOWN && list.length) {
    // Twenty temperatures that rise and fall together say one thing; the next one shown should say another, so other kinds go first.
    const last = out[out.length - 1];
    if (last) for (const x of list) x.score *= (1 - 0.8 * (correlate(d.cols, last.field.key, x.field.key, step).r ?? 0) ** 2) * (x.field.unit && x.field.unit === last.field.unit ? 0.3 : 1);
    list.sort((a, b) => b.score - a.score); out.push(list.shift()!);
  }
  if (!out.length && numbers.length) return [{ field: numbers[0], why: 'Chosen by Orion: no measurement moved in this period.' }];
  return out.map(({ field, why }) => ({ field, why }));
}
