import type { StepType } from '../steps';
import { TooLittle, type Ctx, type Fit, type Info, type Job, type Result, type Role, type Tool } from '../types';
import { electrical } from './electrical';
import { frequency } from './frequency';
import { odd } from './odd';
import { overview } from './overview';
import { patterns } from './patterns';
import { process } from './process';
import { relations } from './relations';
import { vibration } from './vibration';

export const TOOLS: Tool[] = [...overview, ...odd, ...patterns, ...relations, ...frequency, ...vibration, ...electrical, ...process];
export const toolOf = (id: string) => TOOLS.find(t => t.id === id);

export interface Match { tool: Tool; fit: Fit; /** The parameter it suits best. */ on?: Info }
/** These do the same as a tool that works on the signal, so that one is offered instead. Saved views that hold them still open. */
export const SAME: Record<string, StepType> = { smooth: 'mean', rate: 'diff', total: 'int', filter: 'low' };
/** How well every tool suits what is on screen: for a tool with one place, the parameter it suits best decides. */
export function match(ctx: Ctx): Match[] {
  return TOOLS.map(tool => {
    if (!ctx.chosen.length) return { tool, fit: { state: 'no' as const, why: 'Choose a parameter first', rank: 99 } };
    if (tool.takes !== 'one') return { tool, fit: tool.fit(ctx.chosen[0], ctx), on: ctx.chosen[0] };
    return ctx.chosen.map(on => ({ tool, on, fit: tool.fit(on, ctx) })).reduce((a, b) => (b.fit.rank < a.fit.rank ? b : a));
  });
}

/** Which parameters fit a place in a tool, chosen ones first. */
export const suits = (role: Role, x: Info) => (!role.kinds || role.kinds.includes(x.kind)) && (!role.fast || x.fast);
/** What to put in each place when a person has not said: the chosen parameters in order, then anything else that fits. */
export function fill(roles: Role[], ctx: Ctx): Record<string, string> {
  const out: Record<string, string> = {}, used = new Set<string>(), order = [...ctx.chosen, ...ctx.all.filter(x => !x.selected && x.key[0] !== '~')]; // a worked-out signal is only used when asked for
  for (const r of roles) { if (r.optional && !r.kinds) continue; const like = r.kinds && Object.values(out).length ? ctx.all.find(x => x.id === Object.values(out)[0]) : undefined, free = order.filter(x => !used.has(x.id) && suits(r, x)), x = (like && roles[0].kinds?.join() === r.kinds?.join() ? free.find(y => y.kind === like.kind && y.fast === like.fast) : undefined) ?? free[0]; if (x) { out[r.id] = x.id; used.add(x.id); } }
  // Three voltages come before three powers when both are there: whichever kind has enough.
  if (roles.length === 3 && roles.every(r => r.kinds?.join() === roles[0].kinds?.join())) for (const k of roles[0].kinds!) { const own = order.filter(x => x.kind === k); if (own.length >= 3) return Object.fromEntries(roles.map((r, i) => [r.id, own[i].id])); }
  return out;
}

export function runTool(job: Job): Result {
  const tool = toolOf(job.tool); if (!tool) throw new TooLittle('This tool is no longer there.');
  const x = tool.takes === 'one' ? job.input.x : job.input.a ?? job.many[0];
  if (tool.takes === 'one' && !x?.v.length) throw new TooLittle(`There are no readings of ${x?.label ?? 'this parameter'} in this period.`);
  const num = (id: string, fallback: number) => { const v = job.params[id]; if (v === '' || v === undefined || v === null) return fallback; const n = Number(v); return Number.isFinite(n) ? n : fallback; };
  return tool.run({ ...job, x: x!, num, say: (id, fallback) => (job.params[id] === undefined || job.params[id] === '' ? fallback : String(job.params[id])) });
}
