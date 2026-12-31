import { describe, expect, it } from 'vitest';
import { maskRequest } from '../src/services/ai.service.js';
import { findingsFor, when } from '../src/services/insights.service.js';
import { PHRASES, phraseRequest, say, usable, type PhraseKind } from '../src/services/phrasebook.service.js';

const H = 3_600_000, from = Date.UTC(2026, 11, 1), to = from + 72 * H;
function device(values: (i: number) => number | null, n = 72): any {
  const t = Array.from({ length: n }, (_, i) => from + i * H);
  return { device: { id: 'd', name: 'Secret Pump', category: 'water', serial: '', description: '', since: 0 }, from, to, total: n, bucketMs: 0, t, fields: [{ key: 'level', label: 'Water level', unit: 'cm', kind: 'number' }], cols: { level: t.map((_, i) => values(i)) }, track: [], alerts: [] };
}
const before = (min: number, max: number, avg: number): any => ({ from: from - 72 * H, to: from, series: {}, bucketMs: 0, lastDataAt: null, stats: { level: { min, max, avg, count: 72, last: avg } } });
const wave = (i: number) => 100 + 10 * Math.sin((i / 24) * 2 * Math.PI);
const kinds = (e: any, b: any = null) => findingsFor(e, b, 'UTC', to).map(f => f.kind);

describe('findings', () => {
  it('leaves an ordinary period alone', () => {
    const k = kinds(device(wave), before(90, 110, 100));
    for (const no of ['record_high', 'record_low', 'up', 'down', 'spike', 'silence']) expect(k).not.toContain(no);
    expect(k).toContain('pattern');
  });
  it('sees records, shifts, spikes and silence', () => {
    expect(kinds(device(i => wave(i) + 15), before(90, 110, 100))).toEqual(expect.arrayContaining(['record_high', 'up']));
    expect(kinds(device(i => wave(i) - 15), before(90, 110, 100))).toEqual(expect.arrayContaining(['record_low', 'down']));
    const odd = findingsFor(device(i => (i === 40 ? 400 : wave(i))), null, 'UTC', to).find(f => f.kind === 'spike');
    expect(odd?.t).toBe(from + 40 * H);
    const quiet = findingsFor(device(wave, 48), null, 'UTC', to)[0];
    expect(quiet).toMatchObject({ kind: 'silence', values: { duration: '25 hours' } });
  });
  it('measures silence by the pace of the device', () => {
    const at = (waits: number[]) => { const e = device(wave, waits.length + 1); let t = from; e.t = [from, ...waits.map(w => (t += w * 60_000))]; e.to = t; return kinds(e); };
    const every = (m: number) => Array.from({ length: 40 }, () => m);
    for (const m of [2, 5, 10, 15]) { expect(at([...every(m), m * 1.2, ...every(m)])).not.toContain('silence'); expect(at([...every(m), m * 2, ...every(m)])).toContain('silence'); }
    expect(at(Array.from({ length: 80 }, (_, i) => (i % 2 ? 15 : 0.05)))).not.toContain('silence'); // sent in pairs
    const slower = [...Array.from({ length: 900 }, () => 1), ...Array.from({ length: 36 }, () => 15.1)]; // slows down, still sending
    expect(at(slower)).not.toContain('silence'); expect(at([...slower, 40, ...every(15)])).toContain('silence');
  });
  it('marks what is said about a main measurement', () => {
    const e = device(wave); e.fields[0].main = true; const all = findingsFor(e, before(90, 110, 100), 'UTC', to);
    expect(all.filter(f => f.field === 'level').every(f => f.main)).toBe(true); expect(findingsFor(device(wave), null, 'UTC', to).some(f => f.main)).toBe(false);
  });
  it('does not call a machine that starts and stops odd', () => {
    expect(kinds(device(i => (i % 9 < 5 ? 0 : 55)))).not.toContain('spike');
  });
  it('says when in the reader’s time zone', () => {
    expect(when(Date.UTC(2026, 11, 1, 22), 'Africa/Nairobi', Date.UTC(2026, 11, 2, 5))).toBe('at 01:00 today');
    expect(when(Date.UTC(2026, 11, 1, 20), 'Africa/Nairobi', Date.UTC(2026, 11, 2, 5))).toBe('yesterday at 23:00');
  });
});

describe('privacy', () => {
  it('asks for wording with a request that never changes', () => {
    const first = JSON.stringify(phraseRequest());
    say('record_high', { parameter: 'Water level', value: '412 cm', time: 'at 14:05 today', duration: '7 days' }, 'x');
    expect(JSON.stringify(phraseRequest())).toBe(first);
    expect(first).not.toMatch(/412|Water level/);
  });
  it('accepts its own lines and refuses ones that claim more', () => {
    for (const [k, p] of Object.entries(PHRASES)) for (const l of p.lines) expect(usable(k as PhraseKind, l), l).toBe(true);
    expect(usable('silence', 'No signals received for {duration} since {time}.')).toBe(false); // it read "since on Friday"
    for (const bad of ['{parameter} fell to {value} {time}, lowest in {duration}.', '{parameter} hit {value} {time} because of rain, over {duration}.', '{parameter} hit {value} {time}.', '{parameter} hit {value} {time}, best in 30 {duration}.', '{parameter} hit {value} {time} {duration} {device}.']) expect(usable('record_high', bad), bad).toBe(false);
  });
  it('sends stand-ins to the code writer and puts the real values back', () => {
    const real: any = { deviceName: 'Secret Pump', deviceApiKey: 'key_abc"\\', serialNumber: 'SN-77', apiBase: 'https://orion.client.tz', apiHost: 'orion.client.tz', mqttBroker: 'mq.client.tz', tcpPort: 1, udpPort: 2, coapPort: 3, protocol: 'http', hardware: 'x', hardwareLabel: 'X', fields: [{ key: 'chlorine', unit: 'mg/L' }], config: { intervalSeconds: 60, apn: 'private.apn' } };
    const { req, restore } = maskRequest(real);
    expect(JSON.stringify(req)).not.toMatch(/Secret|key_abc|SN-77|client\.tz|chlorine|mg\/L|private\.apn/);
    expect(restore(`"${req.deviceApiKey}" "${req.apiBase}/x" "${req.apiHost}" "${req.fields[0].key}"`)).toBe('"key_abc\\"\\\\" "https://orion.client.tz/x" "orion.client.tz" "chlorine"');
  });
});
