import { Device } from '../models/Device.js';
import { User } from '../models/User.js';
import { tzOffsetMs } from '../lib/device-time.js';
import { exportDevice, type DeviceExport, type ExportField } from './export.service.js';
import { say, type PhraseKind } from './phrasebook.service.js';
import { normaliseRange, telemetryService, type SeriesResult } from './telemetry.service.js';

/** Finds what is worth saying about readings. All of it is arithmetic on this server; no reading leaves it. */
export interface Finding { kind: PhraseKind; weight: number; tone?: 'warn' | 'bad'; t: number | null; field?: string; main?: boolean; values: Record<string, string> }
export interface Told { text: string; t: number | null; tone?: 'warn' | 'bad'; deviceId: string; device: string; field?: string }

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** An average of compass directions means nothing. */
const SKIP = /(^|_)(heading|bearing|course|direction|timestamp|time|uptime|id)$/i;

export function duration(ms: number): string {
  const m = Math.round(ms / MIN);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 && h < 6 ? `${h} h ${m % 60} min` : `${h} hour${h === 1 ? '' : 's'}`;
  return `${Math.round(h / 24)} days`;
}

export function when(t: number, tz: string, now = Date.now()): string {
  const local = (x: number) => new Date(x + tzOffsetMs(tz, x));
  const clock = local(t).toISOString().slice(11, 16);
  const days = Math.floor(+local(now) / DAY) - Math.floor(+local(t) / DAY);
  if (days === 0) return `at ${clock} today`;
  if (days === 1) return `yesterday at ${clock}`;
  return `on ${new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(local(t))} at ${clock}`;
}

const amount = (v: number, f: ExportField, spread: number) => {
  const s = spread || Math.abs(v), digits = Number.isInteger(v) || s >= 100 ? 0 : s >= 10 ? 1 : s >= 0.1 ? 2 : 3;
  return `${v.toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits })}${f.unit ? (/^[%°]$/.test(f.unit) ? f.unit : ` ${f.unit}`) : ''}`;
};
const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1] ?? 0;

