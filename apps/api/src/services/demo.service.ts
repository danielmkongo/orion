import bcrypt from 'bcryptjs';
import { nanoid } from 'nanoid';
import { Types } from 'mongoose';
import { config } from '../config/index.js';
import { Alert } from '../models/Alert.js';
import { Command } from '../models/Command.js';
import { Device } from '../models/Device.js';
import { Geofence } from '../models/Geofence.js';
import { Organization } from '../models/Organization.js';
import { Page } from '../models/Page.js';
import { Rule } from '../models/Rule.js';
import { Telemetry } from '../models/Telemetry.js';
import { User } from '../models/User.js';
import { commandBus } from './command-bus.js';
import { commandService } from './command.service.js';
import { realtimeService } from './realtime.service.js';

/**
 * The public demo.
 *
 * Readings are a function of time, not stored fixtures: whenever the server runs it fills whatever is
 * missing up to now and then keeps adding points. The demo is therefore current on any day somebody
 * opens it, including after the server was off for a week.
 *
 * It only ever touches the organisation flagged `isDemo`.
 */
const MIN = 60_000;
const DAY = 86_400_000;
const LIVE_EVERY = 2 * MIN;
const BACKFILL_EVERY = 10 * MIN;
const HISTORY = 14 * DAY;
const TZ_HOURS = 3; // Dar es Salaam

interface Field { key: string; label: string; unit?: string }
interface Kind {
  /** Buttons on the Control page; the simulated device answers them. */
  commands?: object[];
  category: string; fields: Field[]; read: (t: number, seed: number) => Record<string, number> }

/** Repeatable pseudo-random number in 0..1 for a point in time. */
function noise(seed: number, t: number): number {
  const x = Math.sin(seed * 127.1 + t * 311.7) * 43758.5453;
  return x - Math.floor(x);
}
/** Slow, smooth variation in -1..1 with the given period. */
function drift(seed: number, t: number, period: number): number {
  const p = t / period;
  const i = Math.floor(p);
  const f = p - i;
  const s = f * f * (3 - 2 * f);
  return (noise(seed, i % 100_000) * (1 - s) + noise(seed, (i + 1) % 100_000) * s) * 2 - 1;
}
const localHour = (t: number) => ((t / 3_600_000 + TZ_HOURS) % 24 + 24) % 24;
/** 0 at night, 1 at solar noon. */
const sun = (t: number) => Math.max(0, Math.sin(((localHour(t) - 6) / 12) * Math.PI));
const jitter = (seed: number, t: number, amp: number) => (noise(seed, (t / 1000) % 1_000_000) - 0.5) * 2 * amp;
const r = (v: number, dp = 1) => Number(v.toFixed(dp));

