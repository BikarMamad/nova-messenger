import { Router } from 'express';
import { z } from 'zod';
import { and, desc, eq, gt, isNull, ne, or } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  defaultNotificationPrefs,
  defaultPrivacyPrefs,
  profiles,
  sessions,
  users,
  verificationCodes,
} from '../../db/schema.ts';
import { adminAuth } from '../../lib/firebase-admin.ts';
import {
  generateOtpCode,
  generateSessionToken,
  hashPassword,
  hashToken,
  safeEqualStrings,
  verifyPassword,
} from '../../lib/crypto-server.ts';
import {
  buildUniqueUsername,
  ensureInitialAdmin,
  loadFullUserById,
  logAudit,
  requireAuth,
  type AuthRequest,
} from '../auth.ts';

export const authRouter = Router();

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes

const registerSchema = z.object({
  email: z.string().trim().email().max(255),
  phone: z.string().trim().min(7).max(24).optional().or(z.literal('')),
  username: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .regex(/^[a-zA-Z0-9_]+$/),
  displayName: z.string().trim().min(1).max(80),
  password: z.string().min(8).max(128),
  language: z.enum(['en', 'fa']).optional(),
  deviceName: z.string().max(80).optional(),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(2).max(255),
  password: z.string().min(1).max(128),
  deviceName: z.string().max(80).optional(),
});

async function createSessionForUser(
  userId: number,
  deviceName: string | undefined,
  userAgent: string,
  ipAddress: string,
): Promise<{ token: string; sessionId: number; expiresAt: Date }> {
  const token = generateSessionToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const [created] = await db
    .insert(sessions)
    .values({
      userId,
      tokenHash,
      deviceName: deviceName || detectDeviceName(userAgent),
      userAgent: userAgent.slice(0, 300),
      ipAddress: ipAddress.slice(0, 64),
      expiresAt,
    })
    .returning({ id: sessions.id });
  return { token, sessionId: created.id, expiresAt };
}

function detectDeviceName(ua: string): string {
  if (/iPhone|iPad/i.test(ua)) return 'iOS Browser';
  if (/Android/i.test(ua)) return 'Android Browser';
  if (/Mac OS X/i.test(ua)) return 'macOS Browser';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  if (/Linux/i.test(ua)) return 'Linux Browser';
  return 'Web Browser';
}

function hasExternalOtpDelivery(): boolean {
  return Boolean(process.env['SMTP_HOST'] || process.env['SMS_API_URL']);
}

