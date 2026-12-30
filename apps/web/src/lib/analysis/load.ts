import { paceOf } from '@/components/charts/time';
import type { RawData } from '@/api/telemetry';
import { answer, type Reply } from './worker';
import { TooLittle, type Info, type Job, type Result, type Series } from './types';

/** One parameter out of what the server sent, ready for the tools. */
export function toSeries(raw: RawData, x: Pick<Info, 'id' | 'key' | 'label' | 'unit' | 'kind' | 'step'>): Series {
  const as = { id: x.id, label: x.label, unit: x.unit, kind: x.kind }, w = raw.waves[x.key];
  if (w?.blocks.length) {
    // The samples at the speed most of them have; a sensor whose speed was changed keeps its newest one.
    const rate = w.blocks[w.blocks.length - 1].rate, own = w.blocks.filter(b => b.rate === rate), n = own.reduce((a, b) => a + b.n, 0), t = new Float64Array(n), v = new Float64Array(n), step = 1000 / rate; let k = 0;
    for (const b of own) { const bytes = Uint8Array.from(atob(b.b64), c => c.charCodeAt(0)), f = new Float32Array(bytes.buffer, 0, b.n); for (let i = 0; i < b.n; i++) if (Number.isFinite(f[i])) { t[k] = b.t0 + i * step; v[k++] = f[i]; } }
    return { ...as, t: t.slice(0, k), v: v.slice(0, k), step, fast: true, bucketMs: 0, total: w.total };
  }
  const r = raw.readings[x.key], t = Float64Array.from(r?.t ?? []), v = Float64Array.from(r?.v ?? []), d = new Float64Array(Math.max(0, t.length - 1)); for (let i = 0; i < d.length; i++) d[i] = t[i + 1] - t[i]; d.sort();
  return { ...as, t, v, step: paceOf(d) || x.step, fast: false, bucketMs: raw.bucketMs, total: raw.bucketMs ? raw.total : t.length };
}

let worker: Worker | null | undefined, count = 0;
const waiting = new Map<number, (r: Reply) => void>();
function engine(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<Reply>) => { waiting.get(e.data.id)?.(e.data); waiting.delete(e.data.id); };
    worker.onerror = () => { worker = null; const all = [...waiting.values()]; waiting.clear(); all.forEach(f => f({ id: -1, error: 'again', plain: false })); };
  } catch { worker = null; }
  return worker;
}
/** Works in the background, so scrolling stays smooth. Without a background worker the page does it itself. */
export async function work(job: Job): Promise<Result> {
  const id = ++count, w = engine();
  let r = await new Promise<Reply>(done => { if (!w) return setTimeout(() => done(answer(id, job)), 0); waiting.set(id, done); w.postMessage({ id, job }); });
  if (r.id === -1) r = answer(id, job);
  if ('error' in r) throw r.plain ? new TooLittle(r.error) : new Error(r.error);
  return r.result;
}
