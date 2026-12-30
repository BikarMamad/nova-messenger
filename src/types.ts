export type AccentColor = 'cerulean' | 'teal' | 'indigo' | 'amber' | 'rose';
export type Language = 'en' | 'fa';
export type ThemeMode = 'light' | 'dark';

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

export interface AdminPermissions {
  manageUsers: boolean;
  manageGroups: boolean;
  manageChannels: boolean;
  reviewReports: boolean;
  viewAuditLogs: boolean;
  manageAdmins: boolean;
}

export interface UserSummary {
  id: number;
  uid?: string | null;
  email: string;
  phone?: string | null;
  username: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
  language: Language;
  theme: ThemeMode;
  accentColor: AccentColor;
  emailVerified?: boolean;
  phoneVerified?: boolean;
  isSuspended?: boolean;
  publicKey?: string | null;
  adminRole?: string | null;
  adminPermissions?: AdminPermissions | null;
  sessionId?: number;
}

export interface PeerInfo {
  id: number;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  bio: string;
  isOnline: boolean;
  lastSeenAt: string;
  publicKey: string | null;
}

export interface MessageAttachment {
  id: number;
  messageId: number;
  fileName: string;
  mimeType: string;
  fileSize: number;
  storagePath: string;
  url: string;
  duration?: number | null;
}

export interface MessageReaction {
  emoji: string;
  count: number;
  userIds: number[];
  reactedByMe: boolean;
}

export interface ChatMessage {
  id: number;
  conversationId: number;
  senderId: number | null;
  senderUsername?: string | null;
  senderName?: string | null;
  senderAvatar?: string | null;
  replyToId?: number | null;
  forwardedFromId?: number | null;
  type: 'text' | 'image' | 'video' | 'audio' | 'file' | 'system' | 'story_reply';
  content: string;
  isEncrypted: boolean;
  isEdited: boolean;
  isDeleted: boolean;
  isPinned: boolean;
  viewCount: number;
  createdAt: string;
  updatedAt: string;
  attachments: MessageAttachment[];
  reactions: MessageReaction[];
}

export interface ConversationItem {
  conversationId: number;
  type: 'private' | 'group' | 'channel';
  role: string;
  displayTitle: string;
  displayAvatar: string | null;
  title: string | null;
  description: string | null;
  username: string | null;
  inviteCode: string | null;
  isPublic: boolean;
  ownerId: number | null;
  pinnedMessageId: number | null;
  isArchived: boolean;
  isMuted: boolean;
  unreadCount: number;
  draftText: string;
  lastReadMessageId: number | null;
  lastMessageAt: string;
  memberCount: number;
  peer: PeerInfo | null;
  lastMessage: {
    id: number;
    senderId: number | null;
    type: string;
    content: string;
    isEncrypted: boolean;
    isDeleted: boolean;
    createdAt: string;
  } | null;
}

export interface ContactItem {
  id: number;
  contactUserId: number;
  nickname: string | null;
  isFavorite: boolean;
  username: string;
  email: string;
  phone: string | null;
  isOnline: boolean;
  lastSeenAt: string;
  displayName: string;
  bio: string;
  avatarUrl: string | null;
}

export interface StoryItem {
  id: number;
  userId: number;
  mediaType: 'image' | 'video' | 'text';
  mediaUrl: string | null;
  caption: string;
  bgColor: string | null;
  privacy: 'everyone' | 'contacts' | 'selected';
  hiddenFromUserIds: number[];
  viewCount: number;
  expiresAt: string;
  createdAt: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  viewedByMe: boolean;
  myReaction: string | null;
}

export interface CallRecord {
  id: number;
  conversationId: number | null;
  callerId: number;
  calleeId: number;
  type: 'audio' | 'video';
  status: 'ringing' | 'active' | 'ended' | 'missed' | 'rejected';
  startedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  durationSeconds: number;
  direction: 'incoming' | 'outgoing';
  peer: { id: number; username: string; displayName: string; avatarUrl: string | null } | null;
}

export interface NotificationItem {
  id: number;
  type: string;
  title: string;
  body: string;
  entityType: string | null;
  entityId: number | null;
  isRead: boolean;
  createdAt: string;
}

export interface ActiveCallState {
  callId: number;
  direction: 'incoming' | 'outgoing';
  type: 'audio' | 'video';
  peer: { id: number; displayName: string; username: string; avatarUrl: string | null };
  conversationId: number | null;
  status: 'ringing' | 'connecting' | 'active';
}
