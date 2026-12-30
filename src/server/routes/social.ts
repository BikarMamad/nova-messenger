import { Router } from 'express';
import { z } from 'zod';
import { and, desc, eq, gt, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  blocks,
  calls,
  channelMembers,
  channels,
  contacts,
  conversationMembers,
  conversations,
  groupMembers,
  groups,
  notifications,
  profiles,
  reports,
  stories,
  storyViews,
  users,
} from '../../db/schema.ts';
import { generateInviteCode } from '../../lib/crypto-server.ts';
import { requireAuth, type AuthRequest } from '../auth.ts';
import { isUserOnline, sendToUser } from '../ws.ts';

export const socialRouter = Router();
socialRouter.use(requireAuth);

// --- CONTACTS ---
socialRouter.get('/contacts', async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const rows = await db
      .select({
        id: contacts.id,
        contactUserId: contacts.contactUserId,
        nickname: contacts.nickname,
        isFavorite: contacts.isFavorite,
        username: users.username,
        email: users.email,
        phone: users.phone,
        isOnline: users.isOnline,
        lastSeenAt: users.lastSeenAt,
        displayName: profiles.displayName,
        bio: profiles.bio,
        avatarUrl: profiles.avatarUrl,
      })
      .from(contacts)
      .innerJoin(users, eq(users.id, contacts.contactUserId))
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(eq(contacts.userId, userId))
      .orderBy(desc(contacts.isFavorite), profiles.displayName);

    res.json({
      contacts: rows.map((r) => ({ ...r, isOnline: isUserOnline(r.contactUserId) || r.isOnline })),
    });
  } catch (error) {
    console.error('List contacts error:', error);
    res.status(500).json({ error: 'Failed to load contacts.' });
  }
});

socialRouter.post('/contacts', async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      contactUserId: z.number().int().positive(),
      nickname: z.string().trim().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || parsed.data.contactUserId === req.authUser!.id) {
      res.status(400).json({ error: 'Invalid contact user.' });
      return;
    }

    await db
      .insert(contacts)
      .values({
        userId: req.authUser!.id,
        contactUserId: parsed.data.contactUserId,
        nickname: parsed.data.nickname ?? null,
      })
      .onConflictDoNothing();

    res.status(201).json({ added: true });
  } catch (error) {
    console.error('Add contact error:', error);
    res.status(500).json({ error: 'Failed to add contact.' });
  }
});

socialRouter.patch('/contacts/:contactUserId', async (req: AuthRequest, res) => {
  try {
    const contactUserId = Number(req.params.contactUserId);
    const schema = z.object({
      isFavorite: z.boolean().optional(),
      nickname: z.string().max(80).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || !Number.isInteger(contactUserId)) {
      res.status(400).json({ error: 'Invalid contact update.' });
      return;
    }

    const updates: Partial<typeof contacts.$inferInsert> = {};
    if (parsed.data.isFavorite !== undefined) updates.isFavorite = parsed.data.isFavorite;
    if (parsed.data.nickname !== undefined) updates.nickname = parsed.data.nickname;

    await db
      .update(contacts)
      .set(updates)
      .where(and(eq(contacts.userId, req.authUser!.id), eq(contacts.contactUserId, contactUserId)));
    res.json({ updated: true });
  } catch (error) {
    console.error('Update contact error:', error);
    res.status(500).json({ error: 'Failed to update contact.' });
  }
});

socialRouter.delete('/contacts/:contactUserId', async (req: AuthRequest, res) => {
  try {
    const contactUserId = Number(req.params.contactUserId);
    await db
      .delete(contacts)
      .where(and(eq(contacts.userId, req.authUser!.id), eq(contacts.contactUserId, contactUserId)));
    res.json({ deleted: true });
  } catch (error) {
    console.error('Delete contact error:', error);
    res.status(500).json({ error: 'Failed to remove contact.' });
  }
});

// Directory of users to discover / start chatting
socialRouter.get('/users/discover', async (req: AuthRequest, res) => {
  try {
    const q = String(req.query.q ?? '').trim();
    const userId = req.authUser!.id;
    const baseWhere = ne(users.id, userId);
    const whereClause = q
      ? and(
          baseWhere,
          or(ilike(users.username, `%${q}%`), ilike(profiles.displayName, `%${q}%`), ilike(users.email, `%${q}%`)),
        )
      : baseWhere;

    const rows = await db
      .select({
        id: users.id,
        username: users.username,
        displayName: profiles.displayName,
        bio: profiles.bio,
        avatarUrl: profiles.avatarUrl,
        isOnline: users.isOnline,
        lastSeenAt: users.lastSeenAt,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(whereClause)
      .limit(30);

    res.json({
      users: rows.map((u) => ({ ...u, isOnline: isUserOnline(u.id) || u.isOnline })),
    });
  } catch (error) {
    console.error('Discover users error:', error);
    res.status(500).json({ error: 'Failed to search users.' });
  }
});

// --- BLOCKS ---
socialRouter.get('/blocks', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        id: blocks.id,
        blockedId: blocks.blockedId,
        createdAt: blocks.createdAt,
        username: users.username,
        displayName: profiles.displayName,
        avatarUrl: profiles.avatarUrl,
      })
      .from(blocks)
      .innerJoin(users, eq(users.id, blocks.blockedId))
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(eq(blocks.blockerId, req.authUser!.id));
    res.json({ blocks: rows });
  } catch (error) {
    console.error('List blocks error:', error);
    res.status(500).json({ error: 'Failed to load blocked users.' });
  }
});

