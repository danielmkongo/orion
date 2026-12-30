/** A small drawing of what each tool shows, so it can be found by its shape. Grey is what goes in, orange is what comes out. */
interface Art { grey?: string; hot?: string; greyFill?: string; hotFill?: string }
const W = 48, H = 30, f1 = (v: number) => Number(v.toFixed(1));
const plot = (f: (k: number) => number, a = 3, b = 45, n = 42) => Array.from({ length: n + 1 }, (_, i) => `${i ? 'L' : 'M'}${f1(a + ((b - a) * i) / n)} ${f1(Math.min(28, Math.max(2, f(i / n))))}`).join('');
const TAU = Math.PI * 2, sin = Math.sin, bell = (k: number, at: number, w: number) => Math.exp(-(((k - at) / w) ** 2));
const bars = (hs: number[], a = 4, b = 44, gap = 1.6) => { const w = (b - a) / hs.length; return hs.map((h, i) => (h > 0 ? `M${f1(a + i * w)} 27h${f1(w - gap)}v${f1(-h)}h${f1(gap - w)}z` : '')).join(''); };
const dots = (list: Array<[number, number]>, r = 1.5) => list.map(([x, y]) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`).join('');
const cells = (rows: number[][], on: number, a = 4, b = 44) => { const w = (b - a) / rows[0].length, h = 24 / rows.length; return rows.flatMap((r, j) => r.map((v, i) => (v === on ? `M${f1(a + i * w)} ${f1(3 + j * h)}h${f1(w - 1)}v${f1(h - 1)}h${f1(1 - w)}z` : ''))).join(''); };
const rough = (k: number) => sin(k * 47) * 2.6 + sin(k * 83 + 1) * 1.8 + sin(k * 131) * 1.4;
const FLOOR = 'M3 27H45', spikes = (list: Array<[number, number]>) => list.map(([x, y]) => `M${x} 27V${y}`).join('');

const ART: Record<string, Art> = {
  stats: { grey: 'M10 15H38M10 11V19M38 11V19', hot: 'M18 8H31V22H18ZM25 8V22' }, spreadout: { greyFill: bars([2, 5, 10, 17, 21, 16, 9, 4, 2]), hot: plot(k => 27 - 22 * bell(k, 0.47, 0.24)) },
  quality: { grey: 'M3 20L9 14L14 17M34 12L39 16L45 9', hot: 'M18 9L30 21M30 9L18 21' }, smooth: { grey: plot(k => 15 - 7 * sin(k * TAU) + rough(k)), hot: plot(k => 15 - 7 * sin(k * TAU)) },
  rate: { grey: plot(k => 24 - 17 / (1 + Math.exp(-12 * (k - 0.5)))), hot: 'M16 27L32 4' }, trend: { grey: plot(k => 21 - 11 * k + rough(k)), hot: 'M3 22L45 9' },
  total: { grey: plot(k => 13 - 6 * sin(k * 5)), hotFill: `${plot(k => 13 - 6 * sin(k * 5), 3, 31, 28)}L31 27L3 27Z` }, filter: { grey: plot(k => 15 - 6 * sin(k * TAU) - 4 * sin(k * TAU * 9)), hot: plot(k => 15 - 6 * sin(k * TAU)) },
  limit: { grey: plot(k => 18 - 11 * sin(k * TAU * 1.5)), hot: 'M3 11H45', hotFill: 'M6 11C8 5 12 5 14 11ZM34 11C36 5 40 5 42 11Z' }, events: { grey: 'M3 21H9V8H15V21H25V8H36V21H45', hot: 'M9 26H15M25 26H36' },
  unusual: { grey: 'M3 20L9 18L15 21L21 18L25 6L29 19L35 18L41 20L45 18', hotFill: dots([[25, 6]], 3) }, combined: { greyFill: dots([[9, 23], [14, 20], [18, 19], [22, 16], [27, 14], [32, 11], [37, 8], [24, 18], [30, 14]]), hotFill: dots([[14, 8]], 2.8) },
  changes: { grey: 'M3 21L7 20L12 22L17 21L22 21M27 10L32 11L37 9L45 10', hot: 'M24.5 4V27' }, control: { grey: 'M3 15L9 12L15 17L21 13L27 16L33 5L39 14L45 16M3 15H45', hot: 'M3 8H45M3 22H45', hotFill: dots([[33, 5]], 2.2) },
  forecast: { grey: 'M3 24L11 20L18 19L25 15', hot: 'M25 15L31 12M34 10.5L39 8M3 6H45' }, cycles: { grey: plot(k => 15 - 9 * sin(k * TAU * 3)), hot: 'M6.5 27H20.5M6.5 25V29M20.5 25V29' },
  week: { greyFill: cells([[1, 0, 1, 1, 0, 1, 1], [0, 1, 0, 0, 1, 1, 0], [1, 1, 0, 1, 0, 0, 1]], 1), hotFill: cells([[1, 0, 1, 1, 0, 1, 1], [0, 1, 0, 0, 1, 1, 0], [1, 1, 0, 1, 0, 0, 1]], 0) }, onoff: { hot: 'M3 23H8V7H17V23H24V7H29V23H37V7H45' },
  compare: { grey: plot(k => 17 - 7 * sin(k * 5)), hot: plot(k => 13 - 8 * sin(k * 5 + 0.5)) }, correlation: { greyFill: cells([[0, 1, 2, 1], [1, 0, 1, 2], [2, 1, 0, 1]], 1, 10, 38), hotFill: cells([[0, 1, 2, 1], [1, 0, 1, 2], [2, 1, 0, 1]], 0, 10, 38) },
  scatter: { greyFill: dots([[8, 23], [12, 18], [17, 20], [21, 14], [26, 17], [30, 10], [35, 12], [40, 6]]), hot: 'M4 25L44 5' }, delay: { grey: plot(k => 24 - 17 * bell(k, 0.3, 0.13)), hot: plot(k => 24 - 17 * bell(k, 0.64, 0.13)) },
  coherence: { grey: `${FLOOR}${plot(k => 26 - 14 * bell(k, 0.3, 0.05) - 9 * bell(k, 0.7, 0.05))}`, hot: plot(k => 24 - 18 * bell(k, 0.3, 0.07) - 3 * sin(k * 9) ** 2) }, features: { grey: 'M24 18L6 26M24 18V3M24 18L42 26', greyFill: dots([[14, 12], [17, 15], [12, 16], [16, 10]]), hotFill: dots([[32, 12], [35, 9], [36, 14], [31, 16], [38, 11]]) },
  spectrum: { grey: FLOOR, hot: spikes([[9, 6], [17, 17], [25, 12], [33, 21], [41, 23]]) }, psd: { grey: FLOOR, hot: plot(k => 21 + 3 * k + rough(k) * 0.5 - 16 * bell(k, 0.25, 0.035) - 9 * bell(k, 0.55, 0.035)) }, peaks: { grey: `${FLOOR}${spikes([[17, 18], [33, 20]])}`, hot: spikes([[9, 9], [25, 13], [41, 16]]), hotFill: dots([[9, 6], [25, 10], [41, 13]], 2) },
  spectrogram: { greyFill: cells([[1, 1, 1, 1, 1, 0, 0], [1, 1, 1, 0, 0, 1, 1], [1, 0, 0, 1, 1, 1, 1], [0, 1, 1, 1, 1, 1, 1]], 1), hotFill: cells([[1, 1, 1, 1, 1, 0, 0], [1, 1, 1, 0, 0, 1, 1], [1, 0, 0, 1, 1, 1, 1], [0, 1, 1, 1, 1, 1, 1]], 0) }, waterfall: { grey: `${plot(k => 13 - 6 * bell(k, 0.35, 0.07), 11, 45)}${plot(k => 19 - 9 * bell(k, 0.42, 0.07), 7, 41)}`, hot: plot(k => 26 - 14 * bell(k, 0.5, 0.07), 3, 37) },
  severity: { grey: 'M8 25A16 16 0 0 1 32 11.2', hot: 'M34.5 12.8A16 16 0 0 1 40 25M24 25L33 15' }, motion: { grey: plot(k => 9 - 5 * sin(k * TAU * 5)), hot: plot(k => 21 - 5 * sin(k * TAU * 2)) }, orders: { grey: 'M10 9A6 6 0 1 0 16 15M16 15L13.5 12.5M16 15L18.5 12.5M22 27H46', hot: spikes([[26, 7], [34, 15], [42, 20]]) },
  envelope: { grey: plot(k => 15 - 11 * bell((k * 3) % 1, 0.25, 0.2) * sin(k * TAU * 21), 3, 45, 126), hot: plot(k => 15 - 11 * bell((k * 3) % 1, 0.25, 0.2)) }, bearing: { grey: 'M24 3A12 12 0 1 0 24.01 3M24 10A5 5 0 1 0 24.01 10', hotFill: dots([[24, 6.5]], 2.4), greyFill: dots([[32, 11], [32, 19], [24, 23.5], [16, 19], [16, 11]], 2) }, rainflow: { grey: 'M3 22L9 6L15 20L20 11L26 25', hotFill: bars([18, 11, 6, 2], 30, 46) },
  'quality-ac': { grey: plot(k => 15 - 11 * sin(k * TAU * 1.5)), hot: plot(k => 15 - 11 * Math.max(-0.72, Math.min(0.72, sin(k * TAU * 1.5)))) }, powerfactor: { grey: 'M7 25H39V7', hot: 'M7 25L39 7M17 25A11 11 0 0 0 15.5 20' }, energy: { greyFill: bars([9, 13, 7, 0, 11, 15, 8]), hotFill: bars([0, 0, 0, 23, 0, 0, 0]) }, duration: { grey: FLOOR, hot: plot(k => 5 + 6 * k + 14 * k ** 4) },
  phases: { grey: `${plot(k => 15 - 10 * sin(k * TAU))}${plot(k => 15 - 10 * sin(k * TAU - TAU / 3))}`, hot: plot(k => 15 - 10 * sin(k * TAU + TAU / 3)) }, target: { grey: 'M3 8H45', hot: plot(k => 8 + 18 * Math.exp(-k * 5), 3, 33), hotFill: dots([[36, 8]], 2.4) },
  '+mean': { grey: plot(k => 15 - 7 * sin(k * TAU) + rough(k)), hot: plot(k => 15 - 7 * sin(k * TAU)) }, '+median': { grey: 'M3 19H16L18 4L20 19H29L31 28L33 13H45', hot: 'M3 19H30V13H45' }, '+ema': { grey: 'M3 24H14V7H45', hot: plot(k => (k < 0.26 ? 24 : 7 + 17 * Math.exp(-(k - 0.26) * 6))) },
  '+diff': { grey: plot(k => 24 - 17 / (1 + Math.exp(-12 * (k - 0.5)))), hot: 'M16 27L32 4' }, '+int': { grey: plot(k => 13 - 6 * sin(k * 5)), hotFill: `${plot(k => 13 - 6 * sin(k * 5), 3, 31, 28)}L31 27L3 27Z` },
  '+low': { grey: FLOOR, hot: 'M3 8H22C28 8 29 24 35 26H45' }, '+high': { grey: FLOOR, hot: 'M3 26H13C19 24 20 8 26 8H45' }, '+band': { grey: FLOOR, hot: 'M3 26H9C14 25 14 8 19 8H29C34 8 34 25 39 26H45' }, '+notch': { grey: FLOOR, hot: 'M3 8H18C22 8 22 26 24 26C26 26 26 8 30 8H45' },
};
/** `id` of a tool, or `+type` for work on the signal. */
export function Glyph({ id }: { id: string }) {
  const a = ART[id] ?? { hot: plot(k => 15 - 8 * sin(k * TAU)) };
  return <svg className="glyph" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">{a.greyFill && <path className="is-fill" d={a.greyFill} />}{a.hotFill && <path className="is-hot is-fill" d={a.hotFill} />}{a.grey && <path d={a.grey} />}{a.hot && <path className="is-hot" d={a.hot} />}</svg>;
}
export const DRAWN = Object.keys(ART);
