import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export interface NotificationPrefs {
  messages: boolean;
  groups: boolean;
  channels: boolean;
  calls: boolean;
  stories: boolean;
  sound: boolean;
  desktopPush: boolean;
}

export interface PrivacyPrefs {
  lastSeenVisibility: 'everyone' | 'contacts' | 'nobody';
  profilePhotoVisibility: 'everyone' | 'contacts' | 'nobody';
  readReceipts: boolean;
  allowCallsFrom: 'everyone' | 'contacts' | 'nobody';
  allowGroupInvites: 'everyone' | 'contacts' | 'nobody';
}

export interface MemberPermissions {
  canSendMessages: boolean;
  canSendMedia: boolean;
  canAddMembers: boolean;
  canPinMessages: boolean;
  canDeleteMessages: boolean;
  canManageInfo: boolean;
}

export interface AdminPermissions {
  manageUsers: boolean;
  manageGroups: boolean;
  manageChannels: boolean;
  reviewReports: boolean;
  viewAuditLogs: boolean;
  manageAdmins: boolean;
}

export const defaultNotificationPrefs: NotificationPrefs = {
  messages: true,
  groups: true,
  channels: true,
  calls: true,
  stories: true,
  sound: true,
  desktopPush: false,
};

export const defaultPrivacyPrefs: PrivacyPrefs = {
  lastSeenVisibility: 'everyone',
  profilePhotoVisibility: 'everyone',
  readReceipts: true,
  allowCallsFrom: 'everyone',
  allowGroupInvites: 'everyone',
};

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').unique(),
    email: text('email').notNull().unique(),
    phone: text('phone').unique(),
    username: text('username').notNull().unique(),
    passwordHash: text('password_hash'),
    emailVerified: boolean('email_verified').notNull().default(false),
    phoneVerified: boolean('phone_verified').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    isSuspended: boolean('is_suspended').notNull().default(false),
    suspendedReason: text('suspended_reason'),
    isOnline: boolean('is_online').notNull().default(false),
    lastSeenAt: timestamp('last_seen_at').defaultNow().notNull(),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [
    index('users_username_idx').on(t.username),
    index('users_email_idx').on(t.email),
    index('users_online_idx').on(t.isOnline),
  ],
);

export const profiles = pgTable('profiles', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  displayName: text('display_name').notNull(),
  bio: text('bio').notNull().default(''),
  avatarUrl: text('avatar_url'),
  language: text('language').notNull().default('en'),
  theme: text('theme').notNull().default('light'),
  accentColor: text('accent_color').notNull().default('cerulean'),
  notificationPrefs: jsonb('notification_prefs')
    .$type<NotificationPrefs>()
    .notNull()
    .default(defaultNotificationPrefs),
  privacyPrefs: jsonb('privacy_prefs')
    .$type<PrivacyPrefs>()
    .notNull()
    .default(defaultPrivacyPrefs),
  publicKey: text('public_key'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    deviceName: text('device_name').notNull().default('Web Browser'),
    userAgent: text('user_agent').notNull().default(''),
    ipAddress: text('ip_address').notNull().default(''),
    lastActiveAt: timestamp('last_active_at').defaultNow().notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const verificationCodes = pgTable(
  'verification_codes',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }),
    target: text('target').notNull(),
    purpose: text('purpose').notNull(), // 'register' | 'verify_email' | 'verify_phone' | 'recovery'
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('verification_target_idx').on(t.target, t.purpose)],
);

export const contacts = pgTable(
  'contacts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    contactUserId: integer('contact_user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    nickname: text('nickname'),
    isFavorite: boolean('is_favorite').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('contacts_pair_idx').on(t.userId, t.contactUserId),
    index('contacts_user_idx').on(t.userId),
  ],
);