socialRouter.post('/blocks', async (req: AuthRequest, res) => {
  try {
    const blockedId = Number(req.body?.userId);
    if (!Number.isInteger(blockedId) || blockedId === req.authUser!.id) {
      res.status(400).json({ error: 'Invalid user to block.' });
      return;
    }
    await db
      .insert(blocks)
      .values({ blockerId: req.authUser!.id, blockedId })
      .onConflictDoNothing();
    res.status(201).json({ blocked: true });
  } catch (error) {
    console.error('Block user error:', error);
    res.status(500).json({ error: 'Failed to block user.' });
  }
});

socialRouter.delete('/blocks/:userId', async (req: AuthRequest, res) => {
  try {
    const blockedId = Number(req.params.userId);
    await db
      .delete(blocks)
      .where(and(eq(blocks.blockerId, req.authUser!.id), eq(blocks.blockedId, blockedId)));
    res.json({ unblocked: true });
  } catch (error) {
    console.error('Unblock error:', error);
    res.status(500).json({ error: 'Failed to unblock user.' });
  }
});

// --- GROUPS ---
socialRouter.post('/groups', async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      name: z.string().trim().min(2).max(80),
      description: z.string().trim().max(400).default(''),
      isPublic: z.boolean().default(false),
      announcementsOnly: z.boolean().default(false),
      memberIds: z.array(z.number().int().positive()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid group details.' });
      return;
    }

    const userId = req.authUser!.id;
    const inviteCode = generateInviteCode(12);

    const [conv] = await db
      .insert(conversations)
      .values({
        type: 'group',
        title: parsed.data.name,
        description: parsed.data.description,
        isPublic: parsed.data.isPublic,
        inviteCode,
        ownerId: userId,
      })
      .returning();

    const [grp] = await db
      .insert(groups)
      .values({
        conversationId: conv.id,
        name: parsed.data.name,
        description: parsed.data.description,
        isPublic: parsed.data.isPublic,
        inviteCode,
        announcementsOnly: parsed.data.announcementsOnly,
      })
      .returning();

    const uniqueMembers = Array.from(new Set([userId, ...parsed.data.memberIds]));
    await db.insert(conversationMembers).values(
      uniqueMembers.map((uid) => ({
        conversationId: conv.id,
        userId: uid,
        role: uid === userId ? 'owner' : 'member',
      })),
    );
    await db.insert(groupMembers).values(
      uniqueMembers.map((uid) => ({
        groupId: grp.id,
        userId: uid,
        role: uid === userId ? 'owner' : 'member',
        canSendMessages: true,
        canSendMedia: true,
        canPinMessages: uid === userId,
        canManageMembers: uid === userId,
      })),
    );

    res.status(201).json({ group: grp, conversationId: conv.id });
  } catch (error) {
    console.error('Create group error:', error);
    res.status(500).json({ error: 'Failed to create group.' });
  }
});

