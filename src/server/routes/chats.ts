import { Router } from 'express';
import { z } from 'zod';
import { and, desc, eq, ilike, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  blocks,
  channels,
  conversationMembers,
  conversations,
  groupMembers,
  groups,
  messageAttachments,
  messageReactions,
  messages,
  notifications,
  profiles,
  users,
} from '../../db/schema.ts';
import { requireAuth, type AuthRequest } from '../auth.ts';
import { broadcastToConversation, isUserOnline, sendToUser } from '../ws.ts';

export const chatsRouter = Router();
chatsRouter.use(requireAuth);

async function isMember(conversationId: number, userId: number) {
  const rows = await db
    .select()
    .from(conversationMembers)
    .where(and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

// List conversations for the current user
chatsRouter.get('/conversations', async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const filter = String(req.query.filter ?? 'all');

    const memberships = await db
      .select({
        conversationId: conversationMembers.conversationId,
        role: conversationMembers.role,
        isArchived: conversationMembers.isArchived,
        isMuted: conversationMembers.isMuted,
        unreadCount: conversationMembers.unreadCount,
        draftText: conversationMembers.draftText,
        lastReadMessageId: conversationMembers.lastReadMessageId,
        type: conversations.type,
        title: conversations.title,
        description: conversations.description,
        avatarUrl: conversations.avatarUrl,
        username: conversations.username,
        inviteCode: conversations.inviteCode,
        isPublic: conversations.isPublic,
        ownerId: conversations.ownerId,
        pinnedMessageId: conversations.pinnedMessageId,
        lastMessageAt: conversations.lastMessageAt,
      })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(eq(conversationMembers.userId, userId))
      .orderBy(desc(conversations.lastMessageAt));

    const filtered = memberships.filter((m) => {
      if (filter === 'archived') return m.isArchived;
      if (m.isArchived && filter !== 'all_with_archived') return false;
      if (filter === 'private') return m.type === 'private';
      if (filter === 'group') return m.type === 'group';
      if (filter === 'channel') return m.type === 'channel';
      return true;
    });

    if (!filtered.length) {
      res.json({ conversations: [] });
      return;
    }

    const convIds = filtered.map((m) => m.conversationId);

    // Fetch last message per conversation
    const recentMsgs = await db
      .select({
        id: messages.id,
        conversationId: messages.conversationId,
        senderId: messages.senderId,
        type: messages.type,
        content: messages.content,
        isEncrypted: messages.isEncrypted,
        isDeleted: messages.isDeleted,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(inArray(messages.conversationId, convIds))
      .orderBy(desc(messages.createdAt));

    const lastMsgMap = new Map<number, (typeof recentMsgs)[0]>();
    for (const msg of recentMsgs) {
      if (!lastMsgMap.has(msg.conversationId)) {
        lastMsgMap.set(msg.conversationId, msg);
      }
    }

    // Fetch peers for private chats
    const privateIds = filtered.filter((m) => m.type === 'private').map((m) => m.conversationId);
    const peerMap = new Map<
      number,
      {
        id: number;
        username: string;
        displayName: string;
        avatarUrl: string | null;
        bio: string;
        isOnline: boolean;
        lastSeenAt: Date;
        publicKey: string | null;
      }
    >();

    if (privateIds.length) {
      const peerRows = await db
        .select({
          conversationId: conversationMembers.conversationId,
          id: users.id,
          username: users.username,
          isOnline: users.isOnline,
          lastSeenAt: users.lastSeenAt,
          displayName: profiles.displayName,
          avatarUrl: profiles.avatarUrl,
          bio: profiles.bio,
          publicKey: profiles.publicKey,
        })
        .from(conversationMembers)
        .innerJoin(users, eq(users.id, conversationMembers.userId))
        .leftJoin(profiles, eq(profiles.userId, users.id))
        .where(
          and(
            inArray(conversationMembers.conversationId, privateIds),
            ne(conversationMembers.userId, userId),
          ),
        );

      for (const p of peerRows) {
        peerMap.set(p.conversationId, {
          id: p.id,
          username: p.username,
          displayName: p.displayName ?? p.username,
          avatarUrl: p.avatarUrl,
          bio: p.bio ?? '',
          isOnline: isUserOnline(p.id) || p.isOnline,
          lastSeenAt: p.lastSeenAt,
          publicKey: p.publicKey ?? null,
        });
      }
    }

    // Member counts for groups/channels
    const countRows = await db
      .select({
        conversationId: conversationMembers.conversationId,
        count: sql<number>`count(*)::int`,
      })
      .from(conversationMembers)
      .where(inArray(conversationMembers.conversationId, convIds))
      .groupBy(conversationMembers.conversationId);
    const countMap = new Map(countRows.map((r) => [r.conversationId, r.count]));

    const result = filtered.map((m) => {
      const peer = m.type === 'private' ? peerMap.get(m.conversationId) ?? null : null;
      const lastMessage = lastMsgMap.get(m.conversationId) ?? null;
      return {
        ...m,
        displayTitle: m.type === 'private' ? peer?.displayName ?? 'Direct Message' : m.title ?? 'Untitled',
        displayAvatar: m.type === 'private' ? peer?.avatarUrl ?? null : m.avatarUrl,
        memberCount: countMap.get(m.conversationId) ?? 1,
        peer,
        lastMessage,
      };
    });

    res.json({ conversations: result });
  } catch (error) {
    console.error('List conversations error:', error);
    res.status(500).json({ error: 'Failed to load conversations.' });
  }
});

// Start or get an existing private conversation with a target user
chatsRouter.post('/conversations/private', async (req: AuthRequest, res) => {
  try {
    const schema = z.object({ targetUserId: z.number().int().positive() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid target user.' });
      return;
    }

    const userId = req.authUser!.id;
    const targetUserId = parsed.data.targetUserId;
    if (userId === targetUserId) {
      res.status(400).json({ error: 'Cannot start a chat with yourself.' });
      return;
    }

    const targetExists = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, targetUserId))
      .limit(1);
    if (!targetExists.length) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    // Check existing private conversation between both users
    const myPrivate = await db
      .select({ conversationId: conversationMembers.conversationId })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(and(eq(conversationMembers.userId, userId), eq(conversations.type, 'private')));

    if (myPrivate.length) {
      const ids = myPrivate.map((r) => r.conversationId);
      const match = await db
        .select({ conversationId: conversationMembers.conversationId })
        .from(conversationMembers)
        .where(
          and(
            inArray(conversationMembers.conversationId, ids),
            eq(conversationMembers.userId, targetUserId),
          ),
        )
        .limit(1);
      if (match[0]) {
        res.json({ conversationId: match[0].conversationId, created: false });
        return;
      }
    }

    const [created] = await db
      .insert(conversations)
      .values({
        type: 'private',
        isPublic: false,
        ownerId: userId,
      })
      .returning({ id: conversations.id });

    await db.insert(conversationMembers).values([
      { conversationId: created.id, userId, role: 'member' },
      { conversationId: created.id, userId: targetUserId, role: 'member' },
    ]);

    res.status(201).json({ conversationId: created.id, created: true });
  } catch (error) {
    console.error('Create private conversation error:', error);
    res.status(500).json({ error: 'Failed to create conversation.' });
  }
});

// Get messages for a conversation with pagination
chatsRouter.get('/conversations/:id/messages', async (req: AuthRequest, res) => {
  try {
    const convId = Number(req.params.id);
    if (!Number.isInteger(convId) || convId <= 0) {
      res.status(400).json({ error: 'Invalid conversation ID.' });
      return;
    }

    const userId = req.authUser!.id;
    const convRow = (await db.select().from(conversations).where(eq(conversations.id, convId)).limit(1))[0];
    if (!convRow) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const membership = await isMember(convId, userId);
    if (!membership && !(convRow.type === 'channel' && convRow.isPublic)) {
      res.status(403).json({ error: 'Not authorized to view this conversation.' });
      return;
    }

    const beforeId = req.query.before ? Number(req.query.before) : null;
    const limit = Math.min(Number(req.query.limit ?? 50), 100);

    const conditions = [eq(messages.conversationId, convId)];
    if (beforeId && Number.isInteger(beforeId)) {
      conditions.push(lt(messages.id, beforeId));
    }

    const rows = await db
      .select({
        id: messages.id,
        conversationId: messages.conversationId,
        senderId: messages.senderId,
        replyToId: messages.replyToId,
        forwardedFromId: messages.forwardedFromId,
        type: messages.type,
        content: messages.content,
        isEncrypted: messages.isEncrypted,
        isEdited: messages.isEdited,
        isDeleted: messages.isDeleted,
        isPinned: messages.isPinned,
        viewCount: messages.viewCount,
        createdAt: messages.createdAt,
        updatedAt: messages.updatedAt,
        senderUsername: users.username,
        senderName: profiles.displayName,
        senderAvatar: profiles.avatarUrl,
      })
      .from(messages)
      .leftJoin(users, eq(users.id, messages.senderId))
      .leftJoin(profiles, eq(profiles.userId, messages.senderId))
      .where(and(...conditions))
      .orderBy(desc(messages.id))
      .limit(limit);

    const ordered = rows.reverse();
    const msgIds = ordered.map((m) => m.id);

    const attachmentsByMsg = new Map<number, (typeof messageAttachments.$inferSelect)[]>();
    const reactionsByMsg = new Map<number, { emoji: string; count: number; userIds: number[]; reactedByMe: boolean }[]>();

    if (msgIds.length) {
      const atts = await db
        .select()
        .from(messageAttachments)
        .where(inArray(messageAttachments.messageId, msgIds));
      for (const a of atts) {
        const list = attachmentsByMsg.get(a.messageId) ?? [];
        list.push(a);
        attachmentsByMsg.set(a.messageId, list);
      }

      const reacts = await db
        .select()
        .from(messageReactions)
        .where(inArray(messageReactions.messageId, msgIds));
      const grouped = new Map<number, Map<string, number[]>>();
      for (const r of reacts) {
        let m = grouped.get(r.messageId);
        if (!m) {
          m = new Map();
          grouped.set(r.messageId, m);
        }
        const arr = m.get(r.emoji) ?? [];
        arr.push(r.userId);
        m.set(r.emoji, arr);
      }
      for (const [mId, emojiMap] of grouped.entries()) {
        reactionsByMsg.set(
          mId,
          Array.from(emojiMap.entries()).map(([emoji, userIds]) => ({
            emoji,
            count: userIds.length,
            userIds,
            reactedByMe: userIds.includes(userId),
          })),
        );
      }

      // Increment view counter for channel posts
      if (convRow.type === 'channel') {
        await db
          .update(messages)
          .set({ viewCount: sql`${messages.viewCount} + 1` })
          .where(inArray(messages.id, msgIds));
      }
    }

    const enriched = ordered.map((m) => ({
      ...m,
      attachments: attachmentsByMsg.get(m.id) ?? [],
      reactions: reactionsByMsg.get(m.id) ?? [],
    }));

    // Read receipt: reset unread count for current user
    if (membership && ordered.length) {
      const lastId = ordered[ordered.length - 1].id;
      await db
        .update(conversationMembers)
        .set({ unreadCount: 0, lastReadMessageId: lastId })
        .where(eq(conversationMembers.id, membership.id));

      void broadcastToConversation(
        convId,
        { type: 'message:read', conversationId: convId, userId, lastReadMessageId: lastId },
        userId,
      );
    }

    res.json({
      messages: enriched,
      hasMore: rows.length === limit,
      pinnedMessageId: convRow.pinnedMessageId,
    });
  } catch (error) {
    console.error('Get messages error:', error);
    res.status(500).json({ error: 'Failed to load messages.' });
  }
});

// Send a message
chatsRouter.post('/conversations/:id/messages', async (req: AuthRequest, res) => {
  try {
    const convId = Number(req.params.id);
    if (!Number.isInteger(convId) || convId <= 0) {
      res.status(400).json({ error: 'Invalid conversation ID.' });
      return;
    }

    const schema = z.object({
      content: z.string().max(5000).default(''),
      type: z.enum(['text', 'image', 'video', 'audio', 'file', 'story_reply']).default('text'),
      replyToId: z.number().int().positive().optional().nullable(),
      forwardedFromId: z.number().int().positive().optional().nullable(),
      isEncrypted: z.boolean().optional(),
      attachment: z
        .object({
          fileName: z.string().max(255),
          mimeType: z.string().max(120),
          fileSize: z.number().int().positive(),
          storagePath: z.string().max(255),
          url: z.string().max(500),
          duration: z.number().int().nonnegative().optional(),
        })
        .optional(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid message payload.' });
      return;
    }

    if (!parsed.data.content.trim() && !parsed.data.attachment) {
      res.status(400).json({ error: 'Message cannot be empty.' });
      return;
    }

    const userId = req.authUser!.id;
    const conv = (await db.select().from(conversations).where(eq(conversations.id, convId)).limit(1))[0];
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const membership = await isMember(convId, userId);
    if (!membership) {
      res.status(403).json({ error: 'You are not a member of this conversation.' });
      return;
    }

    // Channel posting permissions: owner/admin only
    if (conv.type === 'channel' && membership.role !== 'owner' && membership.role !== 'admin') {
      res.status(403).json({ error: 'Only channel administrators can publish posts.' });
      return;
    }

    // Group permissions check
    if (conv.type === 'group') {
      const grp = (await db.select().from(groups).where(eq(groups.conversationId, convId)).limit(1))[0];
      if (grp) {
        const gm = (
          await db
            .select()
            .from(groupMembers)
            .where(and(eq(groupMembers.groupId, grp.id), eq(groupMembers.userId, userId)))
            .limit(1)
        )[0];
        const isAdmin = membership.role === 'owner' || membership.role === 'admin';
        if (grp.announcementsOnly && !isAdmin) {
          res.status(403).json({ error: 'Only group administrators can send messages in announcements mode.' });
          return;
        }
        if (gm && !gm.canSendMessages && !isAdmin) {
          res.status(403).json({ error: 'You do not have permission to send messages in this group.' });
          return;
        }
        if (parsed.data.attachment && ((gm && !gm.canSendMedia) || !grp.allowMedia) && !isAdmin) {
          res.status(403).json({ error: 'Media sharing is restricted in this group.' });
          return;
        }
      }
    }

    // Block check for private chats
    if (conv.type === 'private') {
      const otherMember = (
        await db
          .select({ userId: conversationMembers.userId })
          .from(conversationMembers)
          .where(and(eq(conversationMembers.conversationId, convId), ne(conversationMembers.userId, userId)))
          .limit(1)
      )[0];
      if (otherMember) {
        const blocked = await db
          .select({ id: blocks.id })
          .from(blocks)
          .where(
            or(
              and(eq(blocks.blockerId, userId), eq(blocks.blockedId, otherMember.userId)),
              and(eq(blocks.blockerId, otherMember.userId), eq(blocks.blockedId, userId)),
            ),
          )
          .limit(1);
        if (blocked.length) {
          res.status(403).json({ error: 'Messaging is blocked between these users.' });
          return;
        }
      }
    }

    const now = new Date();
    const [created] = await db
      .insert(messages)
      .values({
        conversationId: convId,
        senderId: userId,
        replyToId: parsed.data.replyToId ?? null,
        forwardedFromId: parsed.data.forwardedFromId ?? null,
        type: parsed.data.type,
        content: parsed.data.content.trim(),
        isEncrypted: Boolean(parsed.data.isEncrypted),
        viewCount: conv.type === 'channel' ? 1 : 0,
      })
      .returning();

    const attachments: (typeof messageAttachments.$inferSelect)[] = [];
    if (parsed.data.attachment) {
      if (!parsed.data.attachment.url.startsWith('/api/uploads/')) {
        res.status(400).json({ error: 'Invalid attachment URL.' });
        return;
      }
      const [att] = await db
        .insert(messageAttachments)
        .values({
          messageId: created.id,
          fileName: parsed.data.attachment.fileName,
          mimeType: parsed.data.attachment.mimeType,
          fileSize: parsed.data.attachment.fileSize,
          storagePath: parsed.data.attachment.storagePath,
          url: parsed.data.attachment.url,
          duration: parsed.data.attachment.duration ?? null,
        })
        .returning();
      attachments.push(att);
    }

    await db
      .update(conversations)
      .set({ lastMessageAt: now, updatedAt: now })
      .where(eq(conversations.id, convId));

    // Clear draft for sender and increment unread for others
    await db
      .update(conversationMembers)
      .set({ draftText: '', lastReadMessageId: created.id })
      .where(eq(conversationMembers.id, membership.id));

    await db
      .update(conversationMembers)
      .set({ unreadCount: sql`${conversationMembers.unreadCount} + 1` })
      .where(and(eq(conversationMembers.conversationId, convId), ne(conversationMembers.userId, userId)));

    const payloadMsg = {
      ...created,
      senderUsername: req.authUser!.username,
      senderName: req.authUser!.displayName,
      senderAvatar: req.authUser!.avatarUrl,
      attachments,
      reactions: [],
    };

    await broadcastToConversation(convId, { type: 'message:new', conversationId: convId, message: payloadMsg });

    // Create notifications for offline or non-muted members
    const otherMembers = await db
      .select({ userId: conversationMembers.userId, isMuted: conversationMembers.isMuted })
      .from(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, convId), ne(conversationMembers.userId, userId)));

    for (const om of otherMembers) {
      if (om.isMuted) continue;
      const notifType = conv.type === 'group' ? 'group' : conv.type === 'channel' ? 'channel' : 'message';
      const title = conv.type === 'private' ? req.authUser!.displayName : conv.title ?? req.authUser!.displayName;
      const body = created.isEncrypted
        ? 'Encrypted message'
        : created.content || (attachments[0]?.fileName ?? 'Sent an attachment');
      const [notif] = await db
        .insert(notifications)
        .values({
          userId: om.userId,
          type: notifType,
          title,
          body: body.slice(0, 120),
          entityType: 'conversation',
          entityId: convId,
        })
        .returning();
      sendToUser(om.userId, { type: 'notification:new', notification: notif });
    }

    res.status(201).json({ message: payloadMsg });
  } catch (error) {
    console.error('Send message error:', error);
    res.status(500).json({ error: 'Failed to send message.' });
  }
});

// Edit message
chatsRouter.patch('/messages/:id', async (req: AuthRequest, res) => {
  try {
    const msgId = Number(req.params.id);
    const schema = z.object({ content: z.string().trim().min(1).max(5000) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || !Number.isInteger(msgId)) {
      res.status(400).json({ error: 'Invalid edit request.' });
      return;
    }

    const msg = (await db.select().from(messages).where(eq(messages.id, msgId)).limit(1))[0];
    if (!msg || msg.isDeleted) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    if (msg.senderId !== req.authUser!.id) {
      res.status(403).json({ error: 'You can only edit your own messages.' });
      return;
    }

    const [updated] = await db
      .update(messages)
      .set({ content: parsed.data.content, isEdited: true, updatedAt: new Date() })
      .where(eq(messages.id, msgId))
      .returning();

    await broadcastToConversation(msg.conversationId, {
      type: 'message:updated',
      conversationId: msg.conversationId,
      messageId: msgId,
      content: updated.content,
      isEdited: true,
    });

    res.json({ message: updated });
  } catch (error) {
    console.error('Edit message error:', error);
    res.status(500).json({ error: 'Failed to edit message.' });
  }
});

// Delete message
chatsRouter.delete('/messages/:id', async (req: AuthRequest, res) => {
  try {
    const msgId = Number(req.params.id);
    if (!Number.isInteger(msgId)) {
      res.status(400).json({ error: 'Invalid message ID.' });
      return;
    }

    const msg = (await db.select().from(messages).where(eq(messages.id, msgId)).limit(1))[0];
    if (!msg) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }

    const membership = await isMember(msg.conversationId, req.authUser!.id);
    const canDelete =
      msg.senderId === req.authUser!.id ||
      membership?.role === 'owner' ||
      membership?.role === 'admin' ||
      Boolean(req.authUser!.adminRole);

    if (!canDelete) {
      res.status(403).json({ error: 'Not authorized to delete this message.' });
      return;
    }

    await db
      .update(messages)
      .set({ isDeleted: true, content: '', updatedAt: new Date() })
      .where(eq(messages.id, msgId));

    await broadcastToConversation(msg.conversationId, {
      type: 'message:deleted',
      conversationId: msg.conversationId,
      messageId: msgId,
    });

    res.json({ deleted: true });
  } catch (error) {
    console.error('Delete message error:', error);
    res.status(500).json({ error: 'Failed to delete message.' });
  }
});

// Toggle reaction on message
chatsRouter.post('/messages/:id/reactions', async (req: AuthRequest, res) => {
  try {
    const msgId = Number(req.params.id);
    const schema = z.object({ emoji: z.string().trim().min(1).max(16) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || !Number.isInteger(msgId)) {
      res.status(400).json({ error: 'Invalid reaction.' });
      return;
    }

    const msg = (await db.select().from(messages).where(eq(messages.id, msgId)).limit(1))[0];
    if (!msg) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    const membership = await isMember(msg.conversationId, req.authUser!.id);
    if (!membership) {
      res.status(403).json({ error: 'Not authorized.' });
      return;
    }

    const existing = await db
      .select()
      .from(messageReactions)
      .where(
        and(
          eq(messageReactions.messageId, msgId),
          eq(messageReactions.userId, req.authUser!.id),
          eq(messageReactions.emoji, parsed.data.emoji),
        ),
      )
      .limit(1);

    let added = false;
    if (existing[0]) {
      await db.delete(messageReactions).where(eq(messageReactions.id, existing[0].id));
    } else {
      await db.insert(messageReactions).values({
        messageId: msgId,
        userId: req.authUser!.id,
        emoji: parsed.data.emoji,
      });
      added = true;
    }

    await broadcastToConversation(msg.conversationId, {
      type: 'message:reaction',
      conversationId: msg.conversationId,
      messageId: msgId,
      userId: req.authUser!.id,
      emoji: parsed.data.emoji,
      added,
    });

    res.json({ added });
  } catch (error) {
    console.error('Reaction error:', error);
    res.status(500).json({ error: 'Failed to update reaction.' });
  }
});

// Pin / unpin message
chatsRouter.post('/conversations/:id/pin', async (req: AuthRequest, res) => {
  try {
    const convId = Number(req.params.id);
    const messageId = req.body?.messageId ? Number(req.body.messageId) : null;
    const membership = await isMember(convId, req.authUser!.id);
    if (!membership) {
      res.status(403).json({ error: 'Not authorized.' });
      return;
    }

    await db
      .update(messages)
      .set({ isPinned: false })
      .where(eq(messages.conversationId, convId));

    if (messageId) {
      await db
        .update(messages)
        .set({ isPinned: true })
        .where(and(eq(messages.id, messageId), eq(messages.conversationId, convId)));
    }

    await db
      .update(conversations)
      .set({ pinnedMessageId: messageId })
      .where(eq(conversations.id, convId));

    await broadcastToConversation(convId, {
      type: 'conversation:pinned',
      conversationId: convId,
      pinnedMessageId: messageId,
    });

    res.json({ pinnedMessageId: messageId });
  } catch (error) {
    console.error('Pin error:', error);
    res.status(500).json({ error: 'Failed to update pin.' });
  }
});

// Update member preferences (mute, archive, draft)
chatsRouter.patch('/conversations/:id/prefs', async (req: AuthRequest, res) => {
  try {
    const convId = Number(req.params.id);
    const schema = z.object({
      isMuted: z.boolean().optional(),
      isArchived: z.boolean().optional(),
      draftText: z.string().max(4000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || !Number.isInteger(convId)) {
      res.status(400).json({ error: 'Invalid preferences.' });
      return;
    }

    const membership = await isMember(convId, req.authUser!.id);
    if (!membership) {
      res.status(403).json({ error: 'Not a member.' });
      return;
    }

    const updates: Partial<typeof conversationMembers.$inferInsert> = {};
    if (parsed.data.isMuted !== undefined) updates.isMuted = parsed.data.isMuted;
    if (parsed.data.isArchived !== undefined) updates.isArchived = parsed.data.isArchived;
    if (parsed.data.draftText !== undefined) updates.draftText = parsed.data.draftText;

    await db.update(conversationMembers).set(updates).where(eq(conversationMembers.id, membership.id));
    res.json({ updated: true });
  } catch (error) {
    console.error('Prefs error:', error);
    res.status(500).json({ error: 'Failed to update preferences.' });
  }
});

// Global Search (users, messages, groups, channels, files)
chatsRouter.get('/search', async (req: AuthRequest, res) => {
  try {
    const q = String(req.query.q ?? '').trim();
    if (!q || q.length < 1) {
      res.json({ users: [], messages: [], groups: [], channels: [], files: [] });
      return;
    }
    const pattern = `%${q}%`;
    const userId = req.authUser!.id;

    const [foundUsers, foundGroups, foundChannels] = await Promise.all([
      db
        .select({
          id: users.id,
          username: users.username,
          displayName: profiles.displayName,
          avatarUrl: profiles.avatarUrl,
          bio: profiles.bio,
          isOnline: users.isOnline,
        })
        .from(users)
        .leftJoin(profiles, eq(profiles.userId, users.id))
        .where(
          and(
            ne(users.id, userId),
            or(ilike(users.username, pattern), ilike(profiles.displayName, pattern), ilike(users.email, pattern)),
          ),
        )
        .limit(20),
      db
        .select({
          id: groups.id,
          conversationId: groups.conversationId,
          name: groups.name,
          description: groups.description,
          isPublic: groups.isPublic,
          inviteCode: groups.inviteCode,
        })
        .from(groups)
        .where(and(eq(groups.isPublic, true), or(ilike(groups.name, pattern), ilike(groups.description, pattern))))
        .limit(15),
      db
        .select({
          id: channels.id,
          conversationId: channels.conversationId,
          name: channels.name,
          username: channels.username,
          description: channels.description,
          isPublic: channels.isPublic,
          subscriberCount: channels.subscriberCount,
        })
        .from(channels)
        .where(
          and(
            eq(channels.isPublic, true),
            or(ilike(channels.name, pattern), ilike(channels.username, pattern), ilike(channels.description, pattern)),
          ),
        )
        .limit(15),
    ]);

    // Search messages & files ONLY inside conversations the current user belongs to
    const myConvs = await db
      .select({ conversationId: conversationMembers.conversationId })
      .from(conversationMembers)
      .where(eq(conversationMembers.userId, userId));
    const myConvIds = myConvs.map((c) => c.conversationId);

    let foundMessages: {
      id: number;
      conversationId: number;
      content: string;
      createdAt: Date;
      conversationTitle: string | null;
      conversationType: string;
    }[] = [];
    let foundFiles: {
      id: number;
      messageId: number;
      conversationId: number;
      fileName: string;
      mimeType: string;
      fileSize: number;
      url: string;
      createdAt: Date;
    }[] = [];

    if (myConvIds.length) {
      foundMessages = await db
        .select({
          id: messages.id,
          conversationId: messages.conversationId,
          content: messages.content,
          createdAt: messages.createdAt,
          conversationTitle: conversations.title,
          conversationType: conversations.type,
        })
        .from(messages)
        .innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .where(
          and(
            inArray(messages.conversationId, myConvIds),
            eq(messages.isDeleted, false),
            eq(messages.isEncrypted, false),
            ilike(messages.content, pattern),
          ),
        )
        .orderBy(desc(messages.createdAt))
        .limit(20);

      foundFiles = await db
        .select({
          id: messageAttachments.id,
          messageId: messageAttachments.messageId,
          conversationId: messages.conversationId,
          fileName: messageAttachments.fileName,
          mimeType: messageAttachments.mimeType,
          fileSize: messageAttachments.fileSize,
          url: messageAttachments.url,
          createdAt: messageAttachments.createdAt,
        })
        .from(messageAttachments)
        .innerJoin(messages, eq(messages.id, messageAttachments.messageId))
        .where(
          and(
            inArray(messages.conversationId, myConvIds),
            ilike(messageAttachments.fileName, pattern),
          ),
        )
        .orderBy(desc(messageAttachments.createdAt))
        .limit(20);
    }

    res.json({
      users: foundUsers.map((u) => ({ ...u, isOnline: isUserOnline(u.id) || u.isOnline })),
      messages: foundMessages,
      groups: foundGroups,
      channels: foundChannels,
      files: foundFiles,
    });
  } catch (error) {
    console.error('Search error:', error);
    res.status(500).json({ error: 'Search failed.' });
  }
});
