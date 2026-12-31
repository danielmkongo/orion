/**
 * End-to-end checks against a real server and a real MongoDB.
 * Set TEST_MONGODB_URI to a throwaway database on this machine, e.g. mongodb://127.0.0.1:27117
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import dgram from 'node:dgram';
import net from 'node:net';
import mongoose from 'mongoose';
// @ts-ignore: ships no types
import coap from 'coap';
import WebSocket from 'ws';
import { io } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const BASE = process.env.TEST_MONGODB_URI ?? '';
const LOCAL = /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(BASE);
const PORT = 7951;
const URI = `${BASE.replace(/\/$/, '')}/orion_test_${process.pid}`;
const HOUR = 3_600_000;

let server: ChildProcess;
let log = '';

/** Just enough of an MQTT broker to see what the platform publishes and to speak as a device. */
const BROKER_PORT = 7952;
const mqttPacket = createRequire(createRequire(import.meta.url).resolve('mqtt'))('mqtt-packet');
const published: Array<{ topic: string; body: any }> = [];
let bridge: net.Socket | undefined;
const broker = net.createServer(socket => {
  const reply = (p: object) => socket.write(mqttPacket.generate(p));
  const parser = mqttPacket.parser();
  parser.on('packet', (p: any) => {
    if (p.cmd === 'connect') { bridge = socket; reply({ cmd: 'connack', returnCode: 0, sessionPresent: false }); }
    if (p.cmd === 'subscribe') reply({ cmd: 'suback', messageId: p.messageId, granted: p.subscriptions.map(() => 1) });
    if (p.cmd === 'pingreq') reply({ cmd: 'pingresp' });
    if (p.cmd === 'publish') {
      published.push({ topic: p.topic, body: JSON.parse(p.payload.toString()) });
      if (p.qos) reply({ cmd: 'puback', messageId: p.messageId });
    }
  });
  socket.on('data', d => parser.parse(d));
  socket.on('error', () => {});
});
const mqttSay = (topic: string, body: object) => bridge!.write(mqttPacket.generate({ cmd: 'publish', topic, payload: JSON.stringify(body), qos: 0, dup: false, retain: false }));
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

async function api(method: string, path: string, opts: { token?: string; body?: unknown; key?: string } = {}) {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/v1${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.key ? { 'x-api-key': opts.key } : {}),
    },
    body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* plain text */ }
  return { status: res.status, data, headers: res.headers };
}

const PASSWORD = 'correct-horse-battery';
async function signUp(name: string) {
  const { data } = await api('POST', '/auth/register', { body: { email: `${name}@example.com`, password: PASSWORD, name, orgName: `${name} org` } });
  return data as { accessToken: string; refreshToken: string };
}

