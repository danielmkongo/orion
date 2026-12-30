import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authService, AuthError, passwordProblem, type ClientInfo } from '../services/auth.service.js';
import { authenticate } from '../middleware/auth.js';
import { User } from '../models/User.js';
import { config } from '../config/index.js';
import { str } from '../lib/input.js';

const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

function client(req: FastifyRequest): ClientInfo {
  return { userAgent: req.headers['user-agent'], ip: req.ip };
}

function fail(reply: FastifyReply, err: unknown, code: number) {
  if (err instanceof AuthError) return reply.code(code).send({ error: err.message });
  throw err;
}

export async function authRoutes(app: FastifyInstance) {
  const strict = { config: { rateLimit: { max: config.rateLimit.auth, timeWindow: '1 minute' } } };

  app.get('/auth/config', async () => ({ allowSignup: config.allowSignup, demo: config.demo.enabled }));

  app.post('/auth/register', strict, async (req, reply) => {
    if (!config.allowSignup) return reply.code(403).send({ error: 'Sign-up is closed. Ask your administrator for an invitation.' });
    const body = (req.body ?? {}) as any;
    const email = str(body.email, 200);
    const name = str(body.name, 100);
    const orgName = str(body.orgName, 100);
    if (!email || !name || !orgName) return reply.code(400).send({ error: 'Missing required fields' });
    if (!EMAIL.test(email)) return reply.code(400).send({ error: 'Enter a valid email address' });
    const problem = passwordProblem(body.password);
    if (problem) return reply.code(400).send({ error: problem });
    try {
      return reply.code(201).send(await authService.register({ email, password: body.password, name, orgName }, client(req)));
    } catch (e) {
      return fail(reply, e, 400);
    }
  });

  app.post('/auth/login', strict, async (req, reply) => {
    const { email, password } = (req.body ?? {}) as any;
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password || password.length > 200) {
      return reply.code(400).send({ error: 'Missing email or password' });
    }
    try {
      return reply.send(await authService.login({ email, password }, client(req)));
    } catch (e) {
      return fail(reply, e, 401);
    }
  });

  app.post('/auth/demo', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    try {
      return reply.send(await authService.demoLogin(client(req)));
    } catch (e) {
      return fail(reply, e, 503);
    }
  });

  app.post('/auth/refresh', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { refreshToken } = (req.body ?? {}) as any;
    if (typeof refreshToken !== 'string') return reply.code(400).send({ error: 'Missing refresh token' });
    try {
      return reply.send(await authService.refreshTokens(refreshToken, client(req)));
    } catch (e) {
      return fail(reply, e, 401);
    }
  });

  app.post('/auth/logout', { preHandler: authenticate }, async (req, reply) => {
    await authService.revokeSession(req.user.sub, req.user.sid!);
    return reply.send({ ok: true });
  });

  /* ── Signed-in browsers ── */
  app.get('/auth/sessions', { preHandler: authenticate }, async (req, reply) => {
    return reply.send({ data: await authService.listSessions(req.user.sub, req.user.sid) });
  });

  app.delete('/auth/sessions/:sid', { preHandler: authenticate }, async (req, reply) => {
    await authService.revokeSession(req.user.sub, String((req.params as any).sid));
    return reply.send({ ok: true });
  });

  app.delete('/auth/sessions', { preHandler: authenticate }, async (req, reply) => {
    await authService.revokeAll(req.user.sub, req.user.sid);
    return reply.send({ ok: true });
  });

  app.get('/auth/me', { preHandler: authenticate }, async (req, reply) => {
    const user = await User.findById(req.user.sub).lean();
    if (!user) return reply.code(404).send({ error: 'User not found' });
    return reply.send({ ...user, isDemo: !!req.user.demo, isPlatformAdmin: !!req.user.platform });
  });

  app.patch('/auth/me', { preHandler: authenticate }, async (req, reply) => {
    const name = str((req.body as any)?.name, 100);
    if (!name) return reply.code(400).send({ error: 'Missing name' });
    const user = await User.findByIdAndUpdate(req.user.sub, { $set: { name } }, { new: true }).lean();
    if (!user) return reply.code(404).send({ error: 'User not found' });
    return reply.send(user);
  });

  app.patch('/auth/password', { ...strict, preHandler: authenticate }, async (req, reply) => {
    const { currentPassword, newPassword } = (req.body ?? {}) as any;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') return reply.code(400).send({ error: 'Missing fields' });
    const problem = passwordProblem(newPassword);
    if (problem) return reply.code(400).send({ error: problem });
    try {
      await authService.changePassword(req.user.sub, currentPassword, newPassword, req.user.sid);
      return reply.send({ ok: true });
    } catch (e) {
      // 400, not 401: a wrong password here must not look like an expired session to the web app.
      return fail(reply, e, 400);
    }
  });
}