const KINDS: Record<string, Kind> = {
  climate: {
    category: 'environmental',
    fields: [
      { key: 'temperature', label: 'Air temperature', unit: '°C' }, { key: 'humidity', label: 'Humidity', unit: '%' },
      { key: 'pressure', label: 'Air pressure', unit: 'hPa' }, { key: 'pm25', label: 'Fine dust PM2.5', unit: 'µg/m³' }, { key: 'co2', label: 'CO₂', unit: 'ppm' },
    ],
    read: (t, s) => {
      const heat = Math.max(0, Math.sin(((localHour(t) - 8) / 14) * Math.PI));
      const temperature = 24.5 + heat * 7 + drift(s, t, 9 * 3_600_000) * 1.6 + jitter(s, t, 0.25);
      const rush = Math.exp(-((localHour(t) - 8) ** 2) / 3) + Math.exp(-((localHour(t) - 18) ** 2) / 4);
      return {
        temperature: r(temperature), humidity: r(Math.min(98, 86 - heat * 26 - drift(s, t, 9 * 3_600_000) * 5 + jitter(s + 1, t, 1))),
        pressure: r(1011 + drift(s + 2, t, 20 * 3_600_000) * 4 + jitter(s, t, 0.15)),
        pm25: r(Math.max(3, 16 + rush * 32 + drift(s + 3, t, 5 * 3_600_000) * 8 + jitter(s + 4, t, 3))),
        co2: Math.round(420 + rush * 210 + drift(s + 5, t, 4 * 3_600_000) * 40 + jitter(s + 6, t, 9)),
      };
    },
  },
  grid: {
    category: 'energy',
    fields: [
      { key: 'power', label: 'Power', unit: 'kW' }, { key: 'voltage', label: 'Voltage', unit: 'V' },
      { key: 'current', label: 'Current', unit: 'A' }, { key: 'frequency', label: 'Frequency', unit: 'Hz' }, { key: 'power_factor', label: 'Power factor' },
    ],
    read: (t, s) => {
      const h = localHour(t);
      const demand = 0.35 + 0.35 * Math.exp(-((h - 12) ** 2) / 18) + 0.6 * Math.exp(-((h - 20) ** 2) / 5);
      const power = Math.max(4, demand * 78 + drift(s, t, 2 * 3_600_000) * 7 + jitter(s, t, 2));
      const voltage = 233 - demand * 11 + jitter(s + 1, t, 1.2);
      const pf = Math.min(0.99, 0.94 + drift(s + 2, t, 6 * 3_600_000) * 0.03);
      return { power: r(power), voltage: r(voltage), current: r((power * 1000) / (voltage * 3 * pf)), frequency: r(50 + drift(s + 3, t, 40 * MIN) * 0.12 + jitter(s, t, 0.02), 2), power_factor: r(pf, 2) };
    },
  },
  solar: {
    category: 'energy',
    fields: [
      { key: 'solar_power', label: 'Solar output', unit: 'kW' }, { key: 'irradiance', label: 'Sunlight', unit: 'W/m²' },
      { key: 'battery', label: 'Battery', unit: '%' }, { key: 'panel_temp', label: 'Panel temperature', unit: '°C' },
    ],
    read: (t, s) => {
      const cloud = Math.max(0, drift(s, t, 50 * MIN)) * 0.65;
      const light = sun(t) * (1 - cloud);
      const h = localHour(t);
      const charge = h < 6 ? 62 - h * 5 : h < 17 ? 32 + (h - 6) * 5.8 : 96 - (h - 17) * 4.8;
      return { solar_power: r(light * 48, 2), irradiance: Math.round(light * 980), battery: r(Math.max(12, Math.min(100, charge + drift(s + 1, t, DAY) * 4))), panel_temp: r(25 + light * 31 + jitter(s, t, 0.6)) };
    },
  },
  water: {
    category: 'water',
    fields: [
      { key: 'level', label: 'Water level', unit: 'cm' }, { key: 'flow', label: 'Flow', unit: 'L/min' },
      { key: 'ph', label: 'pH' }, { key: 'turbidity', label: 'Turbidity', unit: 'NTU' },
    ],
    read: (t, s) => {
      const surge = Math.max(0, drift(s, t, 30 * 3_600_000)) ** 3;
      return { level: r(118 + surge * 95 + Math.sin(t / 7_116_000) * 9 + jitter(s, t, 0.8)), flow: r(40 + surge * 130 + jitter(s + 1, t, 3)), ph: r(7.2 + drift(s + 2, t, 15 * 3_600_000) * 0.35, 2), turbidity: r(6 + surge * 46 + jitter(s + 3, t, 0.9)) };
    },
  },
  pump: {
    category: 'pump',
    commands: [
      { name: 'start', label: 'Start pump', type: 'action' }, { name: 'stop', label: 'Stop pump', type: 'action' },
      { name: 'speed', label: 'Motor speed', type: 'number', min: 20, max: 100, step: 5, unit: '%' },
      { name: 'mode', label: 'Mode', type: 'enum', values: ['automatic', 'manual', 'night'] },
    ],
    fields: [
      { key: 'running', label: 'Running' }, { key: 'pressure', label: 'Pressure', unit: 'bar' },
      { key: 'flow', label: 'Flow', unit: 'L/min' }, { key: 'motor_temp', label: 'Motor temperature', unit: '°C' }, { key: 'vibration', label: 'Vibration', unit: 'mm/s' },
    ],
    read: (t, s) => {
      const cycle = (t % (3 * 3_600_000)) / (3 * 3_600_000);
      const on = cycle < 0.6;
      const warm = on ? Math.min(1, cycle / 0.15) : Math.max(0, 1 - (cycle - 0.6) / 0.25);
      return { running: on ? 1 : 0, pressure: r(on ? 4.3 + jitter(s, t, 0.12) : 1.1 + jitter(s, t, 0.03), 2), flow: r(on ? 92 + drift(s, t, 40 * MIN) * 8 + jitter(s, t, 2) : 0), motor_temp: r(31 + warm * 30 + jitter(s + 1, t, 0.5)), vibration: r(on ? 1.9 + Math.max(0, drift(s + 2, t, 2 * DAY)) * 2.4 + jitter(s + 3, t, 0.2) : 0.1, 2) };
    },
  },
  gateway: {
    category: 'gateway',
    commands: [
      { name: 'restart', label: 'Restart', type: 'action' }, { name: 'led', label: 'Status light', type: 'boolean' },
      { name: 'interval', label: 'Report every', type: 'number', min: 10, max: 600, step: 10, unit: 's' },
    ],
    fields: [{ key: 'connected_devices', label: 'Connected devices' }, { key: 'cpu', label: 'Processor load', unit: '%' }, { key: 'memory', label: 'Memory', unit: '%' }, { key: 'rssi', label: 'Signal', unit: 'dBm' }],
    read: (t, s) => ({ connected_devices: Math.round(24 + drift(s, t, 3 * 3_600_000) * 5), cpu: r(27 + Math.abs(drift(s + 1, t, 25 * MIN)) * 38 + jitter(s, t, 3)), memory: r(48 + ((t / DAY) % 1) * 14 + jitter(s + 2, t, 0.6)), rssi: Math.round(-66 + drift(s + 3, t, 2 * 3_600_000) * 9 + jitter(s, t, 2)) }),
  },
  tracker: {
    category: 'tracker',
    commands: [
      { name: 'locate', label: 'Report position now', type: 'action' }, { name: 'immobilise', label: 'Block the engine', type: 'boolean' },
    ],
    fields: [{ key: 'speed', label: 'Speed', unit: 'km/h' }, { key: 'heading', label: 'Heading', unit: '°' }, { key: 'fuel', label: 'Fuel', unit: '%' }, { key: 'engine_temp', label: 'Engine temperature', unit: '°C' }],
    read: () => ({}),
  },
};

