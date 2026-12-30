import { useEffect, useState, type FormEvent } from 'react';
import {
  Camera,
  KeyRound,
  LogOut,
  Monitor,
  Shield,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Avatar } from './Avatar.tsx';
import { apiFetch, formatShortTime, uploadFile } from '../lib/api.ts';
import { getOrCreateIdentityKeyPair } from '../lib/crypto-client.ts';
import type { AccentColor, Language, NotificationPrefs, PrivacyPrefs, ThemeMode, UserSummary } from '../types.ts';
import { getDict } from '../i18n.ts';

interface SettingsViewProps {
  currentUser: UserSummary;
  language: Language;
  theme: ThemeMode;
  accentColor: AccentColor;
  onUserUpdated: (user: UserSummary) => void;
  onChangeAppearance: (next: { language?: Language; theme?: ThemeMode; accentColor?: AccentColor }) => Promise<void>;
  onLogout: () => Promise<void>;
  onOpenNovaAi?: () => void;
}

const ACCENTS: { id: AccentColor; label: string; color: string }[] = [
  { id: 'cerulean', label: 'Cerulean', color: '#0284c7' },
  { id: 'teal', label: 'Teal', color: '#0d9488' },
  { id: 'indigo', label: 'Indigo', color: '#4f46e5' },
  { id: 'amber', label: 'Amber', color: '#d97706' },
  { id: 'rose', label: 'Rose', color: '#e11d48' },
];

