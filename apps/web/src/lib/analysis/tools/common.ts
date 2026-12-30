import { DAY, HOUR, MINUTE, exactly, formatDuration, formatMoment, formatValue } from '@/components/charts/time';
import type { Info, Param, Series } from '../types';
import { TooLittle } from '../types';

export { DAY, HOUR, MINUTE, formatDuration as dur };
export const val = (v: number | null | undefined, unit = '') => `${formatValue(v)}${unit && v != null && Number.isFinite(v) ? ` ${unit}` : ''}`;
export const when = (t: number, tz: string, span = DAY) => formatMoment(t, tz, exactly(span));
export const need = (s: Series, n: number, what = 'This') => { if (s.v.length < n) throw new TooLittle(`${what} needs at least ${n} readings; there ${s.v.length === 1 ? 'is' : 'are'} ${s.v.length} here. Show a longer period.`); };
export const spanOf = (s: { t: ArrayLike<number> }) => (s.t.length ? s.t[s.t.length - 1] - s.t[0] : 0);
export const num = (id: string, label: string, value: number, more: Partial<Param> = {}): Param => ({ id, label, type: 'number', value, ...more });
export const pick = (id: string, label: string, value: string, options: Array<[string, string]>, hint?: string): Param => ({ id, label, type: 'select', value, options: options.map(([v, l]) => ({ value: v, label: l })), hint });
/** The unit of time a rate reads best in for a sensor this fast. */
export const per = (step: number): { ms: number; name: string } => (step < 200 ? { ms: 1000, name: 's' } : step < 20_000 ? { ms: MINUTE, name: 'min' } : { ms: HOUR, name: 'h' });
export const hz = (f: number) => (f >= 1000 ? `${Number((f / 1000).toPrecision(4))} kHz` : `${Number(f.toPrecision(4))} Hz`);
/** A wave as people say it: hertz when it is fast, its length when it is slow. */
export const pace = (f: number) => (f >= 0.5 ? hz(f) : `every ${formatDuration(1000 / f)}`);
export const round = (v: number, digits = 6) => (Number.isFinite(v) ? Number(v.toPrecision(digits)) : null);
export const nice = (v: number) => Number(v.toPrecision(2));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const slow = (x: Info) => !x.fast;
