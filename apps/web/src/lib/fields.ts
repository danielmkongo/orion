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
    const f = schema.find(x => x.key === key) ?? schema.find(x => loose(x.key ?? '') === loose(key));
    const label = f?.label?.trim();
    return { key, label: label && label !== f.key ? label : pretty(key), unit: (f?.unit ?? '').trim(), color: f?.chartColor || undefined };
  };
  const sent = Object.entries(latest).filter(([, v]) => typeof v === 'number' || typeof v === 'boolean').map(([k]) => k);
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