export function findingsFor(e: DeviceExport, before: SeriesResult | null, tz: string, now = Date.now()): Finding[] {
  const out: Finding[] = [], at = (t: number) => when(t, tz, now), span = e.to - e.from;

  const kinds = new Map<string, { title: string; bad: boolean; t: number; n: number }>();
  for (const a of e.alerts) {
    const k = kinds.get(a.title);
    if (k) k.n++; else kinds.set(a.title, { title: a.title, bad: a.severity === 'critical' || a.severity === 'error', t: a.t, n: 1 });
  }
  for (const k of kinds.values()) {
    out.push({ kind: 'alert', weight: k.bad ? 100 : 75, tone: k.bad ? 'bad' : 'warn', t: k.t, values: { title: `“${k.title}”`, count: k.n === 1 ? 'once' : k.n === 2 ? 'twice' : `${k.n} times`, time: at(k.t) } });
  }

  const steps = e.t.slice(1).map((t, i) => t - e.t[i]);
  // Silence is a wait of almost twice the pace of this device, the same rule as on the graphs. Pairs, bursts and late readings are its pace.
  const waits = [...steps].sort((a, b) => a - b), usual = waits[waits.length >> 1] ?? 0, long = waits[Math.floor(waits.length * 0.9)] ?? 0;
  const pace = waits.length >= 3 && long > usual * 1.75 ? long : usual, limit = Math.max(pace * 1.75, e.bucketMs * 2);
  // Silence up to the end of the period counts too: it is the most useful kind to hear about.
  const spans = e.t.length ? [...steps, e.to - e.t[e.t.length - 1]] : [];
  // The wait must also be long next to the waits around it: a device that slows down for a while is still sending.
  const quiet = (i: number) => {
    const near = [...spans.slice(Math.max(0, i - 5), i), ...spans.slice(i + 1, i + 6)].sort((a, b) => b - a);
    return near.length < 3 || spans[i] > near[Math.floor(near.length * 0.35)] * 1.75;
  };
  let worst = -1;
  if (pace) spans.forEach((s, i) => { if (s > limit && (worst < 0 || s > spans[worst]) && quiet(i)) worst = i; });
  if (worst >= 0) out.push({ kind: 'silence', weight: Math.min(95, (spans[worst] > limit * 2 ? 45 : 15) + (spans[worst] / span) * 200) /* one missed reading is hardly news */, tone: 'warn', t: e.t[worst], values: { duration: duration(spans[worst]), time: at(e.t[worst]) } });

  let metres = 0;
  for (let i = 1; i < e.track.length; i++) {
    const [a, b] = [e.track[i - 1], e.track[i]], r = Math.PI / 180;
    const d = Math.hypot((b[2] - a[2]) * r * Math.cos(a[1] * r), (b[1] - a[1]) * r) * 6_371_009;
    if (d > 25) metres += d;
  }
  if (metres > 1000) out.push({ kind: 'travel', weight: 42, t: null, values: { distance: `${metres < 10_000 ? (metres / 1000).toFixed(1) : Math.round(metres / 1000).toLocaleString('en-GB')} km` } });

  // The local hour of each reading is the same for every field, and a clock only ever changes on a quarter of an hour.
  const offsets = new Map<number, number>(), localHour: number[] = [];
  const hourOf = (i: number) => localHour[i] ??= (() => {
    const quarter = Math.floor(e.t[i] / (15 * MIN));
    let off = offsets.get(quarter);
    if (off === undefined) offsets.set(quarter, (off = tzOffsetMs(tz, quarter * 15 * MIN)));
    return Math.floor((((e.t[i] + off) % DAY) + DAY) % DAY / HOUR);
  })();
  for (const f of e.fields) {
    if (f.kind !== 'number' || SKIP.test(f.key)) continue;
    const v = e.cols[f.key] as Array<number | null>, lo = e.lo?.[f.key] ?? v, hi = e.hi?.[f.key] ?? v;
    const idx = v.flatMap((x, i) => (x == null ? [] : [i]));
    if (idx.length < 6 || idx.every(i => v[i] === 0 || v[i] === 1)) continue; // too few, or an on/off switch
    let min = idx[0], max = idx[0], sum = 0;
    for (const i of idx) { if (lo[i]! < lo[min]!) min = i; if (hi[i]! > hi[max]!) max = i; sum += v[i]!; }
    const avg = sum / idx.length, spread = hi[max]! - lo[min]!, base = { field: f.key, ...(f.main ? { main: true } : {}) }, p = { parameter: f.label };
    const say = (x: number) => amount(x, f, spread);
    if (spread <= Math.abs(avg) * 0.02) { out.push({ ...base, kind: 'steady', weight: 8, t: null, values: { ...p, value: say(avg) } }); continue; }

    // One value unlike its neighbours. A daily cycle or a slow drift is not one.
    let odd = -1, oddBy = 0;
    if (idx.length >= 24) {
      const rest = idx.map((i, n) => v[i]! - median(idx.slice(Math.max(0, n - 6), n + 7).map(j => v[j]!)));
      const typical = median(rest.map(Math.abs)) * 1.4826;
      rest.forEach((r, n) => { if (Math.abs(r) > Math.max(typical * 8, spread * 0.35) && Math.abs(r) > oddBy) { odd = idx[n]; oddBy = Math.abs(r); } });
      // A pump that switches off, or a truck that stops, does this all day. Odd means it hardly ever happens.
      if (odd >= 0 && rest.filter(r => Math.abs(r) > oddBy * 0.4).length <= 2) out.push({ ...base, kind: 'spike', weight: 70, tone: 'warn', t: e.t[odd], values: { ...p, value: say(v[odd]!), time: at(e.t[odd]) } });
    }

    const b = before?.stats[f.key];
    let record = false;
    if (b && b.count >= 12 && b.max > b.min) {
      const was = b.max - b.min, back = { duration: duration(before!.to - before!.from) };
      if (hi[max]! > b.max + was * 0.05) { record = true; out.push({ ...base, kind: 'record_high', weight: 55 + Math.min(20, ((hi[max]! - b.max) / was) * 40), t: e.t[max], values: { ...p, ...back, value: say(hi[max]!), time: at(e.t[max]) } }); }
      if (lo[min]! < b.min - was * 0.05) out.push({ ...base, kind: 'record_low', weight: 53 + Math.min(20, ((b.min - lo[min]!) / was) * 40), t: e.t[min], values: { ...p, ...back, value: say(lo[min]!), time: at(e.t[min]) } });
      const diff = avg - b.avg;
      if (Math.abs(diff) > was * 0.12) out.push({ ...base, kind: diff > 0 ? 'up' : 'down', weight: 40 + Math.min(20, (Math.abs(diff) / was) * 40), t: null, values: { ...p, value: say(avg), change: f.unit === '%' ? `${amount(Math.abs(diff), { ...f, unit: '' }, spread)} points` : say(Math.abs(diff)) } });
    }

    if (span >= 2 * DAY) {
      const hours = Array.from({ length: 24 }, () => ({ s: 0, n: 0 }));
      for (const i of idx) { const h = hours[hourOf(i)]; h.s += v[i]!; h.n++; }
      if (hours.every(h => h.n)) {
        const m = hours.map(h => h.s / h.n), top = Math.max(...m);
        if (top - Math.min(...m) > spread * 0.4) out.push({ ...base, kind: 'pattern', weight: 32, t: null, values: { ...p, hour: `${String(m.indexOf(top)).padStart(2, '0')}:00` } });
      }
    }
    if (!record) out.push({ ...base, kind: 'peak', weight: 20, t: e.t[max], values: { ...p, value: say(hi[max]!), time: at(e.t[max]) } });
  }
  return out.sort((a, b) => b.weight - a.weight);
}

