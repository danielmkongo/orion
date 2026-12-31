import runtime from './report.client.js?raw';
import runtimeUrl from './report.client.js?url&no-inline';
import css from './report.css?raw';
import apiClient from '@/api/client';
import { telemetryApi } from '@/api/telemetry';
import { TOO_SHORT, hourPicks } from './hours';
import { linkSection, type Pair, type PairMode } from './links';
import { dashes, distinctColors, seriesColor } from '@/components/charts/colors';

export interface ExportField { key: string; label: string; unit: string; color?: string; dash?: string; /** Starred on the device as what is being studied. */ main?: boolean; kind: 'number' | 'text' }
type Cell = number | string | null;
export interface DeviceExport {
  device: { id: string; name: string; category: string; serial: string; description: string; since: number };
  from: number; to: number; total: number; bucketMs: number;
  t: number[]; fields: ExportField[]; cols: Record<string, Cell[]>;
  lo?: Record<string, Array<number | null>>; hi?: Record<string, Array<number | null>>;
  track: Array<[number, number, number]>;
  alerts: Array<{ t: number; title: string; message: string; severity: string }>;
  /** The period before, moved onto this one: [time, average]. */
  prev?: Record<string, Array<[number, number]>>;
}
export interface Told { text: string; t: number | null; tone?: 'warn' | 'bad'; deviceId: string; device: string; field?: string }
export interface Story { headline: string; summary: string; advice: string; highlights: Told[] }
export interface Sections { compare: boolean; side: boolean; together: boolean; reliability: boolean; rhythm: boolean; track: boolean; readings: boolean }
/** One graph per measurement, all on one graph, or all on one graph as a share of each one's own range. */
export type Graphs = 'stacked' | 'overlaid' | 'normalized';
export interface ReportData { title: string; note: string; org: string; tz: string; from: number; to: number; devices: DeviceExport[]; story: Story | null; show: Sections; graphs?: Graphs; pairMode?: PairMode; pairs?: Pair[]; /** Measurements to show hour by hour. None: Orion chooses. */ hours?: string[] }

/** Readings carried by one report. More than this and long periods are grouped, keeping every low and high. */
const ROWS = 60_000;
export const MAX_DEVICES = 12;

export interface Progress { read: number; devices: number; story: boolean }

export async function loadReport(ask: { deviceIds: string[]; from: number; to: number; tz: string; compare: boolean }, opts: { signal?: AbortSignal; onProgress?: (p: Progress) => void } = {}): Promise<{ devices: DeviceExport[]; story: Story | null }> {
  const { from, to } = ask, rows = Math.floor(ROWS / ask.deviceIds.length);
  const { signal } = opts, devices: DeviceExport[] = [];
  const progress: Progress = { read: 0, devices: ask.deviceIds.length, story: false };
  const tell = (next: Partial<Progress>) => { Object.assign(progress, next); if (!signal?.aborted) opts.onProgress?.({ ...progress }); };
  tell({});
  const queue = ask.deviceIds.map((id, i) => ({ id, i }));
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { data } = await apiClient.get<DeviceExport>(`/export/device/${job.id}`, { params: { from, to, rows }, timeout: 120_000, signal });
      const keys = data.fields.filter(f => f.kind === 'number').map(f => f.key).slice(0, 40);
      if (ask.compare && keys.length) {
        const before = await telemetryApi.timeseries(job.id, keys, from - (to - from), from - 1, 400, { timeout: 120_000, signal });
        data.prev = Object.fromEntries(keys.flatMap(k => (before.series[k]?.length ? [[k, before.series[k].map(([t, v]): [number, number] => [t + (to - from), Number(v.toPrecision(6))])]] : [])));
      }
      devices[job.i] = data;
      tell({ read: progress.read + 1 });
    }
  };
  const [story] = await Promise.all([
    apiClient.get<Story>('/insights/story', { params: { deviceIds: ask.deviceIds.join(','), from, to, tz: ask.tz }, timeout: 120_000, signal }).then(r => (r.data.headline ? r.data : null)).catch(() => null).then(s => { tell({ story: true }); return s; }),
    worker(), worker(), worker(),
  ]);
  return { devices, story };
}

/** Where the data is: long empty stretches before the first reading and after the last are left out of the graphs. */
export function dataWindow(devices: Array<Pick<DeviceExport, 't' | 'track' | 'alerts'>>, from: number, to: number): { from: number; to: number } {
  let first = Infinity, last = -Infinity;
  const see = (t?: number) => { if (t != null && t >= from && t <= to) { first = Math.min(first, t); last = Math.max(last, t); } };
  for (const d of devices) {
    see(d.t[0]); see(d.t[d.t.length - 1]); see(d.track[0]?.[0]); see(d.track[d.track.length - 1]?.[0]);
  }
  if (!Number.isFinite(first)) return { from, to };
  const margin = Math.max((last - first) * 0.02, 5 * 60_000);
  // Measured against what would be drawn, so the days after the data do not take over once the months before it are gone.
  const worth = Math.max((last - first) * 0.08, 10 * 60_000);
  return { from: first - from > worth ? Math.max(from, first - margin) : from, to: to - last > worth ? Math.min(to, last + margin) : to };
}