socialRouter.get('/groups/:conversationId', async (req: AuthRequest, res) => {
  try {
    const convId = Number(req.params.conversationId);
    const grp = (await db.select().from(groups).where(eq(groups.conversationId, convId)).limit(1))[0];
    if (!grp) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    const me = (
      await db
        .select({ id: groupMembers.id })
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, grp.id), eq(groupMembers.userId, req.authUser!.id)))
        .limit(1)
    )[0];
    if (!me && !grp.isPublic) {
      res.status(403).json({ error: 'Not authorized to view this private group.' });
      return;
    }
    const members = await db
      .select({
        userId: groupMembers.userId,
        role: groupMembers.role,
        canSendMessages: groupMembers.canSendMessages,
        canSendMedia: groupMembers.canSendMedia,
        canPinMessages: groupMembers.canPinMessages,
        canManageMembers: groupMembers.canManageMembers,
        username: users.username,
        displayName: profiles.displayName,
        avatarUrl: profiles.avatarUrl,
        isOnline: users.isOnline,
      })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(eq(groupMembers.groupId, grp.id));

    res.json({
      group: grp,
      members: members.map((m) => ({ ...m, isOnline: isUserOnline(m.userId) || m.isOnline })),
    });
  } catch (error) {
    console.error('Get group error:', error);
    res.status(500).json({ error: 'Failed to load group details.' });
  }
});

socialRouter.patch('/groups/:conversationId', async (req: AuthRequest, res) => {
  try {
    const convId = Number(req.params.conversationId);
    const schema = z.object({
      name: z.string().trim().min(2).max(80).optional(),
      description: z.string().trim().max(400).optional(),
      isPublic: z.boolean().optional(),
      announcementsOnly: z.boolean().optional(),
      allowMedia: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid group update.' });
      return;
    }

    const membership = (
      await db
        .select()
        .from(conversationMembers)
        .where(and(eq(conversationMembers.conversationId, convId), eq(conversationMembers.userId, req.authUser!.id)))
        .limit(1)
    )[0];
    if (!membership || (membership.role !== 'owner' && membership.role !== 'admin')) {
      res.status(403).json({ error: 'Only admins can update group settings.' });
      return;
    }

    const groupUpdates: Partial<typeof groups.$inferInsert> = {};
    const convUpdates: Partial<typeof conversations.$inferInsert> = { updatedAt: new Date() };
    if (parsed.data.name !== undefined) {
      groupUpdates.name = parsed.data.name;
      convUpdates.title = parsed.data.name;
    }
    if (parsed.data.description !== undefined) {
      groupUpdates.description = parsed.data.description;
      convUpdates.description = parsed.data.description;
    }
    if (parsed.data.isPublic !== undefined) {
      groupUpdates.isPublic = parsed.data.isPublic;
      convUpdates.isPublic = parsed.data.isPublic;
    }
    if (parsed.data.announcementsOnly !== undefined) groupUpdates.announcementsOnly = parsed.data.announcementsOnly;
    if (parsed.data.allowMedia !== undefined) groupUpdates.allowMedia = parsed.data.allowMedia;

    await db.update(groups).set(groupUpdates).where(eq(groups.conversationId, convId));
    await db.update(conversations).set(convUpdates).where(eq(conversations.id, convId));
    res.json({ updated: true });
  } catch (error) {
    console.error('Update group error:', error);
    res.status(500).json({ error: 'Failed to update group.' });
  }
});

socialRouter.post('/groups/:conversationId/members', async (req: AuthRequest, res) => {
  try {
    const convId = Number(req.params.conversationId);
    const targetUserId = Number(req.body?.userId);
    if (!Number.isInteger(targetUserId)) {
      res.status(400).json({ error: 'Invalid user ID.' });
      return;
    }
    const grp = (await db.select().from(groups).where(eq(groups.conversationId, convId)).limit(1))[0];
    if (!grp) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }
    const caller = (
      await db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, grp.id), eq(groupMembers.userId, req.authUser!.id)))
        .limit(1)
    )[0];
    if (!caller) {
      res.status(403).json({ error: 'You must be a member to add others.' });
      return;
    }
    const isAdmin = caller.role === 'owner' || caller.role === 'admin' || caller.canManageMembers;
    if (!isAdmin && !grp.allowMemberInvites) {
      res.status(403).json({ error: 'Only administrators can add members to this group.' });
      return;
    }

    await db
      .insert(conversationMembers)
      .values({ conversationId: convId, userId: targetUserId, role: 'member' })
      .onConflictDoNothing();
    await db
      .insert(groupMembers)
      .values({ groupId: grp.id, userId: targetUserId, role: 'member' })
      .onConflictDoNothing();

    res.status(201).json({ added: true });
  } catch (error) {
    console.error('Add group member error:', error);
    res.status(500).json({ error: 'Failed to add member.' });
  }
});

