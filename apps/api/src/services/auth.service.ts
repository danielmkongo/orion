import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { nanoid } from 'nanoid';
import { Organization } from '../models/Organization.js';
import { User, type ISession } from '../models/User.js';
import { config } from '../config/index.js';
import type { JwtPayload, AuthTokens, LoginInput, RegisterInput, UserRole } from '@orion/shared';

const MAX_SESSIONS = 10;
const ROTATION_GRACE_MS = 60_000;
const ACCESS_CACHE_MS = 15_000;
const ALGORITHM = 'HS256' as const;
/** Compared against when the account does not exist, so response time does not reveal which emails do. */
const DUMMY_HASH = bcrypt.hashSync(randomUUID(), 12);

export interface ClientInfo { userAgent?: string; ip?: string }

/** Safe to show to the caller. Anything else is logged and reported generically. */
export class AuthError extends Error {}

interface AccessState { active: boolean; role: UserRole; orgId: string; email: string; demo: boolean; sessions: Set<string>; until: number }

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sameHash(a: string | undefined, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < 10) return 'Password must be at least 10 characters';
  if (Buffer.byteLength(password) > 72) return 'Password must be at most 72 characters';
  if (new Set(password).size < 5) return 'Password is too repetitive';
  if (/^(demo|password|admin|orion|vortan|qwerty|12345)[\d!@#$%^&*]*$/i.test(password)) return 'Password is too easy to guess';
  return null;
}

export function isPlatformAdmin(role: UserRole, email: string): boolean {
  return role === 'super_admin' && config.platformAdmins.includes(email.toLowerCase());
}

/** Passwords printed in earlier versions of this public repository. An account still using one is open to everyone. */
const PUBLISHED_PASSWORDS = new Set(['demo1234']);

export class AuthService {
  private access = new Map<string, AccessState>();
  private revokedListeners: Array<(userId: string) => void> = [];

  onRevoked(listener: (userId: string) => void): void {
    this.revokedListeners.push(listener);
  }

  /** After a change that affects many people at once, such as suspending an organisation. */
  invalidateAll(): void {
    this.access.clear();
  }

  /** Forget cached access and drop live connections after a role, status or session change. */
  invalidate(userId: string): void {
    this.access.delete(userId);
    for (const listener of this.revokedListeners) listener(userId);
  }

  async register(input: RegisterInput, client: ClientInfo): Promise<AuthTokens> {
    const email = input.email.toLowerCase().trim();
    if (await User.exists({ email })) throw new AuthError('Email already in use');

    const slug = input.orgName.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '') + '-' + nanoid(6);
    const org = await Organization.create({ name: input.orgName, slug });
    const user = await User.create({
      email,
      passwordHash: await bcrypt.hash(input.password, 12),
      name: input.name,
      role: 'admin',
      orgId: org._id,
    });
    return this.startSession({ id: user.id, email, orgId: org.id, role: user.role }, client);
  }

  async login(input: LoginInput, client: ClientInfo) {
    const user = await User.findOne({ email: input.email.toLowerCase().trim(), isActive: true }).select('+passwordHash');
    const valid = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !valid) throw new AuthError('Invalid credentials');
    if (PUBLISHED_PASSWORDS.has(input.password)) {
      throw new AuthError('This password was published and no longer works. Ask your administrator to set a new one.');
    }
    const org = await Organization.findById(user.orgId).select('suspended').lean();
    if (!org || org.suspended) throw new AuthError('This organisation is suspended. Contact support.');

    const identity = { id: user.id as string, email: user.email, orgId: user.orgId.toString(), role: user.role };
    // The demo account is shared by many visitors, so it keeps far more sessions than a person needs.
    const tokens = await this.startSession(identity, client, identity.email === config.demo.email ? 200 : MAX_SESSIONS);
    return { ...tokens, user: { ...identity, name: user.name } };
  }

  /** One-click entry to the public demo. */
  async demoLogin(client: ClientInfo) {
    const user = await User.findOne({ email: config.demo.email, isActive: true });
    const org = user && await Organization.findOne({ _id: user.orgId, isDemo: true }).lean();
    if (!config.demo.enabled || !user || !org) throw new AuthError('The demo is not available right now');
    const identity = { id: user.id as string, email: user.email, orgId: user.orgId.toString(), role: user.role };
    return { ...(await this.startSession(identity, client, 200)), user: { ...identity, name: user.name } };
  }

  async refreshTokens(refreshToken: string, client: ClientInfo): Promise<AuthTokens> {
    let payload: JwtPayload;
    try {
      payload = jwt.verify(refreshToken, config.jwt.refreshSecret, { algorithms: [ALGORITHM] }) as JwtPayload;
    } catch {
      throw new AuthError('Invalid refresh token');
    }

    const user = await User.findById(payload.sub).select('+sessions');
    const session = user?.sessions.find(s => s.id === payload.sid);
    if (!user?.isActive || !session) throw new AuthError('Session expired');

    const hash = sha256(refreshToken);
    const now = new Date();
    const isCurrent = sameHash(session.hash, hash);
    const inGrace = sameHash(session.prevHash, hash)
      && !!session.rotatedAt && now.getTime() - session.rotatedAt.getTime() < ROTATION_GRACE_MS;

    if (!isCurrent && !inGrace) {
      // An already-replaced token came back: assume it was stolen and end that session.
      await this.revokeSession(user.id, session.id);
      throw new AuthError('Session expired');
    }

    const tokens = this.sign({ id: user.id, email: user.email, orgId: user.orgId.toString(), role: user.role }, session.id);
    const set: Record<string, unknown> = {
      'sessions.$.hash': sha256(tokens.refreshToken),
      'sessions.$.lastUsedAt': now,
      'sessions.$.ip': client.ip,
    };
    if (isCurrent) {
      set['sessions.$.prevHash'] = hash;
      set['sessions.$.rotatedAt'] = now;
    } else {
      // Second tab inside the grace window: keep the token the first tab just received valid too.
      set['sessions.$.prevHash'] = session.hash;
    }
    // Matching the hash we read makes concurrent rotations safe.
    const res = await User.updateOne({ _id: user._id, sessions: { $elemMatch: { id: session.id, hash: session.hash } } }, { $set: set });
    if (res.matchedCount === 0) {
      if (!isCurrent) throw new AuthError('Session busy, try again');
      return this.refreshTokens(refreshToken, client);
    }
    return tokens;
  }

  async listSessions(userId: string, currentSid?: string) {
    const user = await User.findById(userId).select('+sessions').lean();
    return (user?.sessions ?? [])
      .map(s => ({ id: s.id, createdAt: s.createdAt, lastUsedAt: s.lastUsedAt, userAgent: s.userAgent, ip: s.ip, current: s.id === currentSid }))
      .sort((a, b) => +new Date(b.lastUsedAt) - +new Date(a.lastUsedAt));
  }

  async revokeSession(userId: string, sid: string): Promise<void> {
    await User.updateOne({ _id: userId }, { $pull: { sessions: { id: sid } } });
    this.invalidate(userId);
  }

  /** Sign out everywhere, optionally keeping the browser that asked. */
  async revokeAll(userId: string, exceptSid?: string): Promise<void> {
    await User.updateOne(
      { _id: userId },
      exceptSid ? { $pull: { sessions: { id: { $ne: exceptSid } } } } : { $set: { sessions: [] } },
    );
    this.invalidate(userId);
  }

  async changePassword(userId: string, current: string, next: string, sid?: string): Promise<void> {
    const user = await User.findById(userId).select('+passwordHash');
    if (!user) throw new AuthError('User not found');
    if (!(await bcrypt.compare(current, user.passwordHash))) throw new AuthError('Current password is incorrect');
    user.passwordHash = await bcrypt.hash(next, 12);
    await user.save();
    await this.revokeAll(userId, sid);
  }

  async checkPassword(userId: string, password: string): Promise<boolean> {
    const user = await User.findById(userId).select('+passwordHash').lean();
    return bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  }

  /**
   * Verify an access token and that its owner may still use it. Role and organisation come from the
   * database (cached for a few seconds), so demoting or disabling someone does not wait for expiry.
   */
  async verifyAccess(token: string): Promise<JwtPayload> {
    const payload = jwt.verify(token, config.jwt.secret, { algorithms: [ALGORITHM] }) as JwtPayload;
    let state = this.access.get(payload.sub);
    // A lookup that began before a sign-in can cache a list without it, so a missing session is checked again.
    if (!state || state.until < Date.now() || !state.sessions.has(payload.sid ?? '')) state = await this.loadAccess(payload.sub);
    if (!state.active || !payload.sid || !state.sessions.has(payload.sid)) throw new AuthError('Session ended');
    return {
      ...payload, role: state.role, orgId: state.orgId, email: state.email, demo: state.demo,
      platform: isPlatformAdmin(state.role, state.email) && !state.demo,
    };
  }

  private async loadAccess(userId: string): Promise<AccessState> {
    const user = await User.findById(userId).select('+sessions').lean();
    if (!user) throw new AuthError('Unknown user');
    const org = await Organization.findById(user.orgId).select('isDemo suspended').lean();
    const state: AccessState = {
      active: user.isActive && !!org && !org.suspended,
      demo: org?.isDemo ?? false,
      role: user.role,
      orgId: String(user.orgId),
      email: user.email,
      sessions: new Set((user.sessions ?? []).map((s: ISession) => s.id)),
      until: Date.now() + ACCESS_CACHE_MS,
    };
    if (this.access.size > 5000) this.access.clear();
    this.access.set(userId, state);
    return state;
  }

  private async startSession(identity: { id: string; email: string; orgId: string; role: UserRole }, client: ClientInfo, keep = MAX_SESSIONS): Promise<AuthTokens> {
    const sid = randomUUID();
    const tokens = this.sign(identity, sid);
    const now = new Date();
    const session: ISession = {
      id: sid, hash: sha256(tokens.refreshToken), createdAt: now, lastUsedAt: now,
      userAgent: client.userAgent?.slice(0, 200), ip: client.ip,
    };
    await User.updateOne({ _id: identity.id }, {
      $set: { lastLoginAt: now },
      $push: { sessions: { $each: [session], $slice: -keep } },
    });
    this.access.delete(identity.id);
    return tokens;
  }

  private sign(identity: { id: string; email: string; orgId: string; role: UserRole }, sid: string): AuthTokens {
    const payload: JwtPayload = { sub: identity.id, email: identity.email, orgId: identity.orgId, role: identity.role, sid };
    const accessToken = jwt.sign(payload, config.jwt.secret, { expiresIn: config.jwt.expiresIn as any, algorithm: ALGORITHM });
    const refreshToken = jwt.sign(payload, config.jwt.refreshSecret, {
      expiresIn: config.jwt.refreshExpiresIn as any, algorithm: ALGORITHM, jwtid: randomUUID(),
    });
    const { iat = 0, exp = 0 } = jwt.decode(accessToken) as JwtPayload;
    return { accessToken, refreshToken, expiresIn: exp - iat };
  }
}

export const authService = new AuthService();