describe.skipIf(!LOCAL)('api', () => {
  let a: { accessToken: string; refreshToken: string };
  let b: { accessToken: string; refreshToken: string };
  let device: any;

  beforeAll(async () => {
    // A database from before December 2026, which still deletes readings after 90 days.
    const old = await mongoose.createConnection(URI, { autoIndex: false }).asPromise();
    await old.collection('telemetries').createIndex({ timestamp: 1 }, { expireAfterSeconds: 7_776_000 });
    await old.close();
    await new Promise<void>(r => { broker.listen(BROKER_PORT, '127.0.0.1', r); });
    server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      env: {
        ...process.env, NODE_ENV: 'test', PORT: String(PORT), HOST: '127.0.0.1', MONGODB_URI: URI,
        MQTT_BROKER_URL: `mqtt://127.0.0.1:${BROKER_PORT}`, MQTT_USERNAME: '', MQTT_PASSWORD: '', GEMINI_API_KEY: '', ENABLE_RAW_PROTOCOLS: 'true', RAW_HOST: '127.0.0.1', TCP_PORT: '7953', UDP_PORT: '7954', COAP_PORT: '7955', RATE_LIMIT_AUTH: '80',
        RESEND_API_KEY: '', SMTP_HOST: '', NEXTSMS_USERNAME: '', NEXTSMS_PASSWORD: '',
        DEMO_ENABLED: 'true', PLATFORM_ADMIN_EMAILS: 'boss@example.com',
      },
    });
    server.stdout!.on('data', d => { log += d; });
    server.stderr!.on('data', d => { log += d; });
    for (let i = 0; i < 200 && !log.includes('Live demo ready'); i++) {
      if (server.exitCode !== null) throw new Error(`server exited:\n${log}`);
      await new Promise(r => setTimeout(r, 200));
    }
    if (!log.includes('Live demo ready')) throw new Error(`server not ready:\n${log.slice(-3000)}`);
    await mongoose.connect(URI);
    [a, b] = await Promise.all([signUp('alice'), signUp('bob')]);
    device = (await api('POST', '/devices', { token: a.accessToken, body: { name: 'Tank', serialNumber: 'T-1', category: 'water' } })).data;
  }, 60_000);

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    server?.kill();
    bridge?.destroy();
    broker.close();
  });

  it('never deletes readings by itself, also on a database that used to', async () => {
    const db = await mongoose.createConnection(URI, { autoIndex: false }).asPromise();
    const indexes = await db.collection('telemetries').indexes();
    await db.close();
    expect(indexes.length).toBeGreaterThan(1);
    expect(indexes.filter(x => x.expireAfterSeconds != null)).toEqual([]);
  });

  describe('fast samples', () => {
    const RATE = 3200, N = 10_000, start = Date.now() - HOUR + 0.25;
    const ax = Array.from({ length: N }, (_, i) => 2 * Math.sin(2 * Math.PI * 50 * i / RATE));
    let d: any;
    const get = async (path: string, token = a.accessToken) => (await api('GET', path, { token }));
    const series = async (from: number, to: number, points = 500) => (await get(`/telemetry/timeseries?deviceId=${d._id}&fields=ax&from=${from}&to=${to}&points=${points}`)).data;

    beforeAll(async () => {
      d = (await api('POST', '/devices', { token: a.accessToken, body: { name: 'Motor', category: 'energy' } })).data;
      await api('POST', '/rules', { token: a.accessToken, body: { name: 'Shaking', triggerType: 'telemetry', deviceIds: [d._id], conditions: [{ field: 'ax', operator: 'gt', value: 1.9 }], priority: 'high', isEnabled: true, actions: [{ type: 'alert', config: {} }] } });
      expect((await api('POST', '/telemetry/ingest', { key: d.apiKey, body: { temp: 40, samples: { start, rate: RATE, values: { ax } } } })).status).toBe(200);
    });

    it('keeps every sample at its exact time and gives them back', async () => {
      const { data } = await get(`/telemetry/raw?deviceId=${d._id}&fields=ax,temp,ax_rms&from=${start - 1000}&to=${start + 10_000}`);
      expect(data.waves.ax).toMatchObject({ used: N, total: N });
      expect(data.waves.ax.blocks[0]).toMatchObject({ rate: RATE, n: 4096 });
      expect(data.waves.ax.blocks[0].t0).toBeCloseTo(start, 2);
      expect(data.waves.ax.blocks[1].t0).toBeCloseTo(start + 4096 / RATE * 1000, 2);
      const got = data.waves.ax.blocks.flatMap((x: any) => { const buf = Buffer.from(x.b64, 'base64'); return Array.from({ length: x.n }, (_, i) => buf.readFloatLE(i * 4)); });
      expect(Math.max(...got.map((v: number, i: number) => Math.abs(v - ax[i])))).toBeLessThan(1e-6);
      expect(data.readings.temp.v).toEqual([40]);
      expect(data.readings.ax_rms.v[0]).toBeCloseTo(Math.SQRT2, 2);
      const part = (await get(`/telemetry/raw?deviceId=${d._id}&fields=ax&from=${start}&to=${start + 3000}&max=1000`)).data.waves.ax;
      expect(part.used).toBe(1000); expect(Math.abs(part.total - 9601)).toBeLessThan(3);
      expect(part.blocks[0].t0).toBeCloseTo(start + 8601 / RATE * 1000, 1);
    });

    it('draws the same peaks at every zoom, down to single samples', async () => {
      for (const [from, to] of [[start - 12 * HOUR, Date.now()], [start - 5000, start + 10_000], [start + 100, start + 2100], [start + 500, start + 900]]) {
        const r = await series(from, to);
        expect(r.bucketMs).toBeGreaterThan(0);
        expect(r.stats.ax.max).toBeCloseTo(2, 2); expect(r.stats.ax.min).toBeCloseTo(-2, 2); expect(Math.abs(r.stats.ax.avg)).toBeLessThan(0.02);
        expect(r.series.ax.length).toBeLessThanOrEqual(501);
        const inside = Math.min(to, start + N / RATE * 1000) - Math.max(from, start);
        expect(Math.abs(r.stats.ax.count - inside * RATE / 1000)).toBeLessThan(RATE / 1000 * 15);
      }
      const near = await series(start + 1000, start + 1050);
      expect(near.bucketMs).toBe(0);
      expect(near.series.ax).toHaveLength(161);
      expect(near.series.ax[1][0] - near.series.ax[0][0]).toBeCloseTo(1000 / RATE, 2);
      expect((await series(start - 2 * HOUR, start - HOUR)).series.ax).toEqual([]);
    });

    it('shows the newest sample, the speed, and lets a rule see the highest one', async () => {
      const latest = (await get(`/telemetry/latest?deviceId=${d._id}`)).data;
      expect(latest.waves).toEqual({ ax: RATE }); expect(latest.fields.ax).toBeCloseTo(ax[N - 1], 4); expect(latest.fields.ax_peak).toBeCloseTo(2, 2);
      const edge = (await get(`/telemetry/extent?deviceId=${d._id}`)).data;
      expect(edge.step).toBeCloseTo(1000 / RATE, 6); expect(edge.first).toBeCloseTo(start, 1);
      await wait(300);
      expect(JSON.stringify((await get('/alerts')).data)).toContain('Shaking');
    });

    it('stores a repeated block once, joins blocks sent without a start, and reads packed values', async () => {
      const count = () => mongoose.connection.collection('waves').countDocuments({ deviceId: new mongoose.Types.ObjectId(d._id) });
      const before = await count();
      await api('POST', '/telemetry/ingest', { key: d.apiKey, body: { temp: 40, samples: { start, rate: RATE, values: { ax } } } });
      expect(await count()).toBe(before);
      const packed = Buffer.alloc(2000); for (let i = 0; i < 1000; i++) packed.writeInt16LE(i, i * 2);
      const send = () => api('POST', '/telemetry/ingest', { key: d.apiKey, body: { samples: { rate: 1000, values: { iw: { b64: packed.toString('base64'), type: 'i16', scale: 0.5, offset: 1 } } } } });
      const t = Date.now(); await send(); await wait(Math.max(0, 1000 - (Date.now() - t))); await send();
      const { data } = await get(`/telemetry/raw?deviceId=${d._id}&fields=iw&from=${Date.now() - 60_000}&to=${Date.now()}`);
      expect(data.waves.iw.blocks).toHaveLength(2);
      expect(data.waves.iw.blocks[1].t0 - data.waves.iw.blocks[0].t0).toBeCloseTo(1000, 2);
      expect(Buffer.from(data.waves.iw.blocks[0].b64, 'base64').readFloatLE(4 * 999)).toBe(500.5);
    });

    it('takes blocks over TCP and MQTT too, and ignores nonsense', async () => {
      const m = (await api('POST', '/devices', { token: a.accessToken, body: { name: 'Clamp', serialNumber: 'CLAMP-1', protocol: 'mqtt', category: 'energy' } })).data;
      const block = (n: number) => ({ samples: { start: start + n * 5000, rate: 5000, values: { i: Array.from({ length: 20_000 }, (_, k) => Number(Math.sin(k / 16).toFixed(5))) } } });
      mqttSay('/CLAMP-1/data', { api_key: m.apiKey, ...block(0) });
      const socket = net.connect(7953, '127.0.0.1'); socket.write(`${m.apiKey}\n`); await wait(300); socket.write(`${JSON.stringify(block(1))}\n`); await wait(900); socket.end();
      const used = async () => (await get(`/telemetry/raw?deviceId=${m._id}&fields=i&from=${start - 1000}&to=${start + 20_000}`)).data.waves.i?.used;
      expect(await used()).toBe(40_000);
      for (const samples of [{ rate: 0, values: { i: [1] } }, { rate: 100, values: { i: 'x' } }, { rate: 100 }, { rate: 1e9, values: { i: [1] } }, [1, 2]])
        expect((await api('POST', '/telemetry/ingest', { key: m.apiKey, body: { samples } })).status).toBe(200);
      expect(await used()).toBe(40_000);
      expect((await api('POST', '/telemetry/ingest', { key: m.apiKey, body: { samples: 7 } })).status).toBe(200);
      expect((await get(`/telemetry/latest?deviceId=${m._id}`)).data.fields.samples).toBe(7);
      const log = (await get(`/telemetry/ingest-log?deviceId=${d._id}`)).data.data;
      expect(JSON.stringify(log.map((x: any) => x.parsedBody)).length).toBeLessThan(5000);
    });

    it('keeps them inside the workspace, renames them and clears them with the readings', async () => {
      for (const p of ['raw', 'timeseries']) expect((await get(`/telemetry/${p}?deviceId=${d._id}&fields=ax&from=${start}&to=${start + 1000}`, b.accessToken)).status).toBe(404);
      expect((await api('GET', `/telemetry/raw?deviceId=${d._id}&fields=ax`)).status).toBe(401);
      await mongoose.connection.collection('devices').updateOne({ _id: new mongoose.Types.ObjectId(d._id) }, { $set: { 'waves.ax': RATE } });
      const renamed = await api('POST', `/devices/${d._id}/rename-field`, { token: a.accessToken, body: { oldKey: 'ax', newKey: 'axial' } });
      if (renamed.status === 200) expect((await get(`/telemetry/latest?deviceId=${d._id}`)).data.waves).toHaveProperty('axial');
      expect(renamed.status).toBe(200);
      expect((await api('DELETE', `/devices/${d._id}/telemetry`, { token: a.accessToken })).status).toBe(200);
      expect(await mongoose.connection.collection('waves').countDocuments({ deviceId: new mongoose.Types.ObjectId(d._id) })).toBe(0);
      for (const x of (await get('/devices')).data.devices) if (['Motor', 'Clamp'].includes(x.name)) await api('DELETE', `/devices/${x._id}`, { token: a.accessToken });
      for (const r of (await get('/rules')).data.data ?? (await get('/rules')).data) await api('DELETE', `/rules/${r._id}`, { token: a.accessToken });
      await mongoose.connection.collection('alerts').deleteMany({ deviceId: new mongoose.Types.ObjectId(d._id) });
    });
  });

  describe('explore', () => {
    const state = (over = {}) => ({ devices: [device._id], fields: ['level'], runs: [], comparing: false, stacked: false, normalize: false, area: false, span: 3_600_000, ...over });
    it('says where the readings begin and end, only to people of that workspace', async () => {
      const d = (await api('POST', '/devices', { token: a.accessToken, body: { name: 'Extent', category: 'water' } })).data, t0 = Date.now() - 300 * 24 * HOUR;
      const own = await mongoose.connection.collection('devices').findOne({ _id: new mongoose.Types.ObjectId(d._id) });
      await mongoose.connection.collection('devices').updateOne({ _id: own!._id }, { $set: { timestampFormat: 'utc' } });
      await mongoose.connection.collection('telemetries').insertMany([0, 1, 200].map(n => ({ deviceId: own!._id, orgId: own!.orgId, timestamp: new Date(t0 + n * 24 * HOUR), fields: { level: n } })));
      const { data } = await api('GET', `/telemetry/extent?deviceId=${d._id}&around=${t0 + 100 * 24 * HOUR}`, { token: a.accessToken });
      expect(data).toEqual({ first: t0, last: t0 + 200 * 24 * HOUR, before: t0 + 24 * HOUR, after: t0 + 200 * 24 * HOUR, step: expect.any(Number), waves: {} });
      expect((await api('GET', `/telemetry/extent?deviceId=${d._id}`, { token: b.accessToken })).status).toBe(404);
      expect((await api('GET', '/telemetry/extent?deviceId=nope', { token: a.accessToken })).status).toBe(400);
      // Years back, not only the last 400 days.
      const wide = (await api('GET', `/telemetry/timeseries?deviceId=${d._id}&fields=level&from=${Date.now() - 2000 * 24 * HOUR}&to=${Date.now()}`, { token: a.accessToken })).data;
      expect(wide.from).toBeLessThan(Date.now() - 1999 * 24 * HOUR); expect(wide.series.level).toHaveLength(3);
      expect((await api('DELETE', `/devices/${d._id}`, { token: a.accessToken })).status).toBeLessThan(300);
    });
    it('keeps a view private until it is shared, and lets only its owner change it', async () => {
      const made = await api('POST', '/views', { token: a.accessToken, body: { name: ' First batch ', state: state({ secret: 'x', runs: [{ device: device._id, from: 1000, to: 5000, name: 'Batch 1' }, { device: 'bad', from: 1, to: 2 }] }) } });
      expect(made.status).toBe(201);
      expect(made.data).toMatchObject({ name: 'First batch', shared: false, mine: true });
      expect(made.data.state.secret).toBeUndefined(); expect(made.data.state.runs).toHaveLength(1);
      // Someone else in the same workspace.
      const me = await mongoose.connection.collection('users').findOne({ email: 'alice@example.com' });
      const mate = await signUp('mate'); await mongoose.connection.collection('users').updateOne({ email: 'mate@example.com' }, { $set: { orgId: me!.orgId } });
      const token = (await api('POST', '/auth/login', { body: { email: 'mate@example.com', password: PASSWORD } })).data.accessToken ?? mate.accessToken;
      const setup = { open: true, tools: [{ id: 'spectrum', params: { window: 'hann', top: 5, bad: { x: 1 } } }], kinds: { [`${device._id}:level`]: 'level' }, formulas: [{ key: 'f_p', label: 'Power', unit: 'W', expr: 'v * i' }, { key: 'bad.key', expr: '1' }], secret: 1,
        steps: [{ id: 'a1', type: 'low', on: 'level', params: { f: 50, per: 's' }, below: true, x: 1 }, { id: 'a2', type: 'int', on: '~a1', params: {}, set: 'g1' }, { id: 'no way', type: 'low', on: 'level' }, { id: 'a3', type: 'low', on: 'bad.key' }], focus: { from: 1000, to: 2000, x: 1 } };
      expect((await api('PATCH', `/views/${made.data.id}`, { token: a.accessToken, body: { state: state({ analysis: setup }) } })).data.state.analysis).toEqual({
        open: true, auto: false, tools: [{ id: 'spectrum', params: { window: 'hann', top: 5 } }], kinds: setup.kinds, formulas: [setup.formulas[0]],
        steps: [{ id: 'a1', type: 'low', on: 'level', params: { f: 50, per: 's' }, below: true }, { id: 'a2', type: 'int', on: '~a1', params: {}, set: 'g1' }], focus: { from: 1000, to: 2000 },
      });
      const seen = async (t: string) => (await api('GET', '/views', { token: t })).data.data.map((v: any) => v.name);
      expect(await seen(token)).toEqual([]);
      expect((await api('PATCH', `/views/${made.data.id}`, { token: a.accessToken, body: { shared: true } })).data.shared).toBe(true);
      expect(await seen(token)).toEqual(['First batch']);
      expect(await seen(b.accessToken)).toEqual([]); // another workspace never sees it
      for (const t of [token, b.accessToken]) {
        expect((await api('PATCH', `/views/${made.data.id}`, { token: t, body: { name: 'Mine now' } })).status).toBe(404);
        expect((await api('DELETE', `/views/${made.data.id}`, { token: t })).status).toBe(404);
      }
      expect((await api('POST', '/views', { token: a.accessToken, body: { name: 'Empty', state: { devices: [] } } })).status).toBe(400);
      expect((await api('GET', '/views')).status).toBe(401);
      expect((await api('DELETE', `/views/${made.data.id}`, { token: a.accessToken })).status).toBe(200);
      await mongoose.connection.collection('users').deleteOne({ email: 'mate@example.com' });
      await mongoose.connection.collection('organizations').deleteOne({ name: 'mate org' });
    });
  });

  describe('exports and insights', () => {
    let id: string;
    const H = 3_600_000;
    beforeAll(async () => {
      id = (await api('POST', '/devices', { token: a.accessToken, body: { name: '=Export, "me"', category: 'water' } })).data._id;
      const d = await mongoose.connection.collection('devices').findOne({ _id: new mongoose.Types.ObjectId(id) });
      // Stored the way a Nairobi device sends it: local digits marked as UTC.
      const now = Date.now(), docs = Array.from({ length: 40 }, (_, i) => ({ deviceId: d!._id, orgId: d!.orgId, timestamp: new Date(now - (40 - i) * H / 2 + 3 * H), fields: { level: 10 + (i % 4), state: i % 2 ? 'ok' : '=1+1', pump_on: i > 20 }, meta: {} }));
      await mongoose.connection.collection('telemetries').insertMany(docs);
    });
    afterAll(async () => { await api('DELETE', `/devices/${id}`, { token: a.accessToken }); });
    it('exports columns in real time, with text kept', async () => {
      const window = `from=${Date.now() - 24 * H}&to=${Date.now()}`;
      const { status, data } = await api('GET', `/export/device/${id}?${window}`, { token: a.accessToken });
      expect(status).toBe(200);
      expect(data).toMatchObject({ total: 40, bucketMs: 0 });
      expect(Math.abs(data.t[39] - (Date.now() - H / 2))).toBeLessThan(60_000);
      expect(data.fields.map((f: any) => [f.key, f.kind])).toEqual(expect.arrayContaining([['level', 'number'], ['state', 'text'], ['pump_on', 'number']]));
      const csv = (await api('GET', `/export/telemetry-csv?deviceIds=${id}&${window}&tz=Africa/Nairobi`, { token: a.accessToken })).data as string;
      const lines = csv.trim().split('\n');
      expect(lines).toHaveLength(41);
      expect(lines[1].startsWith(`"'=Export, ""me""",`)).toBe(true);
      expect(csv).not.toMatch(/,=1\+1/);
    });
    it('puts a starred parameter first', async () => {
      const get = async () => (await api('GET', `/export/device/${id}?from=${Date.now() - 24 * H}&to=${Date.now()}`, { token: a.accessToken })).data.fields;
      const device = (await api('GET', `/devices/${id}`, { token: a.accessToken })).data, was = device.meta ?? {}, last = (await get()).filter((f: any) => f.kind === 'number').at(-1).key;
      const others = (was.dataSchema?.fields ?? []).filter((f: any) => f.key !== last);
      expect((await api('PATCH', `/devices/${id}`, { token: a.accessToken, body: { meta: { ...was, dataSchema: { fields: [...others, { key: last, type: 'number', main: true }] } } } })).status).toBe(200);
      const now = await get(); expect(now[0]).toMatchObject({ key: last, main: true }); expect(now.filter((f: any) => f.main)).toHaveLength(1);
      await api('PATCH', `/devices/${id}`, { token: a.accessToken, body: { meta: was } });
    });
    it('keeps organisations apart', async () => {
      const token = b.accessToken;
      expect((await api('GET', `/export/device/${id}`, { token })).status).toBe(404);
      expect((await api('GET', `/insights/story?deviceIds=${id}`, { token })).data.headline).toBe('');
      expect(((await api('GET', `/export/telemetry-csv?deviceIds=${id}`, { token })).data as string).trim().split('\n')).toHaveLength(1);
      expect((await api('GET', '/export/telemetry-csv?deviceIds=nope', { token })).status).toBe(400);
    });
    it('tells the story and greets by name without an AI key', async () => {
      const story = (await api('GET', `/insights/story?deviceIds=${id}&from=${Date.now() - 24 * H}&to=${Date.now()}`, { token: a.accessToken })).data;
      expect(story.headline.length).toBeGreaterThan(10);
      expect(JSON.stringify(story)).not.toMatch(/\{\w+\}/);
      await mongoose.connection.collection('users').updateOne({ email: 'bob@example.com' }, { $set: { lastVisitAt: new Date(Date.now() - 9 * 24 * H) } });
      const back = (await api('GET', '/insights/greeting?tz=Africa/Nairobi', { token: b.accessToken })).data;
      expect(back.hello).toMatch(/bob/);
      expect(back.hello).toMatch(/9 days/);
    });
  });

  describe('access', () => {
    it('sends security headers and hides nothing useful in errors', async () => {
      const res = await api('GET', '/devices/not-an-id', { token: a.accessToken });
      expect(res.status).toBe(404);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    });

    it('rejects operator injection and weak passwords', async () => {
      expect((await api('POST', '/auth/login', { body: { email: { $ne: null }, password: { $ne: null } } })).status).toBe(400);
      expect((await api('POST', '/auth/register', { body: { email: 'x@example.com', password: 'demo1234', name: 'x', orgName: 'x' } })).status).toBe(400);
    });

    it('refuses the published password even on an account that still has it', async () => {
      const bcrypt = (await import('bcryptjs')).default;
      const users = mongoose.connection.collection('users');
      const alice = await users.findOne({ email: 'alice@example.com' });
      await users.insertOne({ email: 'old@example.com', name: 'Old', role: 'admin', orgId: alice!.orgId, isActive: true, passwordHash: await bcrypt.hash('demo1234', 4) });
      const res = await api('POST', '/auth/login', { body: { email: 'old@example.com', password: 'demo1234' } });
      expect(res.status).toBe(401);
      expect(res.data.accessToken).toBeUndefined();
    });

    it('keeps organisations apart', async () => {
      const token = b.accessToken;
      expect((await api('GET', `/devices/${device._id}`, { token })).status).toBe(404);
      expect((await api('GET', `/telemetry/timeseries?deviceId=${device._id}&fields=level`, { token })).status).toBe(404);
      expect((await api('POST', '/commands', { token, body: { deviceId: device._id, name: 'open' } })).status).toBe(404);
      expect((await api('POST', '/share', { token, body: { type: 'device', resourceId: device._id } })).status).toBe(404);
    });

    it('ignores fields a client must not set', async () => {
      const other = (await api('GET', '/org', { token: b.accessToken })).data._id;
      const res = await api('PATCH', `/devices/${device._id}`, { token: a.accessToken, body: { name: 'Tank 1', orgId: other, apiKey: 'stolen' } });
      expect(res.data.name).toBe('Tank 1');
      expect(res.data.orgId).toBe(device.orgId);
      expect(res.data.apiKey).toBe(device.apiKey);
    });

    it('does not hand out super_admin, and hides keys from viewers', async () => {
      const token = a.accessToken;
      expect((await api('POST', '/users/invite', { token, body: { email: 'v@example.com', name: 'V', role: 'super_admin' } })).status).toBe(400);
      const invited = (await api('POST', '/users/invite', { token, body: { email: 'v@example.com', name: 'V', role: 'viewer' } })).data;
      const viewer = (await api('POST', '/auth/login', { body: { email: 'v@example.com', password: invited.tempPassword } })).data;
      const seen = await api('GET', `/devices/${device._id}`, { token: viewer.accessToken });
      expect(seen.status).toBe(200);
      expect(seen.data.apiKey).toBeUndefined();
      expect((await api('POST', '/pages', { token: viewer.accessToken, body: { name: 'x' } })).status).toBe(403);
      // Removing someone ends their access now, not when the token expires.
      await api('DELETE', `/users/${invited.id}`, { token });
      expect((await api('GET', '/devices', { token: viewer.accessToken })).status).toBe(401);
    });

    it('rotates refresh tokens and ends a session when an old one is replayed', async () => {
      const first = (await api('POST', '/auth/login', { body: { email: 'bob@example.com', password: PASSWORD } })).data;
      const second = (await api('POST', '/auth/refresh', { body: { refreshToken: first.refreshToken } })).data;
      expect(second.refreshToken).not.toBe(first.refreshToken);
      const third = (await api('POST', '/auth/refresh', { body: { refreshToken: second.refreshToken } })).data;
      expect(third.accessToken).toBeTruthy();
      expect((await api('POST', '/auth/refresh', { body: { refreshToken: first.refreshToken } })).status).toBe(401);
      expect((await api('GET', '/auth/me', { token: third.accessToken })).status).toBe(401);
      // Bob's other session is untouched.
      expect((await api('GET', '/auth/me', { token: b.accessToken })).status).toBe(200);
    });

    it('lets two tabs refresh at the same moment', async () => {
      const s = (await api('POST', '/auth/login', { body: { email: 'bob@example.com', password: PASSWORD } })).data;
      const both = await Promise.all([1, 2].map(() => api('POST', '/auth/refresh', { body: { refreshToken: s.refreshToken } })));
      expect(both.map(r => r.status)).toEqual([200, 200]);
    });
  });

  describe('telemetry', () => {
    const send = (body: unknown, key = device.apiKey) => api('POST', '/telemetry/ingest', { key, body });

    it('charts the whole range with correct times', async () => {
      const now = Date.now();
      const start = now - 6 * HOUR;
      // 4320 readings, one every 5 s, stored as Nairobi digits, with one spike.
      const docs = Array.from({ length: 4320 }, (_, i) => ({
        deviceId: new mongoose.Types.ObjectId(device._id), orgId: new mongoose.Types.ObjectId(device.orgId),
        timestamp: new Date(start + i * 5000 + 3 * HOUR), fields: { level: i === 2000 ? 999 : 10 + i / 1000, on: i % 2 === 0 }, meta: {},
      }));
      await mongoose.connection.collection('telemetries').insertMany(docs);

      const get = (hours: number) => api('GET', `/telemetry/timeseries?deviceId=${device._id}&fields=level,on&points=300&from=${now - hours * HOUR}&to=${now}`, { token: a.accessToken });
      const six = (await get(6)).data;
      expect(six.series.level.length).toBeGreaterThan(150);
      expect(six.series.level.length).toBeLessThanOrEqual(301);
      expect(six.series.level[0][0]).toBeGreaterThanOrEqual(start - 60_000);
      expect(Math.abs(six.series.level.at(-1)[0] - now)).toBeLessThan(3 * 60_000); // the newest data is there
      expect(six.stats.level.max).toBe(999); // a one-sample spike is not averaged away
      expect(six.stats.level.count).toBeGreaterThan(4300);
      expect(six.stats.on.avg).toBeCloseTo(0.5, 1);

      const one = (await get(1)).data;
      expect(one.stats.level.count).toBeGreaterThan(700);
      expect(one.stats.level.count).toBeLessThan(725); // one hour, not four
      expect(one.bucketMs).toBeLessThan(six.bucketMs);

      const legacy = (await api('GET', `/telemetry/series?deviceId=${device._id}&field=level&from=${now - 6 * HOUR}&limit=100`, { token: a.accessToken })).data.data;
      expect(Math.abs(+new Date(legacy.at(-1).ts) - 3 * HOUR - now)).toBeLessThan(10 * 60_000);
    });

    it('ingests, updates the device and masks keys in the log', async () => {
      expect((await send({ temp: '21.5', lat: -6.8, lng: 39.2, api_key: device.apiKey })).status).toBe(200);
      expect((await send('{broken')).status).toBe(400);
      expect((await send({ temp: 1 }, 'wrong')).status).toBe(401);
      const latest = (await api('GET', `/telemetry/latest?deviceId=${device._id}`, { token: a.accessToken })).data;
      expect(latest.fields.temp).toBe(21.5);
      const now = (await api('GET', `/devices/${device._id}`, { token: a.accessToken })).data;
      expect(now.location.lat).toBe(-6.8);
      expect(now.status).toBe('online');
      await new Promise(r => setTimeout(r, 300));
      const entries = (await api('GET', `/telemetry/ingest-log?deviceId=${device._id}`, { token: a.accessToken })).data.data;
      expect(entries.map((e: any) => e.status).sort()).toEqual([200, 400]);
      expect(JSON.stringify(entries)).not.toContain(device.apiKey);
    });

    it('fires threshold rules, zone rules and zones, live', async () => {
      const token = a.accessToken;
      const make = (body: object) => api('POST', '/rules', { token, body: { priority: 'high', isEnabled: true, actions: [{ type: 'alert', config: {} }], ...body } });
      await make({ name: 'Hot', triggerType: 'telemetry', conditions: [{ field: 'temp', operator: 'gt', value: 50 }] });
      await make({ name: 'Empty', triggerType: 'telemetry', conditions: [] });
      const zone = { type: 'circle', center: { lat: -6.8, lng: 39.2 }, radius: 500 };
      await make({ name: 'Left yard', triggerType: 'location', conditions: [{ field: 'location', operator: 'out_zone', value: JSON.stringify(zone) }] });
      expect((await api('POST', '/geofences', { token, body: { name: 'Yard', ...zone, alertOnExit: true } })).status).toBe(201);

      const socket = io(`http://127.0.0.1:${PORT}`, { auth: { token }, transports: ['websocket'] });
      const spy = io(`http://127.0.0.1:${PORT}`, { auth: { token: b.accessToken }, transports: ['websocket'] });
      const live: string[] = []; const leaked: unknown[] = []; let updates = 0;
      socket.on('alert.created', (e: any) => live.push(e.data.title));
      socket.on('telemetry.update', () => { updates++; });
      spy.on('telemetry.update', (e: any) => leaked.push(e));
      await Promise.all([socket, spy].map(s => new Promise(r => s.on('connected', r))));
      socket.emit('subscribe:device', device._id);
      spy.emit('subscribe:device', device._id);
      await new Promise(r => setTimeout(r, 200));

      await send({ temp: 60, lat: -6.8, lng: 39.2 });
      await new Promise(r => setTimeout(r, 300));
      await send({ temp: 60, lat: -6.9, lng: 39.2 });
      await new Promise(r => setTimeout(r, 700));
      socket.close(); spy.close();
      expect(live.sort()).toEqual(['Geofence exited: Yard', 'Hot', 'Left yard']);
      expect(updates).toBe(2);
      expect(leaked).toEqual([]);
    });

    it('accepts readings over the device WebSocket', async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?apiKey=${device.apiKey}`);
      await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
      ws.send(JSON.stringify({ type: 'telemetry', data: { ws_temp: 12 } }));
      await new Promise(r => setTimeout(r, 400));
      ws.close();
      const latest = (await api('GET', `/telemetry/latest?deviceId=${device._id}`, { token: a.accessToken })).data;
      expect(latest.fields.ws_temp).toBe(12);
    });

    it('lets only the owner of a command acknowledge it', async () => {
      const cmd = (await api('POST', '/commands', { token: a.accessToken, body: { deviceId: device._id, name: 'open' } })).data;
      const other = (await api('POST', '/devices', { token: b.accessToken, body: { name: 'Other' } })).data;
      const ack = { commandId: cmd._id, deviceId: device._id, status: 'executed' };
      expect((await api('POST', '/commands/ack', { key: 'anything', body: ack })).status).toBe(401);
      expect((await api('POST', '/commands/ack', { key: other.apiKey, body: ack })).status).toBe(404);
      expect((await api('POST', '/commands/ack', { key: device.apiKey, body: ack })).status).toBe(200);
    });

    it('summarises arrivals for the dashboard', async () => {
      const o = (await api('GET', `/dashboard/overview?from=${Date.now() - HOUR}`, { token: a.accessToken })).data;
      expect(o.devices).toEqual({ total: 1, online: 1, offline: 0 });
      expect(o.messages.total).toBeGreaterThanOrEqual(3);
      expect(o.busiest[0].name).toBe('Tank 1');
      expect(Object.values(o.alerts.active).reduce((x: any, y: any) => x + y, 0)).toBe(3);
      const s = (await api('GET', '/dashboard/telemetry-summary', { token: a.accessToken })).data.data;
      expect(s).toHaveLength(1);
    });
  });

  describe('sharing', () => {
    it('shows only public device details and stops when revoked', async () => {
      const { token } = (await api('POST', '/share', { token: a.accessToken, body: { type: 'device', resourceId: device._id, sections: ['chart'] } })).data;
      const view = await api('GET', `/public/device/${token}`);
      expect(view.status).toBe(200);
      expect(JSON.stringify(view.data)).not.toContain(device.apiKey);
      expect(view.data.device.orgId).toBeUndefined();
      expect((await api('GET', `/public/device/${token}/series?field=level`)).data.data.length).toBeGreaterThan(10);
      await api('DELETE', `/share/${token}`, { token: a.accessToken });
      expect((await api('GET', `/public/device/${token}`)).status).toBe(404);
    });
  });

  describe('demo', () => {
    it('lets many visitors in at the same moment', async () => {
      const codes = await Promise.all(Array.from({ length: 12 }, async () => {
        const { data } = await api('POST', '/auth/demo');
        return (await api('GET', '/auth/me', { token: data.accessToken })).status;
      }));
      expect(codes).toEqual(Array(12).fill(200));
    });

    it('measures device availability for reports', async () => {
      const { data: visitor } = await api('POST', '/auth/demo');
      const to = Date.now();
      const { data } = await api('GET', `/reports/devices?from=${new Date(to - 24 * HOUR).toISOString()}&to=${new Date(to).toISOString()}`, { token: visitor.accessToken });
      expect(data.data).toHaveLength(10);
      for (const d of data.data) { expect(d.availability).toBeGreaterThan(95); expect(d.availability).toBeLessThanOrEqual(100); expect(d.readings).toBeGreaterThan(0); }
      const { data: other } = await api('GET', '/reports/devices', { token: a.accessToken });
      expect(other.data.every((d: any) => !data.data.some((x: any) => x._id === d._id))).toBe(true);
    });

    it('is current, complete and read-only', async () => {
      const { accessToken: token } = (await api('POST', '/auth/demo')).data;
      const { devices } = (await api('GET', '/devices?limit=50', { token })).data;
      expect(devices).toHaveLength(10);
      expect(devices.every((d: any) => d.status === 'online' && !d.apiKey)).toBe(true);
      for (const [hours, min] of [[1, 20], [24, 250], [24 * 7, 200]]) {
        const s = (await api('GET', `/telemetry/timeseries?deviceId=${devices.find((d: any) => d.name.includes('Solar'))._id}&fields=battery&from=${Date.now() - hours * HOUR}`, { token })).data;
        expect(s.series.battery.length, `${hours}h`).toBeGreaterThanOrEqual(min);
        expect(Date.now() - s.lastDataAt).toBeLessThan(5 * 60_000);
      }
      const blocked = await api('PATCH', `/devices/${devices[0]._id}`, { token, body: { name: 'x' } });
      expect(blocked.status).toBe(403);
      expect(blocked.data.demo).toBe(true);
      expect((await api('GET', '/alerts', { token })).data.total).toBeGreaterThan(0);

      const cmd = (await api('POST', '/commands', { token, body: { deviceId: devices[0]._id, name: 'restart' } })).data;
      await new Promise(r => setTimeout(r, 2800));
      const list = (await api('GET', `/commands?deviceId=${devices[0]._id}`, { token })).data.data;
      expect(list.find((c: any) => c._id === cmd._id).status).toBe('executed');
      const login = await api('POST', '/auth/login', { body: { email: 'demo@orion.io', password: 'orion-demo' } });
      expect(login.status).toBe(200);
    });
  });

  describe('overseer', () => {
    it('is invisible unless both the role and the server list agree', async () => {
      const users = mongoose.connection.collection('users');
      const boss = await signUp('boss');
      expect((await api('GET', '/platform/overview', { token: boss.accessToken })).status).toBe(404); // listed, no role
      await users.updateOne({ email: 'alice@example.com' }, { $set: { role: 'super_admin' } });
      const alice = (await api('POST', '/auth/login', { body: { email: 'alice@example.com', password: PASSWORD } })).data;
      expect((await api('GET', '/platform/overview', { token: alice.accessToken })).status).toBe(404); // role, not listed
      await users.updateOne({ email: 'boss@example.com' }, { $set: { role: 'super_admin' } });

      const { accessToken: token } = (await api('POST', '/auth/login', { body: { email: 'boss@example.com', password: PASSWORD } })).data;
      const o = (await api('GET', '/platform/overview', { token })).data;
      expect(o.orgs).toBe(4);
      expect(o.messages24h).toBeGreaterThan(1000);
      const devices = await api('GET', '/platform/devices?search=tank', { token });
      expect(devices.data.data[0].orgName).toBe('alice org');
      expect(JSON.stringify(devices.data)).not.toContain('dev_');
      const people = await api('GET', '/platform/users', { token });
      expect(JSON.stringify(people.data)).not.toMatch(/passwordHash|sessions/);

      const org = (await api('GET', '/platform/orgs?search=bob', { token })).data.data[0];
      expect((await api('PATCH', `/platform/orgs/${org._id}`, { token, body: { suspended: true } })).status).toBe(200);
      expect((await api('GET', '/devices', { token: b.accessToken })).status).toBe(401);
      expect((await api('POST', '/auth/login', { body: { email: 'bob@example.com', password: PASSWORD } })).status).toBe(401);
      expect((await api('GET', '/platform/audit', { token })).data.data[0].action).toBe('org.suspend');
    });
  });

  describe('in the field', () => {
    let token: string;
    const add = async (name: string, extra: object = {}) => (await api('POST', '/devices', { token, body: { name, ...extra } })).data;
    const send = (d: any, body: object) => api('POST', '/telemetry/ingest', { key: d.apiKey, body });
    const alerts = async () => (await api('GET', '/alerts', { token })).data.data as any[];
    const command = async (d: any, name = 'start') => (await api('POST', '/commands', { token, body: { deviceId: d._id, name } })).data;
    const statusOf = async (d: any, id: string) => (await api('GET', `/commands?deviceId=${d._id}`, { token })).data.data.find((c: any) => c._id === id).status;
    const connect = async (d: any) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?apiKey=${d.apiKey}`);
      const got: any[] = [];
      ws.on('message', m => got.push(JSON.parse(m.toString())));
      const closed = new Promise<number>(r => ws.on('close', r));
      await new Promise((ok, no) => { ws.on('open', ok); ws.on('error', no); });
      return { ws, got, closed };
    };
    beforeAll(async () => { token = (await signUp('carol')).accessToken; });

    it('lets one device raise an alarm while another is in its quiet period', async () => {
      const [one, two] = [await add('Pump 1'), await add('Pump 2')];
      await api('POST', '/rules', { token, body: { name: 'Hot', triggerType: 'telemetry', priority: 'high', cooldownSeconds: 300, conditions: [{ field: 'temp', operator: 'gt', value: 50 }], actions: [{ type: 'alert', config: {} }] } });
      await send(one, { temp: 80 }); await wait(150);
      await send(one, { temp: 81 }); await wait(150);
      await Promise.all([send(two, { temp: 90 }), send(two, { temp: 91 })]); await wait(300);
      const hot = (await alerts()).filter(x => x.title === 'Hot');
      expect(hot.filter(x => String(x.deviceId?._id ?? x.deviceId) === one._id)).toHaveLength(1);
      expect(hot.filter(x => String(x.deviceId?._id ?? x.deviceId) === two._id)).toHaveLength(1);
    });

    it('notices a zone crossing by the position on record, and ignores old positions', async () => {
      const truck = await add('Truck', { timestampFormat: 'utc' });
      const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
      await send(truck, { lat: -6.8, lng: 39.2, timestamp: at(10) });
      // Nothing is remembered about this zone: the same situation as after a server restart.
      await api('POST', '/geofences', { token, body: { name: 'Depot', type: 'circle', center: { lat: -6.8, lng: 39.2 }, radius: 500, alertOnEnter: true, alertOnExit: true } });
      await send(truck, { lat: -6.9, lng: 39.2, timestamp: at(5) }); await wait(300);
      await send(truck, { lat: -6.8, lng: 39.2, timestamp: at(8) }); await wait(300); // a late upload
      expect((await alerts()).filter(x => /Depot/.test(x.title)).map(x => x.title)).toEqual(['Geofence exited: Depot']);
    });

    it('keeps commands for polling devices while MQTT is on', async () => {
      const valve = await add('Valve', { protocol: 'http' });
      const cmd = await command(valve, 'open');
      await wait(300);
      const { commands } = (await api('GET', '/commands/pending', { key: valve.apiKey })).data;
      expect(commands.map((c: any) => c._id)).toEqual([cmd._id]);
    });

    it('sends MQTT commands, and only to MQTT devices marks them sent', async () => {
      const gate = await add('Gate', { protocol: 'mqtt', serialNumber: 'GATE-7' });
      const cmd = await command(gate, 'open');
      await wait(300);
      expect(published.filter(p => p.topic === '/GATE-7/commands').map(p => p.body.commandId)).toEqual([cmd._id]);
      expect(await statusOf(gate, cmd._id)).toBe('sent');
      mqttSay('/GATE-7/data', { api_key: 'wrong', temp: 1 });
      mqttSay('/GATE-7/data', { api_key: gate.apiKey, temp: 33 });
      await wait(300);
      expect((await api('GET', `/telemetry/latest?deviceId=${gate._id}`, { token })).data.fields.temp).toBe(33);
    });

    it('delivers waiting commands when a device connects, and drops ones that are too old', async () => {
      const motor = await add('Motor', { protocol: 'websocket' });
      const stale = await command(motor, 'start');
      const fresh = await command(motor, 'stop');
      await mongoose.connection.collection('commands').updateOne({ _id: new mongoose.Types.ObjectId(stale._id) }, { $set: { createdAt: new Date(Date.now() - 40 * 24 * HOUR) } });
      const { ws, got } = await connect(motor);
      await wait(400);
      ws.close();
      expect(got.filter(m => m.type === 'command').map(m => m.commandId)).toEqual([fresh._id]);
      expect(await statusOf(motor, stale._id)).toBe('timeout');
      expect(await statusOf(motor, fresh._id)).toBe('sent');
    });

    it('does not let a late message undo a finished command', async () => {
      const lamp = await add('Lamp');
      const cmd = await command(lamp, 'on');
      const ack = (status: string) => api('POST', '/commands/ack', { key: lamp.apiKey, body: { commandId: cmd._id, status } });
      expect((await ack('executed')).status).toBe(200);
      await ack('acknowledged');
      expect(await statusOf(lamp, cmd._id)).toBe('executed');
    });

    it('cuts off an open connection when the device key is replaced', async () => {
      const probe = await add('Probe');
      const { ws, closed } = await connect(probe);
      ws.send(JSON.stringify({ type: 'telemetry', data: { temp: 1 } })); await wait(300);
      await api('POST', `/devices/${probe._id}/regenerate-key`, { token, body: {} });
      ws.send(JSON.stringify({ type: 'telemetry', data: { temp: 99 } }));
      expect(await Promise.race([closed, wait(1500)])).toBe(4003);
      expect((await api('GET', `/telemetry/latest?deviceId=${probe._id}`, { token })).data.fields.temp).toBe(1);
    });

    it('offers firmware only to the hardware it was built for, and counts real installs', async () => {
      const make = (name: string, category: string) => add(name, { category, serialNumber: name });
      const [t1, t2, pump] = [await make('TR-1', 'tracker'), await make('TR-2', 'tracker'), await make('PU-1', 'pump')];
      const check = async (d: any, version: string) => (await api('GET', `/ota/check?serialNumber=${d.serialNumber}&version=${version}`, { key: d.apiKey })).data;
      const fw = (await api('POST', '/firmware', { token, body: { name: 'Tracker', version: '2.10.0', category: 'tracker', fileUrl: 'https://files.example.com/t.bin' } })).data;
      const empty = (await api('POST', '/firmware', { token, body: { name: 'No file', version: '9.0.0', category: 'tracker' } })).data;
      expect((await check(t1, '2.9.0')).update).toBe(false); // uploaded is not deployed
      expect((await api('POST', '/ota-jobs', { token, body: { firmwareId: empty._id } })).status).toBe(400);
      expect((await api('POST', '/ota-jobs', { token, body: { firmwareId: fw._id, deviceIds: [pump._id] } })).status).toBe(400);

      // One device first, then everyone.
      expect((await api('POST', '/ota-jobs', { token, body: { firmwareId: fw._id, deviceIds: [t1._id] } })).status).toBe(201);
      expect(await check(t1, '2.9.0')).toMatchObject({ update: true, version: '2.10.0', url: 'https://files.example.com/t.bin' });
      expect((await check(t2, '2.9.0')).update).toBe(false);
      const all = (await api('POST', '/ota-jobs', { token, body: { name: 'All', firmwareId: fw._id } })).data;
      expect((await check(t2, '2.9.0')).update).toBe(true);
      expect((await check(pump, '1.0.0')).update).toBe(false);

      const job = async () => (await api('GET', '/ota-jobs', { token })).data.data.find((j: any) => j._id === all._id);
      expect(await job()).toMatchObject({ progress: 0, total: 2, status: 'pending' });
      expect((await check(t1, '2.10.0')).update).toBe(false);
      expect(await job()).toMatchObject({ progress: 1, total: 2, status: 'in_progress' });
      await api('POST', `/ota-jobs/${all._id}/stop`, { token, body: {} });
      expect((await check(t2, '2.9.0')).update).toBe(false);
      expect((await job()).status).toBe('stopped');
    });

    it('talks to TCP devices: key first, waiting and new commands, answers, and a revoked key', async () => {
      const d = await add('Meter', { protocol: 'tcp' });
      const waiting = await command(d, 'waiting');
      const open = () => {
        const socket = net.connect(7953, '127.0.0.1');
        const seen = { text: '' };
        socket.on('data', x => { seen.text += x; });
        socket.on('error', () => {});
        return { socket, seen, closed: new Promise(r => socket.on('close', () => r('closed'))) };
      };
      const stranger = open();
      stranger.socket.write('not-a-key\n{"temp":5}\n');
      expect(await Promise.race([stranger.closed, wait(2000)])).toBe('closed');
      expect(stranger.seen.text).toContain('ERR:invalid_key');

      const { socket, seen, closed } = open();
      socket.write(`${d.apiKey}\n{"te`); await wait(100); socket.write('mp":21}\n'); await wait(500); // a reading split over two packets
      expect(seen.text).toMatch(/^OK\n/);
      expect(seen.text).toContain(`CMD:${waiting._id}:{"name":"waiting"`);
      expect((await api('GET', `/telemetry/latest?deviceId=${d._id}`, { token })).data.fields.temp).toBe(21);
      const live = await command(d, 'live'); await wait(300);
      expect(seen.text).toContain(`CMD:${live._id}:`);
      expect(await statusOf(d, live._id)).toBe('sent');
      socket.write(`ACK:${live._id}:executed\n`); await wait(300);
      expect(await statusOf(d, live._id)).toBe('executed');

      await api('POST', `/devices/${d._id}/regenerate-key`, { token, body: {} });
      expect(await Promise.race([closed, wait(1500)])).toBe('closed');
    });

    it('takes readings over UDP and CoAP, and refuses a wrong key', async () => {
      const d = await add('Buoy');
      const latest = async () => (await api('GET', `/telemetry/latest?deviceId=${d._id}`, { token })).data.fields ?? {};
      const udp = dgram.createSocket('udp4');
      udp.send('wrong|{"level":9}', 7954, '127.0.0.1'); udp.send(`${d.apiKey}|{"level":3}`, 7954, '127.0.0.1'); await wait(500); udp.close();
      expect((await latest()).level).toBe(3);

      const post = (key: string) => new Promise<string>((ok, no) => {
        const req = coap.request({ host: '127.0.0.1', port: 7955, method: 'POST', pathname: '/telemetry', query: `apiKey=${key}` });
        req.on('response', (res: any) => ok(res.code)); req.on('error', no); req.end('{"salt":7}');
      });
      expect(await post('wrong')).toBe('4.03');
      expect(await post(d.apiKey)).toBe('2.04');
      expect((await latest()).salt).toBe(7);
    });

    it('says so on the rule when a message could not go out', async () => {
      const d = await add('Freezer');
      const rule = (await api('POST', '/rules', { token, body: { name: 'Thaw', triggerType: 'telemetry', deviceIds: [d._id], conditions: [{ field: 'ice', operator: 'lt', value: 1 }], actions: [{ type: 'email', config: { to: 'x@example.com' } }, { type: 'alert', config: { title: '', message: '' } }] } })).data;
      await send(d, { ice: 0 }); await wait(400);
      const now = (await api('GET', `/rules/${rule._id}`, { token })).data;
      expect(now.lastError).toBe('email: not set up on this server');
      expect(now.firedAt).toBeUndefined();
      expect((await alerts()).find(x => x.title === 'Thaw')?.message).toBe('Freezer: ice is 0'); // the other action still ran
    });
  });
});