socialRouter.delete('/groups/:conversationId/members/:userId', async (req: AuthRequest, res) => {
  try {
    const convId = Number(req.params.conversationId);
    const targetUserId = Number(req.params.userId);
    const grp = (await db.select().from(groups).where(eq(groups.conversationId, convId)).limit(1))[0];
    if (!grp) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }

    const me = (
      await db
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, grp.id), eq(groupMembers.userId, req.authUser!.id)))
        .limit(1)
    )[0];

    if (targetUserId !== req.authUser!.id && (!me || (me.role !== 'owner' && me.role !== 'admin'))) {
      res.status(403).json({ error: 'Only admins can remove other members.' });
      return;
    }

    await db
      .delete(groupMembers)
      .where(and(eq(groupMembers.groupId, grp.id), eq(groupMembers.userId, targetUserId)));
    await db
      .delete(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, convId), eq(conversationMembers.userId, targetUserId)));

    res.json({ removed: true });
  } catch (error) {
    console.error('Remove member error:', error);
    res.status(500).json({ error: 'Failed to remove member.' });
  }
});

socialRouter.post('/groups/join', async (req: AuthRequest, res) => {
  try {
    const inviteCode = String(req.body?.inviteCode ?? '').trim();
    const grp = (await db.select().from(groups).where(eq(groups.inviteCode, inviteCode)).limit(1))[0];
    if (!grp) {
      res.status(404).json({ error: 'Invalid group invitation code.' });
      return;
    }
    const userId = req.authUser!.id;
    await db
      .insert(conversationMembers)
      .values({ conversationId: grp.conversationId, userId, role: 'member' })
      .onConflictDoNothing();
    await db
      .insert(groupMembers)
      .values({ groupId: grp.id, userId, role: 'member' })
      .onConflictDoNothing();

    res.json({ conversationId: grp.conversationId, joined: true });
  } catch (error) {
    console.error('Join group error:', error);
    res.status(500).json({ error: 'Failed to join group.' });
  }
});

// --- CHANNELS ---
socialRouter.post('/channels', async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      name: z.string().trim().min(2).max(80),
      description: z.string().trim().max(400).default(''),
      username: z
        .string()
        .trim()
        .min(3)
        .max(32)
        .regex(/^[a-zA-Z0-9_]+$/)
        .optional()
        .or(z.literal('')),
      isPublic: z.boolean().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid channel details.' });
      return;
    }

    const userId = req.authUser!.id;
    const inviteCode = generateInviteCode(12);
    const uname = parsed.data.username ? parsed.data.username.toLowerCase() : null;

    const [conv] = await db
      .insert(conversations)
      .values({
        type: 'channel',
        title: parsed.data.name,
        description: parsed.data.description,
        username: uname,
        inviteCode,
        isPublic: parsed.data.isPublic,
        ownerId: userId,
      })
      .returning();

    const [ch] = await db
      .insert(channels)
      .values({
        conversationId: conv.id,
        name: parsed.data.name,
        description: parsed.data.description,
        username: uname,
        isPublic: parsed.data.isPublic,
        inviteCode,
        subscriberCount: 1,
      })
      .returning();

    await db.insert(conversationMembers).values({
      conversationId: conv.id,
      userId,
      role: 'owner',
    });
    await db.insert(channelMembers).values({
      channelId: ch.id,
      userId,
      role: 'owner',
    });

    res.status(201).json({ channel: ch, conversationId: conv.id });
  } catch (error) {
    console.error('Create channel error:', error);
    res.status(500).json({ error: 'Failed to create channel. Username may already be in use.' });
  }
});