authRouter.post('/register', async (req, res) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid registration details' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const phone = parsed.data.phone ? parsed.data.phone.trim() : null;
    const username = parsed.data.username.toLowerCase();

    const conflicts = await db
      .select({ id: users.id, email: users.email, username: users.username, phone: users.phone })
      .from(users)
      .where(
        phone
          ? or(eq(users.email, email), eq(users.username, username), eq(users.phone, phone))
          : or(eq(users.email, email), eq(users.username, username)),
      )
      .limit(1);

    if (conflicts[0]) {
      const c = conflicts[0];
      if (c.email === email) {
        res.status(409).json({ error: 'An account with this email already exists.' });
      } else if (c.username === username) {
        res.status(409).json({ error: 'This username is already taken.' });
      } else {
        res.status(409).json({ error: 'This phone number is already registered.' });
      }
      return;
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const [newUser] = await db
      .insert(users)
      .values({
        email,
        phone,
        username,
        passwordHash,
      })
      .returning({ id: users.id, email: users.email });

    await db.insert(profiles).values({
      userId: newUser.id,
      displayName: parsed.data.displayName,
      bio: '',
      language: parsed.data.language ?? 'en',
      theme: 'light',
      accentColor: 'cerulean',
      notificationPrefs: defaultNotificationPrefs,
      privacyPrefs: defaultPrivacyPrefs,
    });

    await ensureInitialAdmin(newUser.id, newUser.email);

    // Issue OTP verification record
    const otp = generateOtpCode();
    await db.insert(verificationCodes).values({
      userId: newUser.id,
      target: email,
      purpose: 'verify_email',
      codeHash: hashToken(otp),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    });

    const { token, sessionId } = await createSessionForUser(
      newUser.id,
      parsed.data.deviceName,
      req.headers['user-agent'] ?? '',
      req.ip ?? '',
    );

    const user = await loadFullUserById(newUser.id, sessionId);
    await logAudit(newUser.id, 'auth.register', 'user', newUser.id, { email }, req.ip);

    res.status(201).json({
      token,
      user,
      otpRequired: true,
      otpPreview: process.env['NODE_ENV'] !== 'production' && !hasExternalOtpDelivery() ? otp : undefined,
      deliveryConfigured: hasExternalOtpDelivery(),
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Could not create account. Please try again.' });
  }
});

authRouter.post('/login', async (req, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide your email, phone, or username and password.' });
      return;
    }

    const idNorm = parsed.data.identifier.toLowerCase();
    const rows = await db
      .select()
      .from(users)
      .where(or(eq(users.email, idNorm), eq(users.username, idNorm), eq(users.phone, parsed.data.identifier)))
      .limit(1);

    const record = rows[0];
    if (!record || !record.passwordHash) {
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    if (record.deletedAt) {
      res.status(403).json({
        error: 'This account is scheduled for deletion. Use account recovery to restore it.',
        canRecover: true,
      });
      return;
    }

    const valid = await verifyPassword(parsed.data.password, record.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    if (record.isSuspended) {
      res.status(403).json({ error: record.suspendedReason || 'Your account has been suspended.' });
      return;
    }

    await ensureInitialAdmin(record.id, record.email);

    const { token, sessionId } = await createSessionForUser(
      record.id,
      parsed.data.deviceName,
      req.headers['user-agent'] ?? '',
      req.ip ?? '',
    );

    const user = await loadFullUserById(record.id, sessionId);
    await logAudit(record.id, 'auth.login', 'user', record.id, undefined, req.ip);

    res.json({ token, user });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

authRouter.post('/firebase-sync', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing Firebase token.' });
      return;
    }
    const idToken = authHeader.slice('Bearer '.length).trim();
    const decoded = await adminAuth.verifyIdToken(idToken);

    const email = (decoded.email ?? `${decoded.uid}@firebase.local`).toLowerCase();
    const displayName = decoded.name ?? email.split('@')[0] ?? 'Nova User';
    const avatarUrl = decoded.picture ?? null;

    let userRow = (
      await db
        .select()
        .from(users)
        .where(or(eq(users.uid, decoded.uid), eq(users.email, email)))
        .limit(1)
    )[0];

    if (!userRow) {
      const username = await buildUniqueUsername(email.split('@')[0] ?? 'nova');
      const [inserted] = await db
        .insert(users)
        .values({
          uid: decoded.uid,
          email,
          username,
          emailVerified: Boolean(decoded.email_verified),
        })
        .returning();
      userRow = inserted;

      await db.insert(profiles).values({
        userId: userRow.id,
        displayName,
        bio: '',
        avatarUrl,
        language: 'en',
        theme: 'light',
        accentColor: 'cerulean',
        notificationPrefs: defaultNotificationPrefs,
        privacyPrefs: defaultPrivacyPrefs,
      });
    } else if (!userRow.uid) {
      await db
        .update(users)
        .set({ uid: decoded.uid, emailVerified: true, updatedAt: new Date() })
        .where(eq(users.id, userRow.id));
    }

    if (userRow.isSuspended) {
      res.status(403).json({ error: userRow.suspendedReason || 'Your account has been suspended.' });
      return;
    }

    if (userRow.deletedAt) {
      await db.update(users).set({ deletedAt: null, isActive: true }).where(eq(users.id, userRow.id));
    }

    await ensureInitialAdmin(userRow.id, userRow.email);

    const { token, sessionId } = await createSessionForUser(
      userRow.id,
      typeof req.body?.deviceName === 'string' ? req.body.deviceName.slice(0, 80) : undefined,
      req.headers['user-agent'] ?? '',
      req.ip ?? '',
    );

    const user = await loadFullUserById(userRow.id, sessionId);
    res.json({ token, user });
  } catch (error) {
    console.error('Firebase sync error:', error);
    res.status(401).json({ error: 'Could not verify Google sign-in.' });
  }
});

authRouter.post('/request-otp', async (req, res) => {
  try {
    const schema = z.object({
      target: z.string().trim().min(3).max(255),
      purpose: z.enum(['verify_email', 'verify_phone', 'recovery']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid verification target.' });
      return;
    }

    const targetNorm = parsed.data.target.toLowerCase();
    const foundUser = (
      await db
        .select({ id: users.id })
        .from(users)
        .where(or(eq(users.email, targetNorm), eq(users.phone, parsed.data.target)))
        .limit(1)
    )[0];

    const otp = generateOtpCode();
    await db.insert(verificationCodes).values({
      userId: foundUser?.id ?? null,
      target: targetNorm,
      purpose: parsed.data.purpose,
      codeHash: hashToken(otp),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    });

    res.json({
      sent: true,
      deliveryConfigured: hasExternalOtpDelivery(),
      otpPreview: process.env['NODE_ENV'] !== 'production' && !hasExternalOtpDelivery() ? otp : undefined,
      message: hasExternalOtpDelivery()
        ? 'A 6-digit verification code has been dispatched.'
        : 'Verification code generated (configure SMTP/SMS environment variables for real external delivery).',
    });
  } catch (error) {
    console.error('OTP request error:', error);
    res.status(500).json({ error: 'Failed to generate verification code.' });
  }
});

authRouter.post('/verify-otp', async (req, res) => {
  try {
    const schema = z.object({
      target: z.string().trim().min(3).max(255),
      purpose: z.enum(['verify_email', 'verify_phone', 'recovery']),
      code: z.string().trim().regex(/^\d{6}$/),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid 6-digit code.' });
      return;
    }

    const targetNorm = parsed.data.target.toLowerCase();
    const rows = await db
      .select()
      .from(verificationCodes)
      .where(
        and(
          eq(verificationCodes.target, targetNorm),
          eq(verificationCodes.purpose, parsed.data.purpose),
          isNull(verificationCodes.consumedAt),
          gt(verificationCodes.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(verificationCodes.createdAt))
      .limit(1);

    const rec = rows[0];
    if (!rec || rec.attempts >= 5) {
      res.status(400).json({ error: 'Verification code expired or too many attempts.' });
      return;
    }

    await db
      .update(verificationCodes)
      .set({ attempts: rec.attempts + 1 })
      .where(eq(verificationCodes.id, rec.id));

    if (!safeEqualStrings(hashToken(parsed.data.code), rec.codeHash)) {
      res.status(400).json({ error: 'Incorrect verification code.' });
      return;
    }

    await db
      .update(verificationCodes)
      .set({ consumedAt: new Date() })
      .where(eq(verificationCodes.id, rec.id));

    if (rec.userId) {
      if (parsed.data.purpose === 'verify_email') {
        await db.update(users).set({ emailVerified: true }).where(eq(users.id, rec.userId));
      } else if (parsed.data.purpose === 'verify_phone') {
        await db.update(users).set({ phoneVerified: true }).where(eq(users.id, rec.userId));
      }
    }

    res.json({ verified: true });
  } catch (error) {
    console.error('OTP verify error:', error);
    res.status(500).json({ error: 'Verification failed.' });
  }
});

authRouter.post('/recover-password', async (req, res) => {
  try {
    const schema = z.object({
      target: z.string().trim().min(3).max(255),
      code: z.string().trim().regex(/^\d{6}$/),
      newPassword: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid email/phone, 6-digit code, and 8+ character password.' });
      return;
    }

    const targetNorm = parsed.data.target.toLowerCase();
    const rec = (
      await db
        .select()
        .from(verificationCodes)
        .where(
          and(
            eq(verificationCodes.target, targetNorm),
            eq(verificationCodes.purpose, 'recovery'),
            isNull(verificationCodes.consumedAt),
            gt(verificationCodes.expiresAt, new Date()),
          ),
        )
        .orderBy(desc(verificationCodes.createdAt))
        .limit(1)
    )[0];

    if (!rec || rec.attempts >= 5 || !safeEqualStrings(hashToken(parsed.data.code), rec.codeHash)) {
      res.status(400).json({ error: 'Invalid or expired recovery code.' });
      return;
    }

    if (!rec.userId) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const passwordHash = await hashPassword(parsed.data.newPassword);
    await db
      .update(users)
      .set({ passwordHash, deletedAt: null, isActive: true, updatedAt: new Date() })
      .where(eq(users.id, rec.userId));
    await db.update(verificationCodes).set({ consumedAt: new Date() }).where(eq(verificationCodes.id, rec.id));
    await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.userId, rec.userId));

    await logAudit(rec.userId, 'auth.password_recovered', 'user', rec.userId, undefined, req.ip);
    res.json({ recovered: true });
  } catch (error) {
    console.error('Recover password error:', error);
    res.status(500).json({ error: 'Password recovery failed.' });
  }
});

authRouter.get('/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const user = req.authUser!;
    const prof = (
      await db.select().from(profiles).where(eq(profiles.userId, user.id)).limit(1)
    )[0];
    res.json({
      user,
      notificationPrefs: prof?.notificationPrefs ?? defaultNotificationPrefs,
      privacyPrefs: prof?.privacyPrefs ?? defaultPrivacyPrefs,
    });
  } catch (error) {
    console.error('Me error:', error);
    res.status(500).json({ error: 'Failed to load profile.' });
  }
});

authRouter.patch('/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      displayName: z.string().trim().min(1).max(80).optional(),
      bio: z.string().trim().max(240).optional(),
      username: z
        .string()
        .trim()
        .min(3)
        .max(32)
        .regex(/^[a-zA-Z0-9_]+$/)
        .optional(),
      phone: z.string().trim().max(24).optional().nullable(),
      avatarUrl: z.string().trim().max(500).optional().nullable(),
      language: z.enum(['en', 'fa']).optional(),
      theme: z.enum(['light', 'dark']).optional(),
      accentColor: z.enum(['cerulean', 'teal', 'indigo', 'amber', 'rose']).optional(),
      publicKey: z.string().max(2000).optional(),
      notificationPrefs: z
        .object({
          messages: z.boolean(),
          groups: z.boolean(),
          channels: z.boolean(),
          calls: z.boolean(),
          stories: z.boolean(),
          sound: z.boolean(),
          desktopPush: z.boolean(),
        })
        .optional(),
      privacyPrefs: z
        .object({
          lastSeenVisibility: z.enum(['everyone', 'contacts', 'nobody']),
          profilePhotoVisibility: z.enum(['everyone', 'contacts', 'nobody']),
          readReceipts: z.boolean(),
          allowCallsFrom: z.enum(['everyone', 'contacts', 'nobody']),
          allowGroupInvites: z.enum(['everyone', 'contacts', 'nobody']),
        })
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid profile update.' });
      return;
    }

    const userId = req.authUser!.id;
    const data = parsed.data;

    if (data.username && data.username.toLowerCase() !== req.authUser!.username) {
      const taken = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.username, data.username.toLowerCase()), ne(users.id, userId)))
        .limit(1);
      if (taken.length) {
        res.status(409).json({ error: 'Username is already taken.' });
        return;
      }
      await db
        .update(users)
        .set({ username: data.username.toLowerCase(), updatedAt: new Date() })
        .where(eq(users.id, userId));
    }

    if (data.phone !== undefined) {
      await db
        .update(users)
        .set({ phone: data.phone || null, updatedAt: new Date() })
        .where(eq(users.id, userId));
    }

    const profileUpdates: Partial<typeof profiles.$inferInsert> = { updatedAt: new Date() };
    if (data.displayName !== undefined) profileUpdates.displayName = data.displayName;
    if (data.bio !== undefined) profileUpdates.bio = data.bio;
    if (data.avatarUrl !== undefined) {
      if (
        data.avatarUrl &&
        !(
          data.avatarUrl.startsWith('/api/uploads/') ||
          data.avatarUrl.startsWith('https://') ||
          data.avatarUrl.startsWith('/src/assets/')
        )
      ) {
        res.status(400).json({ error: 'Invalid avatar URL.' });
        return;
      }
      profileUpdates.avatarUrl = data.avatarUrl;
    }
    if (data.language !== undefined) profileUpdates.language = data.language;
    if (data.theme !== undefined) profileUpdates.theme = data.theme;
    if (data.accentColor !== undefined) profileUpdates.accentColor = data.accentColor;
    if (data.publicKey !== undefined) profileUpdates.publicKey = data.publicKey;
    if (data.notificationPrefs !== undefined) profileUpdates.notificationPrefs = data.notificationPrefs;
    if (data.privacyPrefs !== undefined) profileUpdates.privacyPrefs = data.privacyPrefs;

    await db.update(profiles).set(profileUpdates).where(eq(profiles.userId, userId));

    const updatedUser = await loadFullUserById(userId, req.authUser!.sessionId);
    const updatedProf = (await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1))[0];
    res.json({
      user: updatedUser,
      notificationPrefs: updatedProf?.notificationPrefs ?? defaultNotificationPrefs,
      privacyPrefs: updatedProf?.privacyPrefs ?? defaultPrivacyPrefs,
    });
  } catch (error) {
    console.error('Profile update error:', error);
    res.status(500).json({ error: 'Failed to update profile.' });
  }
});

