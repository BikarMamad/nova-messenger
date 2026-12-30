import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  Bell,
  CircleDot,
  Globe,
  LogOut,
  Megaphone,
  MessageSquare,
  Moon,
  MoreHorizontal,
  Phone,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { auth, firebaseLogOut } from './lib/firebase.ts';
import { apiFetch, formatShortTime, getAuthToken, setAuthToken } from './lib/api.ts';
import { getDict } from './i18n.ts';
import { Avatar } from './components/Avatar.tsx';
import { AuthView } from './components/AuthView.tsx';
import { ChatWorkspace } from './components/ChatWorkspace.tsx';
import { CallOverlay } from './components/CallOverlay.tsx';
import { StoriesView } from './components/StoriesView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { AdminDashboard } from './components/AdminDashboard.tsx';
import { NovaAIView } from './components/NovaAIView.tsx';
import {
  CallsPanel,
  ChannelsDiscoverPanel,
  ContactsPanel,
  CreateEntityModal,
  GlobalSearchModal,
  NotificationsPanel,
} from './components/SecondaryPanels.tsx';
import type {
  AccentColor,
  ActiveCallState,
  ChatMessage,
  ConversationItem,
  Language,
  NotificationItem,
  StoryItem,
  ThemeMode,
  UserSummary,
} from './types.ts';

type NavView = 'chats' | 'ai' | 'contacts' | 'channels' | 'stories' | 'calls' | 'notifications' | 'admin' | 'settings';
type ChatFilter = 'all' | 'private' | 'group' | 'channel' | 'archived';

