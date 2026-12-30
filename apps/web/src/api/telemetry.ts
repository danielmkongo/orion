import apiClient from './client';

/** [time (real UTC ms), average, minimum, maximum, readings in the group] */
export type SeriesPoint = [number, number, number, number, number];

export interface Timeseries {
  from: number;
  to: number;
  /** 0 when every single reading is present, otherwise the size of each group. */
  bucketMs: number;
  lastDataAt: number | null;
  series: Record<string, SeriesPoint[]>;
  stats: Record<string, { min: number; max: number; avg: number; count: number; last: number | null }>;
}

/** Everything an analysis works from: every reading, and fast samples in packed blocks. */
export interface RawData {
  from: number; to: number; total: number;
  /** Not 0 when there were too many readings to carry one by one; each value is then the average of a group. */
  bucketMs: number;
  readings: Record<string, { t: number[]; v: number[]; lo?: number[]; hi?: number[] }>;
  waves: Record<string, { blocks: Array<{ t0: number; rate: number; n: number; b64: string }>; used: number; total: number }>;
}

export const telemetryApi = {
  raw: (deviceId: string, fields: string[], from: number, to: number, max?: number, signal?: AbortSignal) =>
    apiClient.get<RawData>('/telemetry/raw', { params: { deviceId, fields: fields.join(','), from, to, max }, timeout: 120_000, signal }).then(r => r.data),

  latest: (deviceId: string) =>
    apiClient.get(`/telemetry/latest`, { params: { deviceId } }).then(r => r.data),

  /** One field over the last `ms` milliseconds, up to now, in real time. */
  recent: (deviceId: string, field: string, ms: number, points = 300) =>
    telemetryApi.timeseries(deviceId, [field], Date.now() - ms, Date.now(), points)
      .then(r => ({ data: (r.series[field] ?? []).map(([ts, value]) => ({ ts, value })) })),

  /** The chart endpoint: the whole window, any number of fields, real timestamps. */
  timeseries: (deviceId: string, fields: string[], from: number, to: number, points = 400, wait: { timeout?: number; signal?: AbortSignal } = {}) =>
    apiClient.get<Timeseries>('/telemetry/timeseries', {
      params: { deviceId, fields: fields.join(','), from, to, points }, timeout: 120_000, ...wait,
    }).then(r => r.data),

  /** Where the readings of a device begin and end, and the nearest ones around a moment. */
  extent: (deviceId: string, around?: number) =>
    apiClient.get<{ first: number | null; last: number | null; before: number | null; after: number | null; step?: number | null; waves?: Record<string, number> }>('/telemetry/extent', { params: { deviceId, around: around && Math.round(around) } }).then(r => r.data),

  query: (params: { deviceId?: string; from?: string; to?: string; limit?: number }) =>
    apiClient.get('/telemetry', { params }).then(r => r.data),

  locationHistory: (deviceId: string, from?: string, to?: string, limit?: number) =>
    apiClient.get<{ deviceId: string; data: Array<{ location: { lat: number; lng: number }; timestamp: string }> }>(
      '/telemetry/location-history',
      { params: { deviceId, from, to, limit } }
    ).then(r => r.data),

  ingestLog: (deviceId: string, limit?: number, status?: number) =>
    apiClient.get<{ data: Array<{
      _id: string;
      deviceId: string | null;
      apiKey: string | null;
      status: number;
      contentType: string | null;
      contentLength: number | null;
      rawBody: string | null;
      parsedBody: Record<string, unknown> | null;
      parseError: string | null;
      responseError: string | null;
      ip: string | null;
      userAgent: string | null;
      createdAt: string;
    }>; count: number }>(
      '/telemetry/ingest-log',
      { params: { deviceId, limit, status } }
    ).then(r => r.data),
};