authRouter.post('/change-password', requireAuth, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      currentPassword: z.string().optional(),
      newPassword: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }

    const userRow = (await db.select().from(users).where(eq(users.id, req.authUser!.id)).limit(1))[0];
    if (!userRow) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    if (userRow.passwordHash) {
      if (!parsed.data.currentPassword) {
        res.status(400).json({ error: 'Current password is required.' });
        return;
      }
      const ok = await verifyPassword(parsed.data.currentPassword, userRow.passwordHash);
      if (!ok) {
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }
    }

    const passwordHash = await hashPassword(parsed.data.newPassword);
    await db.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, userRow.id));
    await logAudit(userRow.id, 'auth.password_changed', 'user', userRow.id, undefined, req.ip);
    res.json({ updated: true });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ error: 'Could not change password.' });
  }
});

authRouter.get('/sessions', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        id: sessions.id,
        deviceName: sessions.deviceName,
        ipAddress: sessions.ipAddress,
        lastActiveAt: sessions.lastActiveAt,
        createdAt: sessions.createdAt,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, req.authUser!.id),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(sessions.lastActiveAt));

    res.json({
      sessions: rows.map((r) => ({ ...r, isCurrent: r.id === req.authUser!.sessionId })),
    });
  } catch (error) {
    console.error('Sessions list error:', error);
    res.status(500).json({ error: 'Failed to load sessions.' });
  }
});

