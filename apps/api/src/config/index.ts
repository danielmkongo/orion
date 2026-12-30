import 'dotenv/config';
import { randomBytes } from 'node:crypto';

/**
 * All configuration comes from environment variables. This repository is public, so nothing secret —
 * and no real host name or address — may ever be used as a fallback here.
 */
const env = process.env.NODE_ENV ?? 'development';
const isProduction = env === 'production';
const problems: string[] = [];

/** Values that have appeared in this repository. Anyone can read them, so they are never accepted. */
const PUBLISHED_SECRETS = new Set([
  'dev-secret-change-in-production',
  'dev-refresh-secret',
  'change-me-production-secret',
  'change-me-refresh-production',
  'change-me-in-production-use-a-long-random-secret',
  'change-me-refresh-secret-also-very-long',
]);

function secret(name: string): string {
  const value = process.env[name] ?? '';
  const weak = value.length < 32 || PUBLISHED_SECRETS.has(value);
  if (!weak) return value;

  if (isProduction) {
    problems.push(`${name} must be a private random value of at least 32 characters (run: openssl rand -hex 48)`);
  } else {
    console.warn(`[config] ${name} is missing or weak — using a random one. Everyone is signed out on restart.`);
  }
  return randomBytes(48).toString('hex');
}

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    problems.push(`${name} must be a whole number (got "${raw}")`);
    return fallback;
  }
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  return raw === '1' || raw === 'true' || raw === 'yes';
}

function list(value: string): string[] {
  return value.split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
}

function mongoUri(): string {
  if (process.env.MONGODB_URI) return process.env.MONGODB_URI;
  if (isProduction) problems.push('MONGODB_URI is required');
  return 'mongodb://127.0.0.1:27017/orion';
}

const frontendUrl = (process.env.FRONTEND_URL ?? 'http://localhost:6002').replace(/\/$/, '');

export const config = {
  env,
  isProduction,
  port: int('PORT', 7001),
  host: process.env.HOST ?? '0.0.0.0',
  /** Proxies whose X-Forwarded-For header is believed. Never `true`: that lets clients forge their address. */
  trustProxy: list(process.env.TRUST_PROXY ?? 'loopback,uniquelocal'),

  mongoUri: mongoUri(),

  jwt: {
    secret: secret('JWT_SECRET'),
    refreshSecret: secret('JWT_REFRESH_SECRET'),
    expiresIn: process.env.JWT_EXPIRES_IN ?? '15m',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? '30d',
  },
  allowSignup: bool('ALLOW_SIGNUP', true),

  /**
   * Who may open the overseer console. The account also needs the super_admin role, which only the
   * server command line can grant; neither one is enough alone.
   */
  platformAdmins: list(process.env.PLATFORM_ADMIN_EMAILS ?? '').map(e => e.toLowerCase()),

  demo: {
    enabled: bool('DEMO_ENABLED', false),
    email: (process.env.DEMO_EMAIL ?? 'demo@orion.io').toLowerCase(),
    /** Public on purpose: the demo account can look at everything in its own organisation and change nothing. */
    password: process.env.DEMO_PASSWORD ?? 'orion-demo',
  },

  frontendUrl,
  corsOrigins: [...new Set([...list(process.env.CORS_ORIGIN ?? ''), frontendUrl])],

  rateLimit: {
    /** Requests per minute for one signed-in user or address. */
    api: int('RATE_LIMIT_API', 900),
    /** Messages per minute for one device key. */
    ingest: int('RATE_LIMIT_INGEST', 1200),
    /** Sign-in attempts per minute for one address. */
    auth: int('RATE_LIMIT_AUTH', 10),
  },

  /** Empty = the MQTT bridge stays off. */
  mqttBrokerUrl: process.env.MQTT_BROKER_URL ?? '',
  mqttUsername: process.env.MQTT_USERNAME ?? '',
  mqttPassword: process.env.MQTT_PASSWORD ?? '',
  /** When true, MQTT messages without a matching `api_key` are dropped. */
  mqttRequireKey: bool('MQTT_REQUIRE_KEY', false),

  /** Address the raw protocols listen on; every address when empty. */
  rawHost: process.env.RAW_HOST || undefined,
  tcpPort: int('TCP_PORT', 8883),
  udpPort: int('UDP_PORT', 8884),
  coapPort: int('COAP_PORT', 5683),
  /** Raw TCP/UDP/CoAP carry device keys unencrypted; turn them off when no device needs them. */
  enableRawProtocols: bool('ENABLE_RAW_PROTOCOLS', true),

  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  /** Google retires models about once a year; change these when it does. */
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite',
  geminiCodeModel: process.env.GEMINI_CODE_MODEL || process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite',
  geminiUrl: process.env.GEMINI_URL || 'https://generativelanguage.googleapis.com/v1beta/models',
} as const;

if (problems.length) {
  console.error(`\nOrion cannot start — fix these environment variables:\n${problems.map(p => `  • ${p}`).join('\n')}\n`);
  process.exit(1);
}
