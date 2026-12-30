import { Geofence } from '../models/Geofence.js';
import type { IPage } from '../models/Page.js';
import { deviceService } from './device.service.js';
import { telemetryService } from './telemetry.service.js';
import { pick } from '../lib/input.js';

/** What a page or share link may reveal about a device. An allow-list, so new fields stay private. */
export function publicDevice(device: any): Record<string, any> | null {
  if (!device) return null;
  const out = pick(device, [
    '_id', 'name', 'description', 'serialNumber', 'category', 'status', 'protocol', 'tags', 'location',
    'firmwareVersion', 'hardwareVersion', 'lastSeenAt', 'lastDataAt', 'createdAt', 'timezone', 'timestampFormat', 'clockOffsetMin',
  ]);
  out.meta = pick(device.meta, ['dataSchema']);
  return out;
}

/** Live values behind each widget; used by the builder preview and by published pages. */
export async function widgetDataFor(page: Pick<IPage, 'orgId' | 'widgets'>): Promise<Record<string, unknown>> {
  const widgetData: Record<string, unknown> = {};
  await Promise.all(
    page.widgets.map(async w => {
      try {
        const orgId = String(page.orgId);

        // Single-device latest value
        if (['kpi_card', 'data_table', 'level', 'progress_bar'].includes(w.type)) {
          if (w.deviceId) {
            widgetData[w.id] = await telemetryService.getLatest(w.deviceId, orgId);
          }

        // Stat card: latest + sparkline series
        } else if (w.type === 'stat_card') {
          if (w.deviceId) {
            const latest = await telemetryService.getLatest(w.deviceId, orgId);
            let series = null;
            if (w.field) {
              const rangeMs = w.rangeMs ?? 86_400_000;
              series = await telemetryService.points(w.deviceId, orgId, w.field,
                new Date(Date.now() - rangeMs).toISOString(), new Date().toISOString(), 50);
            }
            widgetData[w.id] = { latest, series };
          }

        // Gauge: latest (same as kpi_card, consistent with builder)
        } else if (w.type === 'gauge') {
          if (w.deviceId) {
            widgetData[w.id] = await telemetryService.getLatest(w.deviceId, orgId);
          }

        // Time-series charts
        } else if (['line_chart', 'bar_chart'].includes(w.type)) {
          if (w.deviceId && w.field) {
            const rangeMs = w.rangeMs ?? 24 * 3600_000;
            widgetData[w.id] = await telemetryService.points(
              w.deviceId, orgId, w.field,
              new Date(Date.now() - rangeMs).toISOString(), new Date().toISOString(), 500
            );
          }

        // Scatter chart: two series paired by timestamp
        } else if (w.type === 'scatter_chart') {
          const xField = w.config?.xField as string;
          const yField = w.config?.yField as string;
          if (w.deviceId && xField && yField) {
            const rangeMs = w.rangeMs ?? 24 * 3600_000;
            const from = new Date(Date.now() - rangeMs).toISOString();
            const to = new Date().toISOString();
            const [xData, yData] = await Promise.all([
              telemetryService.points(w.deviceId, orgId, xField, from, to, 300),
              telemetryService.points(w.deviceId, orgId, yField, from, to, 300),
            ]);
            widgetData[w.id] = { xField, yField, xData, yData };
          }

        // Multi-line chart: fetch each configured series
        } else if (w.type === 'multi_line_chart') {
          const seriesCfg: any[] = (w.config?.series as any[]) ?? [];
          const rangeMs = w.rangeMs ?? 24 * 3600_000;
          const from = new Date(Date.now() - rangeMs).toISOString();
          const to = new Date().toISOString();
          const results = await Promise.all(
            seriesCfg.map(async (s: any) => {
              if (!s.deviceId || !s.field) return null;
              const data = await telemetryService.points(s.deviceId, orgId, s.field, from, to, 300);
              return { name: s.label || s.field, color: s.color || '#3b82f6', data };
            })
          );
          widgetData[w.id] = results.filter(Boolean);

        // Map & status grid: device objects + geofences
        } else if (w.type === 'status_grid' || w.type === 'map') {
          const ids = (w.deviceIds?.length ? w.deviceIds : null) ?? (w.deviceId ? [w.deviceId] : []);
          const devices = await Promise.all(
            ids.map(id => deviceService.getById(id, orgId).then(d => {
              if (!d) return null;
              const obj = (d as any).toObject?.() ?? d;
              return publicDevice(obj);
            }))
          );
          if (w.type === 'map') {
            const geofences = ids.length
              ? await Geofence.find({ orgId: page.orgId, active: true, deviceIds: { $in: ids } }).lean()
              : [];
            widgetData[w.id] = { devices: devices.filter(Boolean), geofences };
          } else {
            widgetData[w.id] = devices;
          }

        // text, separator: no data needed
        }
      } catch { /* widget data fetch failure is non-fatal */ }
    })
  );
  return widgetData;
}

/** Field names, labels and units per device, so clients can show friendly labels. */
export async function deviceSchemasFor(page: Pick<IPage, 'orgId' | 'widgets'>): Promise<Record<string, any[]>> {
  const ids = new Set<string>();
  for (const w of page.widgets) {
    if (w.deviceId) ids.add(String(w.deviceId));
    for (const s of (w.config?.series as any[]) ?? []) if (s?.deviceId) ids.add(String(s.deviceId));
  }
  const out: Record<string, any[]> = {};
  await Promise.all([...ids].map(async id => {
    const device = await deviceService.getById(id, String(page.orgId)) as any;
    const fields = device?.meta?.dataSchema?.fields ?? [];
    if (fields.length) out[id] = fields;
  }));
  return out;
}
