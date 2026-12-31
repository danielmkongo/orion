import type { DeviceExport } from './build';

export type Pair = [string, string];
export type PairMode = 'auto' | 'mine';
export const MAX_PAIRS = 6;
/** Fewer shared readings than this and a link would be chance. */
export const MIN_SHARED = 20;
/** Automatic only shows links at least this strong. */
const WORTH_SHOWING = 0.5;
const SHOWN = 2;
/** Rows used to rank every pair; the ones that lead are then calculated from all readings. */
const RANK_ROWS = 4000;
const ANGLE = /(^|_)(heading|bearing|course|direction)$/i; // 359 and 1 are neighbours, so a straight-line link means nothing

type Cols = DeviceExport['cols'];
type Field = DeviceExport['fields'][number];
/** `r` is null when it cannot be calculated; `still` names parameters that had one value throughout the shared readings. */
export interface Link { n: number; r: number | null; still: string[] }
export interface LinkCard { a: string; b: string; tag: string; title: string; text: string; plot: boolean }
export interface LinkSection { note: string; cards: LinkCard[] }

export const samePair = (p: Pair, q: Pair) => (p[0] === q[0] && p[1] === q[1]) || (p[0] === q[1] && p[1] === q[0]);

/** Pearson correlation over the readings that hold both values. */
export function correlate(cols: Cols, a: string, b: string, step = 1): Link {
  const x = cols[a] ?? [], y = cols[b] ?? [];
  let n = 0, mx = 0, my = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < x.length; i += step) {
    const u = x[i], v = y[i];
    if (typeof u !== 'number' || typeof v !== 'number') continue;
    n++; mx += u; my += v;
    if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v;
  }
  const still = n ? [...(x0 === x1 ? [a] : []), ...(y0 === y1 ? [b] : [])] : [];
  if (n < MIN_SHARED || still.length) return { n, r: null, still };
  mx /= n; my /= n;
  let xx = 0, yy = 0, xy = 0;
  for (let i = 0; i < x.length; i += step) {
    const u = x[i], v = y[i];
    if (typeof u !== 'number' || typeof v !== 'number') continue;
    xx += (u - mx) * (u - mx); yy += (v - my) * (v - my); xy += (u - mx) * (v - my);
  }
  const r = xy / Math.sqrt(xx * yy);
  return { n, r: Number.isFinite(r) ? Math.max(-1, Math.min(1, r)) : null, still };
}

// The readings stay the same while a title is typed or a section is switched, so each answer is worked out once.
const known = new WeakMap<Cols, Map<string, unknown>>();
function once<T>(cols: Cols, key: string, work: () => T): T {
  let store = known.get(cols);
  if (!store) known.set(cols, (store = new Map()));
  if (!store.has(key)) store.set(key, work());
  return store.get(key) as T;
}
const linkOf = (cols: Cols, a: string, b: string) => once(cols, JSON.stringify(['link', a, b]), () => correlate(cols, a, b));

/** Every pair of the device's measurements, strongest first. Only the leaders carry their exact figure. */
export function rankPairs(d: Pick<DeviceExport, 't' | 'fields' | 'cols'>): { measured: number; pairs: Array<{ a: Field; b: Field; r: number }> } {
  const fields = d.fields.filter(f => f.kind === 'number' && !ANGLE.test(f.key));
  return once(d.cols, JSON.stringify(['rank', ...fields.map(f => f.key)]), () => {
    const step = Math.max(1, Math.floor(d.t.length / RANK_ROWS)), rough: Array<{ a: Field; b: Field; r: number }> = [];
    for (let i = 0; i < fields.length; i++) for (let j = i + 1; j < fields.length; j++) {
      const a = fields[i], b = fields[j];
      let link = correlate(d.cols, a.key, b.key, step);
      // Parameters sent rarely can fall between the sampled rows, so those pairs are read in full.
      if (step > 1 && (link.r == null || link.n < 200)) link = linkOf(d.cols, a.key, b.key);
      if (link.r != null) rough.push({ a, b, r: link.r });
    }
    rough.sort((p, q) => Math.abs(q.r) - Math.abs(p.r));
    const lead = rough.slice(0, 12).map(p => ({ ...p, r: linkOf(d.cols, p.a.key, p.b.key).r ?? 0 })).sort((p, q) => Math.abs(q.r) - Math.abs(p.r));
    return { measured: fields.length, pairs: [...lead, ...rough.slice(12)] };
  });
}