/** Only the chosen parameters. */
export function pickFields(d: DeviceExport, keys: string[]): DeviceExport {
  if (!keys.length) return d;
  return { ...d, fields: d.fields.filter(f => keys.includes(f.key)) };
}

const FONTS = 'https://fonts.googleapis.com/css2?family=Instrument+Serif&family=Geist:wght@400..600&display=swap';
let fontFaces: Promise<string> | null = null;
/** Orion's typefaces as text, so the file looks right offline. Without a connection it falls back to the reader's own. */
export function fonts(): Promise<string> {
  fontFaces ??= (async () => {
    const sheet = await (await fetch(FONTS)).text();
    const faces = [...sheet.matchAll(/\/\* latin(?:-ext)? \*\/\s*(@font-face\s*{[^}]*})/g)].map(m => m[1]);
    return (await Promise.all(faces.map(async face => {
      const url = face.match(/url\((https:[^)]+)\)/)?.[1];
      if (!url) return '';
      const blob = await (await fetch(url)).blob();
      const data = await new Promise<string>((done, fail) => { const r = new FileReader(); r.onload = () => done(String(r.result)); r.onerror = fail; r.readAsDataURL(blob); });
      return face.replace(url, data);
    }))).join('\n');
  })().catch(() => { fontFaces = null; return ''; });
  return fontFaces;
}

const text = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
/** Every measurement gets its own colour, also when the device's settings give them all the same one. */
function inked(fields: ExportField[]): ExportField[] {
  const numbers = fields.filter(f => f.kind === 'number');
  // Some devices store colours by the name Orion's own pages use, such as hsl(var(--info)). A report has no such names,
  // and a line without a valid colour is not drawn at all, so only plain colour codes are kept.
  const colors = distinctColors(numbers.map((f, i) => (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(f.color?.trim() ?? '') ? f.color!.trim() : seriesColor(i))));
  const dash = dashes(colors);
  return fields.map(f => { const i = numbers.indexOf(f); return i < 0 ? f : { ...f, color: colors[i].replace('--series-', '--s'), dash: dash[i] }; });
}
const short = (v: Cell) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(7)) : v);

/**
 * The report as one HTML document. The preview runs inside Orion, whose security policy only allows scripts that come
 * as files, so it links to them; the exported file carries everything inside itself.
 */
export function reportHtml(r: ReportData, opts: { preview: boolean; dark?: boolean; still?: boolean; faces?: string }): string {
  const total = r.devices.reduce((n, d) => n + d.total, 0);
  const window = dataWindow(r.devices, r.from, r.to);
  const data = JSON.stringify({
    ...r, ...window, editable: opts.preview, tooShort: TOO_SHORT, asked: { from: r.from, to: r.to }, created: Date.now(), dark: opts.dark, still: opts.still,
    headline: total ? `${total.toLocaleString('en-GB')} readings from ${r.devices.length === 1 ? r.devices[0].device.name : `${r.devices.length} devices`}` : 'No readings arrived in this period',
    summary: total ? '' : 'Choose a different period, or check that the devices are switched on and connected.',
    devices: r.devices.map(d => {
      let last = 0;
      const cols = (c?: Record<string, Cell[]>) => c && Object.fromEntries(d.fields.filter(f => c[f.key]).map(f => [f.key, c[f.key].map(short)]));
      return { ...d, fields: inked(d.fields), hours: r.show.rhythm ? hourPicks(d, r).map(p => ({ key: p.field.key, why: p.why })) : [], links: r.show.together ? linkSection(d, r.pairMode, r.pairs) : null, t0: 0, t: d.t.map(t => { const step = Math.round(t) - last; last += step; return step; }), cols: cols(d.cols), lo: cols(d.lo), hi: cols(d.hi) };
    }),
  }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const base = typeof location === 'undefined' ? '' : location.origin;
  // The preview asks for its typefaces last, so a slow connection never leaves it blank.
  return `<!DOCTYPE html>
<html lang="en"${opts.dark ? ' class="dark"' : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
${opts.preview ? '' : `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:">\n`}<title>${text(r.title)}</title>
${opts.preview ? '' : `<style>${opts.faces ?? ''}</style>`}
<style>${css}</style>
</head>
<body>
<noscript><p style="padding:24px">Open this file in a web browser to see the report.</p></noscript>
<script type="application/json" id="data">${data}</script>
${opts.preview ? `<script src="${base}${runtimeUrl}"></script><link rel="stylesheet" href="${FONTS.replace(/&/g, '&amp;')}">` : `<script>${runtime.replace(/<\/script/gi, '<\\/script')}</script>`}
</body>
</html>`;
}

/** Turns the picture the preview drew into a PNG at twice its size. */
export async function toPng(p: { svg: string; w: number; h: number }): Promise<Blob> {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(p.svg)}`;
  await img.decode();
  await new Promise(r => setTimeout(r, 120)); // embedded typefaces settle one step after the image does
  const canvas = Object.assign(document.createElement('canvas'), { width: p.w * 2, height: p.h * 2 });
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((done, fail) => canvas.toBlob(b => (b ? done(b) : fail(new Error('The picture could not be made'))), 'image/png'));
}