const zone = (tz: unknown) => { try { return new Intl.DateTimeFormat('en-GB', { timeZone: String(tz || 'UTC') }).resolvedOptions().timeZone; } catch { return 'UTC'; } };
const remembered = new Map<string, { until: number; value: Promise<any> }>();
function remember<T>(key: string, ms: number, make: () => Promise<T>): Promise<T> {
  const hit = remembered.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  if (remembered.size > 500) remembered.delete(remembered.keys().next().value!);
  const value = make();
  remembered.set(key, { until: Date.now() + ms, value });
  value.catch(() => remembered.delete(key));
  return value;
}

async function study(orgId: string, id: string, from: number, to: number, back: number, tz: string) {
  const e = await exportDevice(orgId, id, { from, to, rows: 10_000 });
  if (!e?.total) return null;
  const before = await telemetryService.timeseries(id, orgId, e.fields.filter(f => f.kind === 'number').map(f => f.key), { from: from - back, to: from - 1, points: 300 });
  return { e, found: findingsFor(e, before, tz) };
}

/** Forgets what was said about an organisation, after a device in it changed what matters. */
export function forgetInsights(orgId: string) { for (const k of remembered.keys()) if (k.includes(JSON.stringify(orgId))) remembered.delete(k); }

export interface Story { headline: string; summary: string; advice: string; highlights: Told[] }

