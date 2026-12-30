import type { FastifyRequest, FastifyReply } from 'fastify';
import { authService } from '../services/auth.service.js';
import { deviceService } from '../services/device.service.js';
import type { JwtPayload, Permission } from '@orion/shared';
import { ROLE_PERMISSIONS } from '@orion/shared';

declare module 'fastify' {
  interface FastifyRequest {
    user: JwtPayload;
  }
}

export async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return reply.code(401).send({ error: 'Unauthorized', message: 'Missing bearer token' });
  }
  try {
    request.user = await authService.verifyAccess(header.slice(7));
  } catch {
    return reply.code(401).send({ error: 'Unauthorized', message: 'Invalid or expired token' });
  }
  if (request.user.demo && !allowedInDemo(request)) {
    return reply.code(403).send({ error: 'This is the live demo, so changes are switched off. Create an account to try it with your own devices.', demo: true });
  }
}

/** Everyone shares one demo account: looking is fine, and commands go to simulated devices. */
function allowedInDemo(request: FastifyRequest): boolean {
  if (request.method === 'GET') return !/\/auth\/sessions/.test(request.url);
  const path = request.url.split('?')[0].replace(/^\/api\/v1/, '');
  return path === '/commands' || path === '/auth/logout';
}

/** The overseer console: every organisation on the platform. Looks like a missing page to anyone else. */
export async function requirePlatformAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await authenticate(request, reply);
  if (reply.sent) return;
  if (!request.user.platform) return reply.code(404).send({ error: 'Not found' });
}

export function can(user: JwtPayload, permission: Permission): boolean {
  return (ROLE_PERMISSIONS[user.role] ?? []).includes(permission);
}

export function requirePermission(permission: Permission) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await authenticate(request, reply);
    if (reply.sent) return;
    if (!can(request.user, permission)) {
      return reply.code(403).send({ error: 'Forbidden', message: `Requires permission: ${permission}` });
    }
  };
}

/** Device key from the header, the query string or the JSON body, in that order. */
export function deviceKey(request: FastifyRequest): string | undefined {
  const candidates = [
    request.headers['x-api-key'],
    (request.query as Record<string, unknown> | undefined)?.apiKey,
    (request.body as Record<string, unknown> | undefined)?.api_key,
  ];
  return candidates.find((c): c is string => typeof c === 'string' && c.length > 0 && c.length <= 200);
}

/** The device making this request, or null after a 401 has been sent. */
export async function authenticateDevice(request: FastifyRequest, reply: FastifyReply): Promise<any | null> {
  const key = deviceKey(request);
  const device = key ? await deviceService.getByApiKey(key) : null;
  if (!device) {
    reply.code(401).send({ error: key ? 'Invalid API key' : 'API key required' });
    return null;
  }
  return device;
}