export const blocks = pgTable(
  'blocks',
  {
    id: serial('id').primaryKey(),
    blockerId: integer('blocker_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    blockedId: integer('blocked_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('blocks_pair_idx').on(t.blockerId, t.blockedId)],
);

export const conversations = pgTable(
  'conversations',
  {
    id: serial('id').primaryKey(),
    type: text('type').notNull(), // 'private' | 'group' | 'channel'
    title: text('title'),
    description: text('description').default(''),
    avatarUrl: text('avatar_url'),
    username: text('username').unique(),
    inviteCode: text('invite_code').unique(),
    isPublic: boolean('is_public').notNull().default(false),
    ownerId: integer('owner_id').references(() => users.id, { onDelete: 'set null' }),
    pinnedMessageId: integer('pinned_message_id'),
    lastMessageAt: timestamp('last_message_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [
    index('conversations_type_idx').on(t.type),
    index('conversations_last_msg_idx').on(t.lastMessageAt),
  ],
);

export const conversationMembers = pgTable(
  'conversation_members',
  {
    id: serial('id').primaryKey(),
    conversationId: integer('conversation_id')
      .references(() => conversations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull().default('member'), // 'owner' | 'admin' | 'member' | 'subscriber'
    permissions: jsonb('permissions').$type<MemberPermissions>(),
    isArchived: boolean('is_archived').notNull().default(false),
    isMuted: boolean('is_muted').notNull().default(false),
    unreadCount: integer('unread_count').notNull().default(0),
    lastReadMessageId: integer('last_read_message_id'),
    draftText: text('draft_text').notNull().default(''),
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('conv_members_pair_idx').on(t.conversationId, t.userId),
    index('conv_members_user_idx').on(t.userId),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: serial('id').primaryKey(),
    conversationId: integer('conversation_id')
      .references(() => conversations.id, { onDelete: 'cascade' })
      .notNull(),
    senderId: integer('sender_id')
      .references(() => users.id, { onDelete: 'set null' }),
    replyToId: integer('reply_to_id'),
    forwardedFromId: integer('forwarded_from_id'),
    type: text('type').notNull().default('text'), // 'text'|'image'|'video'|'audio'|'file'|'system'|'story_reply'
    content: text('content').notNull().default(''),
    isEncrypted: boolean('is_encrypted').notNull().default(false),
    isEdited: boolean('is_edited').notNull().default(false),
    isDeleted: boolean('is_deleted').notNull().default(false),
    isPinned: boolean('is_pinned').notNull().default(false),
    viewCount: integer('view_count').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [
    index('messages_conv_created_idx').on(t.conversationId, t.createdAt),
    index('messages_sender_idx').on(t.senderId),
  ],
);

export const messageAttachments = pgTable(
  'message_attachments',
  {
    id: serial('id').primaryKey(),
    messageId: integer('message_id')
      .references(() => messages.id, { onDelete: 'cascade' })
      .notNull(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    fileSize: integer('file_size').notNull(),
    storagePath: text('storage_path').notNull(),
    url: text('url').notNull(),
    duration: integer('duration'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('attachments_msg_idx').on(t.messageId)],
);

export const messageReactions = pgTable(
  'message_reactions',
  {
    id: serial('id').primaryKey(),
    messageId: integer('message_id')
      .references(() => messages.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    emoji: text('emoji').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('reactions_unique_idx').on(t.messageId, t.userId, t.emoji),
    index('reactions_msg_idx').on(t.messageId),
  ],
);

export const groups = pgTable('groups', {
  id: serial('id').primaryKey(),
  conversationId: integer('conversation_id')
    .references(() => conversations.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  avatarUrl: text('avatar_url'),
  isPublic: boolean('is_public').notNull().default(false),
  inviteCode: text('invite_code').notNull().unique(),
  allowMemberInvites: boolean('allow_member_invites').notNull().default(true),
  allowMedia: boolean('allow_media').notNull().default(true),
  announcementsOnly: boolean('announcements_only').notNull().default(false),
  maxMembers: integer('max_members').notNull().default(200),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const groupMembers = pgTable(
  'group_members',
  {
    id: serial('id').primaryKey(),
    groupId: integer('group_id')
      .references(() => groups.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull().default('member'), // 'owner' | 'admin' | 'member'
    canSendMessages: boolean('can_send_messages').notNull().default(true),
    canSendMedia: boolean('can_send_media').notNull().default(true),
    canPinMessages: boolean('can_pin_messages').notNull().default(false),
    canManageMembers: boolean('can_manage_members').notNull().default(false),
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('group_members_pair_idx').on(t.groupId, t.userId)],
);

export const channels = pgTable('channels', {
  id: serial('id').primaryKey(),
  conversationId: integer('conversation_id')
    .references(() => conversations.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  avatarUrl: text('avatar_url'),
  username: text('username').unique(),
  isPublic: boolean('is_public').notNull().default(true),
  inviteCode: text('invite_code').notNull().unique(),
  subscriberCount: integer('subscriber_count').notNull().default(1),
  totalViews: integer('total_views').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const channelMembers = pgTable(
  'channel_members',
  {
    id: serial('id').primaryKey(),
    channelId: integer('channel_id')
      .references(() => channels.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull().default('subscriber'), // 'owner' | 'admin' | 'subscriber'
    notificationsEnabled: boolean('notifications_enabled').notNull().default(true),
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('channel_members_pair_idx').on(t.channelId, t.userId)],
);

export const stories = pgTable(
  'stories',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    mediaType: text('media_type').notNull(), // 'image' | 'video' | 'text'
    mediaUrl: text('media_url'),
    caption: text('caption').notNull().default(''),
    bgColor: text('bg_color').default('#0F172A'),
    privacy: text('privacy').notNull().default('everyone'), // 'everyone' | 'contacts' | 'selected'
    hiddenFromUserIds: jsonb('hidden_from_user_ids').$type<number[]>().notNull().default([]),
    viewCount: integer('view_count').notNull().default(0),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('stories_user_idx').on(t.userId),
    index('stories_expires_idx').on(t.expiresAt),
  ],
);

export const storyViews = pgTable(
  'story_views',
  {
    id: serial('id').primaryKey(),
    storyId: integer('story_id')
      .references(() => stories.id, { onDelete: 'cascade' })
      .notNull(),
    viewerId: integer('viewer_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    reaction: text('reaction'),
    viewedAt: timestamp('viewed_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('story_views_pair_idx').on(t.storyId, t.viewerId)],
);

export const calls = pgTable(
  'calls',
  {
    id: serial('id').primaryKey(),
    conversationId: integer('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    callerId: integer('caller_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    calleeId: integer('callee_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    type: text('type').notNull(), // 'audio' | 'video'
    status: text('status').notNull().default('ringing'), // 'ringing'|'active'|'ended'|'missed'|'rejected'
    startedAt: timestamp('started_at').defaultNow().notNull(),
    answeredAt: timestamp('answered_at'),
    endedAt: timestamp('ended_at'),
    durationSeconds: integer('duration_seconds').notNull().default(0),
  },
  (t) => [
    index('calls_caller_idx').on(t.callerId),
    index('calls_callee_idx').on(t.calleeId),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    type: text('type').notNull(), // 'message'|'call'|'group'|'channel'|'story'|'system'
    title: text('title').notNull(),
    body: text('body').notNull(),
    entityType: text('entity_type'),
    entityId: integer('entity_id'),
    isRead: boolean('is_read').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('notifications_user_read_idx').on(t.userId, t.isRead)],
);

export const reports = pgTable(
  'reports',
  {
    id: serial('id').primaryKey(),
    reporterId: integer('reporter_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    targetType: text('target_type').notNull(), // 'user'|'message'|'group'|'channel'|'story'
    targetId: integer('target_id').notNull(),
    reason: text('reason').notNull(),
    details: text('details').notNull().default(''),
    status: text('status').notNull().default('pending'), // 'pending'|'reviewing'|'resolved'|'dismissed'
    resolvedById: integer('resolved_by_id').references(() => users.id, { onDelete: 'set null' }),
    resolutionNote: text('resolution_note'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [index('reports_status_idx').on(t.status)],
);

export const admins = pgTable('admins', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  role: text('role').notNull().default('moderator'), // 'super_admin'|'moderator'|'support'
  permissions: jsonb('permissions').$type<AdminPermissions>().notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorId: integer('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: integer('target_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('audit_logs_created_idx').on(t.createdAt)],
);

// --- NOVA AI TABLES ---
export const aiUserSettings = pgTable('ai_user_settings', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  enabled: boolean('enabled').notNull().default(true),
  preferredLanguage: text('preferred_language').notNull().default('auto'), // 'auto'|'fa'|'en'|'ar'|...
  responseStyle: text('response_style').notNull().default('balanced'), // 'balanced'|'concise'|'detailed'|'friendly'|'professional'|'creative'
  memoryEnabled: boolean('memory_enabled').notNull().default(true),
  allowPrivateChatAssist: boolean('allow_private_chat_assist').notNull().default(true),
  allowTrainingConsent: boolean('allow_training_consent').notNull().default(false),
  voiceName: text('voice_name').notNull().default('Kore'),
  planTier: text('plan_tier').notNull().default('free'), // 'free'|'plus'|'pro'
  customDailyLimit: integer('custom_daily_limit'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const aiGlobalSettings = pgTable('ai_global_settings', {
  id: serial('id').primaryKey(),
  enabled: boolean('enabled').notNull().default(true),
  defaultModel: text('default_model').notNull().default('gemini-helium'),
  transcriptionModel: text('transcription_model').notNull().default('gemini-3.5-transcribe'),
  ttsModel: text('tts_model').notNull().default('gemini-3.8-flash-lite-tts'),
  freeDailyLimit: integer('free_daily_limit').notNull().default(50),
  plusDailyLimit: integer('plus_daily_limit').notNull().default(300),
  proDailyLimit: integer('pro_daily_limit').notNull().default(2000),
  systemPersona: text('system_persona')
    .notNull()
    .default(
      'You are Nova AI, the intelligent assistant built into Nova Messenger. Reply clearly, accurately, and naturally in the user language (Persian, English, Arabic, or any requested language).',
    ),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull().default('New conversation'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [index('ai_convs_user_idx').on(t.userId, t.updatedAt)],
);

export const aiMessages = pgTable(
  'ai_messages',
  {
    id: serial('id').primaryKey(),
    aiConversationId: integer('ai_conversation_id')
      .references(() => aiConversations.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull(), // 'user' | 'assistant'
    content: text('content').notNull().default(''),
    model: text('model'),
    attachmentUrl: text('attachment_url'),
    attachmentMime: text('attachment_mime'),
    attachmentName: text('attachment_name'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('ai_messages_conv_idx').on(t.aiConversationId, t.createdAt)],
);

export const aiMemories = pgTable(
  'ai_memories',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    content: text('content').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('ai_memories_user_idx').on(t.userId)],
);

export const aiUsageLogs = pgTable(
  'ai_usage_logs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    feature: text('feature').notNull(),
    model: text('model').notNull(),
    inputChars: integer('input_chars').notNull().default(0),
    outputChars: integer('output_chars').notNull().default(0),
    status: text('status').notNull().default('ok'), // 'ok' | 'error'
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('ai_usage_user_created_idx').on(t.userId, t.createdAt)],
);

// Relations
export const usersRelations = relations(users, ({ one, many }) => ({
  profile: one(profiles, { fields: [users.id], references: [profiles.userId] }),
  sessions: many(sessions),
  adminRecord: one(admins, { fields: [users.id], references: [admins.userId] }),
  stories: many(stories),
}));

export const conversationsRelations = relations(conversations, ({ many, one }) => ({
  members: many(conversationMembers),
  messages: many(messages),
  group: one(groups, { fields: [conversations.id], references: [groups.conversationId] }),
  channel: one(channels, { fields: [conversations.id], references: [channels.conversationId] }),
}));

export const messagesRelations = relations(messages, ({ one, many }) => ({
  conversation: one(conversations, {
    fields: [messages.conversationId],
    references: [conversations.id],
  }),
  sender: one(users, { fields: [messages.senderId], references: [users.id] }),
  attachments: many(messageAttachments),
  reactions: many(messageReactions),
}));