export const insightsService = {
  /** What happened on these devices in a period, in a few sentences. */
  story(orgId: string, ask: { deviceIds: string[]; from?: unknown; to?: unknown; tz?: unknown; fields?: string[] }): Promise<Story | null> {
    const tz = zone(ask.tz), { from, to } = normaliseRange(ask.from, ask.to), span = to - from, five = (t: number) => Math.round(t / (5 * MIN));
    return remember(JSON.stringify(['story', orgId, ask.deviceIds, five(from), five(to), tz, ask.fields]), 5 * MIN, async () => {
      const seen: Array<Finding & { e: DeviceExport }> = [];
      let readings = 0, devices = 0;
      for (const id of new Set(ask.deviceIds)) {
        const s = await study(orgId, id, from, to, to - from, tz);
        if (!s) continue;
        devices++; readings += s.e.total;
        seen.push(...s.found.filter(f => !f.field || !ask.fields?.length || ask.fields.includes(f.field)).map(f => ({ ...f, e: s.e })));
      }
      if (!seen.length) return null;
      // What is being studied goes ahead of the rest. A plain peak of it still gives way to real news elsewhere.
      const worth = (f: Finding) => f.weight + (f.main ? 30 : 0);
      seen.sort((a, b) => worth(b) - worth(a));
      const many = ask.deviceIds.length > 1;
      const wording = new Set<string>(), told = new Map<typeof seen[number], string>();
      const tell = (f: typeof seen[number]): Told => {
        const text = told.get(f) ?? say(f.kind, f.values, `${f.e.device.id}${f.field}${five(from)}`, wording);
        told.set(f, text);
        return { text, t: f.t, tone: f.tone, deviceId: f.e.device.id, device: f.e.device.name, field: f.field };
      };
      const named = (f: typeof seen[number]) => (many ? `${f.e.device.name}: ${tell(f).text}` : tell(f).text);
      // One line about each thing, so the summary is not five ways of describing one sensor.
      const used = new Set<string>(), lead: typeof seen = [];
      const kindsUsed = new Set<string>();
      for (const f of [...seen, ...seen]) { // first one of each kind, then whatever is left
        const again = kindsUsed.has(f.kind);
        if (again && (lead.includes(f) || (!many && lead.length > 2) || f.kind === 'pattern')) continue;
        const key = many ? f.e.device.id : f.field ?? f.kind;
        // Several measurements react to one event; the first of them tells it.
        if (used.has(key) || lead.length >= 4 || lead.some(l => l.t != null && f.t != null && l.e === f.e && Math.abs(l.t - f.t) < span / 100)) continue;
        used.add(key); kindsUsed.add(f.kind); lead.push(f);
      }
      const silent = seen.find(f => f.kind === 'silence' && f.weight > 60), bad = seen.find(f => f.tone === 'bad');
      const who = (f: typeof seen[number]) => (many ? f.e.device.name : 'the device');
      return {
        headline: named(lead[0]),
        summary: [...lead.slice(1).map(named), `This covers ${readings.toLocaleString('en-GB')} readings${many ? ` from ${devices} device${devices === 1 ? '' : 's'}` : ''}.`].join(' '),
        advice: silent ? `Check the power and signal of ${who(silent)}, since it stopped sending for ${silent.values.duration}.`
          : bad ? `Look into ${bad.values.title}${many ? ` on ${bad.e.device.name}` : ''} first.` : '',
        highlights: seen.filter(f => f.t != null).slice(0, 6).map(tell),
      };
    });
  },

  /** The first thing people read after signing in: a hello, and the one thing worth knowing today. */
  async greeting(user: { sub: string; orgId: string; demo?: boolean }, tzAsked: unknown): Promise<{ hello: string; name: string; news: Told | null; calm: string | null }> {
    const tz = zone(tzAsked), now = Date.now(), local = now + tzOffsetMs(tz, now), hour = Math.floor((local % DAY) / HOUR), today = Math.floor(local / DAY);
    const who = await User.findById(user.sub).select('name lastVisitAt visitBeforeAt').lean() as any;
    const name = (who?.name ?? '').trim().split(/\s+/)[0] || 'there';

    // A visit ends after an hour away. The one before it says how long somebody was gone.
    let away = 0;
    if (!user.demo && who) {
      const last = who.lastVisitAt ? +who.lastVisitAt : 0;
      const previous = last && now - last > HOUR ? last : who.visitBeforeAt ? +who.visitBeforeAt : 0;
      const start = last && now - last > HOUR ? now : last;
      away = previous && start ? start - previous : 0;
      await User.updateOne({ _id: user.sub }, { $set: { lastVisitAt: new Date(now), ...(previous ? { visitBeforeAt: new Date(previous) } : {}) } });
    }
    const seed = `${user.sub}${today}`;
    const hello = away > 4 * DAY ? say('hello_back', { name, duration: duration(away) }, seed)
      : say(hour < 5 ? 'hello_night' : hour < 12 ? 'hello_morning' : hour < 17 ? 'hello_afternoon' : 'hello_evening', { name }, seed);

    const news = await remember(JSON.stringify(['news', user.orgId, tz]), 15 * MIN, async () => {
      const devices = await Device.find({ orgId: user.orgId, lastDataAt: { $ne: null } }).sort({ lastSeenAt: -1 }).select('name lastSeenAt').lean() as any[];
      const all: Array<Finding & { id: string; device: string }> = [];
      for (const d of devices.slice(0, 12)) {
        const s = await study(user.orgId, String(d._id), now - DAY, now, 7 * DAY, tz);
        // Averages of a day against a week, or a plain daily peak, are not news.
        if (s) all.push(...s.found.filter(f => f.weight >= 40).map(f => ({ ...f, weight: f.weight + (f.main ? 15 : 0), id: String(d._id), device: d.name })));
      }
      return { all: all.sort((a, b) => b.weight - a.weight).slice(0, 40), any: devices.length > 0, quiet: devices.filter(d => now - +(d.lastSeenAt ?? 0) > DAY) };
    });
    if (!news.any) return { hello, name, news: null, calm: null };
    // The most important few take turns, so the line is not the same every morning.
    const top = news.all.filter(f => f.weight >= (news.all[0]?.weight ?? 0) - 25).slice(0, 4);
    const pick = top[today % Math.max(1, top.length)];
    if (news.quiet.length && !(pick?.weight >= 90)) {
      const q = news.quiet, d = q[0];
      return { hello, name, calm: null, news: { text: say('quiet_devices', { count: q.length === 1 ? 'One device' : `${q.length} devices` }, seed), t: null, tone: 'warn', deviceId: String(d._id), device: d.name } };
    }
    if (!pick) return { hello, name, news: null, calm: say('calm', {}, seed) };
    return { hello, name, calm: null, news: { text: say(pick.kind, pick.values, seed), t: pick.t, tone: pick.tone, deviceId: pick.id, device: pick.device, field: pick.field } };
  },
};
