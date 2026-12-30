import { describe, expect, it } from 'vitest';
import { storedTimestamp, toReal, toStored } from '../src/lib/device-time.js';
import { hasUnsafeKeys, isFieldKey, pick } from '../src/lib/input.js';
import { isBlockedAddress } from '../src/services/webhook.service.js';
import { normaliseRange, pickBucket } from '../src/services/telemetry.service.js';
import { parseLoose, parsePayload, scalarFields } from '../src/services/ingest.service.js';
import { insideZone } from '../src/services/geofence.service.js';

const nairobi = { timezone: 'Africa/Nairobi', timestampFormat: 'wallclock' as const };
const HOUR = 3_600_000;

describe('device time', () => {
  const now = Date.UTC(2026, 5, 1, 7, 0, 0); // 10:00 in Nairobi

  it('converts between real time and stored local digits', () => {
    expect(toStored(now, nairobi)).toBe(now + 3 * HOUR);
    expect(toReal(now + 3 * HOUR, nairobi)).toBe(now);
    expect(toStored(now, { timestampFormat: 'utc' })).toBe(now);
  });

  it('applies the clock correction in both directions', () => {
    const fast = { ...nairobi, clockOffsetMin: -5 };
    expect(toStored(now, fast)).toBe(now + 3 * HOUR + 5 * 60_000);
    expect(toReal(toStored(now, fast), fast)).toBe(now);
  });

  it('survives daylight-saving changes', () => {
    const ny = { timezone: 'America/New_York' };
    for (let t = Date.UTC(2026, 2, 7); t < Date.UTC(2026, 2, 10); t += HOUR) expect(toReal(toStored(t, ny), ny)).toBe(t);
  });

  it('stores every way of writing the same moment identically', () => {
    const want = now + 3 * HOUR;
    for (const raw of ['2026-06-01T10:00:00', '2026-06-01 10:00:00', '2026-06-01T10:00:00Z', '2026-06-01T10:00:00+03:00', now, now / 1000, String(now / 1000)]) {
      expect(+storedTimestamp(raw, nairobi, now), String(raw)).toBe(want);
    }
  });

  it('uses arrival time when the device clock is missing or nonsense', () => {
    for (const raw of [undefined, '', 'garbage', '1970-01-01T00:00:12', '2099-01-01T00:00:00', {}]) {
      expect(+storedTimestamp(raw, nairobi, now), String(raw)).toBe(now + 3 * HOUR);
    }
    expect(+storedTimestamp('2026-06-01T10:00:00', { timestampFormat: 'utc' }, now)).toBe(now);
  });
});

describe('ranges', () => {
  it('never looks into the future and repairs reversed input', () => {
    const { from, to } = normaliseRange(new Date(Date.now() - HOUR).toISOString(), new Date(Date.now() + 24 * HOUR).toISOString());
    expect(to).toBeLessThanOrEqual(Date.now());
    expect(to - from).toBeGreaterThan(HOUR - 2000);
    expect(to - from).toBeLessThan(HOUR + 2000);
    const reversed = normaliseRange(Date.now(), Date.now() - HOUR);
    expect(reversed.from).toBeLessThan(reversed.to);
  });
  it('picks a bucket that fits', () => {
    expect(pickBucket(HOUR, 500)).toBe(10_000);
    expect((30 * 24 * HOUR) / pickBucket(30 * 24 * HOUR, 500)).toBeLessThanOrEqual(500);
  });
});

describe('payloads', () => {
  it('reads every format', () => {
    expect(parsePayload('temp,hum\n21.5,60', 'csv')).toEqual({ temp: 21.5, hum: 60 });
    expect(parsePayload('<d><temp>21.5</temp></d>', 'xml')).toEqual({ temp: 21.5 });
    expect(parseLoose('temp=21.5&on=true')).toEqual({ temp: 21.5, on: true });
    expect(parseLoose('{"temp":1}')).toEqual({ temp: 1 });
    expect(parsePayload('not json')).toEqual({});
  });
  it('keeps readings and drops the rest', () => {
    expect(scalarFields({ temp: '21.5', id: 'A-1', api_key: 'x', timestamp: 't', 'a.b': 1, $where: 1, nested: {}, empty: '' }))
      .toEqual({ temp: 21.5, id: 'A-1', empty: '' });
  });
});

describe('input safety', () => {
  it('spots operators at any depth', () => {
    expect(hasUnsafeKeys({ a: [{ b: { $ne: 1 } }] })).toBe(true);
    expect(hasUnsafeKeys(JSON.parse('{"__proto__":{"x":1}}'))).toBe(true);
    expect(hasUnsafeKeys({ price: '$5' })).toBe(false);
  });
  it('limits field names and copied keys', () => {
    expect(isFieldKey('soil moisture')).toBe(true);
    expect(isFieldKey('$where')).toBe(false);
    expect(pick({ name: 'a', orgId: 'evil' }, ['name'])).toEqual({ name: 'a' });
  });
  it('blocks private webhook targets', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '172.20.0.1', '::1', '[::1]', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fd00::1', 'fe80::1', '0.0.0.0', '100.64.1.1']) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) expect(isBlockedAddress(ip), ip).toBe(false);
  });
});

describe('zones', () => {
  it('tests circles and polygons', () => {
    const circle = { type: 'circle', center: { lat: -6.8, lng: 39.28 }, radius: 1000 };
    expect(insideZone({ lat: -6.801, lng: 39.281 }, circle)).toBe(true);
    expect(insideZone({ lat: -6.9, lng: 39.28 }, circle)).toBe(false);
    const square = { type: 'polygon', coordinates: [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }, { lat: 1, lng: 0 }] };
    expect(insideZone({ lat: 0.5, lng: 0.5 }, square)).toBe(true);
    expect(insideZone({ lat: 1.5, lng: 0.5 }, square)).toBe(false);
  });
});
