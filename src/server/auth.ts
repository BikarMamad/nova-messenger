import type { NextFunction, Request, Response } from 'express';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { admins, auditLogs, profiles, sessions, users, type AdminPermissions } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { hashToken } from '../lib/crypto-server.ts';

export interface AuthenticatedUser {
  id: number;
  uid: string | null;
  email: string;
  phone: string | null;
  username: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  language: string;
  theme: string;
  accentColor: string;
  emailVerified: boolean;
  phoneVerified: boolean;
  isSuspended: boolean;
  publicKey: string | null;
  adminRole: string | null;
  adminPermissions: AdminPermissions | null;
  sessionId?: number;
}

export interface AuthRequest extends Request {
  authUser?: AuthenticatedUser;
  rawToken?: string;
}

const DEFAULT_ADMIN_EMAIL = (process.env['ADMIN_EMAIL'] || 'pouriyakp17@gmail.com').toLowerCase();

export async function loadFullUserById(userId: number, sessionId?: number): Promise<AuthenticatedUser | null> {
  try {
    const rows = await db
      .select({
        id: users.id,
        uid: users.uid,
        email: users.email,
        phone: users.phone,
        username: users.username,
        emailVerified: users.emailVerified,
        phoneVerified: users.phoneVerified,
        isSuspended: users.isSuspended,
        deletedAt: users.deletedAt,
        displayName: profiles.displayName,
        bio: profiles.bio,
        avatarUrl: profiles.avatarUrl,
        language: profiles.language,
        theme: profiles.theme,
        accentColor: profiles.accentColor,
        publicKey: profiles.publicKey,
        adminRole: admins.role,
        adminPermissions: admins.permissions,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .leftJoin(admins, eq(admins.userId, users.id))
      .where(and(eq(users.id, userId), isNull(users.deletedAt)))
      .limit(1);

    const row = rows[0];
    if (!row) return null;

    return {
      id: row.id,
      uid: row.uid,
      email: row.email,
      phone: row.phone,
      username: row.username,
      displayName: row.displayName ?? row.username,
      bio: row.bio ?? '',
      avatarUrl: row.avatarUrl ?? null,
      language: row.language ?? 'en',
      theme: row.theme ?? 'light',
      accentColor: row.accentColor ?? 'cerulean',
      emailVerified: row.emailVerified,
      phoneVerified: row.phoneVerified,
      isSuspended: row.isSuspended,
      publicKey: row.publicKey ?? null,
      adminRole: row.adminRole ?? null,
      adminPermissions: row.adminPermissions ?? null,
      sessionId,
    };
  } catch (error) {
    console.error('Failed to load user record:', error);
    return null;
  }
}

export async function ensureInitialAdmin(userId: number, email: string): Promise<void> {
  if (!DEFAULT_ADMIN_EMAIL || email.toLowerCase() !== DEFAULT_ADMIN_EMAIL) return;
  try {
    await db
      .insert(admins)
      .values({
        userId,
        role: 'super_admin',
        permissions: {
          manageUsers: true,
          manageGroups: true,
          manageChannels: true,
          reviewReports: true,
          viewAuditLogs: true,
          manageAdmins: true,
        },
      })
      .onConflictDoNothing({ target: admins.userId });
  } catch (err) {
    console.error('Failed to ensure initial admin:', err);
  }
}

export async function resolveUserFromToken(token: string): Promise<AuthenticatedUser | null> {
  if (!token) return null;

  // 1. Check server-side opaque session tokens (stored as SHA-256 hash)
  const tokenHash = hashToken(token);
  try {
    const sessRows = await db
      .select({
        id: sessions.id,
        userId: sessions.userId,
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.tokenHash, tokenHash),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .limit(1);

    if (sessRows[0]) {
      const user = await loadFullUserById(sessRows[0].userId, sessRows[0].id);
      if (user && !user.isSuspended) {
        // Update session activity asynchronously without blocking response
        void db
          .update(sessions)
          .set({ lastActiveAt: new Date() })
          .where(eq(sessions.id, sessRows[0].id))
          .catch(() => {});
        return user;
      }
      return null;
    }
  } catch (err) {
    console.error('Session lookup error:', err);
  }

  // 2. Fallback: verify Firebase ID token cryptographically
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const existing = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.uid, decoded.uid))
      .limit(1);

    if (existing[0]) {
      await ensureInitialAdmin(existing[0].id, existing[0].email);
      const user = await loadFullUserById(existing[0].id);
      if (user && !user.isSuspended) return user;
      return null;
    }
  } catch {
    // Invalid token
  }

  return null;
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token missing' });
    return;
  }

  const user = await resolveUserFromToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid, expired, or suspended session' });
    return;
  }

  req.authUser = user;
  req.rawToken = token;
  next();
}

export function requireAdmin(permission?: keyof AdminPermissions) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    const user = req.authUser;
    if (!user || !user.adminRole || !user.adminPermissions) {
      res.status(403).json({ error: 'Administrator access required' });
      return;
    }
    if (permission && !user.adminPermissions[permission] && user.adminRole !== 'super_admin') {
      res.status(403).json({ error: 'Insufficient administrator permissions' });
      return;
    }
    next();
  };
}

export async function logAudit(
  actorId: number | null,
  action: string,
  targetType?: string,
  targetId?: number,
  metadata?: Record<string, unknown>,
  ipAddress?: string,
): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorId,
      action,
      targetType: targetType ?? null,
      targetId: targetId ?? null,
      metadata: metadata ?? null,
      ipAddress: ipAddress ?? null,
    });
  } catch (err) {
    console.error('Failed to write audit log:', err);
  }
}

export async function buildUniqueUsername(seed: string): Promise<string> {
  const clean = seed
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 20) || 'nova_user';
  let candidate = clean;
  for (let i = 0; i < 8; i++) {
    const found = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, candidate))
      .limit(1);
    if (!found.length) return candidate;
    candidate = `${clean}_${Math.floor(100 + Math.random() * 8999)}`;
  }
  return `${clean}_${Date.now().toString(36).slice(-5)}`;
}
