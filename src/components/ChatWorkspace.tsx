import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  BellOff,
  Check,
  CheckCheck,
  Copy,
  Download,
  Edit2,
  Eye,
  FileText,
  Flag,
  Forward,
  Info,
  Languages,
  Loader2,
  Lock,
  Mic,
  Paperclip,
  Phone,
  Pin,
  Reply,
  Search,
  Send,
  ShieldAlert,
  Smile,
  Sparkles,
  Square,
  Trash2,
  UserMinus,
  Video,
  Wand2,
  X,
} from 'lucide-react';
import { Avatar } from './Avatar.tsx';
import {
  apiFetch,
  buildRecordedAudioFile,
  copyText,
  createCrossBrowserAudioRecorder,
  formatBytes,
  formatShortTime,
  uploadFile,
} from '../lib/api.ts';
import { decryptMessageText, encryptMessageText, getOrCreateIdentityKeyPair } from '../lib/crypto-client.ts';
import type { ChatMessage, ConversationItem, Language, ThemeMode, UserSummary } from '../types.ts';
import { getDict } from '../i18n.ts';

interface ChatWorkspaceProps {
  currentUser: UserSummary;
  conversation: ConversationItem | null;
  messages: ChatMessage[];
  typingUsers: string[];
  language: Language;
  theme: ThemeMode;
  allConversations: ConversationItem[];
  onBackMobile?: () => void;
  onSendMessage: (payload: {
    content: string;
    type: ChatMessage['type'];
    replyToId?: number | null;
    forwardedFromId?: number | null;
    isEncrypted?: boolean;
    attachment?: {
      fileName: string;
      mimeType: string;
      fileSize: number;
      storagePath: string;
      url: string;
    };
  }) => Promise<void>;
  onTyping: (isTyping: boolean) => void;
  onRefreshConversation: () => void;
  onStartCall: (type: 'audio' | 'video') => void;
  onOpenForwardTarget: (targetConvId: number, msg: ChatMessage) => Promise<void>;
  onUserUpdated: (user: UserSummary) => void;
}

const WALLPAPER_LIGHT = '/src/assets/images/nova_chat_wallpaper_light_1798661167500.jpg';
const WALLPAPER_DARK = '/src/assets/images/nova_chat_wallpaper_dark_1798661167657.jpg';
const EMPTY_ILLUSTRATION = '/src/assets/images/nova_empty_state_1798661168267.jpg';
const EMOJI_SET = ['👍', '❤️', '😂', '😮', '🔥', '👏', '🙏', '🎉', '✅', '💯', '🚀', '✨'];

interface GroupDetails {
  group: {
    id: number;
    name: string;
    description: string;
    inviteCode: string;
    isPublic: boolean;
    announcementsOnly: boolean;
  };
  members: {
    userId: number;
    role: string;
    displayName: string;
    username: string;
    avatarUrl: string | null;
    isOnline: boolean;
  }[];
}