socialRouter.get('/channels/discover', async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const rows = await db
      .select()
      .from(channels)
      .where(eq(channels.isPublic, true))
      .orderBy(desc(channels.subscriberCount))
      .limit(30);

    const mySubs = await db
      .select({ channelId: channelMembers.channelId })
      .from(channelMembers)
      .where(eq(channelMembers.userId, userId));
    const subSet = new Set(mySubs.map((s) => s.channelId));

    res.json({
      channels: rows.map((c) => ({ ...c, isSubscribed: subSet.has(c.id) })),
    });
  } catch (error) {
    console.error('Discover channels error:', error);
    res.status(500).json({ error: 'Failed to load channels.' });
  }
});

socialRouter.post('/channels/:id/subscribe', async (req: AuthRequest, res) => {
  try {
    const chId = Number(req.params.id);
    const ch = (await db.select().from(channels).where(eq(channels.id, chId)).limit(1))[0];
    if (!ch) {
      res.status(404).json({ error: 'Channel not found.' });
      return;
    }

    const userId = req.authUser!.id;
    const existing = await db
      .select()
      .from(channelMembers)
      .where(and(eq(channelMembers.channelId, chId), eq(channelMembers.userId, userId)))
      .limit(1);

    if (!existing.length) {
      await db.insert(channelMembers).values({ channelId: chId, userId, role: 'subscriber' });
      await db
        .insert(conversationMembers)
        .values({ conversationId: ch.conversationId, userId, role: 'subscriber' })
        .onConflictDoNothing();
      await db
        .update(channels)
        .set({ subscriberCount: sql`${channels.subscriberCount} + 1` })
        .where(eq(channels.id, chId));
    }

    res.json({ subscribed: true, conversationId: ch.conversationId });
  } catch (error) {
    console.error('Subscribe channel error:', error);
    res.status(500).json({ error: 'Failed to subscribe.' });
  }
});

socialRouter.delete('/channels/:id/subscribe', async (req: AuthRequest, res) => {
  try {
    const chId = Number(req.params.id);
    const ch = (await db.select().from(channels).where(eq(channels.id, chId)).limit(1))[0];
    if (!ch) {
      res.status(404).json({ error: 'Channel not found.' });
      return;
    }
    const userId = req.authUser!.id;
    await db
      .delete(channelMembers)
      .where(and(eq(channelMembers.channelId, chId), eq(channelMembers.userId, userId)));
    await db
      .delete(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, ch.conversationId), eq(conversationMembers.userId, userId)));
    await db
      .update(channels)
      .set({ subscriberCount: sql`GREATEST(${channels.subscriberCount} - 1, 0)` })
      .where(eq(channels.id, chId));

    res.json({ unsubscribed: true });
  } catch (error) {
    console.error('Unsubscribe channel error:', error);
    res.status(500).json({ error: 'Failed to unsubscribe.' });
  }
});

// --- STORIES (24-hour expiration) ---
socialRouter.get('/stories', async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const now = new Date();
    const activeStories = await db
      .select({
        id: stories.id,
        userId: stories.userId,
        mediaType: stories.mediaType,
        mediaUrl: stories.mediaUrl,
        caption: stories.caption,
        bgColor: stories.bgColor,
        privacy: stories.privacy,
        hiddenFromUserIds: stories.hiddenFromUserIds,
        viewCount: stories.viewCount,
        expiresAt: stories.expiresAt,
        createdAt: stories.createdAt,
        username: users.username,
        displayName: profiles.displayName,
        avatarUrl: profiles.avatarUrl,
      })
      .from(stories)
      .innerJoin(users, eq(users.id, stories.userId))
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(gt(stories.expiresAt, now))
      .orderBy(desc(stories.createdAt));

    const myViews = await db
      .select({ storyId: storyViews.storyId, reaction: storyViews.reaction })
      .from(storyViews)
      .where(eq(storyViews.viewerId, userId));
    const viewMap = new Map(myViews.map((v) => [v.storyId, v]));

    const visible = activeStories.filter((s) => {
      if (s.userId === userId) return true;
      const hidden = Array.isArray(s.hiddenFromUserIds) ? s.hiddenFromUserIds : [];
      if (hidden.includes(userId)) return false;
      return true;
    });

    res.json({
      stories: visible.map((s) => ({
        ...s,
        viewedByMe: viewMap.has(s.id),
        myReaction: viewMap.get(s.id)?.reaction ?? null,
      })),
    });
  } catch (error) {
    console.error('List stories error:', error);
    res.status(500).json({ error: 'Failed to load stories.' });
  }
});

