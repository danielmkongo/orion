import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

/** Addresses a webhook must never reach: this host, private networks and cloud metadata services. */
const blocked = new net.BlockList();
for (const [range, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], // secret-check: allow
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4], // secret-check: allow
] as const) blocked.addSubnet(range, bits, 'ipv4');
for (const [range, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2002::', 16],
] as const) blocked.addSubnet(range, bits, 'ipv6');

export function isBlockedAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return blocked.check(mapped[1], 'ipv4');
  // Any other IPv4-in-IPv6 spelling is refused outright.
  if (/^::ffff:/i.test(ip)) return true;
  const family = net.isIP(ip);
  if (!family) return false;
  return blocked.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

/** DNS lookup used by the connection itself, so the address that is checked is the address that is used. */
const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 4);
    const list = addresses as dns.LookupAddress[];
    const bad = list.find(a => isBlockedAddress(a.address));
    if (bad || !list.length) return callback(new Error(`Webhook: "${hostname}" points to a private address`), '', 4);
    if ((options as dns.LookupAllOptions).all) return (callback as any)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

function interpolate(template: string, vars: Record<string, string>, encode: (v: string) => string = v => v): string {
  return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (_, key) => encode(vars[key] ?? ''));
}

export interface WebhookConfig {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

const METHODS = new Set(['POST', 'PUT', 'PATCH', 'GET', 'DELETE']);
const RESERVED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);

function send(url: URL, method: string, headers: Record<string, string>, body: string | undefined): Promise<number> {
  return new Promise((resolve, reject) => {
    // node:https never follows redirects, so a public host cannot bounce the request inside.
    const req = https.request(url, { method, headers, lookup: guardedLookup, timeout: 10_000 }, res => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('timeout', () => req.destroy(new Error('Webhook timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

export class WebhookService {
  async dispatch(config: WebhookConfig, vars: Record<string, string> = {}): Promise<void> {
    let url: URL;
    try {
      url = new URL(interpolate(config.url, vars, encodeURIComponent));
    } catch {
      throw new Error('Webhook: invalid URL');
    }
    if (url.protocol !== 'https:') throw new Error('Webhook: only HTTPS URLs allowed');
    if (isBlockedAddress(url.hostname) || /^localhost$|\.(localhost|local|internal)$/i.test(url.hostname)) {
      throw new Error(`Webhook: "${url.hostname}" is a private address`);
    }

    const method = (config.method ?? 'POST').toUpperCase();
    if (!METHODS.has(method)) throw new Error(`Webhook: method "${method}" not allowed`);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    for (const [k, v] of Object.entries(config.headers ?? {})) {
      if (!RESERVED_HEADERS.has(k.toLowerCase())) headers[k] = String(v);
    }
    // Values land inside a JSON template, so escape quotes and line breaks.
    const body = config.body && method !== 'GET' ? interpolate(config.body, vars, v => JSON.stringify(v).slice(1, -1)) : undefined;

    let lastErr: unknown;
    for (const delay of [0, 1000, 3000]) {
      if (delay) await new Promise(r => setTimeout(r, delay));
      try {
        const status = await send(url, method, headers, body);
        if (status >= 200 && status < 300) return;
        lastErr = new Error(`Webhook HTTP ${status}`);
        if (status >= 300 && status < 500 && status !== 429) break; // retrying will not help
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  }
}

export const webhookService = new WebhookService();
