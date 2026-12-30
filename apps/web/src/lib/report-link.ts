import type { TimeRange } from '@/components/charts/time';

/** The report desk, opened on these devices, this period and these measurements. */
export function reportLink(devices: string[], range: TimeRange, fields: string[] = []): string {
  const q = new URLSearchParams({ devices: devices.join(','), ...('from' in range ? { from: String(Math.round(range.from)), to: String(Math.round(range.to)) } : { range: range.id }) });
  if (fields.length) q.set('fields', fields.join(','));
  return `/reports?${q}`;
}
