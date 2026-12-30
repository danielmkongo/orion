import type { Kind } from './types';

export const KINDS: Array<{ kind: Kind; name: string }> = [
  { kind: 'temperature', name: 'Temperature' }, { kind: 'humidity', name: 'Humidity or moisture' }, { kind: 'pressure', name: 'Pressure' },
  { kind: 'flow', name: 'Flow' }, { kind: 'level', name: 'Level or fill' }, { kind: 'voltage', name: 'Voltage' }, { kind: 'current', name: 'Current' }, { kind: 'power', name: 'Power' },
  { kind: 'energy', name: 'Energy meter' }, { kind: 'vibration', name: 'Vibration (acceleration)' }, { kind: 'velocity', name: 'Vibration (velocity)' }, { kind: 'rotation', name: 'Rotation (gyroscope)' },
  { kind: 'speed', name: 'Speed (rpm or km/h)' }, { kind: 'sound', name: 'Sound' }, { kind: 'state', name: 'On and off' }, { kind: 'counter', name: 'Counter that only goes up' }, { kind: 'other', name: 'Any other number' },
];
export const kindName = (k: Kind) => KINDS.find(x => x.kind === k)!.name;

/** Units as devices write them, the kind they give away, and the factor to the base unit (m/s², mm/s, A, V, W, Wh, L/min…). */
const UNITS: Array<[RegExp, Kind, number]> = [
  [/^(g|gee|g-?force|gn)$/i, 'vibration', 9.80665], [/^(mg|milli-?g)$/i, 'vibration', 0.00980665], [/^(m\/s[²2]|m\/s\^2|m\/s\/s|ms-2)$/i, 'vibration', 1],
  [/^mm\/s$/i, 'velocity', 1], [/^(in\/s|ips)$/i, 'velocity', 25.4], [/^(deg\/s|°\/s|dps)$/i, 'rotation', 1], [/^rad\/s$/i, 'rotation', 57.29578],
  [/^(k?v|volts?|mv)$/i, 'voltage', 1], [/^(m?a|amps?|amperes?|ka)$/i, 'current', 1],
  [/^(k?w|mw|watts?|k?va|k?var)$/i, 'power', 1], [/^(k|m)?wh$/i, 'energy', 1],
  [/^(°?\s?[cf]|deg\s?[cf]|k|celsius|fahrenheit|℃|℉)$/i, 'temperature', 1], [/^%\s?r\.?h\.?$/i, 'humidity', 1],
  [/^(k|m|h)?pa$|^(m)?bar$|^psi$|^atm$|^mm\s?hg$/i, 'pressure', 1], [/^(m?l|litres?|liters?|m[³3]|gal)\/(s|min|h|hr)$|^(lpm|gpm|cfm)$/i, 'flow', 1],
  [/^(rpm|r\/min|km\/h|kph|mph|knots?|kn)$/i, 'speed', 1], [/^db(\(?a\)?)?$/i, 'sound', 1],
];
const NAMES: Array<[RegExp, Kind]> = [
  [/(^|[_\s])(acc(el)?|vib(ration)?|shake)([_\s]?[xyz])?([_\s]|$)|accelerat|vibrat|(^|[_\s])a[xyz]($|[_\s])/i, 'vibration'], [/gyro|(^|[_\s])g[xyz]($|[_\s])/i, 'rotation'],
  [/volt|(^|[_\s])v(rms|ac|dc|bat|in|out|[abc123rsty]|l[123])?($|[_\s])/i, 'voltage'], [/current|amp(s|ere)?($|[_\s])|(^|[_\s])i(rms|ac|dc|[abc123rsty]|l[123])?($|[_\s])/i, 'current'],
  [/energy|k?wh($|[_\s])/i, 'energy'], [/power|watt/i, 'power'], [/hum(id)?|moist|(^|[_\s])rh($|[_\s])/i, 'humidity'], [/temp|(^|[_\s])t[1-9]?($|[_\s])|therm/i, 'temperature'],
  [/press|baro/i, 'pressure'], [/flow/i, 'flow'], [/level|fill|tank|depth/i, 'level'], [/rpm|speed/i, 'speed'], [/mic|sound|noise|audio/i, 'sound'],
  [/(^|[_\s])(on|state|status|relay|door|motion|pump|valve|switch|enabled|running|fan)($|[_\s])/i, 'state'], [/count|total|pulses|odometer/i, 'counter'],
];

export interface Shape { n: number; binary: boolean; rising: boolean; min: number; max: number }
export function shapeOf(v: ArrayLike<number>): Shape {
  let min = Infinity, max = -Infinity, ups = 0, downs = 0, two = true;
  for (let i = 0; i < v.length; i++) { const x = v[i]; if (x < min) min = x; if (x > max) max = x; if (x !== 0 && x !== 1) two = false; if (i) { if (x > v[i - 1]) ups++; else if (x < v[i - 1]) downs++; } }
  return { n: v.length, binary: two && v.length > 0, rising: v.length >= 12 && ups >= v.length * 0.2 && downs <= Math.max(1, v.length * 0.01) && ups > 5, min, max };
}

/** What a parameter most likely is. The unit says most, then the name, then how the readings behave. */
export function recognise(field: { key: string; label: string; unit: string }, fast: boolean, shape?: Shape): { kind: Kind; why: string } {
  const unit = field.unit.trim(), names = [field.key, field.label], by = UNITS.find(([r]) => r.test(unit));
  // The summary Orion keeps of fast samples is a slow reading of the same thing.
  const called = NAMES.find(([r]) => names.some(n => r.test(n.replace(/_(rms|peak)$/i, ''))));
  // Kelvin and "k", gravity and grams, and metres per second look alike; the name settles those.
  if (by) {
    if (by[1] === 'vibration' && /^g$/i.test(unit) && !fast && called && called[1] !== 'vibration') return { kind: called[1], why: `named “${field.label}”` };
    if (by[1] === 'temperature' && /^k$/i.test(unit) && called && called[1] !== 'temperature') return { kind: called[1], why: `named “${field.label}”` };
    return { kind: by[1], why: `measured in ${unit}` };
  }
  if (shape?.binary && !fast) return { kind: 'state', why: 'only ever 0 or 1' };
  if (called) {
    if (called[1] === 'state' && shape && !shape.binary) return { kind: 'other', why: 'nothing in the unit or the name says what it is' };
    return { kind: called[1], why: `named “${field.label}”` };
  }
  if (shape?.rising) return { kind: 'counter', why: 'it only goes up' };
  if (unit === '%') return { kind: 'level', why: 'measured in %' };
  return { kind: 'other', why: unit ? `Orion does not know the unit ${unit}` : 'no unit is set and the name does not say' };
}

const PREFIX: Record<string, number> = { k: 1e3, K: 1e3, M: 1e6, m: 1e-3 };
/** Factor from the parameter's own unit to m/s², mm/s, A, V, W or Wh. 1 when the unit is missing or already the base one. */
export function toBase(unit: string, kind: Kind): number {
  const u = unit.trim(), by = UNITS.find(([r, k]) => k === kind && r.test(u)); if (!by) return 1;
  if (['voltage', 'current', 'power', 'energy'].includes(kind)) return u.length > 1 && /^[kKmM](v|a|w|va|var|wh)$/i.test(u) ? PREFIX[u[0]] ?? 1 : 1;
  return by[2];
}
export const is = (x: { kind: Kind }, ...kinds: Kind[]) => kinds.includes(x.kind);