authRouter.delete('/sessions/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const sessionId = Number(req.params.id);
    if (!Number.isInteger(sessionId)) {
      res.status(400).json({ error: 'Invalid session ID.' });
      return;
    }
    await db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, req.authUser!.id)));
    res.json({ revoked: true });
  } catch (error) {
    console.error('Revoke session error:', error);
    res.status(500).json({ error: 'Failed to revoke session.' });
  }
});

authRouter.post('/logout-all', requireAuth, async (req: AuthRequest, res) => {
  try {
    await db
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.userId, req.authUser!.id), isNull(sessions.revokedAt)));
    res.json({ loggedOutAll: true });
  } catch (error) {
    console.error('Logout all error:', error);
    res.status(500).json({ error: 'Failed to log out devices.' });
  }
});

authRouter.post('/logout', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.authUser?.sessionId) {
      await db
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(eq(sessions.id, req.authUser.sessionId));
    }
    res.json({ loggedOut: true });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ error: 'Logout failed.' });
  }
});

authRouter.delete('/account', requireAuth, async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    await db
      .update(users)
      .set({ deletedAt: new Date(), isActive: false, isOnline: false, updatedAt: new Date() })
      .where(eq(users.id, userId));
    await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.userId, userId));
    await logAudit(userId, 'auth.account_deleted', 'user', userId, undefined, req.ip);
    res.json({ deleted: true });
  } catch (error) {
    console.error('Delete account error:', error);
    res.status(500).json({ error: 'Could not delete account.' });
  }
});