socialRouter.post('/stories', async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      mediaType: z.enum(['image', 'video', 'text']),
      mediaUrl: z.string().max(500).optional().nullable(),
      caption: z.string().max(500).default(''),
      bgColor: z.string().max(24).default('#0F172A'),
      privacy: z.enum(['everyone', 'contacts', 'selected']).default('everyone'),
      hiddenFromUserIds: z.array(z.number().int().positive()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid story payload.' });
      return;
    }

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const [created] = await db
      .insert(stories)
      .values({
        userId: req.authUser!.id,
        mediaType: parsed.data.mediaType,
        mediaUrl: parsed.data.mediaUrl ?? null,
        caption: parsed.data.caption,
        bgColor: parsed.data.bgColor,
        privacy: parsed.data.privacy,
        hiddenFromUserIds: parsed.data.hiddenFromUserIds,
        expiresAt,
      })
      .returning();

    res.status(201).json({ story: created });
  } catch (error) {
    console.error('Create story error:', error);
    res.status(500).json({ error: 'Failed to publish story.' });
  }
});

socialRouter.post('/stories/:id/view', async (req: AuthRequest, res) => {
  try {
    const storyId = Number(req.params.id);
    const reaction = typeof req.body?.reaction === 'string' ? req.body.reaction.slice(0, 16) : undefined;
    const userId = req.authUser!.id;

    const existing = (
      await db
        .select()
        .from(storyViews)
        .where(and(eq(storyViews.storyId, storyId), eq(storyViews.viewerId, userId)))
        .limit(1)
    )[0];

    if (!existing) {
      await db.insert(storyViews).values({ storyId, viewerId: userId, reaction: reaction ?? null });
      await db
        .update(stories)
        .set({ viewCount: sql`${stories.viewCount} + 1` })
        .where(eq(stories.id, storyId));
    } else if (reaction !== undefined) {
      await db.update(storyViews).set({ reaction }).where(eq(storyViews.id, existing.id));
    }

    res.json({ recorded: true });
  } catch (error) {
    console.error('Story view error:', error);
    res.status(500).json({ error: 'Failed to record story view.' });
  }
});

socialRouter.get('/stories/:id/viewers', async (req: AuthRequest, res) => {
  try {
    const storyId = Number(req.params.id);
    const story = (await db.select().from(stories).where(eq(stories.id, storyId)).limit(1))[0];
    if (!story || story.userId !== req.authUser!.id) {
      res.status(403).json({ error: 'Only the story author can view the viewer list.' });
      return;
    }

    const viewers = await db
      .select({
        viewerId: storyViews.viewerId,
        reaction: storyViews.reaction,
        viewedAt: storyViews.viewedAt,
        username: users.username,
        displayName: profiles.displayName,
        avatarUrl: profiles.avatarUrl,
      })
      .from(storyViews)
      .innerJoin(users, eq(users.id, storyViews.viewerId))
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .where(eq(storyViews.storyId, storyId))
      .orderBy(desc(storyViews.viewedAt));

    res.json({ viewers });
  } catch (error) {
    console.error('Story viewers error:', error);
    res.status(500).json({ error: 'Failed to load viewers.' });
  }
});

socialRouter.delete('/stories/:id', async (req: AuthRequest, res) => {
  try {
    const storyId = Number(req.params.id);
    await db
      .delete(stories)
      .where(and(eq(stories.id, storyId), eq(stories.userId, req.authUser!.id)));
    res.json({ deleted: true });
  } catch (error) {
    console.error('Delete story error:', error);
    res.status(500).json({ error: 'Failed to delete story.' });
  }
});