export interface Suggestion { a: Field; b: Field; r: number; tag: string }
/**
 * The pairs Automatic shows. With main measurements: what each of them is most linked to. Otherwise the strongest links.
 * Two sensors of one kind that say nearly the same thing give way to a link that tells more, such as warmth with humidity.
 */
export function suggestPairs(d: Pick<DeviceExport, 't' | 'fields' | 'cols'>): Suggestion[] {
  const { pairs } = rankPairs(d), out: Suggestion[] = [], first = pairs[0];
  const tells = (p: { a: Field; b: Field; r: number }) => { const r = Math.abs(p.r); return !p.a.unit || p.a.unit !== p.b.unit ? r : r * (r >= 0.9 ? 0.6 : 0.85); };
  // A second pair of the same two kinds, say warmth and humidity again, mostly repeats the first.
  const kinds = (p: { a: Field; b: Field }) => (p.a.unit && p.b.unit ? [p.a.unit, p.b.unit].sort().join('|') : ''), fresh = (p: { a: Field; b: Field }) => (out.some(o => kinds(o) && kinds(o) === kinds(p)) ? 0.5 : 1);
  const add = (from: typeof pairs, tag: (p: typeof pairs[number]) => string) => {
    for (const p of from.filter(p => Math.abs(p.r) >= WORTH_SHOWING - 0.05).sort((x, y) => tells(y) * fresh(y) - tells(x) * fresh(x))) {
      if (out.some(o => samePair([o.a.key, o.b.key], [p.a.key, p.b.key]))) continue;
      const r = linkOf(d.cols, p.a.key, p.b.key).r ?? 0; if (Math.abs(r) < WORTH_SHOWING) continue;
      out.push({ a: p.a, b: p.b, r, tag: tag(p) }); return;
    }
  };
  const mains = d.fields.filter(f => f.main && f.kind === 'number').slice(0, MAX_PAIRS);
  // One link for each main measurement, and a second one when there is only one of them.
  for (const m of mains) add(pairs.filter(p => p.a.key === m.key || p.b.key === m.key).map(p => (p.a.key === m.key ? p : { a: p.b, b: p.a, r: p.r })), () => `Most linked to ${m.label}`);
  if (mains.length === 1) add(pairs.filter(p => p.a.key === mains[0].key || p.b.key === mains[0].key).map(p => (p.a.key === mains[0].key ? p : { a: p.b, b: p.a, r: p.r })), () => `Also linked to ${mains[0].label}`);
  if (!out.length) while (out.length < SHOWN) { const n = out.length; add(pairs, p => (p === first ? 'Strongest pair' : 'Strong link')); if (out.length === n) break; }
  return out;
}

const figure = (r: number) => (Math.abs(r) < 0.005 ? '0.00' : r.toFixed(2).replace('-', '\u2212'));

/** How strong, and which way, in plain words. */
export function describeLink(r: number): string {
  const size = Math.round(Math.abs(r) * 100) / 100;
  if (size < 0.3) return `No clear link (${figure(r)})`;
  const [word, how] = size >= 0.9 ? ['Very strong', ''] : size >= 0.7 ? ['Strong', ''] : size >= 0.5 ? ['Moderate', 'often '] : ['Weak', 'sometimes '];
  return `${word} link: ${r > 0 ? `they ${how}rise and fall together` : `when one rises, the other ${how}falls`} (${figure(r)})`;
}

const CAUSE = 'A link does not show that one thing causes the other.';
const title = (a: Field, b: Field) => `${a.label} and ${b.label}`;

