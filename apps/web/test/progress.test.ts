import { expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('../src/api/client', () => ({ default: { get } }));
import { loadReport, type Progress } from '../src/export/build';

const ask = { deviceIds: ['a', 'b'], from: 0, to: 1000, tz: 'UTC', compare: true };
const answer = async (url: string) => ({ data: url.includes('story') ? { headline: 'x' } : url.includes('timeseries') ? { series: {} } : { fields: [{ key: 'k', kind: 'number' }] } });

it('says how far a report has come, and gives long periods time to load', async () => {
  get.mockImplementation(answer);
  const seen: Progress[] = [];
  await loadReport(ask, { onProgress: p => seen.push(p) });
  expect(seen[0]).toEqual({ read: 0, devices: 2, story: false });
  expect(seen.at(-1)).toEqual({ read: 2, devices: 2, story: true });
  for (const [, options] of get.mock.calls) expect(options.timeout).toBe(120_000);
});

it('stays quiet once another report has been asked for', async () => {
  get.mockImplementation(answer);
  const stop = new AbortController(), tell = vi.fn();
  const work = loadReport(ask, { signal: stop.signal, onProgress: tell });
  stop.abort(); await work;
  expect(tell).toHaveBeenCalledTimes(1);
});