// --- CALLS ---
socialRouter.post('/calls', async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      calleeId: z.number().int().positive(),
      conversationId: z.number().int().positive().optional().nullable(),
      type: z.enum(['audio', 'video']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || parsed.data.calleeId === req.authUser!.id) {
      res.status(400).json({ error: 'Invalid call request.' });
      return;
    }

    const [created] = await db
      .insert(calls)
      .values({
        callerId: req.authUser!.id,
        calleeId: parsed.data.calleeId,
        conversationId: parsed.data.conversationId ?? null,
        type: parsed.data.type,
        status: 'ringing',
      })
      .returning();

    const [notif] = await db
      .insert(notifications)
      .values({
        userId: parsed.data.calleeId,
        type: 'call',
        title: req.authUser!.displayName,
        body: `Incoming ${parsed.data.type} call`,
        entityType: 'call',
        entityId: created.id,
      })
      .returning();
    sendToUser(parsed.data.calleeId, { type: 'notification:new', notification: notif });

    res.status(201).json({ call: created });
  } catch (error) {
    console.error('Create call error:', error);
    res.status(500).json({ error: 'Failed to initiate call.' });
  }
});

socialRouter.get('/calls', async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const rows = await db
      .select()
      .from(calls)
      .where(or(eq(calls.callerId, userId), eq(calls.calleeId, userId)))
      .orderBy(desc(calls.startedAt))
      .limit(50);

    const peerIds = Array.from(new Set(rows.map((r) => (r.callerId === userId ? r.calleeId : r.callerId))));
    const peerMap = new Map<number, { id: number; username: string; displayName: string; avatarUrl: string | null }>();
    if (peerIds.length) {
      const pRows = await db
        .select({
          id: users.id,
          username: users.username,
          displayName: profiles.displayName,
          avatarUrl: profiles.avatarUrl,
        })
        .from(users)
        .leftJoin(profiles, eq(profiles.userId, users.id))
        .where(inArray(users.id, peerIds));
      for (const p of pRows) {
        peerMap.set(p.id, { ...p, displayName: p.displayName ?? p.username });
      }
    }

    res.json({
      calls: rows.map((r) => {
        const peerId = r.callerId === userId ? r.calleeId : r.callerId;
        return {
          ...r,
          direction: r.callerId === userId ? 'outgoing' : 'incoming',
          peer: peerMap.get(peerId) ?? null,
        };
      }),
    });
  } catch (error) {
    console.error('Calls history error:', error);
    res.status(500).json({ error: 'Failed to load call history.' });
  }
});

// --- NOTIFICATIONS ---
socialRouter.get('/notifications', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, req.authUser!.id))
      .orderBy(desc(notifications.createdAt))
      .limit(60);
    res.json({ notifications: rows });
  } catch (error) {
    console.error('Notifications error:', error);
    res.status(500).json({ error: 'Failed to load notifications.' });
  }
});

socialRouter.post('/notifications/read-all', async (req: AuthRequest, res) => {
  try {
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.userId, req.authUser!.id));
    res.json({ updated: true });
  } catch (error) {
    console.error('Mark read error:', error);
    res.status(500).json({ error: 'Failed to mark notifications read.' });
  }
});

// --- REPORTS ---
socialRouter.post('/reports', async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      targetType: z.enum(['user', 'message', 'group', 'channel', 'story']),
      targetId: z.number().int().positive(),
      reason: z.string().trim().min(2).max(100),
      details: z.string().trim().max(1000).default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid report.' });
      return;
    }

    const [created] = await db
      .insert(reports)
      .values({
        reporterId: req.authUser!.id,
        targetType: parsed.data.targetType,
        targetId: parsed.data.targetId,
        reason: parsed.data.reason,
        details: parsed.data.details,
      })
      .returning();

    res.status(201).json({ report: created });
  } catch (error) {
    console.error('Report error:', error);
    res.status(500).json({ error: 'Failed to submit report.' });
  }
});
