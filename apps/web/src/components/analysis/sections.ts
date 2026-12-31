import { startWith, stepOf, type Step, type StepType } from '@/lib/analysis/steps';
import type { Info } from '@/lib/analysis/types';
import { STEP } from './data';

type Find = (key: string) => Info | undefined;
const stamp = () => Date.now().toString(36);

/**
 * New steps, one for each parameter, all with the same settings. Those fit the slowest of them, so they work for every one.
 * Fast signals are too dense to lie on top of each other, and several lines with their results would be a tangle, so those get their own graph.
 */
export function stepsFor(type: StepType, keys: string[], infoOf: Find, id = stamp()): Step[] {
  const xs = keys.flatMap(on => { const x = infoOf(on); return x ? [{ on, x }] : []; }); if (!xs.length) return [];
  const slowest = xs.reduce((a, b) => (b.x.step > a.x.step ? b : a)).x, params = startWith(type, slowest), under = stepOf(type)!.sameUnit && (slowest.fast || xs.length > 1);
  return xs.map(({ on }, i) => ({ id: `${id}${xs.length > 1 ? i.toString(36) : ''}`, type, on, params, ...(under ? { below: true } : {}), ...(xs.length > 1 ? { set: id } : {}) }));
}

/** More parameters through the same tool, with the settings it has. */
export function grow(steps: Step[], section: Step[], keys: string[], id = stamp()): { steps: Step[]; made: Step[] } {
  const first = section[0], set = first.set ?? first.id, below = stepOf(first.type)!.sameUnit && (section.length === 1 || first.below) ? { below: true } : {};
  const made = keys.filter(k => !section.some(p => p.on === k)).map((on, i): Step => ({ id: `${id}${i.toString(36)}`, type: first.type, on, params: first.params, set, ...below, ...(first.hidden ? { hidden: true } : {}) }));
  if (!made.length) return { steps, made }; const end = steps.indexOf(section[section.length - 1]) + 1, own = steps.map(p => (section.includes(p) ? { ...p, set, ...below } : p));
  return { steps: [...own.slice(0, end), ...made, ...own.slice(end)], made };
}

/** Whatever was built on a removed step goes with it. */
export function without(steps: Step[], section: Step[]): Step[] {
  const gone = new Set(section.map(p => `${STEP}${p.id}`));
  return steps.filter(p => { if (gone.has(`${STEP}${p.id}`) || gone.has(p.on)) { gone.add(`${STEP}${p.id}`); return false; } return true; });
}

/**
 * What choosing a tool does. Every tool has one section: a parameter somebody chose joins it, and otherwise it just opens.
 * Fast and slow signals are set in different units, and results stand on their own, so those get a section apart.
 */
export function plan(steps: Step[], sections: Step[][], type: StepType, keys: string[], chosen: boolean, infoOf: Find, open?: Step[], id = stamp()): { steps: Step[]; made: Step[]; show: string | null } {
  const kind = (key: string) => `${key[0] === STEP}${!!infoOf(key)?.fast}`, kinds = [...new Set(keys.map(kind))]; let all = steps, show: string | null = null; const made: Step[] = [];
  kinds.forEach((k, i) => {
    const own = keys.filter(x => kind(x) === k), fits = (g?: Step[]) => !!g && g[0].type === type && kind(g[0].on) === k && (own[0][0] !== STEP || own.every(x => g.some(p => p.on === x))), home = fits(open) ? open! : sections.find(fits), at = `${id}${i ? `k${i}` : ''}`;
    if (home) { if (chosen) { const next = grow(all, home.map(p => all.find(q => q.id === p.id)!), own, at); all = next.steps; made.push(...next.made); } show ??= home[0].id; return; }
    const fresh = stepsFor(type, own, infoOf, at); all = [...all, ...fresh]; made.push(...fresh); show ??= fresh[0]?.id ?? null;
  });
  return { steps: all, made, show };
}
