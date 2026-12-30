import { Router } from 'express';
import { z } from 'zod';
import { desc, eq, gt, ilike, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  admins,
  auditLogs,
  channels,
  groups,
  messages,
  profiles,
  reports,
  sessions,
  users,
} from '../../db/schema.ts';
import { logAudit, requireAdmin, requireAuth, type AuthRequest } from '../auth.ts';
import { getOnlineUserIds } from '../ws.ts';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin());

adminRouter.get('/overview', async (_req: AuthRequest, res) => {
  try {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [
      userCount,
      newUsersCount,
      messageCount,
      groupCount,
      channelCount,
      pendingReportsCount,
    ] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` }).from(users),
      db.select({ count: sql<number>`count(*)::int` }).from(users).where(gt(users.createdAt, sevenDaysAgo)),
      db.select({ count: sql<number>`count(*)::int` }).from(messages),
      db.select({ count: sql<number>`count(*)::int` }).from(groups),
      db.select({ count: sql<number>`count(*)::int` }).from(channels),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(reports)
        .where(eq(reports.status, 'pending')),
    ]);

    const recentMessagesByDay = await db
      .select({
        day: sql<string>`to_char(${messages.createdAt}, 'YYYY-MM-DD')`,
        count: sql<number>`count(*)::int`,
      })
      .from(messages)
      .where(gt(messages.createdAt, sevenDaysAgo))
      .groupBy(sql`to_char(${messages.createdAt}, 'YYYY-MM-DD')`)
      .orderBy(sql`to_char(${messages.createdAt}, 'YYYY-MM-DD')`);

    const recentUsersByDay = await db
      .select({
        day: sql<string>`to_char(${users.createdAt}, 'YYYY-MM-DD')`,
        count: sql<number>`count(*)::int`,
      })
      .from(users)
      .where(gt(users.createdAt, sevenDaysAgo))
      .groupBy(sql`to_char(${users.createdAt}, 'YYYY-MM-DD')`)
      .orderBy(sql`to_char(${users.createdAt}, 'YYYY-MM-DD')`);

    const onlineCount = getOnlineUserIds().length;

    res.json({
      stats: {
        totalUsers: userCount[0]?.count ?? 0,
        activeUsers: onlineCount,
        newRegistrations7d: newUsersCount[0]?.count ?? 0,
        totalMessages: messageCount[0]?.count ?? 0,
        totalGroups: groupCount[0]?.count ?? 0,
        totalChannels: channelCount[0]?.count ?? 0,
        pendingReports: pendingReportsCount[0]?.count ?? 0,
      },
      charts: {
        messagesByDay: recentMessagesByDay,
        usersByDay: recentUsersByDay,
      },
    });
  } catch (error) {
    console.error('Admin overview error:', error);
    res.status(500).json({ error: 'Failed to load analytics.' });
  }
});

adminRouter.get('/users', requireAdmin('manageUsers'), async (req: AuthRequest, res) => {
  try {
    const q = String(req.query.q ?? '').trim();
    const baseSelect = db
      .select({
        id: users.id,
        email: users.email,
        username: users.username,
        phone: users.phone,
        isOnline: users.isOnline,
        isSuspended: users.isSuspended,
        suspendedReason: users.suspendedReason,
        lastSeenAt: users.lastSeenAt,
        createdAt: users.createdAt,
        displayName: profiles.displayName,
        avatarUrl: profiles.avatarUrl,
        adminRole: admins.role,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .leftJoin(admins, eq(admins.userId, users.id));

    const rows = q
      ? await baseSelect
          .where(
            or(
              ilike(users.email, `%${q}%`),
              ilike(users.username, `%${q}%`),
              ilike(profiles.displayName, `%${q}%`),
            ),
          )
          .orderBy(desc(users.createdAt))
          .limit(100)
      : await baseSelect.orderBy(desc(users.createdAt)).limit(100);

    const onlineSet = new Set(getOnlineUserIds());
    res.json({
      users: rows.map((r) => ({ ...r, isOnline: onlineSet.has(r.id) || r.isOnline })),
    });
  } catch (error) {
    console.error('Admin list users error:', error);
    res.status(500).json({ error: 'Failed to load users.' });
  }
});

adminRouter.patch('/users/:id/status', requireAdmin('manageUsers'), async (req: AuthRequest, res) => {
  try {
    const targetId = Number(req.params.id);
    const schema = z.object({
      isSuspended: z.boolean(),
      reason: z.string().max(240).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || !Number.isInteger(targetId)) {
      res.status(400).json({ error: 'Invalid status update.' });
      return;
    }

    if (targetId === req.authUser!.id) {
      res.status(400).json({ error: 'Cannot suspend your own administrator account.' });
      return;
    }

    await db
      .update(users)
      .set({
        isSuspended: parsed.data.isSuspended,
        suspendedReason: parsed.data.isSuspended ? parsed.data.reason ?? 'Suspended by administrator' : null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, targetId));

    if (parsed.data.isSuspended) {
      await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.userId, targetId));
    }

    await logAudit(
      req.authUser!.id,
      parsed.data.isSuspended ? 'admin.user_suspended' : 'admin.user_restored',
      'user',
      targetId,
      { reason: parsed.data.reason },
      req.ip,
    );

    res.json({ updated: true });
  } catch (error) {
    console.error('Admin status error:', error);
    res.status(500).json({ error: 'Failed to update user status.' });
  }
});

adminRouter.get('/groups', requireAdmin('manageGroups'), async (_req, res) => {
  try {
    const rows = await db.select().from(groups).orderBy(desc(groups.createdAt)).limit(100);
    res.json({ groups: rows });
  } catch (error) {
    console.error('Admin groups error:', error);
    res.status(500).json({ error: 'Failed to load groups.' });
  }
});

adminRouter.get('/channels', requireAdmin('manageChannels'), async (_req, res) => {
  try {
    const rows = await db.select().from(channels).orderBy(desc(channels.createdAt)).limit(100);
    res.json({ channels: rows });
  } catch (error) {
    console.error('Admin channels error:', error);
    res.status(500).json({ error: 'Failed to load channels.' });
  }
});

adminRouter.get('/reports', requireAdmin('reviewReports'), async (_req, res) => {
  try {
    const rows = await db
      .select({
        id: reports.id,
        reporterId: reports.reporterId,
        targetType: reports.targetType,
        targetId: reports.targetId,
        reason: reports.reason,
        details: reports.details,
        status: reports.status,
        resolutionNote: reports.resolutionNote,
        createdAt: reports.createdAt,
        reporterUsername: users.username,
      })
      .from(reports)
      .leftJoin(users, eq(users.id, reports.reporterId))
      .orderBy(desc(reports.createdAt))
      .limit(100);
    res.json({ reports: rows });
  } catch (error) {
    console.error('Admin reports error:', error);
    res.status(500).json({ error: 'Failed to load reports.' });
  }
});

adminRouter.patch('/reports/:id', requireAdmin('reviewReports'), async (req: AuthRequest, res) => {
  try {
    const reportId = Number(req.params.id);
    const schema = z.object({
      status: z.enum(['reviewing', 'resolved', 'dismissed']),
      resolutionNote: z.string().max(400).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || !Number.isInteger(reportId)) {
      res.status(400).json({ error: 'Invalid report update.' });
      return;
    }

    await db
      .update(reports)
      .set({
        status: parsed.data.status,
        resolutionNote: parsed.data.resolutionNote ?? null,
        resolvedById: req.authUser!.id,
        updatedAt: new Date(),
      })
      .where(eq(reports.id, reportId));

    await logAudit(
      req.authUser!.id,
      'admin.report_updated',
      'report',
      reportId,
      { status: parsed.data.status },
      req.ip,
    );

    res.json({ updated: true });
  } catch (error) {
    console.error('Admin report update error:', error);
    res.status(500).json({ error: 'Failed to update report.' });
  }
});

adminRouter.get('/audit-logs', requireAdmin('viewAuditLogs'), async (_req, res) => {
  try {
    const rows = await db
      .select({
        id: auditLogs.id,
        actorId: auditLogs.actorId,
        action: auditLogs.action,
        targetType: auditLogs.targetType,
        targetId: auditLogs.targetId,
        metadata: auditLogs.metadata,
        ipAddress: auditLogs.ipAddress,
        createdAt: auditLogs.createdAt,
        actorUsername: users.username,
      })
      .from(auditLogs)
      .leftJoin(users, eq(users.id, auditLogs.actorId))
      .orderBy(desc(auditLogs.createdAt))
      .limit(100);
    res.json({ logs: rows });
  } catch (error) {
    console.error('Admin audit logs error:', error);
    res.status(500).json({ error: 'Failed to load audit logs.' });
  }
});
