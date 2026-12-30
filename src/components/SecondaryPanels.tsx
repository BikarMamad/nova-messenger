import { useEffect, useState, type FormEvent } from 'react';
import {
  Bell,
  FileText,
  Megaphone,
  MessageSquare,
  Phone,
  PhoneIncoming,
  PhoneOutgoing,
  Plus,
  Search,
  Star,
  Trash2,
  UserPlus,
  Video,
  X,
} from 'lucide-react';
import { Avatar } from './Avatar.tsx';
import { apiFetch, formatBytes, formatDuration, formatShortTime } from '../lib/api.ts';
import type { CallRecord, ContactItem, Language, NotificationItem } from '../types.ts';
import { getDict } from '../i18n.ts';

// --- CONTACTS PANEL ---
export function ContactsPanel({
  language,
  onStartChat,
  onCallUser,
}: {
  language: Language;
  onStartChat: (userId: number) => void;
  onCallUser: (user: { id: number; displayName: string; username: string; avatarUrl: string | null }, type: 'audio' | 'video') => void;
}) {
  const t = getDict(language);
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [directory, setDirectory] = useState<{ id: number; username: string; displayName: string; bio: string; avatarUrl: string | null; isOnline: boolean }[]>([]);
  const [search, setSearch] = useState('');

  async function refresh() {
    const [cData, uData] = await Promise.all([
      apiFetch<{ contacts: ContactItem[] }>('/api/contacts'),
      apiFetch<{ users: typeof directory }>(`/api/users/discover?q=${encodeURIComponent(search)}`),
    ]);
    setContacts(cData.contacts);
    setDirectory(uData.users);
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const savedIds = new Set(contacts.map((c) => c.contactUserId));

  return (
    <div className="flex-1 min-w-0 overflow-y-auto bg-white dark:bg-[#0B1117] p-4 pt-safe pb-safe sm:p-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <h1 className="text-xl font-semibold tracking-tight">{t.contacts}</h1>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="w-full h-9 ps-9 pe-3 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
            />
          </div>
        </div>

        <section className="space-y-3">
          <h2 className="text-xs font-semibold text-slate-500">Saved ({contacts.length})</h2>
          {contacts.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">{t.noContacts}</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
              {contacts.map((c) => (
                <div key={c.id} className="p-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <Avatar src={c.avatarUrl} name={c.displayName} size="sm" online={c.isOnline} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{c.displayName}</p>
                      <p className="text-xs text-slate-500 truncate">@{c.username}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0 ms-auto">
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/contacts/${c.contactUserId}`, {
                          method: 'PATCH',
                          body: JSON.stringify({ isFavorite: !c.isFavorite }),
                        });
                        void refresh();
                      }}
                      className={`p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 ${c.isFavorite ? 'text-amber-500' : 'text-slate-400'}`}
                      title="Favorite"
                    >
                      <Star className="w-4 h-4" fill={c.isFavorite ? 'currentColor' : 'none'} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onStartChat(c.contactUserId)}
                      className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                      title={t.chats}
                    >
                      <MessageSquare className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onCallUser({ id: c.contactUserId, displayName: c.displayName, username: c.username, avatarUrl: c.avatarUrl }, 'audio')}
                      className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                      title={t.voiceCall}
                    >
                      <Phone className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onCallUser({ id: c.contactUserId, displayName: c.displayName, username: c.username, avatarUrl: c.avatarUrl }, 'video')}
                      className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                      title={t.videoCall}
                    >
                      <Video className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/contacts/${c.contactUserId}`, { method: 'DELETE' });
                        void refresh();
                      }}
                      className="p-2 rounded-lg text-slate-400 hover:text-rose-500"
                      title={t.delete}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-3">
          <h2 className="text-xs font-semibold text-slate-500">Directory</h2>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
            {directory.length === 0 ? (
              <p className="p-4 text-xs text-slate-500">No matching users found.</p>
            ) : (
              directory.map((u) => (
                <div key={u.id} className="p-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <Avatar src={u.avatarUrl} name={u.displayName} size="sm" online={u.isOnline} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{u.displayName}</p>
                      <p className="text-xs text-slate-500 truncate">@{u.username}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 ms-auto">
                    {!savedIds.has(u.id) && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch('/api/contacts', {
                            method: 'POST',
                            body: JSON.stringify({ contactUserId: u.id }),
                          });
                          void refresh();
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <UserPlus className="w-3.5 h-3.5" /> Add
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onStartChat(u.id)}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg bg-[var(--nova-accent)] text-white"
                    >
                      Message
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

// --- CALLS HISTORY PANEL ---
export function CallsPanel({
  language,
  onCallUser,
}: {
  language: Language;
  onCallUser: (peer: { id: number; displayName: string; username: string; avatarUrl: string | null }, type: 'audio' | 'video') => void;
}) {
  const t = getDict(language);
  const [calls, setCalls] = useState<CallRecord[]>([]);

  useEffect(() => {
    void apiFetch<{ calls: CallRecord[] }>('/api/calls').then((d) => setCalls(d.calls));
  }, []);

  return (
    <div className="flex-1 min-w-0 overflow-y-auto bg-white dark:bg-[#0B1117] p-4 pt-safe pb-safe sm:p-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <h1 className="text-xl font-semibold tracking-tight border-b border-slate-200 dark:border-slate-800 pb-4">
          {t.calls}
        </h1>
        {calls.length === 0 ? (
          <p className="text-sm text-slate-500 py-10 text-center">{t.noCalls}</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
            {calls.map((c) => (
              <div key={c.id} className="p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar src={c.peer?.avatarUrl} name={c.peer?.displayName ?? 'User'} size="sm" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{c.peer?.displayName ?? 'Unknown'}</p>
                    <p className="text-xs text-slate-500 flex items-center gap-1.5 font-mono-num">
                      {c.direction === 'incoming' ? (
                        <PhoneIncoming className={`w-3 h-3 ${c.status === 'missed' || c.status === 'rejected' ? 'text-rose-500' : 'text-emerald-500'}`} />
                      ) : (
                        <PhoneOutgoing className="w-3 h-3 text-sky-500" />
                      )}
                      <span className="capitalize">{c.status}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatShortTime(c.startedAt)}</span>
                      {c.durationSeconds > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatDuration(c.durationSeconds)}</span>
                        </>
                      )}
                    </p>
                  </div>
                </div>
                {c.peer && (
                  <button
                    type="button"
                    onClick={() => onCallUser(c.peer!, c.type)}
                    className="p-2 rounded-lg text-[var(--nova-accent)] hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    {c.type === 'video' ? <Video className="w-4 h-4" /> : <Phone className="w-4 h-4" />}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// --- NOTIFICATIONS PANEL ---
export function NotificationsPanel({
  language,
  notifications,
  onMarkAllRead,
  onOpenConversation,
}: {
  language: Language;
  notifications: NotificationItem[];
  onMarkAllRead: () => void;
  onOpenConversation: (convId: number) => void;
}) {
  const t = getDict(language);
  return (
    <div className="flex-1 min-w-0 overflow-y-auto bg-white dark:bg-[#0B1117] p-4 pt-safe pb-safe sm:p-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
          <h1 className="text-xl font-semibold tracking-tight">{t.notifications}</h1>
          <button
            type="button"
            onClick={onMarkAllRead}
            className="text-xs font-medium text-[var(--nova-accent)] hover:underline"
          >
            {t.markAllRead}
          </button>
        </div>

        {notifications.length === 0 ? (
          <p className="text-sm text-slate-500 py-10 text-center">{t.noNotifications}</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
            {notifications.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => {
                  if (n.entityType === 'conversation' && n.entityId) {
                    onOpenConversation(n.entityId);
                  }
                }}
                className={`w-full p-4 flex items-start gap-3 text-start hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                  n.isRead ? 'opacity-70' : ''
                }`}
              >
                <div className="w-8 h-8 rounded-full bg-[var(--nova-accent-soft)] text-[var(--nova-accent)] flex items-center justify-center shrink-0">
                  <Bell className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium truncate">{n.title}</p>
                    <span className="text-[10px] text-slate-400 font-mono-num shrink-0">{formatShortTime(n.createdAt)}</span>
                  </div>
                  <p className="text-xs text-slate-500 truncate pt-0.5">{n.body}</p>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// --- CREATE GROUP / CHANNEL / JOIN MODAL ---
export function CreateEntityModal({
  mode,
  language,
  onClose,
  onCreated,
}: {
  mode: 'group' | 'channel' | 'join';
  language: Language;
  onClose: () => void;
  onCreated: (conversationId: number) => void;
}) {
  const t = getDict(language);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [username, setUsername] = useState('');
  const [isPublic, setIsPublic] = useState(mode === 'channel');
  const [announcementsOnly, setAnnouncementsOnly] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'join') {
        const res = await apiFetch<{ conversationId: number }>('/api/groups/join', {
          method: 'POST',
          body: JSON.stringify({ inviteCode: inviteCode.trim() }),
        });
        onCreated(res.conversationId);
      } else if (mode === 'group') {
        const res = await apiFetch<{ conversationId: number }>('/api/groups', {
          method: 'POST',
          body: JSON.stringify({ name: name.trim(), description: description.trim(), isPublic, announcementsOnly }),
        });
        onCreated(res.conversationId);
      } else {
        const res = await apiFetch<{ conversationId: number }>('/api/channels', {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            description: description.trim(),
            username: username.trim() || undefined,
            isPublic,
          }),
        });
        onCreated(res.conversationId);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operation failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-start sm:items-center justify-center p-4 pt-10 sm:pt-4 pb-safe overflow-y-auto">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl bg-white dark:bg-[#131B24] border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4 shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">
            {mode === 'group' ? t.newGroup : mode === 'channel' ? t.newChannel : t.joinWithCode}
          </h2>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600">
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && <p className="text-xs text-rose-600">{error}</p>}

        {mode === 'join' ? (
          <input
            required
            value={inviteCode}
            onChange={(e) => setInviteCode(e.target.value)}
            placeholder="Paste invite code"
            className="w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono-num"
          />
        ) : (
          <>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={mode === 'group' ? 'Group name' : 'Channel name'}
              className="w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
            />
            {mode === 'channel' && (
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Public handle (optional, e.g. nova_news)"
                className="w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
              />
            )}
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Description"
              className="w-full p-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
            />
            <div className="space-y-2 text-xs">
              <label className="flex items-center justify-between">
                <span>{t.publicLabel}</span>
                <input
                  type="checkbox"
                  checked={isPublic}
                  onChange={(e) => setIsPublic(e.target.checked)}
                  className="accent-[var(--nova-accent)] w-4 h-4"
                />
              </label>
              {mode === 'group' && (
                <label className="flex items-center justify-between">
                  <span>{t.announcementsOnly}</span>
                  <input
                    type="checkbox"
                    checked={announcementsOnly}
                    onChange={(e) => setAnnouncementsOnly(e.target.checked)}
                    className="accent-[var(--nova-accent)] w-4 h-4"
                  />
                </label>
              )}
            </div>
          </>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
          >
            {t.cancel}
          </button>
          <button
            type="submit"
            disabled={busy}
            className="px-4 py-2 text-xs font-medium text-white rounded-lg bg-[var(--nova-accent)] hover:bg-[var(--nova-accent-hover)] disabled:opacity-60"
          >
            {mode === 'join' ? 'Join' : t.create}
          </button>
        </div>
      </form>
    </div>
  );
}

// --- CHANNELS DISCOVER PANEL ---
export function ChannelsDiscoverPanel({
  language,
  onOpenConversation,
  onCreateChannel,
}: {
  language: Language;
  onOpenConversation: (convId: number) => void;
  onCreateChannel: () => void;
}) {
  const t = getDict(language);
  const [channels, setChannels] = useState<
    { id: number; conversationId: number; name: string; username: string | null; description: string; subscriberCount: number; isSubscribed: boolean }[]
  >([]);

  async function refresh() {
    const d = await apiFetch<{ channels: typeof channels }>('/api/channels/discover');
    setChannels(d.channels);
  }

  useEffect(() => {
    void refresh();
  }, []);

  return (
    <div className="flex-1 min-w-0 overflow-y-auto bg-white dark:bg-[#0B1117] p-4 pt-safe pb-safe sm:p-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <h1 className="text-xl font-semibold tracking-tight">{t.channels}</h1>
          <button
            type="button"
            onClick={onCreateChannel}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white rounded-lg bg-[var(--nova-accent)]"
          >
            <Plus className="w-4 h-4" />
            {t.newChannel}
          </button>
        </div>

        {channels.length === 0 ? (
          <p className="text-sm text-slate-500 py-10 text-center">No public channels yet. Create the first one.</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
            {channels.map((ch) => (
              <div key={ch.id} className="p-4 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 sm:gap-4">
                <button
                  type="button"
                  onClick={() => onOpenConversation(ch.conversationId)}
                  className="flex items-center gap-3 min-w-0 text-start"
                >
                  <div className="w-10 h-10 rounded-full bg-[var(--nova-accent-soft)] text-[var(--nova-accent)] flex items-center justify-center shrink-0">
                    <Megaphone className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{ch.name}</p>
                    <p className="text-xs text-slate-500 truncate">
                      {ch.username ? `@${ch.username} · ` : ''}
                      {ch.subscriberCount} {t.subscribers}
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (ch.isSubscribed) {
                      await apiFetch(`/api/channels/${ch.id}/subscribe`, { method: 'DELETE' });
                    } else {
                      await apiFetch(`/api/channels/${ch.id}/subscribe`, { method: 'POST' });
                    }
                    void refresh();
                  }}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded-lg shrink-0 ${
                    ch.isSubscribed
                      ? 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      : 'bg-[var(--nova-accent)] text-white'
                  }`}
                >
                  {ch.isSubscribed ? t.unsubscribe : t.subscribe}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// --- GLOBAL SEARCH OVERLAY ---
export function GlobalSearchModal({
  language,
  onClose,
  onStartChat,
  onOpenConversation,
}: {
  language: Language;
  onClose: () => void;
  onStartChat: (userId: number) => void;
  onOpenConversation: (convId: number) => void;
}) {
  const t = getDict(language);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{
    users: { id: number; username: string; displayName: string; avatarUrl: string | null; isOnline: boolean }[];
    messages: { id: number; conversationId: number; content: string; conversationTitle: string | null; createdAt: string }[];
    groups: { id: number; conversationId: number; name: string; description: string }[];
    channels: { id: number; conversationId: number; name: string; username: string | null; subscriberCount: number }[];
    files: { id: number; conversationId: number; fileName: string; fileSize: number; url: string }[];
  } | null>(null);

  useEffect(() => {
    if (!query.trim()) {
      setResults(null);
      return;
    }
    const timer = setTimeout(() => {
      void apiFetch<NonNullable<typeof results>>(`/api/search?q=${encodeURIComponent(query.trim())}`).then(setResults);
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-start justify-center p-4 pt-[max(2.5rem,env(safe-area-inset-top))] pb-safe">
      <div className="w-full max-w-2xl max-h-[85dvh] flex flex-col rounded-xl bg-white dark:bg-[#131B24] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
          <Search className="w-4 h-4 text-slate-400" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="flex-1 bg-transparent text-sm focus:outline-none"
          />
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 max-h-[65dvh] overflow-y-auto p-4 space-y-5">
          {!results && <p className="text-xs text-slate-500 text-center py-8">{t.searchPlaceholder}</p>}

          {results && results.users.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="text-xs font-semibold text-slate-500">Users</h4>
              {results.users.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => {
                    onStartChat(u.id);
                    onClose();
                  }}
                  className="w-full flex items-center gap-3 p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-start"
                >
                  <Avatar src={u.avatarUrl} name={u.displayName} size="xs" online={u.isOnline} />
                  <div>
                    <p className="text-xs font-medium">{u.displayName}</p>
                    <p className="text-[11px] text-slate-500">@{u.username}</p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {results && results.channels.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="text-xs font-semibold text-slate-500">{t.channels}</h4>
              {results.channels.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    onOpenConversation(c.conversationId);
                    onClose();
                  }}
                  className="w-full flex items-center justify-between p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-start"
                >
                  <span className="text-xs font-medium">{c.name}</span>
                  <span className="text-[11px] text-slate-500 font-mono-num">{c.subscriberCount} {t.subscribers}</span>
                </button>
              ))}
            </div>
          )}

          {results && results.messages.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="text-xs font-semibold text-slate-500">Messages</h4>
              {results.messages.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    onOpenConversation(m.conversationId);
                    onClose();
                  }}
                  className="w-full flex items-center justify-between gap-2 p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-start"
                >
                  <span className="text-xs truncate">{m.content}</span>
                  <span className="text-[10px] text-slate-400 font-mono-num shrink-0">{formatShortTime(m.createdAt)}</span>
                </button>
              ))}
            </div>
          )}

          {results && results.files.length > 0 && (
            <div className="space-y-1.5">
              <h4 className="text-xs font-semibold text-slate-500">Files</h4>
              {results.files.map((f) => (
                <a
                  key={f.id}
                  href={f.url}
                  download={f.fileName}
                  className="w-full flex items-center justify-between gap-2 p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-xs"
                >
                  <span className="flex items-center gap-2 truncate">
                    <FileText className="w-3.5 h-3.5 text-slate-400" /> {f.fileName}
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono-num">{formatBytes(f.fileSize)}</span>
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
