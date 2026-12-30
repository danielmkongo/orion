import type { FastifyInstance } from 'fastify';
import { User } from '../models/User.js';
import { Organization } from '../models/Organization.js';
import { requirePermission, authenticate } from '../middleware/auth.js';
import { authService } from '../services/auth.service.js';
import { isObjectId, str } from '../lib/input.js';
import { config } from '../config/index.js';
import { randomBytes } from 'node:crypto';
import type { UserRole } from '@orion/shared';
import bcrypt from 'bcryptjs';
import { emailService } from '../services/email.service.js';

/** Roles an organisation can hand out. super_admin is granted only from the server command line. */
const ASSIGNABLE: readonly UserRole[] = ['admin', 'operator', 'viewer', 'researcher', 'technician'];
const APP_URL = process.env.APP_URL ?? config.frontendUrl;

export async function usersRoutes(app: FastifyInstance) {
  app.get('/users', { preHandler: requirePermission('users:read') }, async (req, reply) => {
    const users = await User.find({ orgId: req.user.orgId, isActive: true })
      .sort({ createdAt: -1 })
      .lean();
    return reply.send({ data: users });
  });

  app.post('/users/invite', { preHandler: requirePermission('users:write') }, async (req, reply) => {
    const body = (req.body ?? {}) as any;
    const email = str(body.email, 200)?.toLowerCase();
    const name = str(body.name, 100);
    const role = body.role as UserRole;
    if (!email || !name || !role) return reply.code(400).send({ error: 'Missing fields' });
    if (!ASSIGNABLE.includes(role)) return reply.code(400).send({ error: 'That role cannot be assigned' });

    const existing = await User.findOne({ email });
    if (existing) return reply.code(409).send({ error: 'User already exists' });

    const tempPassword = randomBytes(12).toString('base64url');
    const passwordHash = await bcrypt.hash(tempPassword, 12);
    const user = await User.create({
      email,
      passwordHash,
      name,
      role,
      orgId: req.user.orgId,
    });

    const org = await Organization.findById(req.user.orgId).select('name').lean() as any;
    emailService.send(
      { to: email, subject: `Invited to ${org?.name ?? 'Orion'} on Orion`, body: `Hi ${name},\n\nYou've been added to ${org?.name ?? 'Orion'}.\nTemporary password: ${tempPassword}\n\nLogin at: ${APP_URL}/login` },
      {}
    ).catch(() => {});

    return reply.code(201).send({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      tempPassword,
    });
  });

  app.patch('/users/:id', { preHandler: requirePermission('users:write') }, async (req, reply) => {
    const { id } = req.params as any;
    const { name, role, isActive } = req.body as any;
    if (!isObjectId(id)) return reply.code(404).send({ error: 'User not found' });
    const set: Record<string, unknown> = {};
    if (str(name, 100)) set.name = str(name, 100);
    if (role !== undefined) {
      if (!ASSIGNABLE.includes(role)) return reply.code(400).send({ error: 'That role cannot be assigned' });
      set.role = role;
    }
    if (typeof isActive === 'boolean') set.isActive = isActive;
    if (id === req.user.sub && (set.role !== undefined && set.role !== req.user.role || set.isActive === false)) {
      return reply.code(400).send({ error: 'You cannot change your own role or disable yourself' });
    }
    const user = await User.findOneAndUpdate(
      { _id: id, orgId: req.user.orgId, role: { $ne: 'super_admin' } },
      { $set: set },
      { new: true }
    );
    if (!user) return reply.code(404).send({ error: 'User not found' });
    if (set.isActive === false) await authService.revokeAll(id);
    else authService.invalidate(id);
    return reply.send(user);
  });

  app.patch('/users/me/notifications', { preHandler: authenticate }, async (req, reply) => {
    const updates = req.body as Record<string, boolean>;
    const allowed = ['critical', 'offline', 'rules', 'ota', 'commands'];
    const set: Record<string, boolean> = {};
    for (const key of allowed) {
      if (typeof updates[key] === 'boolean') set[`notifPrefs.${key}`] = updates[key];
    }
    if (!Object.keys(set).length) return reply.code(400).send({ error: 'No valid preferences provided' });
    const user = await User.findByIdAndUpdate(req.user.sub, { $set: set }, { new: true })
      .select('notifPrefs');
    return reply.send({ notifPrefs: user?.notifPrefs });
  });

  app.delete('/users/:id', { preHandler: requirePermission('users:write') }, async (req, reply) => {
    const { id } = req.params as any;
    if (id === req.user.sub) return reply.code(400).send({ error: 'Cannot delete yourself' });
    if (!isObjectId(id)) return reply.code(404).send({ error: 'User not found' });
    const res = await User.updateOne({ _id: id, orgId: req.user.orgId, role: { $ne: 'super_admin' } }, { $set: { isActive: false } });
    if (!res.matchedCount) return reply.code(404).send({ error: 'User not found' });
    await authService.revokeAll(id);
    return reply.send({ ok: true });
  });
}