type LatLng = [number, number];
/** Main roads around Dar es Salaam, driven back and forth. */
const ROUTES: Record<string, LatLng[]> = {
  port: [[-6.8235, 39.2895], [-6.8278, 39.2741], [-6.8322, 39.2592], [-6.8398, 39.2421], [-6.8466, 39.2247], [-6.8542, 39.2069], [-6.8606, 39.1893], [-6.8659, 39.1704]],
  coast: [[-6.8161, 39.2894], [-6.8009, 39.2816], [-6.7843, 39.2741], [-6.7709, 39.2611], [-6.7571, 39.2472], [-6.7392, 39.2313], [-6.7198, 39.2224], [-6.6996, 39.2173]],
  city: [[-6.7924, 39.2083], [-6.7961, 39.2226], [-6.8007, 39.2383], [-6.8068, 39.2517], [-6.8122, 39.2674], [-6.8163, 39.2803]],
};

function drive(route: LatLng[], t: number, seed: number) {
  const legs = route.slice(1).map((b, i) => {
    const a = route[i];
    return Math.hypot((b[0] - a[0]) * 110_574, (b[1] - a[1]) * 111_320 * Math.cos((a[0] * Math.PI) / 180));
  });
  const length = legs.reduce((x, y) => x + y, 0);
  const at = (time: number) => {
    // One round trip, with a stop at each end.
    const trip = 75 * MIN + seed * 7 * MIN;
    const p = (((time + seed * 17 * MIN) % trip) + trip) % trip / trip;
    const ease = (x: number) => (x < 0.08 ? 0 : x > 0.92 ? 1 : (x - 0.08) / 0.84);
    const back = p > 0.5;
    let d = (back ? 1 - ease((p - 0.5) * 2) : ease(p * 2)) * length;
    let i = 0;
    while (i < legs.length - 1 && d > legs[i]) d -= legs[i++];
    const f = Math.min(1, d / legs[i]);
    const [a, b] = [route[i], route[i + 1]];
    return { lat: a[0] + (b[0] - a[0]) * f, lng: a[1] + (b[1] - a[1]) * f, back, a, b, moving: ease(p * 2 % 1) > 0 && ease(p * 2 % 1) < 1 };
  };
  const h = localHour(t);
  const working = h >= 6 && h < 21;
  const pos = at(working ? t : t - ((h - 21 + 24) % 24) * 3_600_000); // parked where the shift ended
  const [from, to] = pos.back ? [pos.b, pos.a] : [pos.a, pos.b];
  const heading = (Math.atan2((to[1] - from[1]) * Math.cos((from[0] * Math.PI) / 180), to[0] - from[0]) * 180) / Math.PI;
  const moving = working && pos.moving;
  const speed = moving ? Math.max(5, 38 + drift(seed, t, 6 * MIN) * 19 + jitter(seed, t, 3)) : 0;
  return {
    fields: { speed: r(speed), heading: Math.round((heading + 360) % 360), fuel: r(92 - (((t / DAY + seed * 0.4) % 3) / 3) * 70), engine_temp: r(moving ? 86 + drift(seed, t, 30 * MIN) * 5 : 34) } as Record<string, number>,
    location: { lat: r(pos.lat, 6), lng: r(pos.lng, 6), speed: r(speed), heading: Math.round((heading + 360) % 360) },
  };
}

