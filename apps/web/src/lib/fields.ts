import { useMemo } from 'react';
import type { FieldInfo } from '@/components/charts/TelemetryExplorer';

const pretty = (key: string) =>
  key.replace(/[_-]+/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/\b\w/g, c => c.toUpperCase()).trim();
const loose = (key: string) => key.toLowerCase().replace(/[_\-\s]/g, '');

/**
 * Chartable fields of a device. `key` is the name in the payload and is the only thing used for queries;
 * `label`, `unit` and `color` come from the schema and are for display.
 */
export function deviceFields(device: any, latest: Record<string, unknown> = {}): FieldInfo[] {
  const schema: any[] = device?.meta?.dataSchema?.fields ?? [];
  const describe = (key: string): FieldInfo => {
    // Orion keeps the strength and the peak of every block of fast samples as readings of their own.
    const kept = /^(.+)_(rms|peak)$/.exec(key), of = kept && device?.waves?.[kept[1]] ? describe(kept[1]) : null;
    if (of && !schema.some(x => x.key === key)) return { key, label: `${of.label} ${kept![2] === 'rms' ? 'RMS' : 'peak'}`, unit: of.unit };
    const f = schema.find(x => x.key === key) ?? schema.find(x => loose(x.key ?? '') === loose(key));
    const label = f?.label?.trim();
    return { key, label: label && label !== f.key ? label : pretty(key), unit: (f?.unit ?? '').trim(), color: f?.chartColor || undefined };
  };
  const sent = Object.entries(latest).filter(([, v]) => typeof v === 'number' || typeof v === 'boolean').map(([k]) => k);
  for (const k of Object.keys(device?.waves ?? {})) if (!sent.includes(k)) sent.push(k);
  // Fast parameters are stored in no fixed order. Each is kept with its RMS and peak, by name, so tiles and colours never swap places.
  const base = (k: string) => { const b = k.replace(/_(rms|peak)$/, ''); return device?.waves?.[k] ? k : b !== k && device?.waves?.[b] ? b : ''; }, rank = (k: string) => (k === base(k) ? 0 : k.endsWith('_rms') ? 1 : 2);
  const fast = sent.filter(base).sort((a, b) => base(a).localeCompare(base(b)) || rank(a) - rank(b));
  if (fast.length) sent.splice(0, sent.length, ...fast, ...sent.filter(k => !base(k)));
  const planned = schema
    .filter(f => f.key && (!f.type || f.type === 'number' || f.type === 'boolean') && !sent.some(k => loose(k) === loose(f.key)))
    .map(f => f.key as string);
  return [...sent, ...planned].map(describe);
}

export function useDeviceFields(device: any, latest?: Record<string, unknown>): FieldInfo[] {
  const signature = JSON.stringify([Object.keys(latest ?? {}), device?.meta?.dataSchema?.fields ?? []]);
  // The values change with every reading; the list of fields rarely does.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => deviceFields(device, latest), [signature]);
}
