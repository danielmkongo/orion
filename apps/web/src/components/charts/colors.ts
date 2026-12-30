/** Series colours in a fixed, colour-blind-checked order; light and dark steps live in globals.css. */
export const seriesColor = (i: number) => `var(--series-${(i % 8) + 1})`;

/** The light steps of --series-1…8, only used to judge how alike two colours are. */
const STEPS = ['#f47230', '#257de0', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
/** OKLab distance below which two lines are hard to tell apart. The closest pair of our own steps is further apart. */
export const TOO_CLOSE = 0.09;

function lab(color: string): [number, number, number] | null {
  const step = /--series-(\d)/.exec(color);
  const named = /--(primary|info|good|warn)\b/.exec(color); // stored by devices set up in earlier versions
  let hex = step ? STEPS[+step[1] - 1] : named ? STEPS[['primary', 'info', 'good', 'warn'].indexOf(named[1])] : color.trim();
  if (/^#[0-9a-f]{3}$/i.test(hex)) hex = `#${[...hex.slice(1)].map(c => c + c).join('')}`;
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return null;
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function colorDistance(a: string, b: string): number {
  if (a === b) return 0;
  const p = lab(a), q = lab(b);
  return p && q ? Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) : 1;
}

/**
 * One clearly different colour per line. Each keeps the colour it asked for unless an earlier line already
 * looks like that; then it takes the first free step, so two parameters never share a colour.
 */
export function distinctColors(wanted: string[]): string[] {
  const used: string[] = [];
  for (const want of wanted) {
    const free = (c: string) => used.every(u => colorDistance(u, c) >= TOO_CLOSE);
    const steps = STEPS.map((_, i) => seriesColor(i));
    const count = (c: string) => used.filter(u => colorDistance(u, c) < TOO_CLOSE).length;
    // More lines than colours: share them out evenly; the repeats are told apart by their dashes.
    used.push(free(want) ? want : steps.find(free) ?? steps.reduce((a, b) => (count(b) < count(a) ? b : a)));
  }
  return used;
}

/** Dash pattern of each line: solid the first time a colour is used, dashed when it, or one just like it, comes back. */
export const dashes = (colors: string[]): string[] =>
  colors.map((c, i) => ['', '9 4', '3 3', '12 3 3 3'][colors.slice(0, i).filter(x => colorDistance(x, c) < TOO_CLOSE).length % 4]);

/** Colours of the chosen fields, for the chart and for the tiles that switch them on. */
export function fieldColors(fields: Array<{ key: string; color?: string }>, selected: string[]): Record<string, string> {
  const chosen = selected.map(k => fields.findIndex(f => f.key === k)).filter(i => i >= 0);
  const colors = distinctColors(chosen.map(i => fields[i].color ?? seriesColor(i)));
  return Object.fromEntries(chosen.map((i, n) => [fields[i].key, colors[n]]));
}