const DEVICES: Array<{ serial: string; name: string; kind: keyof typeof KINDS; protocol: string; at: LatLng; route?: string; about: string; tags: string[] }> = [
  { serial: 'DEMO-TRK-1', name: 'Delivery Truck 01', kind: 'tracker', protocol: 'mqtt', at: [-6.8235, 39.2895], route: 'port', about: 'Runs between the port and the Pugu Road depot.', tags: ['fleet'] },
  { serial: 'DEMO-TRK-2', name: 'Cargo Van 02', kind: 'tracker', protocol: 'mqtt', at: [-6.8161, 39.2894], route: 'coast', about: 'Coastal deliveries up to Mbezi Beach.', tags: ['fleet'] },
  { serial: 'DEMO-TRK-3', name: 'Service Vehicle 03', kind: 'tracker', protocol: 'mqtt', at: [-6.7924, 39.2083], route: 'city', about: 'Field technicians, city centre.', tags: ['fleet'] },
  { serial: 'DEMO-AIR-1', name: 'Kariakoo Air Quality', kind: 'climate', protocol: 'http', at: [-6.8181, 39.2741], about: 'Street-level air quality next to the market.', tags: ['air', 'city'] },
  { serial: 'DEMO-AIR-2', name: 'Harbour Weather Station', kind: 'climate', protocol: 'http', at: [-6.8262, 39.2961], about: 'Weather at the harbour entrance.', tags: ['air', 'port'] },
  { serial: 'DEMO-NRG-1', name: 'Mikocheni Grid Meter', kind: 'grid', protocol: 'mqtt', at: [-6.7634, 39.2472], about: 'Three-phase meter on the Mikocheni feeder.', tags: ['energy', 'grid'] },
  { serial: 'DEMO-SOL-1', name: 'Ubungo Solar Array', kind: 'solar', protocol: 'http', at: [-6.7889, 39.2051], about: '50 kW rooftop array with battery storage.', tags: ['energy', 'solar'] },
  { serial: 'DEMO-WTR-1', name: 'Msimbazi River Gauge', kind: 'water', protocol: 'coap', at: [-6.8089, 39.2603], about: 'Flood early-warning gauge at the bridge.', tags: ['water', 'flood'] },
  { serial: 'DEMO-PMP-1', name: 'Mwananyamala Pump Station', kind: 'pump', protocol: 'mqtt', at: [-6.7834, 39.2525], about: 'Boosts supply to the upper reservoir.', tags: ['water', 'pump'] },
  { serial: 'DEMO-GTW-1', name: 'Tegeta Gateway', kind: 'gateway', protocol: 'websocket', at: [-6.6712, 39.2014], about: 'Collects readings from local wireless sensors.', tags: ['network'] },
];