function chosenCard(d: DeviceExport, a: Field, b: Field): LinkCard {
  const card = { a: a.key, b: b.key, tag: '', title: title(a, b), plot: false };
  const angle = [a, b].find(f => ANGLE.test(f.key));
  if (angle) return { ...card, text: `${angle.label} is a compass direction, where 359 and 1 are neighbours, so a link cannot be calculated.` };
  const { n, r, still } = linkOf(d.cols, a.key, b.key);
  // A parameter that never changes at all is the clearest reason, whatever else is missing.
  const fixed = [a, b].filter(f => once(d.cols, JSON.stringify(['fixed', f.key]), () => {
    const seen = d.cols[f.key]?.filter(v => v != null) ?? [];
    return seen.length > 1 && seen.every(v => v === seen[0]);
  }));
  if (fixed.length) return { ...card, text: `${fixed.map(f => f.label).join(' and ')} never changed in this period, so there is nothing to compare.` };
  if (n < MIN_SHARED) {
    return { ...card, text: `Too few shared readings to compare: ${n === 0 ? 'none hold' : n === 1 ? 'only 1 holds' : `only ${n} hold`} both values, and at least ${MIN_SHARED} are needed.` };
  }
  if (r == null) return { ...card, text: `${[a, b].filter(f => still.includes(f.key)).map(f => f.label).join(' and ') || 'One of them'} did not change in the ${n.toLocaleString('en-GB')} readings they share, so there is nothing to compare.` };
  return { ...card, text: describeLink(r), plot: true };
}

/** The "What moves together" part of one device, or null when there is nothing to say about it. */
export function linkSection(d: DeviceExport, mode: PairMode = 'auto', pairs: Pair[] = []): LinkSection | null {
  const numbers = d.fields.filter(f => f.kind === 'number');
  if (mode === 'mine') {
    const cards = pairs.flatMap(([x, y]) => {
      const a = numbers.find(f => f.key === x), b = numbers.find(f => f.key === y);
      return a && b && a !== b ? [chosenCard(d, a, b)] : [];
    });
    return cards.length ? { note: `Pairs chosen for this report, calculated from the readings that hold both values. ${CAUSE}`, cards } : null;
  }
  if (numbers.length < 2) return null;
  const { measured, pairs: ranked } = rankPairs(d);
  if (!ranked.length) return { note: 'Orion looked for measurements that move together, but no two of them both changed and shared enough readings to compare.', cards: [] };
  const best = ranked[0], strong = suggestPairs(d), mains = numbers.filter(f => f.main), about = mains.map(f => f.label).join(' and '), found = strong.some(p => mains.some(m => m.key === p.a.key || m.key === p.b.key));
  const all = measured === 2 ? 'the two measurements' : `every pair of the ${measured} measurements`;
  if (!strong.length) return { note: `Orion compared ${all} by calculation and found no link strong enough to show. The closest was ${title(best.a, best.b)} (${figure(best.r)}).`, cards: [] };
  const kept = measured === 2 ? '' : found ? ` and kept what is most linked to ${about}, the main ${mains.length > 1 ? 'measurements' : 'measurement'} of this device` : ' and kept strong links, putting different kinds of measurement before near copies';
  return {
    note: `Orion found ${strong.length > 1 ? 'these pairs' : 'this pair'} by calculation: it compared ${all}${kept}. ${mains.length && !found ? `Nothing was clearly linked to ${about}. ` : ''}${CAUSE}`,
    cards: strong.map(p => ({ a: p.a.key, b: p.b.key, tag: p.tag, title: title(p.a, p.b), text: describeLink(p.r), plot: true })),
  };
}

/** The first pair not chosen yet, starting with the one Orion would show. */
export function nextPair(keys: string[], taken: Pair[], first?: Pair): Pair | null {
  const free = (p: Pair) => p[0] !== p[1] && keys.includes(p[0]) && keys.includes(p[1]) && !taken.some(t => samePair(t, p));
  if (first && free(first)) return first;
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) if (free([keys[i], keys[j]])) return [keys[i], keys[j]];
  return null;
}

/** Pairs from a saved setup, without anything a damaged or older one may hold. */
export function cleanPairs(value: unknown): Pair[] {
  const out: Pair[] = [];
  for (const p of Array.isArray(value) ? value : []) {
    if (Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string' && p[0] !== p[1] && !out.some(o => samePair(o, p as Pair))) out.push([p[0], p[1]]);
  }
  return out.slice(0, MAX_PAIRS);
}