export default function App() {
  const [booting, setBooting] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserSummary | null>(null);

  const [language, setLanguage] = useState<Language>('en');
  const [theme, setTheme] = useState<ThemeMode>('light');
  const [accentColor, setAccentColor] = useState<AccentColor>('cerulean');

  const [view, setView] = useState<NavView>('chats');
  const [chatFilter, setChatFilter] = useState<ChatFilter>('all');
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [messagesByConv, setMessagesByConv] = useState<Record<number, ChatMessage[]>>({});
  const [typingByConv, setTypingByConv] = useState<Record<number, string[]>>({});
  const [stories, setStories] = useState<StoryItem[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  const [searchOpen, setSearchOpen] = useState(false);
  const [createModal, setCreateModal] = useState<'group' | 'channel' | 'join' | null>(null);
  const [mobileShowChat, setMobileShowChat] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  // WebRTC call state
  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [incomingOffer, setIncomingOffer] = useState<RTCSessionDescriptionInit | null>(null);
  const [incomingAnswer, setIncomingAnswer] = useState<RTCSessionDescriptionInit | null>(null);
  const [incomingIce, setIncomingIce] = useState<RTCIceCandidateInit | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const t = getDict(language);

  // Apply theme, accent, and RTL direction on <html>
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.setAttribute('data-accent', accentColor);
    root.setAttribute('dir', language === 'fa' ? 'rtl' : 'ltr');
    root.setAttribute('lang', language);
    const metaTheme = document.querySelectorAll('meta[name="theme-color"]');
    metaTheme.forEach((m) => {
      m.setAttribute('content', theme === 'dark' ? '#0B1117' : '#ffffff');
    });
  }, [theme, accentColor, language]);

  // Keep app shell aligned to visual viewport height when iOS/Android soft keyboards open
  useEffect(() => {
    const root = document.documentElement;
    const updateViewport = () => {
      const vv = window.visualViewport;
      const height = vv ? Math.round(vv.height) : window.innerHeight;
      root.style.setProperty('--nova-vvh', `${height}px`);
      // Prevent Safari from leaving the page scrolled upward after keyboard dismiss
      if (vv && vv.offsetTop === 0 && window.scrollY > 0) {
        window.scrollTo(0, 0);
      }
    };
    updateViewport();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', updateViewport);
    vv?.addEventListener('scroll', updateViewport);
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', updateViewport);
    return () => {
      vv?.removeEventListener('resize', updateViewport);
      vv?.removeEventListener('scroll', updateViewport);
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', updateViewport);
    };
  }, []);

  // Restore Firebase session on boot (Google Sign-In users)
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser && !getAuthToken()) {
        try {
          const idToken = await fbUser.getIdToken();
          const res = await fetch('/api/auth/firebase-sync', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${idToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({}),
          });
          if (res.ok) {
            const data = (await res.json()) as { token: string; user: UserSummary };
            setAuthToken(data.token);
            setToken(data.token);
            setCurrentUser(data.user);
            setLanguage((data.user.language as Language) || 'en');
            setTheme((data.user.theme as ThemeMode) || 'light');
            setAccentColor((data.user.accentColor as AccentColor) || 'cerulean');
          }
        } catch {
          // Stay on auth view
        }
      }
      setBooting(false);
    });
    return () => unsub();
  }, []);

  const loadConversations = useCallback(async () => {
    if (!token) return;
    try {
      const data = await apiFetch<{ conversations: ConversationItem[] }>(
        `/api/conversations?filter=${chatFilter}`,
      );
      setConversations(data.conversations);
    } catch {
      // ignore transient error
    }
  }, [token, chatFilter]);

  const loadStories = useCallback(async () => {
    if (!token) return;
    try {
      const data = await apiFetch<{ stories: StoryItem[] }>('/api/stories');
      setStories(data.stories);
    } catch {
      // ignore
    }
  }, [token]);

  const loadNotifications = useCallback(async () => {
    if (!token) return;
    try {
      const data = await apiFetch<{ notifications: NotificationItem[] }>('/api/notifications');
      setNotifications(data.notifications);
    } catch {
      // ignore
    }
  }, [token]);

  const loadMessages = useCallback(
    async (convId: number) => {
      if (!token) return;
      try {
        const data = await apiFetch<{ messages: ChatMessage[]; pinnedMessageId: number | null }>(
          `/api/conversations/${convId}/messages?limit=80`,
        );
        setMessagesByConv((prev) => ({ ...prev, [convId]: data.messages }));
        setConversations((prev) =>
          prev.map((c) =>
            c.conversationId === convId
              ? { ...c, unreadCount: 0, pinnedMessageId: data.pinnedMessageId }
              : c,
          ),
        );
      } catch {
        // ignore
      }
    },
    [token],
  );

  useEffect(() => {
    if (token) {
      void loadConversations();
      void loadStories();
      void loadNotifications();
    }
  }, [token, loadConversations, loadStories, loadNotifications]);

  useEffect(() => {
    if (activeConvId && token) {
      void loadMessages(activeConvId);
    }
  }, [activeConvId, token, loadMessages]);

  // Real-time WebSocket connection with automatic reconnection
  useEffect(() => {
    if (!token || !currentUser) return;
    let cancelled = false;

    function connect() {
      if (cancelled) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'auth', token }));
      };

      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data as string) as Record<string, unknown>;
          const type = String(data.type ?? '');

          if (type === 'presence:update') {
            const uid = Number(data.userId);
            const isOnline = Boolean(data.isOnline);
            const lastSeenAt = String(data.lastSeenAt ?? new Date().toISOString());
            setConversations((prev) =>
              prev.map((c) =>
                c.peer && c.peer.id === uid
                  ? { ...c, peer: { ...c.peer, isOnline, lastSeenAt } }
                  : c,
              ),
            );
          } else if (type === 'message:new') {
            const convId = Number(data.conversationId);
            const msg = data.message as ChatMessage;
            setMessagesByConv((prev) => {
              const existing = prev[convId] ?? [];
              if (existing.some((m) => m.id === msg.id)) return prev;
              return { ...prev, [convId]: [...existing, msg] };
            });
            void loadConversations();
          } else if (type === 'message:updated') {
            const convId = Number(data.conversationId);
            const msgId = Number(data.messageId);
            const content = String(data.content ?? '');
            setMessagesByConv((prev) => ({
              ...prev,
              [convId]: (prev[convId] ?? []).map((m) =>
                m.id === msgId ? { ...m, content, isEdited: true } : m,
              ),
            }));
          } else if (type === 'message:deleted') {
            const convId = Number(data.conversationId);
            const msgId = Number(data.messageId);
            setMessagesByConv((prev) => ({
              ...prev,
              [convId]: (prev[convId] ?? []).map((m) =>
                m.id === msgId ? { ...m, isDeleted: true, content: '' } : m,
              ),
            }));
          } else if (type === 'message:reaction') {
            const convId = Number(data.conversationId);
            void loadMessages(convId);
          } else if (type === 'message:read') {
            const convId = Number(data.conversationId);
            const lastReadMessageId = Number(data.lastReadMessageId);
            setConversations((prev) =>
              prev.map((c) =>
                c.conversationId === convId ? { ...c, lastReadMessageId } : c,
              ),
            );
          } else if (type === 'typing:start') {
            const convId = Number(data.conversationId);
            const name = String(data.displayName ?? 'Someone');
            setTypingByConv((prev) => {
              const arr = prev[convId] ?? [];
              if (arr.includes(name)) return prev;
              return { ...prev, [convId]: [...arr, name] };
            });
          } else if (type === 'typing:stop') {
            const convId = Number(data.conversationId);
            const name = String(data.displayName ?? '');
            setTypingByConv((prev) => ({
              ...prev,
              [convId]: (prev[convId] ?? []).filter((n) => n !== name),
            }));
          } else if (type === 'notification:new') {
            const notif = data.notification as NotificationItem;
            setNotifications((prev) => [notif, ...prev]);
          } else if (type === 'call:invite') {
            const peer = data.fromUser as ActiveCallState['peer'];
            setActiveCall({
              callId: Number(data.callId),
              direction: 'incoming',
              type: (data.callType as 'audio' | 'video') || 'audio',
              peer,
              conversationId: data.conversationId ? Number(data.conversationId) : null,
              status: 'ringing',
            });
          } else if (type === 'call:accept') {
            setActiveCall((prev) => (prev ? { ...prev, status: 'connecting' } : null));
          } else if (type === 'call:reject' || type === 'call:end') {
            setActiveCall(null);
            setIncomingOffer(null);
            setIncomingAnswer(null);
            setIncomingIce(null);
          } else if (type === 'webrtc:offer') {
            setIncomingOffer(data.sdp as RTCSessionDescriptionInit);
          } else if (type === 'webrtc:answer') {
            setIncomingAnswer(data.sdp as RTCSessionDescriptionInit);
          } else if (type === 'webrtc:ice-candidate') {
            setIncomingIce(data.candidate as RTCIceCandidateInit);
          }
        } catch {
          // ignore malformed WS frames
        }
      };

      ws.onclose = () => {
        if (!cancelled) {
          reconnectTimerRef.current = setTimeout(connect, 2500);
        }
      };
    }

    connect();

    // Immediately reconnect WS and refresh state when mobile tab resumes from background
    const handleWake = () => {
      if (document.visibilityState === 'visible') {
        const ws = wsRef.current;
        if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
          if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
          connect();
        }
        void loadConversations();
        void loadNotifications();
      }
    };
    document.addEventListener('visibilitychange', handleWake);
    window.addEventListener('online', handleWake);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleWake);
      window.removeEventListener('online', handleWake);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, currentUser?.id]);

  function sendWsSignal(payload: Record<string, unknown>) {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    }
  }

  async function handleStartChatWithUser(targetUserId: number) {
    const res = await apiFetch<{ conversationId: number }>('/api/conversations/private', {
      method: 'POST',
      body: JSON.stringify({ targetUserId }),
    });
    await loadConversations();
    setActiveConvId(res.conversationId);
    setView('chats');
    setMobileShowChat(true);
  }

  async function handleStartCall(
    peer: { id: number; displayName: string; username: string; avatarUrl: string | null },
    type: 'audio' | 'video',
    conversationId: number | null = null,
  ) {
    const res = await apiFetch<{ call: { id: number } }>('/api/calls', {
      method: 'POST',
      body: JSON.stringify({ calleeId: peer.id, conversationId, type }),
    });
    setActiveCall({
      callId: res.call.id,
      direction: 'outgoing',
      type,
      peer,
      conversationId,
      status: 'ringing',
    });
    sendWsSignal({
      type: 'call:invite',
      callId: res.call.id,
      targetUserId: peer.id,
      callType: type,
      conversationId,
    });
  }

  async function handleChangeAppearance(next: {
    language?: Language;
    theme?: ThemeMode;
    accentColor?: AccentColor;
  }) {
    if (next.language) setLanguage(next.language);
    if (next.theme) setTheme(next.theme);
    if (next.accentColor) setAccentColor(next.accentColor);
    if (token) {
      const res = await apiFetch<{ user: UserSummary }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify(next),
      });
      setCurrentUser(res.user);
    }
  }

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    try {
      await firebaseLogOut();
    } catch {
      // ignore
    }
    setAuthToken(null);
    setToken(null);
    setCurrentUser(null);
    setConversations([]);
    setActiveConvId(null);
    setView('chats');
  }

  const activeConversation = useMemo(
    () => conversations.find((c) => c.conversationId === activeConvId) ?? null,
    [conversations, activeConvId],
  );

  const unreadNotifCount = notifications.filter((n) => !n.isRead).length;
  const totalUnreadChats = conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0);

  if (booting) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-white dark:bg-[#0B1117]">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 rounded-full border-2 border-slate-200 dark:border-slate-700 border-t-[var(--nova-accent)] animate-spin" />
          <p className="text-xs text-slate-500">{t.appName}</p>
        </div>
      </div>
    );
  }

  if (!token || !currentUser) {
    return (
      <AuthView
        language={language}
        theme={theme}
        onToggleLanguage={() => setLanguage((l) => (l === 'en' ? 'fa' : 'en'))}
        onToggleTheme={() => setTheme((m) => (m === 'light' ? 'dark' : 'light'))}
        onAuthenticated={(newToken, user) => {
          setToken(newToken);
          setCurrentUser(user);
          setLanguage((user.language as Language) || language);
          setTheme((user.theme as ThemeMode) || theme);
          setAccentColor((user.accentColor as AccentColor) || 'cerulean');
        }}
      />
    );
  }

  const navItems: { id: NavView; icon: typeof MessageSquare; label: string; badge?: number }[] = [
    { id: 'chats', icon: MessageSquare, label: t.chats, badge: totalUnreadChats },
    { id: 'ai', icon: Sparkles, label: t.novaAi },
    { id: 'contacts', icon: Users, label: t.contacts },
    { id: 'channels', icon: Megaphone, label: t.channels },
    { id: 'stories', icon: CircleDot, label: t.stories },
    { id: 'calls', icon: Phone, label: t.calls },
    { id: 'notifications', icon: Bell, label: t.notifications, badge: unreadNotifCount },
    ...(currentUser.adminRole ? [{ id: 'admin' as NavView, icon: ShieldCheck, label: t.admin }] : []),
    { id: 'settings', icon: Settings, label: t.settings },
  ];

  const primaryMobileIds: NavView[] = ['chats', 'ai', 'contacts', 'stories'];
  const mobilePrimaryItems = navItems.filter((item) => primaryMobileIds.includes(item.id));
  const mobileMoreItems = navItems.filter((item) => !primaryMobileIds.includes(item.id));
  const isMoreActive = mobileMoreItems.some((item) => item.id === view);

  return (
    <div className="app-shell w-full overflow-hidden flex flex-col md:flex-row bg-white dark:bg-[#0B1117] text-slate-900 dark:text-slate-100">
      {/* Desktop Icon Rail */}
      <nav className="hidden md:flex w-[68px] flex-col items-center justify-between py-4 border-e border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0F161E] shrink-0">
        <div className="flex flex-col items-center gap-3 w-full">
          <div className="mb-2" title={t.appName}>
            <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <rect width="32" height="32" rx="9" fill="var(--nova-accent)" />
              <path d="M9 22V10L23 22V10" stroke="white" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setView(item.id);
                  setMobileShowChat(false);
                }}
                title={item.label}
                className={`relative w-11 h-11 rounded-xl flex items-center justify-center transition-colors ${
                  active
                    ? 'bg-[var(--nova-accent-soft)] text-[var(--nova-accent)]'
                    : 'text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800/70'
                }`}
              >
                <Icon className="w-5 h-5" />
                {item.badge && item.badge > 0 ? (
                  <span className="absolute top-1 end-1 min-w-[16px] h-4 px-1 rounded-full bg-[var(--nova-accent)] text-white text-[10px] font-mono-num flex items-center justify-center">
                    {item.badge > 99 ? '99+' : item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => void handleChangeAppearance({ language: language === 'en' ? 'fa' : 'en' })}
            title="Switch language"
            className="w-10 h-10 rounded-xl text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center justify-center"
          >
            <Globe className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => void handleChangeAppearance({ theme: theme === 'light' ? 'dark' : 'light' })}
            title="Toggle theme"
            className="w-10 h-10 rounded-xl text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center justify-center"
          >
            {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          <button type="button" onClick={() => setView('settings')} className="pt-1">
            <Avatar src={currentUser.avatarUrl} name={currentUser.displayName} size="sm" />
          </button>
        </div>
      </nav>

      {/* Main Content Area */}
      <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden">
        {view === 'chats' && (
          <>
            {/* Conversation List Sidebar */}
            <aside
              className={`${
                mobileShowChat ? 'hidden md:flex' : 'flex'
              } w-full md:w-[320px] lg:w-[348px] flex-col border-e border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] shrink-0 h-full`}
            >
              <div className="p-4 pt-safe space-y-3 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <h1 className="text-lg font-semibold tracking-tight truncate">{t.appName}</h1>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setSearchOpen(true)}
                      title={t.search}
                      aria-label={t.search}
                      className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Search className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setCreateModal('group')}
                      title={t.newGroup}
                      aria-label={t.newGroup}
                      className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Filter Tabs */}
                <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg overflow-x-auto no-scrollbar">
                  {(['all', 'private', 'group', 'channel', 'archived'] as ChatFilter[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setChatFilter(f)}
                      className={`px-2.5 py-1.5 text-[11px] font-medium rounded-md capitalize whitespace-nowrap shrink-0 transition-colors ${
                        chatFilter === f
                          ? 'bg-white dark:bg-[#131B24] text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {f === 'all' ? t.all : f === 'archived' ? t.archived : f === 'group' ? t.groups : f === 'channel' ? t.channels : 'Direct'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Conversation Rows */}
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100/80 dark:divide-slate-800/60">
                {conversations.length === 0 ? (
                  <div className="p-8 text-center space-y-3">
                    <p className="text-xs text-slate-500">{t.noConversations}</p>
                    <div className="flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => setView('contacts')}
                        className="px-3 py-1.5 text-xs font-medium text-white rounded-lg bg-[var(--nova-accent)]"
                      >
                        {t.startConversation}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCreateModal('join')}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
                      >
                        {t.joinWithCode}
                      </button>
                    </div>
                  </div>
                ) : (
                  conversations.map((c) => {
                    const selected = c.conversationId === activeConvId;
                    const preview = c.draftText
                      ? `Draft: ${c.draftText}`
                      : !c.lastMessage
                        ? ''
                        : c.lastMessage.isDeleted
                          ? t.deletedMessage
                          : c.lastMessage.isEncrypted
                            ? t.encrypted
                            : c.lastMessage.content || 'Attachment';

                    return (
                      <button
                        key={c.conversationId}
                        type="button"
                        onClick={() => {
                          setActiveConvId(c.conversationId);
                          setMobileShowChat(true);
                        }}
                        className={`w-full px-4 py-3 flex items-center gap-3 text-start transition-colors ${
                          selected
                            ? 'bg-[var(--nova-accent-soft)]'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <Avatar
                          src={c.displayAvatar}
                          name={c.displayTitle}
                          size="md"
                          online={Boolean(c.peer?.isOnline)}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-semibold truncate">{c.displayTitle}</p>
                            <span className="text-[10px] text-slate-400 font-mono-num shrink-0">
                              {c.lastMessage ? formatShortTime(c.lastMessage.createdAt) : ''}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-0.5">
                            <p className={`text-xs truncate ${c.draftText ? 'text-rose-500' : 'text-slate-500 dark:text-slate-400'}`}>
                              {preview || (c.type === 'channel' ? t.channels : c.type === 'group' ? t.groups : 'New chat')}
                            </p>
                            {c.unreadCount > 0 && (
                              <span className="min-w-[18px] h-[18px] px-1.5 rounded-full bg-[var(--nova-accent)] text-white text-[10px] font-mono-num flex items-center justify-center shrink-0">
                                {c.unreadCount}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Chat Workspace */}
            <div className={`${mobileShowChat ? 'flex' : 'hidden md:flex'} flex-1 min-w-0 h-full`}>
              <ChatWorkspace
                currentUser={currentUser}
                conversation={activeConversation}
                messages={activeConvId ? messagesByConv[activeConvId] ?? [] : []}
                typingUsers={activeConvId ? typingByConv[activeConvId] ?? [] : []}
                language={language}
                theme={theme}
                allConversations={conversations}
                onBackMobile={() => setMobileShowChat(false)}
                onSendMessage={async (payload) => {
                  if (!activeConvId) return;
                  await apiFetch(`/api/conversations/${activeConvId}/messages`, {
                    method: 'POST',
                    body: JSON.stringify(payload),
                  });
                }}
                onTyping={(isTyping) => {
                  if (!activeConvId) return;
                  sendWsSignal({
                    type: isTyping ? 'typing:start' : 'typing:stop',
                    conversationId: activeConvId,
                  });
                }}
                onRefreshConversation={() => {
                  void loadConversations();
                  if (activeConvId) void loadMessages(activeConvId);
                }}
                onStartCall={(type) => {
                  if (activeConversation?.peer) {
                    void handleStartCall(activeConversation.peer, type, activeConversation.conversationId);
                  }
                }}
                onOpenForwardTarget={async (targetConvId, msg) => {
                  await apiFetch(`/api/conversations/${targetConvId}/messages`, {
                    method: 'POST',
                    body: JSON.stringify({
                      content: msg.content,
                      type: msg.type,
                      forwardedFromId: msg.id,
                    }),
                  });
                  setActiveConvId(targetConvId);
                  void loadConversations();
                }}
                onUserUpdated={setCurrentUser}
              />
            </div>
          </>
        )}

        {view === 'contacts' && (
          <ContactsPanel
            language={language}
            onStartChat={(uid) => void handleStartChatWithUser(uid)}
            onCallUser={(peer, type) => void handleStartCall(peer, type)}
          />
        )}

        {view === 'channels' && (
          <ChannelsDiscoverPanel
            language={language}
            onOpenConversation={(convId) => {
              setActiveConvId(convId);
              setView('chats');
              setMobileShowChat(true);
            }}
            onCreateChannel={() => setCreateModal('channel')}
          />
        )}

        {view === 'stories' && (
          <StoriesView
            currentUser={currentUser}
            language={language}
            stories={stories}
            onRefresh={() => void loadStories()}
            onReplyStory={async (story, text) => {
              const res = await apiFetch<{ conversationId: number }>('/api/conversations/private', {
                method: 'POST',
                body: JSON.stringify({ targetUserId: story.userId }),
              });
              await apiFetch(`/api/conversations/${res.conversationId}/messages`, {
                method: 'POST',
                body: JSON.stringify({ content: `[Story reply] ${text}`, type: 'story_reply' }),
              });
              setActiveConvId(res.conversationId);
              setView('chats');
              setMobileShowChat(true);
              void loadConversations();
            }}
          />
        )}

        {view === 'calls' && (
          <CallsPanel
            language={language}
            onCallUser={(peer, type) => void handleStartCall(peer, type)}
          />
        )}

        {view === 'notifications' && (
          <NotificationsPanel
            language={language}
            notifications={notifications}
            onMarkAllRead={async () => {
              await apiFetch('/api/notifications/read-all', { method: 'POST' });
              setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
            }}
            onOpenConversation={(convId) => {
              setActiveConvId(convId);
              setView('chats');
              setMobileShowChat(true);
            }}
          />
        )}

        {view === 'ai' && <NovaAIView language={language} />}

        {view === 'admin' && currentUser.adminRole && <AdminDashboard language={language} />}

        {view === 'settings' && (
          <SettingsView
            currentUser={currentUser}
            language={language}
            theme={theme}
            accentColor={accentColor}
            onUserUpdated={setCurrentUser}
            onChangeAppearance={handleChangeAppearance}
            onLogout={handleLogout}
            onOpenNovaAi={() => setView('ai')}
          />
        )}
      </div>

      {/* Mobile Bottom Navigation (4 primary + More sheet exposing all routes) */}
      {!mobileShowChat && (
        <nav className="md:hidden border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] pb-safe shrink-0 z-20">
          <div className="h-14 flex items-center justify-around px-1">
            {mobilePrimaryItems.map((item) => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setView(item.id);
                    setMoreMenuOpen(false);
                  }}
                  className={`relative flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 py-1.5 text-[10px] font-medium ${
                    active ? 'text-[var(--nova-accent)]' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  <span className="relative">
                    <Icon className="w-5 h-5" />
                    {item.badge && item.badge > 0 ? (
                      <span className="absolute -top-1.5 -end-2.5 min-w-[15px] h-[15px] px-1 rounded-full bg-[var(--nova-accent)] text-white text-[9px] font-mono-num flex items-center justify-center">
                        {item.badge > 99 ? '99+' : item.badge}
                      </span>
                    ) : null}
                  </span>
                  <span className="truncate max-w-[64px]">{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMoreMenuOpen(true)}
              className={`relative flex-1 min-w-0 flex flex-col items-center justify-center gap-0.5 py-1.5 text-[10px] font-medium ${
                isMoreActive || moreMenuOpen ? 'text-[var(--nova-accent)]' : 'text-slate-500 dark:text-slate-400'
              }`}
              aria-label="More navigation"
            >
              <span className="relative">
                <MoreHorizontal className="w-5 h-5" />
                {unreadNotifCount > 0 && (
                  <span className="absolute -top-1 -end-1.5 w-2 h-2 rounded-full bg-[var(--nova-accent)]" />
                )}
              </span>
              <span className="truncate max-w-[64px]">{language === 'fa' ? 'بیشتر' : 'More'}</span>
            </button>
          </div>
        </nav>
      )}

      {/* Mobile "More" Navigation Sheet */}
      {moreMenuOpen && (
        <div className="md:hidden fixed inset-0 z-50 bg-black/50 flex items-end" onClick={() => setMoreMenuOpen(false)}>
          <div
            className="w-full rounded-t-2xl bg-white dark:bg-[#131B24] border-t border-slate-200 dark:border-slate-800 pb-safe shadow-2xl max-h-[82dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Avatar src={currentUser.avatarUrl} name={currentUser.displayName} size="sm" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">{currentUser.displayName}</p>
                  <p className="text-xs text-slate-500 truncate">@{currentUser.username}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMoreMenuOpen(false)}
                className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Close menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 grid grid-cols-2 gap-2">
              {mobileMoreItems.map((item) => {
                const Icon = item.icon;
                const active = view === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setView(item.id);
                      setMobileShowChat(false);
                      setMoreMenuOpen(false);
                    }}
                    className={`relative flex items-center gap-3 px-3.5 py-3 rounded-xl text-start text-sm font-medium border transition-colors ${
                      active
                        ? 'bg-[var(--nova-accent-soft)] border-[var(--nova-accent)]/30 text-[var(--nova-accent)]'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate flex-1">{item.label}</span>
                    {item.badge && item.badge > 0 ? (
                      <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--nova-accent)] text-white text-[10px] font-mono-num flex items-center justify-center">
                        {item.badge > 99 ? '99+' : item.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="px-3 pb-4 pt-1 flex flex-wrap items-center gap-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => void handleChangeAppearance({ language: language === 'en' ? 'fa' : 'en' })}
                className="flex-1 min-w-[110px] h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-2"
              >
                <Globe className="w-4 h-4" />
                {language === 'en' ? 'فارسی' : 'English'}
              </button>
              <button
                type="button"
                onClick={() => void handleChangeAppearance({ theme: theme === 'light' ? 'dark' : 'light' })}
                className="flex-1 min-w-[110px] h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium inline-flex items-center justify-center gap-2"
              >
                {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                {theme === 'light' ? t.darkMode : t.lightMode}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  void handleLogout();
                }}
                className="w-full h-10 px-3 rounded-xl text-rose-600 border border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/30 text-xs font-medium inline-flex items-center justify-center gap-2"
              >
                <LogOut className="w-4 h-4" />
                {t.logout}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Overlays & Modals */}
      {searchOpen && (
        <GlobalSearchModal
          language={language}
          onClose={() => setSearchOpen(false)}
          onStartChat={(uid) => void handleStartChatWithUser(uid)}
          onOpenConversation={(convId) => {
            setActiveConvId(convId);
            setView('chats');
            setMobileShowChat(true);
          }}
        />
      )}

      {createModal && (
        <CreateEntityModal
          mode={createModal}
          language={language}
          onClose={() => setCreateModal(null)}
          onCreated={(convId) => {
            void loadConversations();
            setActiveConvId(convId);
            setView('chats');
            setMobileShowChat(true);
          }}
        />
      )}

      {activeCall && (
        <CallOverlay
          call={activeCall}
          language={language}
          onSendSignal={sendWsSignal}
          incomingOffer={incomingOffer}
          incomingAnswer={incomingAnswer}
          incomingIce={incomingIce}
          onClose={() => {
            setActiveCall(null);
            setIncomingOffer(null);
            setIncomingAnswer(null);
            setIncomingIce(null);
          }}
        />
      )}
    </div>
  );
}