interface Live { id: Types.ObjectId; name: string; spec: typeof DEVICES[number]; seed: number }

export function demoReading(serial: string, t: number): { fields: Record<string, number>; location?: object } {
  const index = DEVICES.findIndex(d => d.serial === serial);
  const spec = DEVICES[index];
  if (spec.route) return drive(ROUTES[spec.route], t, index + 1);
  return { fields: KINDS[spec.kind].read(t, (index + 1) * 13), location: undefined };
}

class DemoService {
  private orgId!: Types.ObjectId;
  private userId!: Types.ObjectId;
  private devices: Live[] = [];
  private timer?: NodeJS.Timeout;
  private busy = false;

  async start(): Promise<void> {
    if (!config.demo.enabled) return;
    await this.ensureAccount();
    await this.ensureDevices();
    await this.ensureExtras();
    commandBus.on('command.created', ({ deviceId, command }: any) => this.answer(deviceId, command));
    await this.tick();
    this.timer = setInterval(() => { this.tick().catch(err => console.error('[demo]', err.message)); }, LIVE_EVERY);
    this.timer.unref();
    console.log(`🎬 Live demo ready: ${config.demo.email}`);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async ensureAccount(): Promise<void> {
    let org = await Organization.findOne({ isDemo: true });
    org ??= await Organization.create({ name: 'Orion Live Demo', slug: `orion-demo-${nanoid(6).toLowerCase()}`, plan: 'pro', isDemo: true });
    this.orgId = org._id as Types.ObjectId;

    const existing = await User.findOne({ email: config.demo.email }).select('+passwordHash');
    if (existing && String(existing.orgId) !== String(this.orgId)) {
      throw new Error(`DEMO_EMAIL ${config.demo.email} already belongs to a real account`);
    }
    const samePassword = existing && await bcrypt.compare(config.demo.password, existing.passwordHash);
    const user = existing ?? new User({ email: config.demo.email, name: 'Demo Visitor', role: 'operator', orgId: this.orgId });
    if (!samePassword) user.passwordHash = await bcrypt.hash(config.demo.password, 12);
    user.role = 'operator';
    user.isActive = true;
    await user.save();
    this.userId = user._id as Types.ObjectId;
  }

  private async ensureDevices(): Promise<void> {
    this.devices = [];
    for (const [i, spec] of DEVICES.entries()) {
      const kind = KINDS[spec.kind];
      const device = await Device.findOneAndUpdate(
        { orgId: this.orgId, serialNumber: spec.serial },
        {
          $set: {
            name: spec.name, description: spec.about, category: kind.category, protocol: spec.protocol, tags: spec.tags,
            timezone: 'Africa/Dar_es_Salaam', timestampFormat: 'utc', firmwareVersion: '3.2.0',
            'meta.dataSchema': { fields: kind.fields.map(f => ({ ...f, type: 'number', chartType: 'area' })) },
            'meta.commands': kind.commands ?? [],
          },
          $setOnInsert: { apiKey: `dev_${nanoid(32)}`, location: { lat: spec.at[0], lng: spec.at[1], timestamp: new Date() }, firstSeenAt: new Date() },
        },
        { upsert: true, new: true },
      );
      this.devices.push({ id: device._id as Types.ObjectId, name: spec.name, spec, seed: i + 1 });
    }
  }

  private async ensureExtras(): Promise<void> {
    const orgId = this.orgId;
    const byserial = (s: string) => this.devices.find(d => d.spec.serial === s)!.id;
    if (!(await Geofence.exists({ orgId }))) {
      await Geofence.create([
        { orgId, name: 'Port area', type: 'circle', center: { lat: -6.8245, lng: 39.288 }, radius: 1300, color: '#FF5B1F', alertOnEnter: true, alertOnExit: true },
        { orgId, name: 'City centre', type: 'polygon', coordinates: [{ lat: -6.806, lng: 39.268 }, { lat: -6.806, lng: 39.294 }, { lat: -6.823, lng: 39.294 }, { lat: -6.823, lng: 39.268 }], color: '#2F7DD1', alertOnEnter: false, alertOnExit: false },
      ]);
    }
    if (!(await Rule.exists({ orgId }))) {
      const base = { orgId, createdBy: this.userId, triggerType: 'telemetry', isEnabled: true, cooldownSeconds: 3600 };
      await Rule.create([
        { ...base, name: 'Flood warning', priority: 'critical', deviceIds: [byserial('DEMO-WTR-1')], conditions: [{ field: 'level', operator: 'gt', value: 170 }], actions: [{ type: 'alert', config: { severity: 'critical', title: 'River level is high' } }] },
        { ...base, name: 'Poor air quality', priority: 'medium', deviceIds: [byserial('DEMO-AIR-1')], conditions: [{ field: 'pm25', operator: 'gt', value: 45 }], actions: [{ type: 'alert', config: { severity: 'warning', title: 'Fine dust above the daily guideline' } }] },
        { ...base, name: 'Pump vibration', priority: 'high', deviceIds: [byserial('DEMO-PMP-1')], conditions: [{ field: 'vibration', operator: 'gt', value: 3.5 }], actions: [{ type: 'alert', config: { severity: 'error', title: 'Pump needs inspection' } }] },
      ]);
    }
    if (!(await Page.exists({ orgId }))) {
      const w = (id: string, type: string, title: string, serial: string, field: string, x: number, y: number, wd: number, h: number) =>
        ({ id, type, title, deviceId: String(byserial(serial)), field, rangeMs: DAY, config: {}, position: { x, y, w: wd, h } });
      await Page.create({
        orgId, createdBy: this.userId, name: 'Energy & Water', description: 'Solar, grid and river at a glance.',
        widgets: [
          w('d1', 'stat_card', 'Solar output', 'DEMO-SOL-1', 'solar_power', 0, 0, 4, 3), w('d2', 'gauge', 'Battery', 'DEMO-SOL-1', 'battery', 4, 0, 4, 3),
          w('d3', 'kpi_card', 'River level', 'DEMO-WTR-1', 'level', 8, 0, 4, 3), w('d4', 'line_chart', 'Grid demand', 'DEMO-NRG-1', 'power', 0, 3, 12, 4),
        ],
      });
    }
  }

  /** Bring every device up to the present. */
  async tick(now = Date.now()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const device of this.devices) await this.fill(device, now);
      await this.alerts(now);
      await Telemetry.deleteMany({ orgId: this.orgId, timestamp: { $lt: new Date(now - HISTORY - DAY) } });
      const old = new Date(now - HISTORY);
      await Promise.all([
        Alert.deleteMany({ orgId: this.orgId, createdAt: { $lt: old } }),
        Command.deleteMany({ orgId: this.orgId, createdAt: { $lt: old } }),
      ]);
    } finally {
      this.busy = false;
    }
  }

  private async fill(device: Live, now: number): Promise<void> {
    const last = await Telemetry.findOne({ deviceId: device.id }).sort({ timestamp: -1 }).select('timestamp').lean();
    let t = Math.max(last ? +last.timestamp + 1 : 0, now - HISTORY);
    const docs: any[] = [];
    while (true) {
      // Coarse steps for old history, fine ones for the last day.
      const step = now - t > DAY ? BACKFILL_EVERY : LIVE_EVERY;
      t = Math.ceil(t / step) * step;
      if (t > now) break;
      const { fields, location } = demoReading(device.spec.serial, t);
      // The id carries the reading's own time, because arrival statistics are read from it.
      const _id = Types.ObjectId.createFromHexString(Math.floor(t / 1000).toString(16).padStart(8, '0') + new Types.ObjectId().toHexString().slice(8));
      docs.push({ _id, deviceId: device.id, orgId: this.orgId, timestamp: new Date(t), fields, location, meta: {} });
      t += 1;
    }
    if (!docs.length) return;
    for (let i = 0; i < docs.length; i += 1000) await Telemetry.insertMany(docs.slice(i, i + 1000), { ordered: false });

    const latest = docs[docs.length - 1];
    await Device.updateOne({ _id: device.id }, {
      $set: { lastSeenAt: new Date(now), lastDataAt: latest.timestamp, status: 'online', ...(latest.location ? { location: { ...latest.location, timestamp: latest.timestamp } } : {}) },
    });
    realtimeService.emitTelemetry(String(this.orgId), String(device.id), latest.fields, latest.location, latest.timestamp.toISOString());
  }

  /** Keep a believable alert history: threshold crossings found in the generated readings themselves. */
  private async alerts(now: number): Promise<void> {
    const rules = await Rule.find({ orgId: this.orgId, isEnabled: true }).lean();
    const newest = await Alert.findOne({ orgId: this.orgId }).sort({ createdAt: -1 }).select('createdAt').lean();
    const start = Math.max(newest ? +newest.createdAt + 1 : 0, now - 7 * DAY);
    const created: any[] = [];
    for (const rule of rules) {
      const device = this.devices.find(d => String(d.id) === String(rule.deviceIds[0]));
      const cond = rule.conditions[0];
      if (!device || !cond) continue;
      let above = true; // the opening state is unknown, so wait for a real crossing
      let quietUntil = 0;
      for (let t = Math.ceil((start - 30 * MIN) / BACKFILL_EVERY) * BACKFILL_EVERY; t <= now; t += BACKFILL_EVERY) {
        const value = demoReading(device.spec.serial, t).fields[cond.field];
        const is = value > Number(cond.value);
        if (is && !above && t >= start && t > quietUntil) {
          quietUntil = t + 12 * 3_600_000;
          const old = now - t > 8 * 3_600_000;
          const cfg = (rule.actions[0]?.config ?? {}) as any;
          created.push({
            orgId: this.orgId, deviceId: device.id, ruleId: rule._id, severity: cfg.severity ?? 'warning', status: old ? 'resolved' : 'active',
            title: cfg.title ?? rule.name, message: `${device.name}: ${cond.field} reached ${value} (limit ${cond.value})`,
            context: { fields: { [cond.field]: value }, rule: rule.name }, createdAt: new Date(t), updatedAt: new Date(t),
            ...(old ? { resolvedAt: new Date(t + 95 * MIN) } : {}),
          });
        }
        above = is;
      }
    }
    if (!created.length) return;
    for (const a of created) {
      const saved = await Alert.create(a);
      if (a.status === 'active' && now - +a.createdAt < 2 * LIVE_EVERY) realtimeService.emitAlert(String(this.orgId), saved.toObject());
    }
  }

  /** Simulated devices obey: commands sent by visitors are acknowledged and carried out. */
  private answer(deviceId: string, command: any): void {
    if (!this.devices.some(d => String(d.id) === String(deviceId))) return;
    const id = String(command._id);
    const later = (ms: number, status: 'acknowledged' | 'executed', response?: object) =>
      setTimeout(() => { commandService.acknowledge(id, String(deviceId), status, response).catch(() => {}); }, ms).unref();
    later(700, 'acknowledged');
    later(2200, 'executed', { ok: true, simulated: true });
  }
}

export const demoService = new DemoService();
