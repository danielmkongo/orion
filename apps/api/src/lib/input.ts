/** Small helpers for handling untrusted request input. */

/** Copy only the listed keys. Stops callers from setting orgId, apiKey, createdBy and similar. */
export function pick(source: unknown, keys: readonly string[]): Record<string, any> {
  const out: Record<string, any> = {};
  if (!source || typeof source !== 'object') return out;
  for (const key of keys) {
    const value = (source as Record<string, unknown>)[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function str(value: unknown, max = 500): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A telemetry field name that is safe to use inside a MongoDB path. */
export function isFieldKey(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 100
    && !/[.$\0]/.test(value)
    && value !== '__proto__';
}

export function isObjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
}

/** True when any object key could be read as a MongoDB operator or pollute a prototype. */
export function hasUnsafeKeys(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object') return false;
  if (depth > 40) return true;
  if (Array.isArray(value)) return value.some(v => hasUnsafeKeys(v, depth + 1));
  for (const [key, child] of Object.entries(value)) {
    if (key.startsWith('$') || key === '__proto__') return true;
    if (hasUnsafeKeys(child, depth + 1)) return true;
  }
  return false;
}

export function maskKey(key: string): string {
  return key.length > 16 ? `${key.slice(0, 8)}…${key.slice(-4)}` : '…';
}

/** Share-link lifetime in seconds → expiry date. Missing means the link does not expire. */
export function expiryFrom(seconds: unknown): Date | null {
  const n = Number(seconds);
  if (!seconds || !Number.isFinite(n) || n <= 0) return null;
  return new Date(Date.now() + Math.min(n, 5 * 365 * 86_400) * 1000);
}
