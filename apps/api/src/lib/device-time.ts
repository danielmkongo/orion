/**
 * Device time.
 *
 * `wallclock` devices (the default) send local time without an offset, and their digits are stored as if
 * they were UTC. A Nairobi reading taken at 10:00 is therefore stored as 10:00Z although it happened at
 * 07:00Z. Comparing stored times with real ones needs a conversion, or "last hour" in UTC+3 covers four
 * hours. Every range query and every chart goes through these two functions.
 */
export interface DeviceClock {
  timezone?: string | null;
  timestampFormat?: 'wallclock' | 'utc' | string | null;
  /** Minutes to add to the device's reading to get the true local time. */
  clockOffsetMin?: number | null;
}

const DEFAULT_TZ = 'Africa/Nairobi';
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Offset of `tz` from UTC in milliseconds at the given instant (positive east of Greenwich). */
export function tzOffsetMs(tz: string, utcMs: number): number {
  let f: Intl.DateTimeFormat;
  try { f = formatter(tz); } catch { return 0; }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(utcMs)) if (part.type !== 'literal') p[part.type] = Number(part.value);
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return local - Math.floor(utcMs / 1000) * 1000;
}

function isUtc(clock: DeviceClock): boolean {
  return clock.timestampFormat === 'utc';
}

/** Real instant → the value stored for that device. */
export function toStored(realMs: number, clock: DeviceClock): number {
  if (isUtc(clock)) return realMs;
  return realMs + tzOffsetMs(clock.timezone || DEFAULT_TZ, realMs) - (clock.clockOffsetMin ?? 0) * 60_000;
}

/** Stored value → the real instant. */
export function toReal(storedMs: number, clock: DeviceClock): number {
  if (isUtc(clock)) return storedMs;
  const tz = clock.timezone || DEFAULT_TZ;
  const wall = storedMs + (clock.clockOffsetMin ?? 0) * 60_000;
  // Second pass settles times next to a daylight-saving change.
  const guess = wall - tzOffsetMs(tz, wall);
  return wall - tzOffsetMs(tz, guess);
}

const HAS_ZONE = /(z|[+-]\d{2}:?\d{2})$/i;

/**
 * Work out the value to store for a timestamp sent by a device. Anything missing or unreadable falls back
 * to the time of arrival, expressed in that device's own convention so all its points stay comparable.
 */
export function storedTimestamp(raw: unknown, clock: DeviceClock, now = Date.now()): Date {
  return new Date(parseStamp(raw, clock, now) ?? toStored(now, clock));
}

/** The same in milliseconds, with any fraction kept; null when the time is missing or unreadable. */
export function parseStamp(raw: unknown, clock: DeviceClock, now = Date.now()): number | null {

  // Unix time (seconds or milliseconds) is always real UTC.
  const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{10}(\d{3})?$/.test(raw.trim()) ? Number(raw) : NaN;
  if (Number.isFinite(numeric)) {
    const ms = numeric < 1e11 ? numeric * 1000 : numeric;
    const whole = Math.floor(ms);
    return plausible(ms, now) ? toStored(whole, clock) + (ms - whole) : null;
  }

  if (typeof raw !== 'string' || !raw.trim()) return null;
  const text = raw.trim();
  const zoned = HAS_ZONE.test(text) && /\d{2}:\d{2}/.test(text);

  if (isUtc(clock)) {
    // A bare time from a "utc" device means its firmware is misconfigured; do not guess.
    const ms = zoned ? Date.parse(text) : NaN;
    return plausible(ms, now) ? ms : null;
  }

  if (zoned && !/z$/i.test(text)) {
    const ms = Date.parse(text); // explicit offset: an exact instant
    return plausible(ms, now) ? toStored(ms, clock) : null;
  }
  // Local digits, with or without the "Z" many modules append regardless.
  const ms = Date.parse(zoned ? text : `${text.replace(' ', 'T')}${text.length <= 10 ? 'T00:00:00' : ''}Z`);
  return plausible(ms, now) ? ms : null;
}

/** Rejects clocks that never synchronised (1970, 2000…) or that are far in the future. */
function plausible(ms: number, now: number): boolean {
  return Number.isFinite(ms) && ms > Date.UTC(2015, 0, 1) && ms < now + 2 * 86_400_000;
}
