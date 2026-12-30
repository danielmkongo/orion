import { together } from './core';
import { TooLittle, type Series } from './types';

/**
 * A person's own formula, such as `voltage * current / 1000`. It is read into a small tree and worked out by this file
 * alone; nothing typed here is ever run as program code.
 */
export type Node = { n: number } | { ref: string } | { op: string; a: Node; b: Node } | { fn: string; args: Node[] };
const FN: Record<string, [number, number, (...a: number[]) => number]> = {
  abs: [1, 1, Math.abs], sqrt: [1, 1, Math.sqrt], ln: [1, 1, Math.log], log: [1, 1, Math.log10], exp: [1, 1, Math.exp], sin: [1, 1, Math.sin], cos: [1, 1, Math.cos], tan: [1, 1, Math.tan],
  round: [1, 1, Math.round], floor: [1, 1, Math.floor], sign: [1, 1, Math.sign], min: [2, 20, Math.min], max: [2, 20, Math.max], pow: [2, 2, (a, b) => a ** b], hypot: [2, 20, Math.hypot], atan2: [2, 2, Math.atan2],
  avg: [2, 20, (...a) => a.reduce((x, y) => x + y, 0) / a.length], if: [3, 3, (c, a, b) => (c ? a : b)],
};
export const FUNCTIONS = Object.keys(FN);
const OPS: Record<string, [number, (a: number, b: number) => number]> = {
  '<': [1, (a, b) => +(a < b)], '>': [1, (a, b) => +(a > b)], '<=': [1, (a, b) => +(a <= b)], '>=': [1, (a, b) => +(a >= b)],
  '+': [2, (a, b) => a + b], '-': [2, (a, b) => a - b], '*': [3, (a, b) => a * b], '/': [3, (a, b) => a / b], '%': [3, (a, b) => a % b], '^': [5, (a, b) => a ** b],
};

/** `names` are the parameters that may be used: by key, or by label inside [square brackets]. */
export function parse(text: string, names: Array<{ key: string; label: string }>): Node {
  const tokens = text.match(/\s*(\[[^\]]*\]|\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|[\p{L}_][\p{L}\p{N}_]*|<=|>=|[-+*/^%(),<>]|\S)/giu)?.map(t => t.trim()) ?? [];
  let at = 0, deep = 0; if (!tokens.length) throw new Error('Type a formula, for example voltage * current.'); if (tokens.length > 400) throw new Error('This formula is too long.');
  const find = (name: string) => names.find(x => x.key === name) ?? names.find(x => x.key.toLowerCase() === name.toLowerCase()) ?? names.find(x => x.label.toLowerCase() === name.toLowerCase());
  const eat = (t: string) => { if (tokens[at] !== t) throw new Error(tokens[at] ? `Expected “${t}” before “${tokens[at]}”.` : `Expected “${t}” at the end.`); at++; };
  const atom = (): Node => {
    if (++deep > 200) throw new Error('This formula is nested too deeply.');
    try {
      const t = tokens[at++]; if (t === undefined) throw new Error('The formula stops too early.');
      if (t === '-') return { op: '*', a: { n: -1 }, b: expr(4) };
      if (t === '+') return expr(4);
      if (t === '(') { const e = expr(0); eat(')'); return e; }
      if (/^[\d.]/.test(t)) return { n: Number(t) };
      if (t[0] === '[') { const f = find(t.slice(1, -1).trim()); if (!f) throw new Error(`There is no parameter called “${t.slice(1, -1)}”.`); return { ref: f.key }; }
      if (/^[\p{L}_]/u.test(t)) {
        const fn = t.toLowerCase();
        if (tokens[at] === '(' && Object.hasOwn(FN, fn)) {
          at++; const args = [expr(0)]; while (tokens[at] === ',') { at++; args.push(expr(0)); } eat(')');
          const [least, most] = FN[fn]; if (args.length < least || args.length > most) throw new Error(`${fn}() takes ${least === most ? least : `${least} or more`} value${most > 1 ? 's' : ''}.`);
          return { fn, args };
        }
        const f = find(t); if (f) return { ref: f.key }; if (fn === 'pi') return { n: Math.PI };
        throw new Error(tokens[at] === '(' ? `There is no function called “${t}”.` : `There is no parameter called “${t}”.`);
      }
      throw new Error(`“${t}” does not belong here.`);
    } finally { deep--; }
  };
  const expr = (min: number): Node => {
    let a = atom();
    for (;;) { const op = tokens[at], o = Object.hasOwn(OPS, op ?? '') ? OPS[op] : undefined; if (!o || o[0] < min) return a; at++; a = { op, a, b: expr(op === '^' ? o[0] : o[0] + 1) }; }
  };
  const tree = expr(0); if (at < tokens.length) throw new Error(`“${tokens[at]}” does not belong here.`);
  if (!refs(tree).length) throw new Error('Use at least one parameter in the formula.');
  return tree;
}
export function refs(n: Node): string[] {
  const out = new Set<string>(); const walk = (x: Node) => { if ('ref' in x) out.add(x.ref); else if ('op' in x) { walk(x.a); walk(x.b); } else if ('fn' in x) x.args.forEach(walk); }; walk(n); return [...out];
}
export function work(n: Node, value: (key: string) => number): number {
  if ('n' in n) return n.n; if ('ref' in n) return value(n.ref);
  if ('op' in n) return OPS[n.op][1](work(n.a, value), work(n.b, value)); return FN[n.fn][2](...n.args.map(a => work(a, value)));
}
/** The formula as a parameter of its own, at the moments all the parameters in it have a value. */
export function derive(tree: Node, parts: Record<string, Series>, as: { id: string; label: string; unit: string; kind: Series['kind'] }): Series {
  const keys = refs(tree), list = keys.map(k => parts[k]); if (list.some(s => !s?.v.length)) throw new TooLittle(`${as.label} needs readings of ${keys.filter(k => !parts[k]?.v.length).join(' and ')}, and there are none here.`);
  const base = list.reduce((a, b) => (b.step > a.step * 1.01 ? b : a)), m = together(list, Infinity), t: number[] = [], v: number[] = [];
  for (let i = 0; i < m.t.length; i++) { const y = work(tree, k => m.v[keys.indexOf(k)][i]); if (Number.isFinite(y)) { t.push(m.t[i]); v.push(y); } }
  return { ...as, t: Float64Array.from(t), v: Float64Array.from(v), step: base.step, fast: base.fast, bucketMs: Math.max(...list.map(s => s.bucketMs)), total: v.length };
}