export function SettingsView({
  currentUser,
  language,
  theme,
  accentColor,
  onUserUpdated,
  onChangeAppearance,
  onLogout,
  onOpenNovaAi,
}: SettingsViewProps) {
  const t = getDict(language);
  const [displayName, setDisplayName] = useState(currentUser.displayName);
  const [username, setUsername] = useState(currentUser.username);
  const [bio, setBio] = useState(currentUser.bio);
  const [phone, setPhone] = useState(currentUser.phone ?? '');
  const [avatarUrl, setAvatarUrl] = useState(currentUser.avatarUrl);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [sessions, setSessions] = useState<{ id: number; deviceName: string; ipAddress: string; lastActiveAt: string; isCurrent: boolean }[]>([]);
  const [blocks, setBlocks] = useState<{ blockedId: number; displayName: string; username: string }[]>([]);
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>({
    messages: true,
    groups: true,
    channels: true,
    calls: true,
    stories: true,
    sound: true,
    desktopPush: false,
  });
  const [privacyPrefs, setPrivacyPrefs] = useState<PrivacyPrefs>({
    lastSeenVisibility: 'everyone',
    profilePhotoVisibility: 'everyone',
    readReceipts: true,
    allowCallsFrom: 'everyone',
    allowGroupInvites: 'everyone',
  });

  const [aiEnabled, setAiEnabled] = useState(true);
  const [aiChatAssist, setAiChatAssist] = useState(true);
  const [aiMemory, setAiMemory] = useState(true);
  const [aiPlanTier, setAiPlanTier] = useState('free');

  useEffect(() => {
    void apiFetch<{ notificationPrefs: NotificationPrefs; privacyPrefs: PrivacyPrefs }>('/api/auth/me').then((d) => {
      if (d.notificationPrefs) setNotifPrefs(d.notificationPrefs);
      if (d.privacyPrefs) setPrivacyPrefs(d.privacyPrefs);
    });
    void apiFetch<{ sessions: typeof sessions }>('/api/auth/sessions').then((d) => setSessions(d.sessions));
    void apiFetch<{ blocks: typeof blocks }>('/api/blocks').then((d) => setBlocks(d.blocks));
    void apiFetch<{
      settings: { enabled: boolean; allowPrivateChatAssist: boolean; memoryEnabled: boolean; planTier: string };
    }>('/api/ai/settings')
      .then((d) => {
        if (d.settings) {
          setAiEnabled(d.settings.enabled);
          setAiChatAssist(d.settings.allowPrivateChatAssist);
          setAiMemory(d.settings.memoryEnabled);
          setAiPlanTier(d.settings.planTier);
        }
      })
      .catch(() => {});
  }, []);

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    try {
      const res = await apiFetch<{ user: UserSummary }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: displayName.trim(),
          username: username.trim(),
          bio: bio.trim(),
          phone: phone.trim() || null,
          avatarUrl,
          notificationPrefs: notifPrefs,
          privacyPrefs,
        }),
      });
      onUserUpdated(res.user);
      setStatusMsg('Settings saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save settings.');
    }
  }

  async function handleAvatarUpload(file: File | undefined) {
    if (!file) return;
    try {
      const uploaded = await uploadFile(file);
      setAvatarUrl(uploaded.url);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Avatar upload failed.');
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setStatusMsg('Password updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Password change failed.');
    }
  }

  async function handleEnableE2eeKey() {
    try {
      const { publicKeyJwk } = await getOrCreateIdentityKeyPair(currentUser.id);
      const res = await apiFetch<{ user: UserSummary }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ publicKey: publicKeyJwk }),
      });
      onUserUpdated(res.user);
      setStatusMsg('End-to-end encryption identity key generated and stored locally.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not generate key.');
    }
  }

  return (
    <div className="flex-1 min-w-0 overflow-y-auto bg-white dark:bg-[#0B1117] p-4 pt-safe pb-safe sm:p-10">
      <div className="max-w-3xl mx-auto space-y-8 sm:space-y-10 pb-16">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{t.settings}</h1>
          <button
            type="button"
            onClick={() => void onLogout()}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <LogOut className="w-4 h-4" />
            {t.logout}
          </button>
        </div>

        {statusMsg && (
          <div className="px-4 py-2.5 text-sm rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200">
            {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div className="px-4 py-2.5 text-sm rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        {/* Appearance & Language */}
        <section className="space-y-4">
          <h2 className="text-base font-semibold">{t.theme} & {t.language}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5">
            <div className="space-y-2">
              <p className="text-xs text-slate-500">{t.language}</p>
              <div className="flex gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => void onChangeAppearance({ language: 'en' })}
                  className={`flex-1 py-1.5 text-xs font-medium rounded-md ${
                    language === 'en' ? 'bg-white dark:bg-[#131B24] shadow-xs' : 'text-slate-500'
                  }`}
                >
                  English
                </button>
                <button
                  type="button"
                  onClick={() => void onChangeAppearance({ language: 'fa' })}
                  className={`flex-1 py-1.5 text-xs font-medium rounded-md ${
                    language === 'fa' ? 'bg-white dark:bg-[#131B24] shadow-xs' : 'text-slate-500'
                  }`}
                >
                  فارسی
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs text-slate-500">{t.theme}</p>
              <div className="flex gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => void onChangeAppearance({ theme: 'light' })}
                  className={`flex-1 py-1.5 text-xs font-medium rounded-md ${
                    theme === 'light' ? 'bg-white dark:bg-[#131B24] shadow-xs' : 'text-slate-500'
                  }`}
                >
                  {t.lightMode}
                </button>
                <button
                  type="button"
                  onClick={() => void onChangeAppearance({ theme: 'dark' })}
                  className={`flex-1 py-1.5 text-xs font-medium rounded-md ${
                    theme === 'dark' ? 'bg-white dark:bg-[#131B24] shadow-xs' : 'text-slate-500'
                  }`}
                >
                  {t.darkMode}
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs text-slate-500">{t.accentColor}</p>
              <div className="flex items-center gap-2 pt-1">
                {ACCENTS.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    title={a.label}
                    onClick={() => void onChangeAppearance({ accentColor: a.id })}
                    className={`w-7 h-7 rounded-full transition-transform hover:scale-110 ${
                      accentColor === a.id ? 'ring-2 ring-offset-2 ring-slate-400 dark:ring-offset-[#0B1117]' : ''
                    }`}
                    style={{ backgroundColor: a.color }}
                  />
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Profile & Privacy */}
        <form onSubmit={handleSaveProfile} className="space-y-6">
          <div className="space-y-4">
            <h2 className="text-base font-semibold">{t.profile}</h2>
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-4">
                <Avatar src={avatarUrl} name={displayName} size="lg" />
                <label className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                  <Camera className="w-4 h-4" />
                  <span>{t.uploadPhoto}</span>
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => void handleAvatarUpload(e.target.files?.[0])} />
                </label>
              </div>

              <div className="grid sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-xs text-slate-500">{t.displayName}</label>
                  <input
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-slate-500">{t.username}</label>
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-slate-500">{t.phoneOptional}</label>
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-slate-500">{t.email}</label>
                  <input
                    disabled
                    value={currentUser.email}
                    className="w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 opacity-70"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs text-slate-500">{t.bio}</label>
                <textarea
                  rows={2}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  className="w-full p-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-6">
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-semibold">{t.notifications}</h3>
              {(['messages', 'groups', 'channels', 'calls', 'stories', 'sound'] as const).map((key) => (
                <label key={key} className="flex items-center justify-between text-xs cursor-pointer">
                  <span className="capitalize">{key}</span>
                  <input
                    type="checkbox"
                    checked={notifPrefs[key]}
                    onChange={(e) => setNotifPrefs((p) => ({ ...p, [key]: e.target.checked }))}
                    className="accent-[var(--nova-accent)] w-4 h-4"
                  />
                </label>
              ))}
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-semibold">{t.privacy}</h3>
              <label className="flex items-center justify-between text-xs">
                <span>Read receipts</span>
                <input
                  type="checkbox"
                  checked={privacyPrefs.readReceipts}
                  onChange={(e) => setPrivacyPrefs((p) => ({ ...p, readReceipts: e.target.checked }))}
                  className="accent-[var(--nova-accent)] w-4 h-4"
                />
              </label>
              <label className="flex items-center justify-between text-xs gap-2">
                <span>Last seen</span>
                <select
                  value={privacyPrefs.lastSeenVisibility}
                  onChange={(e) =>
                    setPrivacyPrefs((p) => ({
                      ...p,
                      lastSeenVisibility: e.target.value as PrivacyPrefs['lastSeenVisibility'],
                    }))
                  }
                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24]"
                >
                  <option value="everyone">Everyone</option>
                  <option value="contacts">Contacts</option>
                  <option value="nobody">Nobody</option>
                </select>
              </label>
              <label className="flex items-center justify-between text-xs gap-2">
                <span>Who can call me</span>
                <select
                  value={privacyPrefs.allowCallsFrom}
                  onChange={(e) =>
                    setPrivacyPrefs((p) => ({
                      ...p,
                      allowCallsFrom: e.target.value as PrivacyPrefs['allowCallsFrom'],
                    }))
                  }
                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24]"
                >
                  <option value="everyone">Everyone</option>
                  <option value="contacts">Contacts</option>
                  <option value="nobody">Nobody</option>
                </select>
              </label>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              className="px-5 py-2.5 text-sm font-medium text-white rounded-lg bg-[var(--nova-accent)] hover:bg-[var(--nova-accent-hover)]"
            >
              {t.saveChanges}
            </button>
          </div>
        </form>

        {/* Security & E2EE Keys */}
        <section className="space-y-4">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Shield className="w-4 h-4 text-[var(--nova-accent)]" /> {t.security}
          </h2>
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div>
                <p className="text-sm font-medium">{t.encrypted}</p>
                <p className="text-xs text-slate-500">
                  {currentUser.publicKey
                    ? 'ECDH P-256 identity key active on this device.'
                    : 'Generate a local keypair to enable end-to-end encrypted private chats.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleEnableE2eeKey()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {currentUser.publicKey ? 'Verify key' : t.enableE2ee}
              </button>
            </div>

            <form onSubmit={handleChangePassword} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div className="space-y-1">
                <label className="text-xs text-slate-500">Current password</label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full h-9 px-3 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-slate-500">{t.newPassword}</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full h-9 px-3 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <button
                type="submit"
                className="h-9 px-4 text-xs font-medium rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900"
              >
                Update password
              </button>
            </form>
          </div>
        </section>

        {/* Nova AI Privacy & Quick Controls */}
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--nova-accent)]" />
              {language === 'fa' ? 'تنظیمات نوا هوشمند' : 'Nova AI Controls'}
            </h2>
            {onOpenNovaAi && (
              <button
                type="button"
                onClick={onOpenNovaAi}
                className="text-xs font-medium text-[var(--nova-accent)] hover:underline"
              >
                {language === 'fa' ? 'باز کردن نوا هوشمند' : 'Open Nova AI'}
              </button>
            )}
          </div>
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-100 dark:border-slate-800">
              <span className="text-slate-500">{language === 'fa' ? 'پلن فعلی' : 'Active plan'}</span>
              <span className="font-semibold uppercase text-[var(--nova-accent)]">{aiPlanTier}</span>
            </div>
            <label className="flex items-center justify-between text-xs cursor-pointer gap-3">
              <span>{language === 'fa' ? 'فعال بودن دستیار نوا هوشمند' : 'Enable Nova AI features'}</span>
              <input
                type="checkbox"
                checked={aiEnabled}
                onChange={async (e) => {
                  const next = e.target.checked;
                  setAiEnabled(next);
                  try {
                    await apiFetch('/api/ai/settings', { method: 'PATCH', body: JSON.stringify({ enabled: next }) });
                    setStatusMsg(language === 'fa' ? 'تنظیمات هوش مصنوعی ذخیره شد.' : 'AI preference saved.');
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : 'Failed to update AI settings.');
                    setAiEnabled(!next);
                  }
                }}
                className="accent-[var(--nova-accent)] w-4 h-4"
              />
            </label>
            <label className="flex items-center justify-between text-xs cursor-pointer gap-3">
              <span>{language === 'fa' ? 'دستیار هوشمند در گفتگوهای خصوصی و گروهی' : 'Allow in-chat AI tools (translate, rewrite, summaries)'}</span>
              <input
                type="checkbox"
                checked={aiChatAssist}
                onChange={async (e) => {
                  const next = e.target.checked;
                  setAiChatAssist(next);
                  try {
                    await apiFetch('/api/ai/settings', { method: 'PATCH', body: JSON.stringify({ allowPrivateChatAssist: next }) });
                    setStatusMsg(language === 'fa' ? 'تنظیمات هوش مصنوعی ذخیره شد.' : 'AI preference saved.');
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : 'Failed to update AI settings.');
                    setAiChatAssist(!next);
                  }
                }}
                className="accent-[var(--nova-accent)] w-4 h-4"
              />
            </label>
            <label className="flex items-center justify-between text-xs cursor-pointer gap-3">
              <span>{language === 'fa' ? 'استفاده از حافظه انتخابی کاربر' : 'Use user-controlled memory notes'}</span>
              <input
                type="checkbox"
                checked={aiMemory}
                onChange={async (e) => {
                  const next = e.target.checked;
                  setAiMemory(next);
                  try {
                    await apiFetch('/api/ai/settings', { method: 'PATCH', body: JSON.stringify({ memoryEnabled: next }) });
                    setStatusMsg(language === 'fa' ? 'تنظیمات هوش مصنوعی ذخیره شد.' : 'AI preference saved.');
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : 'Failed to update AI settings.');
                    setAiMemory(!next);
                  }
                }}
                className="accent-[var(--nova-accent)] w-4 h-4"
              />
            </label>
            <p className="text-[11px] text-slate-500 pt-1">
              {language === 'fa'
                ? 'پیام‌های رمزگذاری‌شده سرتاسری هرگز به هوش مصنوعی ارسال نمی‌شوند و ارسال خودکار انجام نمی‌شود.'
                : 'End-to-end encrypted messages are never sent to AI, and AI never sends messages automatically.'}
            </p>
          </div>
        </section>

        {/* Active Sessions */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">{t.activeSessions}</h2>
            <button
              type="button"
              onClick={async () => {
                await apiFetch('/api/auth/logout-all', { method: 'POST' });
                await onLogout();
              }}
              className="text-xs font-medium text-rose-600 hover:underline"
            >
              {t.logoutAll}
            </button>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
            {sessions.map((s) => (
              <div key={s.id} className="p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Monitor className="w-4 h-4 text-slate-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">
                      {s.deviceName} {s.isCurrent && <span className="text-xs text-emerald-600">· Current</span>}
                    </p>
                    <p className="text-xs text-slate-500 font-mono-num">
                      {s.ipAddress || 'Web'} · {formatShortTime(s.lastActiveAt)}
                    </p>
                  </div>
                </div>
                {!s.isCurrent && (
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/auth/sessions/${s.id}`, { method: 'DELETE' });
                      setSessions((prev) => prev.filter((x) => x.id !== s.id));
                    }}
                    className="text-xs text-rose-600 hover:underline"
                  >
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* Blocked Users */}
        <section className="space-y-3">
          <h2 className="text-base font-semibold">{t.blockedUsers}</h2>
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
            {blocks.length === 0 ? (
              <p className="p-4 text-xs text-slate-500">No blocked accounts.</p>
            ) : (
              blocks.map((b) => (
                <div key={b.blockedId} className="p-4 flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">{b.displayName || b.username}</p>
                    <p className="text-xs text-slate-500">@{b.username}</p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/blocks/${b.blockedId}`, { method: 'DELETE' });
                      setBlocks((prev) => prev.filter((x) => x.blockedId !== b.blockedId));
                    }}
                    className="text-xs text-[var(--nova-accent)] hover:underline"
                  >
                    {t.unblock}
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Account Deletion */}
        <section className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-rose-600">{t.deleteAccount}</h3>
            <p className="text-xs text-slate-500">Deactivates your account and revokes all active sessions.</p>
          </div>
          <button
            type="button"
            onClick={async () => {
              await apiFetch('/api/auth/account', { method: 'DELETE' });
              await onLogout();
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-rose-600 hover:bg-rose-700 rounded-lg whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            {t.deleteAccount}
          </button>
        </section>
      </div>
    </div>
  );
}
