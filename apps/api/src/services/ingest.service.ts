import { telemetryService, extractLocation } from './telemetry.service.js';
import { realtimeService } from './realtime.service.js';
import { geofenceService } from './geofence.service.js';
import { storedTimestamp } from '../lib/device-time.js';
import { isFieldKey } from '../lib/input.js';
import { readBlock, waveService } from './wave.service.js';

export type Scalar = number | string | boolean;

const RESERVED = new Set(['api_key', 'timestamp', 'device_id']);
const MAX_FIELDS = 200;
const MAX_TEXT = 2000;

export function coerce(val: string | undefined): Scalar {
  const v = val?.trim() ?? '';
  if (v === '') return '';
  if (v === 'true') return true;
  if (v === 'false') return false;
  const n = Number(v);
  return Number.isFinite(n) ? n : v;
}

/** Decode a device payload. Unreadable input gives an empty object. */
export function parsePayload(raw: string, format = 'json'): Record<string, unknown> {
  try {
    switch (format) {
      case 'csv': {
        const [head, row] = raw.trim().split(/\r?\n/);
        if (!row) return {};
        const values = row.split(',');
        return Object.fromEntries(head.split(',').map((k, i) => [k.trim(), coerce(values[i])]));
      }
      case 'raw':
        return parsePairs(raw);
      case 'xml': {
        const out: Record<string, unknown> = {};
        for (const m of raw.matchAll(/<(\w+)>([^<]*)<\/\1>/g)) out[m[1]] = coerce(m[2]);
        return out;
      }
      default: {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      }
    }
  } catch {
    return {};
  }
}

/** `temp=21&hum=60` */
export function parsePairs(raw: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const pair of raw.split('&')) {
    const eq = pair.indexOf('=');
    const key = (eq === -1 ? pair : pair.slice(0, eq)).trim();
    if (key) out[key] = coerce(eq === -1 ? undefined : pair.slice(eq + 1));
  }
  return out;
}

/** JSON when it looks like JSON, otherwise key=value pairs. */
export function parseLoose(raw: string): Record<string, unknown> {
  return raw.trimStart().startsWith('{') ? parsePayload(raw) : parsePairs(raw);
}

export function scalarFields(body: Record<string, unknown>): Record<string, Scalar> {
  const fields: Record<string, Scalar> = {};
  let count = 0;
  for (const [key, value] of Object.entries(body)) {
    if (RESERVED.has(key) || !isFieldKey(key)) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    if (typeof value === 'number' || typeof value === 'boolean') fields[key] = value;
    // Numeric text becomes a number, so charts work however the device serialises its readings.
    else if (typeof value === 'string') fields[key] = /^\s*-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i.test(value) ? Number(value) : value.slice(0, MAX_TEXT);
    else continue;
    if (++count >= MAX_FIELDS) break;
  }
  return fields;
}

/**
 * The one path every protocol uses: same clock rules, same storage, same live updates, same zone checks.
 * Returns the stored timestamp, or null when the message held no readings.
 */
export async function ingestFromDevice(device: any, body: Record<string, unknown>): Promise<string | null> {
  const fields = scalarFields(body);
  const block = readBlock(body, device);
  if (!Object.keys(fields).length && !block) return null;

  const deviceId = String(device._id);
  const orgId = String(device.orgId);
  let timestamp = storedTimestamp(body.timestamp, device).toISOString();
  // What rules and open pages see on top of the stored reading: the lowest and highest, and the newest sample.
  let ranges: Record<string, { min: number; max: number }> = {}, newest: Record<string, Scalar> = {};
  if (block) {
    const fresh = await waveService.store(deviceId, orgId, block, block.floating);
    timestamp = new Date(Math.floor(block.t0 + (block.n / block.rate) * 1000)).toISOString();
    if (!fresh) return timestamp; // the same block sent again
    const sum = waveService.summary(block);
    // A value the device worked out itself wins.
    for (const [k, v] of Object.entries(sum.fields)) fields[k] ??= v;
    ranges = sum.ranges; newest = sum.last;
  }
  const location = extractLocation(fields);

  const previous = await telemetryService.ingest(deviceId, orgId, { deviceId, timestamp, fields, location: location as any }, ranges);
  realtimeService.emitTelemetry(orgId, deviceId, { ...newest, ...fields }, location, timestamp);
  if (location && previous) {
    geofenceService.checkTransitions(deviceId, orgId, previous, location, device.name)
      .catch(err => console.error('[geofence] check failed:', err.message));
  }
  return timestamp;
}