export function ChatWorkspace({
  currentUser,
  conversation,
  messages,
  typingUsers,
  language,
  theme,
  allConversations,
  onBackMobile,
  onSendMessage,
  onTyping,
  onRefreshConversation,
  onStartCall,
  onOpenForwardTarget,
  onUserUpdated,
}: ChatWorkspaceProps) {
  const t = getDict(language);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
  const [forwardingMsg, setForwardingMsg] = useState<ChatMessage | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [msgSearch, setMsgSearch] = useState('');
  const [showMsgSearch, setShowMsgSearch] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [e2eeEnabled, setE2eeEnabled] = useState(false);
  const [decryptedMap, setDecryptedMap] = useState<Map<number, string>>(new Map());
  const [groupDetails, setGroupDetails] = useState<GroupDetails | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [actionError, setActionError] = useState('');
  const [reportModal, setReportModal] = useState<{ targetType: string; targetId: number } | null>(null);
  const [reportReason, setReportReason] = useState('Spam or abuse');

  // Nova AI in-chat state (explicit consent required, never auto-sends)
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [aiConsentChecked, setAiConsentChecked] = useState(false);
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiSummaryCount, setAiSummaryCount] = useState(0);
  const [aiSummaryLoading, setAiSummaryLoading] = useState(false);
  const [aiReplies, setAiReplies] = useState<string[]>([]);
  const [aiRepliesLoading, setAiRepliesLoading] = useState(false);
  const [aiPanelError, setAiPanelError] = useState('');
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [translations, setTranslations] = useState<Record<number, { text: string; target: string }>>({});
  const [translatingId, setTranslatingId] = useState<number | null>(null);
  const [translateMenuMsgId, setTranslateMenuMsgId] = useState<number | null>(null);
  const [transcripts, setTranscripts] = useState<Record<number, string>>({});
  const [transcribingAttId, setTranscribingAttId] = useState<number | null>(null);
  const [showRewriteMenu, setShowRewriteMenu] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [activeMsgId, setActiveMsgId] = useState<number | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedMimeRef = useRef<string>('audio/mp4');
  const chunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Sync draft when conversation switches
  useEffect(() => {
    setDraft(conversation?.draftText ?? '');
    setReplyTo(null);
    setEditingMsg(null);
    setShowInfo(false);
    setShowAiPanel(false);
    setAiConsentChecked(false);
    setAiSummary(null);
    setAiSummaryCount(0);
    setAiReplies([]);
    setAiPanelError('');
    setTranslations({});
    setTranslateMenuMsgId(null);
    setTranscripts({});
    setShowRewriteMenu(false);
    setShowMsgSearch(false);
    setMsgSearch('');
    setActionError('');
    setE2eeEnabled(false);
    setGroupDetails(null);
    setActiveMsgId(null);
  }, [conversation?.conversationId]);

  // Auto-scroll to latest message
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, conversation?.conversationId]);

  // Decrypt E2EE messages client-side when peer public key is available
  useEffect(() => {
    const peerKey = conversation?.peer?.publicKey;
    if (!peerKey || !currentUser.publicKey) return;
    const encMessages = messages.filter((m) => m.isEncrypted && !m.isDeleted);
    if (!encMessages.length) return;
    let cancelled = false;
    (async () => {
      const next = new Map<number, string>();
      for (const m of encMessages) {
        next.set(m.id, await decryptMessageText(currentUser.id, peerKey, m.content));
      }
      if (!cancelled) setDecryptedMap(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [messages, conversation?.peer?.publicKey, currentUser.id, currentUser.publicKey]);

  // Load group members when info panel opens
  useEffect(() => {
    if (!showInfo || conversation?.type !== 'group') return;
    void apiFetch<GroupDetails>(`/api/groups/${conversation.conversationId}`)
      .then(setGroupDetails)
      .catch(() => {});
  }, [showInfo, conversation?.conversationId, conversation?.type]);

  // Persist draft debounced
  useEffect(() => {
    if (!conversation) return;
    const id = conversation.conversationId;
    const timer = setTimeout(() => {
      void apiFetch(`/api/conversations/${id}/prefs`, {
        method: 'PATCH',
        body: JSON.stringify({ draftText: draft }),
      }).catch(() => {});
    }, 900);
    return () => clearTimeout(timer);
  }, [draft, conversation?.conversationId]);

  const visibleMessages = useMemo(() => {
    if (!msgSearch.trim()) return messages;
    const q = msgSearch.toLowerCase();
    return messages.filter((m) => {
      const text = m.isEncrypted ? decryptedMap.get(m.id) ?? '' : m.content;
      return text.toLowerCase().includes(q);
    });
  }, [messages, msgSearch, decryptedMap]);

  const pinnedMessage = useMemo(
    () => messages.find((m) => m.id === conversation?.pinnedMessageId) ?? null,
    [messages, conversation?.pinnedMessageId],
  );

  if (!conversation) {
    return (
      <div className="flex-1 hidden md:flex flex-col items-center justify-center p-10 bg-slate-50/70 dark:bg-[#0B1117] text-center">
        <div className="max-w-sm space-y-5">
          <div className="w-56 h-40 mx-auto rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900">
            <img
              src={EMPTY_ILLUSTRATION}
              alt="Calm frosted glass communication emblem"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              {t.emptyChatTitle}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">{t.emptyChatBody}</p>
          </div>
        </div>
      </div>
    );
  }

  const canSendInConv =
    conversation.type !== 'channel' || conversation.role === 'owner' || conversation.role === 'admin';
  const peerHasKey = Boolean(conversation.type === 'private' && conversation.peer?.publicKey);

  async function handleToggleE2ee() {
    setActionError('');
    try {
      if (!currentUser.publicKey) {
        const { publicKeyJwk } = await getOrCreateIdentityKeyPair(currentUser.id);
        const res = await apiFetch<{ user: UserSummary }>('/api/auth/profile', {
          method: 'PATCH',
          body: JSON.stringify({ publicKey: publicKeyJwk }),
        });
        onUserUpdated(res.user);
      }
      if (!peerHasKey) {
        setActionError(
          language === 'fa'
            ? 'کلید شما ثبت شد. طرف مقابل هنوز رمزگذاری سرتاسری را فعال نکرده است.'
            : 'Your public key is published. Waiting for the other person to enable E2E encryption on their device.',
        );
        return;
      }
      setE2eeEnabled((prev) => !prev);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not initialize encryption keys.');
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    setActionError('');
    try {
      if (editingMsg) {
        await apiFetch(`/api/messages/${editingMsg.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ content: draft.trim() }),
        });
        setEditingMsg(null);
        setDraft('');
        onRefreshConversation();
        return;
      }

      let content = draft.trim();
      let isEncrypted = false;
      if (e2eeEnabled && peerHasKey && conversation?.peer?.publicKey) {
        await getOrCreateIdentityKeyPair(currentUser.id);
        content = await encryptMessageText(currentUser.id, conversation.peer.publicKey, content);
        isEncrypted = true;
      }

      await onSendMessage({
        content,
        type: 'text',
        replyToId: replyTo?.id ?? null,
        isEncrypted,
      });
      setDraft('');
      setReplyTo(null);
      onTyping(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to send message.');
    }
  }

  async function handleUploadAttachment(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setActionError('');
    try {
      const uploaded = await uploadFile(file);
      const mime = (uploaded.mimeType || file.type || '').toLowerCase();
      const lowerName = file.name.toLowerCase();
      const kind: ChatMessage['type'] =
        mime.startsWith('image/') || /\.(jpe?g|png|gif|webp|heic|heif)$/i.test(lowerName)
          ? 'image'
          : mime.startsWith('video/') || /\.(mp4|webm|mov|m4v|3gp)$/i.test(lowerName)
            ? 'video'
            : mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|weba)$/i.test(lowerName)
              ? 'audio'
              : 'file';
      await onSendMessage({
        content: '',
        type: kind,
        replyToId: replyTo?.id ?? null,
        attachment: uploaded,
      });
      setReplyTo(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function toggleVoiceRecord() {
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setActionError(
        language === 'fa'
          ? 'ضبط صدا در این مرورگر یا بدون HTTPS پشتیبانی نمی‌شود.'
          : 'Voice recording is not supported in this browser.',
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const { recorder: mr, mimeType } = createCrossBrowserAudioRecorder(stream);
      recordedMimeRef.current = mimeType;
      chunksRef.current = [];
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        if (chunksRef.current.length === 0) return;
        const { file } = buildRecordedAudioFile(chunksRef.current, recordedMimeRef.current, 'voice');
        await handleUploadAttachment(file);
      };
      mr.start();
      recorderRef.current = mr;
      setRecording(true);
    } catch {
      setActionError(
        language === 'fa'
          ? 'برای ارسال پیام صوتی اجازه دسترسی به میکروفون لازم است.'
          : 'Microphone permission is required for voice messages.',
      );
    }
  }

  async function handleToggleReaction(msgId: number, emoji: string) {
    await apiFetch(`/api/messages/${msgId}/reactions`, {
      method: 'POST',
      body: JSON.stringify({ emoji }),
    });
  }

  async function handleDeleteMsg(msgId: number) {
    await apiFetch(`/api/messages/${msgId}`, { method: 'DELETE' });
  }

  async function handlePinMsg(msgId: number | null) {
    await apiFetch(`/api/conversations/${conversation!.conversationId}/pin`, {
      method: 'POST',
      body: JSON.stringify({ messageId: msgId }),
    });
    onRefreshConversation();
  }

  async function handleToggleMute() {
    await apiFetch(`/api/conversations/${conversation!.conversationId}/prefs`, {
      method: 'PATCH',
      body: JSON.stringify({ isMuted: !conversation!.isMuted }),
    });
    onRefreshConversation();
  }

  async function handleToggleArchive() {
    await apiFetch(`/api/conversations/${conversation!.conversationId}/prefs`, {
      method: 'PATCH',
      body: JSON.stringify({ isArchived: !conversation!.isArchived }),
    });
    onRefreshConversation();
  }

  async function handleBlockPeer() {
    if (!conversation?.peer) return;
    await apiFetch('/api/blocks', {
      method: 'POST',
      body: JSON.stringify({ userId: conversation.peer.id }),
    });
    setActionError('User blocked.');
  }

  async function handleSubmitReport(e: FormEvent) {
    e.preventDefault();
    if (!reportModal) return;
    await apiFetch('/api/reports', {
      method: 'POST',
      body: JSON.stringify({
        targetType: reportModal.targetType,
        targetId: reportModal.targetId,
        reason: reportReason,
      }),
    });
    setReportModal(null);
    setActionError('Report submitted to administrators.');
  }

  async function handleSummarizeConversation() {
    if (!conversation || !aiConsentChecked) return;
    setAiSummaryLoading(true);
    setAiPanelError('');
    try {
      const data = await apiFetch<{ summary: string; messageCount: number }>('/api/ai/summarize-conversation', {
        method: 'POST',
        body: JSON.stringify({ conversationId: conversation.conversationId, consent: true, messageLimit: 60 }),
      });
      setAiSummary(data.summary);
      setAiSummaryCount(data.messageCount);
    } catch (err) {
      setAiPanelError(err instanceof Error ? err.message : 'Failed to summarize conversation.');
    } finally {
      setAiSummaryLoading(false);
    }
  }

  async function handleSuggestReplies() {
    if (!conversation || !aiConsentChecked) return;
    setAiRepliesLoading(true);
    setAiPanelError('');
    try {
      const data = await apiFetch<{ suggestions: string[] }>('/api/ai/smart-replies', {
        method: 'POST',
        body: JSON.stringify({ conversationId: conversation.conversationId, consent: true }),
      });
      setAiReplies(data.suggestions ?? []);
      if (!data.suggestions?.length) {
        setAiPanelError(
          language === 'fa'
            ? 'پیام قابل خواندنی برای پیشنهاد پاسخ پیدا نشد.'
            : 'No readable unencrypted messages available for reply suggestions.',
        );
      }
    } catch (err) {
      setAiPanelError(err instanceof Error ? err.message : 'Failed to generate reply suggestions.');
    } finally {
      setAiRepliesLoading(false);
    }
  }

  async function handleTranslateMessage(msg: ChatMessage, targetLanguage: string) {
    if (msg.isEncrypted) {
      setActionError(
        language === 'fa'
          ? 'پیام‌های رمزگذاری‌شده سرتاسری برای حفظ حریم خصوصی به هوش مصنوعی ارسال نمی‌شوند.'
          : 'End-to-end encrypted messages cannot be sent to AI for translation.',
      );
      setTranslateMenuMsgId(null);
      return;
    }
    if (!msg.content.trim()) return;
    setTranslateMenuMsgId(null);
    setTranslatingId(msg.id);
    setActionError('');
    try {
      const data = await apiFetch<{ translation: string }>('/api/ai/translate', {
        method: 'POST',
        body: JSON.stringify({ text: msg.content, targetLanguage }),
      });
      setTranslations((prev) => ({
        ...prev,
        [msg.id]: { text: data.translation, target: targetLanguage },
      }));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Translation failed.');
    } finally {
      setTranslatingId(null);
    }
  }

  async function handleTranscribeAudio(att: { id: number; url: string; mimeType: string }) {
    setTranscribingAttId(att.id);
    setActionError('');
    try {
      const data = await apiFetch<{ transcript: string }>('/api/ai/transcribe', {
        method: 'POST',
        body: JSON.stringify({ url: att.url, mimeType: att.mimeType }),
      });
      setTranscripts((prev) => ({ ...prev, [att.id]: data.transcript }));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Voice transcription failed.');
    } finally {
      setTranscribingAttId(null);
    }
  }

  async function handleRewriteDraft(
    tone: 'improve' | 'fix_grammar' | 'shorter' | 'longer' | 'formal' | 'friendly' | 'persian_polish',
  ) {
    if (!draft.trim()) return;
    setShowRewriteMenu(false);
    setRewriting(true);
    setActionError('');
    try {
      const data = await apiFetch<{ rewritten: string }>('/api/ai/rewrite', {
        method: 'POST',
        body: JSON.stringify({ text: draft.trim(), tone }),
      });
      if (data.rewritten) setDraft(data.rewritten);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Text rewrite failed.');
    } finally {
      setRewriting(false);
    }
  }

  const BackIcon = language === 'fa' ? ArrowRight : ArrowLeft;
  const wallpaperUrl = theme === 'dark' ? WALLPAPER_DARK : WALLPAPER_LIGHT;

  return (
    <div className="flex-1 flex min-w-0 h-full overflow-hidden">
      {/* Main chat column */}
      <div className="flex-1 flex flex-col min-w-0 h-full relative bg-slate-50 dark:bg-[#0B1117]">
        {/* Header */}
        <header className="min-h-14 sm:min-h-16 pt-safe px-2.5 sm:px-4 flex items-center justify-between gap-1.5 sm:gap-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] shrink-0 z-10">
          <div className="flex items-center gap-1.5 sm:gap-3 min-w-0 flex-1">
            {onBackMobile && (
              <button
                type="button"
                onClick={onBackMobile}
                className="md:hidden p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                aria-label="Back"
              >
                <BackIcon className="w-5 h-5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setShowInfo((s) => !s);
                if (!showInfo) setShowAiPanel(false);
              }}
              className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 text-start hover:opacity-90 py-2"
            >
              <Avatar
                src={conversation.displayAvatar}
                name={conversation.displayTitle}
                size="sm"
                online={Boolean(conversation.peer?.isOnline)}
              />
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold truncate text-slate-900 dark:text-slate-100">
                  {conversation.displayTitle}
                </h2>
                <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 truncate">
                  {typingUsers.length > 0 ? (
                    <span className="text-[var(--nova-accent)]">{typingUsers.join(', ')} {t.typing}</span>
                  ) : conversation.type === 'private' ? (
                    conversation.peer?.isOnline ? t.online : `${t.lastSeen} ${formatShortTime(conversation.peer?.lastSeenAt ?? '')}`
                  ) : (
                    `${conversation.memberCount} ${conversation.type === 'channel' ? t.subscribers : t.members}`
                  )}
                </p>
              </div>
            </button>
          </div>

          <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
            {conversation.type === 'private' && conversation.peer && (
              <>
                <button
                  type="button"
                  onClick={handleToggleE2ee}
                  title={e2eeEnabled ? t.encrypted : t.enableE2ee}
                  className={`p-1.5 sm:p-2 rounded-lg transition-colors ${
                    e2eeEnabled
                      ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40'
                      : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <Lock className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onStartCall('audio')}
                  title={t.voiceCall}
                  className="p-1.5 sm:p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Phone className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onStartCall('video')}
                  title={t.videoCall}
                  className="p-1.5 sm:p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Video className="w-4 h-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setShowAiPanel((s) => !s);
                if (!showAiPanel) setShowInfo(false);
              }}
              title="Nova AI"
              aria-label="Nova AI"
              className={`p-1.5 sm:p-2 rounded-lg transition-colors ${
                showAiPanel
                  ? 'bg-[var(--nova-accent-soft)] text-[var(--nova-accent)]'
                  : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Sparkles className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowMsgSearch((s) => !s)}
              title={t.search}
              className="p-1.5 sm:p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setShowInfo((s) => !s);
                if (!showInfo) setShowAiPanel(false);
              }}
              title="Info"
              className="hidden sm:inline-flex p-1.5 sm:p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Info className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Pinned message bar */}
        {pinnedMessage && !pinnedMessage.isDeleted && (
          <div className="px-4 py-2 bg-white/95 dark:bg-[#131B24]/95 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs z-10">
            <div className="flex items-center gap-2 min-w-0">
              <Pin className="w-3.5 h-3.5 text-[var(--nova-accent)] shrink-0" />
              <span className="truncate text-slate-700 dark:text-slate-300">
                {pinnedMessage.isEncrypted
                  ? decryptedMap.get(pinnedMessage.id) ?? t.encrypted
                  : pinnedMessage.content || pinnedMessage.attachments[0]?.fileName}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handlePinMsg(null)}
              className="text-slate-400 hover:text-slate-600"
              aria-label={t.unpin}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Inline search bar */}
        {showMsgSearch && (
          <div className="px-4 py-2 bg-white dark:bg-[#131B24] border-b border-slate-200 dark:border-slate-800 flex items-center gap-2 z-10">
            <Search className="w-4 h-4 text-slate-400" />
            <input
              autoFocus
              value={msgSearch}
              onChange={(e) => setMsgSearch(e.target.value)}
              placeholder={t.search}
              className="flex-1 bg-transparent text-sm focus:outline-none"
            />
            <button type="button" onClick={() => { setMsgSearch(''); setShowMsgSearch(false); }}>
              <X className="w-4 h-4 text-slate-400" />
            </button>
          </div>
        )}

        {/* Error / status banner */}
        {actionError && (
          <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between z-10">
            <span>{actionError}</span>
            <button type="button" onClick={() => setActionError('')}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Messages stream with subtle architectural wallpaper */}
        <div
          className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-3 relative"
          style={{
            backgroundImage: `url(${wallpaperUrl})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
          }}
        >
          {visibleMessages.length === 0 ? (
            <div className="h-full flex items-center justify-center">
              <p className="text-xs text-slate-500 dark:text-slate-400 bg-white/80 dark:bg-[#131B24]/80 px-4 py-2 rounded-full border border-slate-200/70 dark:border-slate-800">
                {language === 'fa' ? 'هنوز پیامی ارسال نشده است.' : 'No messages yet. Say hello.'}
              </p>
            </div>
          ) : (
            visibleMessages.map((msg) => {
              const isMine = msg.senderId === currentUser.id;
              const replyTarget = msg.replyToId ? messages.find((x) => x.id === msg.replyToId) : null;
              const displayText = msg.isDeleted
                ? t.deletedMessage
                : msg.isEncrypted
                  ? decryptedMap.get(msg.id) ?? 'Decrypting...'
                  : msg.content;

              return (
                <div
                  key={msg.id}
                  className={`group flex items-end gap-2 ${isMine ? 'justify-end' : 'justify-start'}`}
                >
                  {!isMine && conversation.type === 'group' && (
                    <Avatar src={msg.senderAvatar} name={msg.senderName || 'U'} size="xs" />
                  )}

                  <div className={`max-w-[86%] sm:max-w-[68%] flex flex-col min-w-0 ${isMine ? 'items-end' : 'items-start'}`}>
                    <div
                      onClick={() => {
                        if (!msg.isDeleted) setActiveMsgId((cur) => (cur === msg.id ? null : msg.id));
                      }}
                      className={`relative max-w-full rounded-2xl px-3.5 py-2 text-[14px] leading-relaxed border cursor-pointer sm:cursor-auto ${
                        isMine && !msg.isDeleted
                          ? 'bg-[var(--nova-bubble-out)] text-white border-transparent rounded-ee-sm'
                          : 'bg-white dark:bg-[#16202B] text-slate-900 dark:text-slate-100 border-slate-200/80 dark:border-slate-700/70 rounded-es-sm'
                      } ${msg.isDeleted ? 'italic opacity-65' : ''}`}
                    >
                      {!isMine && conversation.type === 'group' && (
                        <p className="text-[11px] font-semibold text-[var(--nova-accent)] mb-0.5">
                          {msg.senderName || msg.senderUsername}
                        </p>
                      )}

                      {msg.forwardedFromId && !msg.isDeleted && (
                        <p className={`text-[11px] mb-1 flex items-center gap-1 ${isMine ? 'text-white/80' : 'text-slate-400'}`}>
                          <Forward className="w-3 h-3" /> {t.forward}
                        </p>
                      )}

                      {replyTarget && !msg.isDeleted && (
                        <div
                          className={`mb-1.5 px-2.5 py-1 rounded-lg text-xs truncate ${
                            isMine
                              ? 'bg-white/15 text-white/90'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {replyTarget.content || replyTarget.attachments[0]?.fileName || t.reply}
                        </div>
                      )}

                      {/* Attachments */}
                      {!msg.isDeleted && msg.attachments?.map((att) => (
                        <div key={att.id} className="mb-1.5">
                          {att.mimeType.startsWith('image/') ? (
                            <img
                              src={att.url}
                              alt={att.fileName}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="max-h-64 max-w-full rounded-xl object-cover"
                            />
                          ) : att.mimeType.startsWith('video/') ? (
                            <video src={att.url} controls playsInline preload="metadata" className="max-h-64 max-w-full rounded-xl" />
                          ) : att.mimeType.startsWith('audio/') ? (
                            <div className="space-y-1.5">
                              <audio src={att.url} controls preload="metadata" className="w-full max-w-[230px] sm:max-w-[260px]" />
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={transcribingAttId === att.id}
                                  onClick={() => void handleTranscribeAudio(att)}
                                  className={`inline-flex items-center gap-1 text-[11px] font-medium hover:underline disabled:opacity-50 ${
                                    isMine ? 'text-white/90' : 'text-[var(--nova-accent)]'
                                  }`}
                                >
                                  {transcribingAttId === att.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Sparkles className="w-3 h-3" />
                                  )}
                                  <span>{language === 'fa' ? 'تبدیل به متن' : 'Transcribe'}</span>
                                </button>
                              </div>
                              {transcripts[att.id] && (
                                <p
                                  className={`text-xs rounded-lg px-2.5 py-1.5 leading-relaxed ${
                                    isMine
                                      ? 'bg-white/15 text-white'
                                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                                  }`}
                                >
                                  {transcripts[att.id]}
                                </p>
                              )}
                            </div>
                          ) : (
                            <a
                              href={att.url}
                              download={att.fileName}
                              className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs ${
                                isMine ? 'bg-white/15 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100'
                              }`}
                            >
                              <FileText className="w-4 h-4 shrink-0" />
                              <div className="min-w-0 flex-1">
                                <p className="font-medium truncate">{att.fileName}</p>
                                <p className="opacity-75 font-mono-num">{formatBytes(att.fileSize)}</p>
                              </div>
                              <Download className="w-4 h-4 shrink-0" />
                            </a>
                          )}
                        </div>
                      ))}

                      {displayText && <p className="whitespace-pre-wrap break-words">{displayText}</p>}

                      {translatingId === msg.id && (
                        <p className={`mt-1.5 text-[11px] flex items-center gap-1 ${isMine ? 'text-white/80' : 'text-slate-400'}`}>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>{language === 'fa' ? 'در حال ترجمه...' : 'Translating...'}</span>
                        </p>
                      )}
                      {translations[msg.id] && (
                        <div
                          className={`mt-1.5 pt-1.5 border-t text-xs space-y-0.5 ${
                            isMine
                              ? 'border-white/20 text-white/95'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[10px] opacity-75">
                            <span className="inline-flex items-center gap-1">
                              <Languages className="w-2.5 h-2.5" />
                              {translations[msg.id].target}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setTranslations((prev) => {
                                  const next = { ...prev };
                                  delete next[msg.id];
                                  return next;
                                })
                              }
                              aria-label="Hide translation"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                          <p className="whitespace-pre-wrap break-words">{translations[msg.id].text}</p>
                        </div>
                      )}

                      {/* Metadata line */}
                      <div
                        className={`mt-1 flex items-center justify-end gap-1.5 text-[10px] font-mono-num ${
                          isMine && !msg.isDeleted ? 'text-white/75' : 'text-slate-400'
                        }`}
                      >
                        {msg.isEncrypted && <Lock className="w-2.5 h-2.5" />}
                        {conversation.type === 'channel' && (
                          <span className="inline-flex items-center gap-0.5 me-1">
                            <Eye className="w-2.5 h-2.5" /> {msg.viewCount}
                          </span>
                        )}
                        {msg.isEdited && !msg.isDeleted && <span>{t.edited}</span>}
                        <span>{formatShortTime(msg.createdAt)}</span>
                        {isMine && !msg.isDeleted && (
                          conversation.lastReadMessageId && conversation.lastReadMessageId >= msg.id ? (
                            <CheckCheck className="w-3 h-3" />
                          ) : (
                            <Check className="w-3 h-3" />
                          )
                        )}
                      </div>
                    </div>

                    {/* Reactions row */}
                    {msg.reactions?.length > 0 && !msg.isDeleted && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {msg.reactions.map((r) => (
                          <button
                            key={r.emoji}
                            type="button"
                            onClick={() => void handleToggleReaction(msg.id, r.emoji)}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-full border transition-colors ${
                              r.reactedByMe
                                ? 'bg-[var(--nova-accent-soft)] border-[var(--nova-accent)]/40 text-[var(--nova-accent)]'
                                : 'bg-white dark:bg-[#131B24] border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            <span>{r.emoji}</span>
                            <span className="font-mono-num">{r.count}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Action strip (tap bubble on touch devices, hover on desktop) */}
                    {!msg.isDeleted && (
                      <div
                        className={`${
                          activeMsgId === msg.id
                            ? 'flex opacity-100'
                            : 'hidden sm:flex opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                        } transition-opacity flex-wrap items-center gap-0.5 mt-1 max-w-full bg-white dark:bg-[#131B24] border border-slate-200 dark:border-slate-700 rounded-lg px-1 py-0.5 shadow-xs`}
                      >
                        {['👍', '❤️', '😂'].map((em) => (
                          <button
                            key={em}
                            type="button"
                            onClick={() => void handleToggleReaction(msg.id, em)}
                            className="p-1.5 sm:p-1 text-xs hover:bg-slate-100 dark:hover:bg-slate-800 rounded"
                          >
                            {em}
                          </button>
                        ))}
                        {!msg.isEncrypted && msg.content.trim() && (
                          <div className="relative">
                            <button
                              type="button"
                              onClick={() =>
                                setTranslateMenuMsgId((cur) => (cur === msg.id ? null : msg.id))
                              }
                              title={language === 'fa' ? 'ترجمه' : 'Translate'}
                              className="p-1.5 sm:p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 rounded"
                            >
                              <Languages className="w-3.5 h-3.5" />
                            </button>
                            {translateMenuMsgId === msg.id && (
                              <div className="absolute bottom-full mb-1 end-0 z-20 flex items-center gap-0.5 bg-white dark:bg-[#131B24] border border-slate-200 dark:border-slate-700 rounded-lg p-1 shadow-sm whitespace-nowrap max-w-[calc(100vw-2rem)]">
                                {[
                                  { code: 'Persian', label: 'فارسی' },
                                  { code: 'English', label: 'EN' },
                                  { code: 'Arabic', label: 'عربی' },
                                ].map((lang) => (
                                  <button
                                    key={lang.code}
                                    type="button"
                                    onClick={() => void handleTranslateMessage(msg, lang.code)}
                                    className="px-2 py-1 text-[11px] font-medium rounded hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    {lang.label}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => setReplyTo(msg)}
                          title={t.reply}
                          className="p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 rounded"
                        >
                          <Reply className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setForwardingMsg(msg)}
                          title={t.forward}
                          className="p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 rounded"
                        >
                          <Forward className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePinMsg(msg.id)}
                          title={t.pin}
                          className="p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 rounded"
                        >
                          <Pin className="w-3.5 h-3.5" />
                        </button>
                        {isMine && !msg.isEncrypted && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMsg(msg);
                              setDraft(msg.content);
                            }}
                            title={t.edit}
                            className="p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 rounded"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {(isMine || conversation.role === 'owner' || conversation.role === 'admin') && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteMsg(msg.id)}
                            title={t.delete}
                            className="p-1 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>

        {/* Composer */}
        <footer className="bg-white dark:bg-[#131B24] border-t border-slate-200 dark:border-slate-800 px-2.5 sm:px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shrink-0 z-10">
          {(replyTo || editingMsg) && (
            <div className="mb-2 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-between text-xs">
              <span className="truncate">
                <strong>{editingMsg ? t.edit : t.reply}:</strong>{' '}
                {(editingMsg ?? replyTo)?.content || (editingMsg ?? replyTo)?.attachments[0]?.fileName}
              </span>
              <button
                type="button"
                onClick={() => {
                  setReplyTo(null);
                  setEditingMsg(null);
                  setDraft('');
                }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {showEmoji && (
            <div className="mb-2 flex flex-wrap gap-1 p-2 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
              {EMOJI_SET.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => {
                    setDraft((d) => d + em);
                    setShowEmoji(false);
                  }}
                  className="w-8 h-8 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-lg"
                >
                  {em}
                </button>
              ))}
            </div>
          )}

          {canSendInConv ? (
            <form onSubmit={handleSubmit} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowEmoji((s) => !s)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                aria-label="Emoji"
              >
                <Smile className="w-5 h-5" />
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 disabled:opacity-50"
                aria-label="Attach file"
              >
                <Paperclip className="w-5 h-5" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  void handleUploadAttachment(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <input
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value);
                  onTyping(true);
                  if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
                  typingTimerRef.current = setTimeout(() => onTyping(false), 1800);
                }}
                placeholder={
                  e2eeEnabled
                    ? `${t.typeMessage} (${t.encrypted})`
                    : t.typeMessage
                }
                className="flex-1 min-w-0 h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1117] focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40"
              />
              {draft.trim() ? (
                <>
                  <div className="relative shrink-0">
                    <button
                      type="button"
                      disabled={rewriting}
                      onClick={() => setShowRewriteMenu((s) => !s)}
                      title={language === 'fa' ? 'بازنویسی هوشمند' : 'Rewrite with Nova AI'}
                      aria-label="Rewrite with Nova AI"
                      className="h-10 w-10 rounded-lg text-[var(--nova-accent)] hover:bg-[var(--nova-accent-soft)] flex items-center justify-center disabled:opacity-50"
                    >
                      {rewriting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
                    </button>
                    {showRewriteMenu && (
                      <div className="absolute bottom-full mb-2 end-0 w-44 max-w-[calc(100vw-1.5rem)] z-30 rounded-xl bg-white dark:bg-[#131B24] border border-slate-200 dark:border-slate-700 shadow-lg p-1.5 space-y-0.5">
                        <p className="px-2 py-1 text-[10px] font-medium text-slate-400">
                          {language === 'fa' ? 'سبک بازنویسی' : 'Rewrite draft'}
                        </p>
                        {(
                          [
                            ['improve', language === 'fa' ? 'بهبود متن' : 'Improve clarity'],
                            ['fix_grammar', language === 'fa' ? 'اصلاح نگارش' : 'Fix grammar'],
                            ['shorter', language === 'fa' ? 'کوتاه‌تر' : 'Make shorter'],
                            ['longer', language === 'fa' ? 'کامل‌تر' : 'Expand detail'],
                            ['formal', language === 'fa' ? 'رسمی' : 'Formal tone'],
                            ['friendly', language === 'fa' ? 'صمیمی' : 'Friendly tone'],
                            ['persian_polish', language === 'fa' ? 'فارسی روان' : 'Polish Persian'],
                          ] as const
                        ).map(([tone, label]) => (
                          <button
                            key={tone}
                            type="button"
                            onClick={() => void handleRewriteDraft(tone)}
                            className="w-full text-start px-2.5 py-1.5 text-xs rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="h-10 px-4 rounded-lg text-sm font-medium text-white bg-[var(--nova-accent)] hover:bg-[var(--nova-accent-hover)] transition-colors flex items-center gap-1.5 shrink-0"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void toggleVoiceRecord()}
                  className={`h-10 w-10 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                    recording
                      ? 'bg-rose-600 text-white'
                      : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                  aria-label="Record voice message"
                >
                  {recording ? <Square className="w-4 h-4" /> : <Mic className="w-5 h-5" />}
                </button>
              )}
            </form>
          ) : (
            <p className="text-center text-xs text-slate-500 dark:text-slate-400 py-1">
              {language === 'fa'
                ? 'فقط مدیران کانال امکان ارسال پست دارند.'
                : 'Only channel administrators can publish posts here.'}
            </p>
          )}
        </footer>
      </div>

      {/* In-Chat Nova AI Assistant Drawer (mobile overlay + desktop side panel) */}
      {showAiPanel && (
        <>
          <div
            className="fixed inset-0 z-30 bg-black/40 lg:hidden"
            onClick={() => setShowAiPanel(false)}
            aria-hidden="true"
          />
          <aside className="fixed inset-y-0 end-0 z-40 lg:static w-full max-w-[min(20rem,100vw)] lg:w-80 flex flex-col border-s border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] shadow-xl lg:shadow-none shrink-0 pt-safe pb-safe">
            <div className="h-16 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800 shrink-0">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--nova-accent)]" />
              <h3 className="text-sm font-semibold">{language === 'fa' ? 'دستیار نوا هوشمند' : 'Nova AI Assistant'}</h3>
            </div>
            <button
              type="button"
              onClick={() => setShowAiPanel(false)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-5">
            {/* Explicit user consent control */}
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0F161E] space-y-2.5">
              <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                {language === 'fa'
                  ? 'پیام‌های رمزگذاری‌شده سرتاسری هرگز ارسال نمی‌شوند. خروجی هوش مصنوعی بدون تأیید شما ارسال نخواهد شد.'
                  : 'End-to-end encrypted messages remain private and are skipped. AI never sends messages automatically.'}
              </p>
              <label className="flex items-start gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={aiConsentChecked}
                  onChange={(e) => setAiConsentChecked(e.target.checked)}
                  className="mt-0.5 accent-[var(--nova-accent)] w-4 h-4 shrink-0"
                />
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {language === 'fa'
                    ? 'اجازه می‌دهم نوا هوشمند پیام‌های خواندنی اخیر این گفتگو را بررسی کند.'
                    : 'Allow Nova AI to read recent unencrypted messages in this chat.'}
                </span>
              </label>
            </div>

            {aiPanelError && (
              <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
                {aiPanelError}
              </div>
            )}

            {/* Smart Reply Suggestions */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {language === 'fa' ? 'پیشنهاد پاسخ سریع' : 'Smart replies'}
                </h4>
                <button
                  type="button"
                  disabled={!aiConsentChecked || aiRepliesLoading}
                  onClick={() => void handleSuggestReplies()}
                  className="px-2.5 py-1 text-[11px] font-medium rounded-lg bg-[var(--nova-accent)] text-white disabled:opacity-40 inline-flex items-center gap-1"
                >
                  {aiRepliesLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                  {language === 'fa' ? 'پیشنهاد' : 'Suggest'}
                </button>
              </div>
              {aiReplies.length > 0 ? (
                <div className="space-y-1.5">
                  {aiReplies.map((reply, idx) => (
                    <button
                      key={`${idx}-${reply.slice(0, 12)}`}
                      type="button"
                      onClick={() => {
                        setDraft(reply);
                        setShowAiPanel(false);
                      }}
                      className="w-full text-start p-2.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 hover:border-[var(--nova-accent)] hover:bg-[var(--nova-accent-soft)] transition-colors"
                    >
                      {reply}
                    </button>
                  ))}
                  <p className="text-[10px] text-slate-400">
                    {language === 'fa'
                      ? 'برای قرار گرفتن در کادر پیام روی پاسخ کلیک کنید.'
                      : 'Click a suggestion to insert into your draft.'}
                  </p>
                </div>
              ) : (
                <p className="text-[11px] text-slate-500">
                  {language === 'fa'
                    ? 'سه پاسخ پیشنهادی متناسب با متن گفتگو تولید می‌شود.'
                    : 'Generate 3 context-aware reply drafts tailored to this chat.'}
                </p>
              )}
            </div>

            {/* Conversation Summary */}
            <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {language === 'fa' ? 'خلاصه گفتگو' : 'Summarize conversation'}
                </h4>
                <button
                  type="button"
                  disabled={!aiConsentChecked || aiSummaryLoading}
                  onClick={() => void handleSummarizeConversation()}
                  className="px-2.5 py-1 text-[11px] font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 inline-flex items-center gap-1"
                >
                  {aiSummaryLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                  {language === 'fa' ? 'خلاصه‌سازی' : 'Summarize'}
                </button>
              </div>
              {aiSummary ? (
                <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-[#0F161E] space-y-2">
                  <div className="flex items-center justify-between text-[10px] text-slate-500">
                    <span className="font-mono-num">
                      {aiSummaryCount} {language === 'fa' ? 'پیام بررسی شد' : 'messages analyzed'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void copyText(aiSummary);
                        setCopiedSummary(true);
                        setTimeout(() => setCopiedSummary(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                    >
                      {copiedSummary ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      {copiedSummary ? t.copied : 'Copy'}
                    </button>
                  </div>
                  <p className="text-xs whitespace-pre-wrap leading-relaxed text-slate-800 dark:text-slate-200">
                    {aiSummary}
                  </p>
                </div>
              ) : (
                <p className="text-[11px] text-slate-500">
                  {language === 'fa'
                    ? 'مرور سریع نکات کلیدی، تصمیم‌ها و کارهای بعدی گفتگو.'
                    : 'Get a private digest of key points, decisions, and action items.'}
                </p>
              )}
            </div>
          </div>
          </aside>
        </>
      )}

      {/* Optional Right Info Drawer (mobile overlay + desktop side panel) */}
      {showInfo && (
        <>
          <div
            className="fixed inset-0 z-30 bg-black/40 lg:hidden"
            onClick={() => setShowInfo(false)}
            aria-hidden="true"
          />
          <aside className="fixed inset-y-0 end-0 z-40 lg:static w-full max-w-[min(20rem,100vw)] lg:w-80 flex flex-col border-s border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] overflow-y-auto p-5 pt-safe pb-safe space-y-6 shadow-xl lg:shadow-none shrink-0">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Details</h3>
              <button type="button" onClick={() => setShowInfo(false)} className="p-1 text-slate-400 hover:text-slate-600">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-col items-center text-center gap-2">
            <Avatar
              src={conversation.displayAvatar}
              name={conversation.displayTitle}
              size="xl"
              online={Boolean(conversation.peer?.isOnline)}
            />
            <div>
              <h4 className="font-semibold text-base">{conversation.displayTitle}</h4>
              <p className="text-xs text-slate-500">
                {conversation.type === 'private' && conversation.peer
                  ? `@${conversation.peer.username}`
                  : `${conversation.memberCount} ${conversation.type === 'channel' ? t.subscribers : t.members}`}
              </p>
            </div>
            {(conversation.peer?.bio || conversation.description) && (
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed pt-1">
                {conversation.peer?.bio || conversation.description}
              </p>
            )}
          </div>

          {conversation.inviteCode && (
            <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              <p className="text-xs font-medium text-slate-500">Invite code</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-mono-num truncate">
                  {conversation.inviteCode}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void copyText(conversation.inviteCode!);
                    setCopiedInvite(true);
                    setTimeout(() => setCopiedInvite(false), 1800);
                  }}
                  className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  {copiedInvite ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          )}

          {/* Conversation quick actions */}
          <div className="space-y-1 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => void handleToggleMute()}
              className="w-full px-3 py-2 text-xs font-medium rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2.5"
            >
              <BellOff className="w-4 h-4 text-slate-400" />
              <span>{conversation.isMuted ? t.unmute : t.mute}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleToggleArchive()}
              className="w-full px-3 py-2 text-xs font-medium rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2.5"
            >
              <Archive className="w-4 h-4 text-slate-400" />
              <span>{conversation.isArchived ? t.unarchive : t.archive}</span>
            </button>
            {conversation.peer && (
              <button
                type="button"
                onClick={() => void handleBlockPeer()}
                className="w-full px-3 py-2 text-xs font-medium text-rose-600 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-2.5"
              >
                <ShieldAlert className="w-4 h-4" />
                <span>{t.block}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                setReportModal({
                  targetType: conversation.type === 'private' ? 'user' : conversation.type,
                  targetId: conversation.peer?.id ?? conversation.conversationId,
                })
              }
              className="w-full px-3 py-2 text-xs font-medium text-amber-600 rounded-lg hover:bg-amber-50 dark:hover:bg-amber-950/30 flex items-center gap-2.5"
            >
              <Flag className="w-4 h-4" />
              <span>{t.report}</span>
            </button>
          </div>

          {/* Group member list */}
          {groupDetails && (
            <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              <h4 className="text-xs font-semibold text-slate-500">
                {t.members} ({groupDetails.members.length})
              </h4>
              <div className="space-y-2">
                {groupDetails.members.map((m) => (
                  <div key={m.userId} className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar src={m.avatarUrl} name={m.displayName} size="xs" online={m.isOnline} />
                      <div className="min-w-0">
                        <p className="text-xs font-medium truncate">{m.displayName}</p>
                        <p className="text-[10px] text-slate-400 capitalize">{m.role}</p>
                      </div>
                    </div>
                    {(conversation.role === 'owner' || conversation.role === 'admin') &&
                      m.userId !== currentUser.id && (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/groups/${conversation.conversationId}/members/${m.userId}`, {
                              method: 'DELETE',
                            });
                            const refreshed = await apiFetch<GroupDetails>(
                              `/api/groups/${conversation.conversationId}`,
                            );
                            setGroupDetails(refreshed);
                          }}
                          className="p-1 text-slate-400 hover:text-rose-500"
                          title="Remove member"
                        >
                          <UserMinus className="w-3.5 h-3.5" />
                        </button>
                      )}
                  </div>
                ))}
              </div>
            </div>
          )}
          </aside>
        </>
      )}

      {/* Forward modal */}
      {forwardingMsg && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 pb-safe">
          <div className="w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-xl bg-white dark:bg-[#131B24] border border-slate-200 dark:border-slate-800 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{t.forward}</h3>
              <button type="button" onClick={() => setForwardingMsg(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-1">
              {allConversations.map((c) => (
                <button
                  key={c.conversationId}
                  type="button"
                  onClick={async () => {
                    await onOpenForwardTarget(c.conversationId, forwardingMsg);
                    setForwardingMsg(null);
                  }}
                  className="w-full flex items-center gap-3 p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-start"
                >
                  <Avatar src={c.displayAvatar} name={c.displayTitle} size="xs" />
                  <span className="text-xs font-medium truncate">{c.displayTitle}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Report modal */}
      {reportModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 pb-safe">
          <form
            onSubmit={handleSubmitReport}
            className="w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-xl bg-white dark:bg-[#131B24] border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <h3 className="text-sm font-semibold">{t.report}</h3>
            <select
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              className="w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1117]"
            >
              <option>Spam or abuse</option>
              <option>Harassment</option>
              <option>Impersonation</option>
              <option>Illegal content</option>
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReportModal(null)}
                className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium text-white rounded-lg bg-rose-600"
              >
                {t.confirm}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
