import { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Search, Sparkles } from 'lucide-react';
import { apiFetch, formatShortTime } from '../lib/api.ts';
import type { Language } from '../types.ts';

interface AdminDashboardProps {
  language: Language;
}

type Tab = 'overview' | 'users' | 'groups' | 'channels' | 'reports' | 'logs' | 'ai';

interface AiAdminOverview {
  configured: boolean;
  globalSettings: {
    id: number;
    enabled: boolean;
    defaultModel: string;
    transcriptionModel: string;
    ttsModel: string;
    freeDailyLimit: number;
    plusDailyLimit: number;
    proDailyLimit: number;
    systemPersona: string;
    updatedAt: string;
  };
  options: {
    textModels: string[];
    transcribeModels: string[];
    ttsModels: string[];
  };
  stats: {
    totalRequests: number;
    errorCount: number;
  };
  byFeature: { feature: string; count: number }[];
  recentLogs: {
    id: number;
    feature: string;
    model: string;
    status: string;
    errorMessage: string | null;
    inputChars: number;
    outputChars: number;
    createdAt: string;
    username: string | null;
  }[];
  userPlans: {
    userId: number;
    planTier: 'free' | 'plus' | 'pro';
    enabled: boolean;
    username: string;
    email: string;
  }[];
}

interface OverviewData {
  stats: {
    totalUsers: number;
    activeUsers: number;
    newRegistrations7d: number;
    totalMessages: number;
    totalGroups: number;
    totalChannels: number;
    pendingReports: number;
  };
  charts: {
    messagesByDay: { day: string; count: number }[];
    usersByDay: { day: string; count: number }[];
  };
}

export function AdminDashboard({ language }: AdminDashboardProps) {
  const [tab, setTab] = useState<Tab>('overview');
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [usersList, setUsersList] = useState<
    { id: number; email: string; username: string; displayName: string; isOnline: boolean; isSuspended: boolean; adminRole: string | null; createdAt: string }[]
  >([]);
  const [groupsList, setGroupsList] = useState<{ id: number; name: string; isPublic: boolean; inviteCode: string; createdAt: string }[]>([]);
  const [channelsList, setChannelsList] = useState<{ id: number; name: string; username: string | null; subscriberCount: number; isPublic: boolean; createdAt: string }[]>([]);
  const [reportsList, setReportsList] = useState<{ id: number; targetType: string; targetId: number; reason: string; status: string; reporterUsername: string; createdAt: string }[]>([]);
  const [logsList, setLogsList] = useState<{ id: number; action: string; targetType: string | null; targetId: number | null; actorUsername: string | null; ipAddress: string | null; createdAt: string }[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [error, setError] = useState('');
  const [aiOverview, setAiOverview] = useState<AiAdminOverview | null>(null);
  const [aiForm, setAiForm] = useState<{
    enabled: boolean;
    defaultModel: string;
    transcriptionModel: string;
    ttsModel: string;
    freeDailyLimit: number;
    plusDailyLimit: number;
    proDailyLimit: number;
    systemPersona: string;
  } | null>(null);
  const [aiSaving, setAiSaving] = useState(false);
  const [aiSavedMsg, setAiSavedMsg] = useState('');

  async function loadTab(t: Tab) {
    setError('');
    try {
      if (t === 'overview') {
        const d = await apiFetch<OverviewData>('/api/admin/overview');
        setOverview(d);
      } else if (t === 'users') {
        const d = await apiFetch<{ users: typeof usersList }>(`/api/admin/users?q=${encodeURIComponent(userSearch)}`);
        setUsersList(d.users);
      } else if (t === 'groups') {
        const d = await apiFetch<{ groups: typeof groupsList }>('/api/admin/groups');
        setGroupsList(d.groups);
      } else if (t === 'channels') {
        const d = await apiFetch<{ channels: typeof channelsList }>('/api/admin/channels');
        setChannelsList(d.channels);
      } else if (t === 'reports') {
        const d = await apiFetch<{ reports: typeof reportsList }>('/api/admin/reports');
        setReportsList(d.reports);
      } else if (t === 'logs') {
        const d = await apiFetch<{ logs: typeof logsList }>('/api/admin/audit-logs');
        setLogsList(d.logs);
      } else if (t === 'ai') {
        const d = await apiFetch<AiAdminOverview>('/api/ai/admin/overview');
        setAiOverview(d);
        setAiForm({
          enabled: d.globalSettings.enabled,
          defaultModel: d.globalSettings.defaultModel,
          transcriptionModel: d.globalSettings.transcriptionModel,
          ttsModel: d.globalSettings.ttsModel,
          freeDailyLimit: d.globalSettings.freeDailyLimit,
          plusDailyLimit: d.globalSettings.plusDailyLimit,
          proDailyLimit: d.globalSettings.proDailyLimit,
          systemPersona: d.globalSettings.systemPersona,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admin data request failed.');
    }
  }

  useEffect(() => {
    void loadTab(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  return (
    <div className="flex-1 min-w-0 overflow-y-auto bg-white dark:bg-[#0B1117] p-4 pt-safe pb-safe sm:p-8">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">
              {language === 'fa' ? 'پنل مدیریت نوا' : 'Administration'}
            </h1>
            <p className="text-xs text-slate-500">
              {language === 'fa' ? 'مدیریت کاربران، گزارش‌ها و آمار سیستم' : 'Platform metrics, moderation queue, and audit trail'}
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg max-w-full overflow-x-auto no-scrollbar">
            {(['overview', 'users', 'groups', 'channels', 'reports', 'logs', 'ai'] as Tab[]).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors inline-flex items-center gap-1 ${
                  tab === id
                    ? 'bg-white dark:bg-[#131B24] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {id === 'ai' && <Sparkles className="w-3 h-3" />}
                <span className={id === 'ai' ? 'uppercase' : 'capitalize'}>{id === 'ai' ? 'Nova AI' : id}</span>
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        {tab === 'overview' && overview && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                { label: 'Total users', value: overview.stats.totalUsers },
                { label: 'Online now', value: overview.stats.activeUsers },
                { label: 'Total messages', value: overview.stats.totalMessages },
                { label: 'Pending reports', value: overview.stats.pendingReports },
                { label: 'New users (7d)', value: overview.stats.newRegistrations7d },
                { label: 'Groups', value: overview.stats.totalGroups },
                { label: 'Channels', value: overview.stats.totalChannels },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-[#131B24]"
                >
                  <p className="text-xs text-slate-500">{stat.label}</p>
                  <p className="text-2xl font-semibold font-mono-num pt-1">{stat.value}</p>
                </div>
              ))}
            </div>

            <div className="grid lg:grid-cols-2 gap-6">
              <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] space-y-3">
                <h3 className="text-sm font-semibold">Messages per day (last 7 days)</h3>
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={overview.charts.messagesByDay}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                      <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                      <Tooltip />
                      <Bar dataKey="count" fill="#0284c7" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] space-y-3">
                <h3 className="text-sm font-semibold">New registrations (last 7 days)</h3>
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={overview.charts.usersByDay}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                      <XAxis dataKey="day" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                      <Tooltip />
                      <Bar dataKey="count" fill="#0d9488" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'users' && (
          <div className="space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadTab('users');
              }}
              className="flex gap-2 max-w-md"
            >
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
                <input
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search email or username..."
                  className="w-full h-9 ps-9 pe-3 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
              </div>
              <button type="submit" className="px-4 h-9 text-xs font-medium rounded-lg bg-[var(--nova-accent)] text-white">
                Search
              </button>
            </form>

            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-xs text-start">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-start font-medium">User</th>
                    <th className="px-4 py-3 text-start font-medium">Email</th>
                    <th className="px-4 py-3 text-start font-medium">Role</th>
                    <th className="px-4 py-3 text-start font-medium">Status</th>
                    <th className="px-4 py-3 text-start font-medium">Joined</th>
                    <th className="px-4 py-3 text-end font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {usersList.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-3 font-medium">
                        {u.displayName || u.username}
                        <span className="text-slate-400 font-normal ms-1.5">@{u.username}</span>
                      </td>
                      <td className="px-4 py-3 text-slate-500">{u.email}</td>
                      <td className="px-4 py-3 capitalize">{u.adminRole || 'user'}</td>
                      <td className="px-4 py-3">
                        {u.isSuspended ? (
                          <span className="text-rose-600 font-medium">Suspended</span>
                        ) : u.isOnline ? (
                          <span className="text-emerald-600 font-medium">Online</span>
                        ) : (
                          <span className="text-slate-500">Active</span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono-num text-slate-500">{formatShortTime(u.createdAt)}</td>
                      <td className="px-4 py-3 text-end">
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/admin/users/${u.id}/status`, {
                              method: 'PATCH',
                              body: JSON.stringify({ isSuspended: !u.isSuspended }),
                            });
                            void loadTab('users');
                          }}
                          className={`font-medium hover:underline ${u.isSuspended ? 'text-emerald-600' : 'text-rose-600'}`}
                        >
                          {u.isSuspended ? 'Restore' : 'Suspend'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'groups' && (
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start font-medium">Name</th>
                  <th className="px-4 py-3 text-start font-medium">Visibility</th>
                  <th className="px-4 py-3 text-start font-medium">Invite code</th>
                  <th className="px-4 py-3 text-start font-medium">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {groupsList.map((g) => (
                  <tr key={g.id}>
                    <td className="px-4 py-3 font-medium">{g.name}</td>
                    <td className="px-4 py-3">{g.isPublic ? 'Public' : 'Private'}</td>
                    <td className="px-4 py-3 font-mono-num">{g.inviteCode}</td>
                    <td className="px-4 py-3 font-mono-num text-slate-500">{formatShortTime(g.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'channels' && (
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start font-medium">Name</th>
                  <th className="px-4 py-3 text-start font-medium">Handle</th>
                  <th className="px-4 py-3 text-start font-medium">Subscribers</th>
                  <th className="px-4 py-3 text-start font-medium">Visibility</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {channelsList.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 font-medium">{c.name}</td>
                    <td className="px-4 py-3 text-slate-500">{c.username ? `@${c.username}` : '—'}</td>
                    <td className="px-4 py-3 font-mono-num">{c.subscriberCount}</td>
                    <td className="px-4 py-3">{c.isPublic ? 'Public' : 'Private'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'reports' && (
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start font-medium">Target</th>
                  <th className="px-4 py-3 text-start font-medium">Reason</th>
                  <th className="px-4 py-3 text-start font-medium">Reporter</th>
                  <th className="px-4 py-3 text-start font-medium">Status</th>
                  <th className="px-4 py-3 text-end font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {reportsList.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      No user reports submitted.
                    </td>
                  </tr>
                )}
                {reportsList.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3 font-medium capitalize">{r.targetType} #{r.targetId}</td>
                    <td className="px-4 py-3">{r.reason}</td>
                    <td className="px-4 py-3 text-slate-500">@{r.reporterUsername}</td>
                    <td className="px-4 py-3 capitalize">{r.status}</td>
                    <td className="px-4 py-3 text-end space-x-3">
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/admin/reports/${r.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ status: 'resolved' }),
                          });
                          void loadTab('reports');
                        }}
                        className="text-emerald-600 hover:underline font-medium"
                      >
                        Resolve
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/admin/reports/${r.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ status: 'dismissed' }),
                          });
                          void loadTab('reports');
                        }}
                        className="text-slate-500 hover:underline"
                      >
                        Dismiss
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'logs' && (
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                <tr>
                  <th className="px-4 py-3 text-start font-medium">Action</th>
                  <th className="px-4 py-3 text-start font-medium">Actor</th>
                  <th className="px-4 py-3 text-start font-medium">Target</th>
                  <th className="px-4 py-3 text-start font-medium">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {logsList.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-3 font-mono-num">{l.action}</td>
                    <td className="px-4 py-3 text-slate-500">{l.actorUsername ? `@${l.actorUsername}` : 'system'}</td>
                    <td className="px-4 py-3 text-slate-500">{l.targetType ? `${l.targetType} #${l.targetId}` : '—'}</td>
                    <td className="px-4 py-3 font-mono-num text-slate-500">{formatShortTime(l.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {tab === 'ai' && aiOverview && aiForm && (
          <div className="space-y-6">
            {/* Summary cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-[#131B24]">
                <p className="text-xs text-slate-500">{language === 'fa' ? 'وضعیت کلید سرور' : 'Provider status'}</p>
                <p className={`text-sm font-semibold pt-1.5 ${aiOverview.configured ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'}`}>
                  {aiOverview.configured ? 'Server key active' : 'Missing server key'}
                </p>
              </div>
              <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-[#131B24]">
                <p className="text-xs text-slate-500">{language === 'fa' ? 'کل درخواست‌ها' : 'Total AI requests'}</p>
                <p className="text-2xl font-semibold font-mono-num pt-1">{aiOverview.stats.totalRequests}</p>
              </div>
              <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-[#131B24]">
                <p className="text-xs text-slate-500">{language === 'fa' ? 'خطاها' : 'Error count'}</p>
                <p className="text-2xl font-semibold font-mono-num pt-1 text-rose-600">{aiOverview.stats.errorCount}</p>
              </div>
              <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-[#131B24]">
                <p className="text-xs text-slate-500">{language === 'fa' ? 'کاربران ثبت‌شده' : 'Active AI accounts'}</p>
                <p className="text-2xl font-semibold font-mono-num pt-1">{aiOverview.userPlans.length}</p>
              </div>
            </div>

            {aiSavedMsg && (
              <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
                {aiSavedMsg}
              </div>
            )}

            <div className="grid lg:grid-cols-2 gap-6">
              {/* Global AI settings (server env managed, no API key input) */}
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setAiSaving(true);
                  setError('');
                  setAiSavedMsg('');
                  try {
                    await apiFetch('/api/ai/admin/settings', {
                      method: 'PATCH',
                      body: JSON.stringify(aiForm),
                    });
                    setAiSavedMsg(language === 'fa' ? 'تنظیمات نوا هوشمند ذخیره شد.' : 'Global Nova AI settings saved.');
                    void loadTab('ai');
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Failed to save AI settings.');
                  } finally {
                    setAiSaving(false);
                  }
                }}
                className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] space-y-4"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold">
                    {language === 'fa' ? 'پیکربندی مدل و محدودیت‌ها' : 'Model & Quota Settings'}
                  </h3>
                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={aiForm.enabled}
                      onChange={(e) => setAiForm((p) => (p ? { ...p, enabled: e.target.checked } : p))}
                      className="accent-[var(--nova-accent)] w-4 h-4"
                    />
                    <span>{aiForm.enabled ? 'Enabled' : 'Disabled'}</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="space-y-1 text-xs">
                    <span className="text-slate-500">Chat / Text model</span>
                    <select
                      value={aiForm.defaultModel}
                      onChange={(e) => setAiForm((p) => (p ? { ...p, defaultModel: e.target.value } : p))}
                      className="w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1117]"
                    >
                      {aiOverview.options.textModels.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-slate-500">Speech-to-Text</span>
                    <select
                      value={aiForm.transcriptionModel}
                      onChange={(e) => setAiForm((p) => (p ? { ...p, transcriptionModel: e.target.value } : p))}
                      className="w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1117]"
                    >
                      {aiOverview.options.transcribeModels.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-slate-500">Text-to-Speech</span>
                    <select
                      value={aiForm.ttsModel}
                      onChange={(e) => setAiForm((p) => (p ? { ...p, ttsModel: e.target.value } : p))}
                      className="w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1117]"
                    >
                      {aiOverview.options.ttsModels.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="space-y-1 text-xs">
                    <span className="text-slate-500">Free / day</span>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={aiForm.freeDailyLimit}
                      onChange={(e) => setAiForm((p) => (p ? { ...p, freeDailyLimit: Number(e.target.value) } : p))}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono-num"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-slate-500">Plus / day</span>
                    <input
                      type="number"
                      min={1}
                      max={50000}
                      value={aiForm.plusDailyLimit}
                      onChange={(e) => setAiForm((p) => (p ? { ...p, plusDailyLimit: Number(e.target.value) } : p))}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono-num"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-slate-500">Pro / day</span>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      value={aiForm.proDailyLimit}
                      onChange={(e) => setAiForm((p) => (p ? { ...p, proDailyLimit: Number(e.target.value) } : p))}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent font-mono-num"
                    />
                  </label>
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="text-slate-500">System persona</span>
                  <textarea
                    rows={3}
                    value={aiForm.systemPersona}
                    onChange={(e) => setAiForm((p) => (p ? { ...p, systemPersona: e.target.value } : p))}
                    className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent text-xs"
                  />
                </label>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <p className="text-[11px] text-slate-500">
                    Credentials are managed securely via server environment secrets.
                  </p>
                  <button
                    type="submit"
                    disabled={aiSaving}
                    className="px-4 h-9 text-xs font-medium rounded-lg bg-[var(--nova-accent)] text-white disabled:opacity-50"
                  >
                    {aiSaving ? 'Saving...' : 'Save settings'}
                  </button>
                </div>
              </form>

              {/* Feature breakdown chart */}
              <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] space-y-3">
                <h3 className="text-sm font-semibold">Requests by feature (last 7 days)</h3>
                {aiOverview.byFeature.length === 0 ? (
                  <p className="text-xs text-slate-500 pt-10 text-center">No AI requests recorded yet.</p>
                ) : (
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={aiOverview.byFeature}>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                        <XAxis dataKey="feature" tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                        <Tooltip />
                        <Bar dataKey="count" fill="#0284c7" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            </div>

            {/* User plans */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30">
                <h3 className="text-xs font-semibold">User AI Plans</h3>
              </div>
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-start font-medium">User</th>
                    <th className="px-4 py-3 text-start font-medium">Email</th>
                    <th className="px-4 py-3 text-start font-medium">AI Enabled</th>
                    <th className="px-4 py-3 text-end font-medium">Plan tier</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {aiOverview.userPlans.map((u) => (
                    <tr key={u.userId}>
                      <td className="px-4 py-3 font-medium">@{u.username}</td>
                      <td className="px-4 py-3 text-slate-500">{u.email}</td>
                      <td className="px-4 py-3">{u.enabled ? 'On' : 'Off'}</td>
                      <td className="px-4 py-3 text-end">
                        <select
                          value={u.planTier}
                          onChange={async (e) => {
                            const planTier = e.target.value as 'free' | 'plus' | 'pro';
                            try {
                              await apiFetch(`/api/ai/admin/users/${u.userId}/plan`, {
                                method: 'PATCH',
                                body: JSON.stringify({ planTier }),
                              });
                              setAiSavedMsg(`Updated @${u.username} to ${planTier.toUpperCase()} plan.`);
                              void loadTab('ai');
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Failed to update plan.');
                            }
                          }}
                          className="h-8 px-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1117] uppercase"
                        >
                          <option value="free">Free</option>
                          <option value="plus">Plus</option>
                          <option value="pro">Pro</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Recent AI logs */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30">
                <h3 className="text-xs font-semibold">Recent AI Usage Logs</h3>
              </div>
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-start font-medium">Feature</th>
                    <th className="px-4 py-3 text-start font-medium">Model</th>
                    <th className="px-4 py-3 text-start font-medium">User</th>
                    <th className="px-4 py-3 text-start font-medium">Status</th>
                    <th className="px-4 py-3 text-start font-medium">Chars (in/out)</th>
                    <th className="px-4 py-3 text-start font-medium">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {aiOverview.recentLogs.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                        No AI activity logged yet.
                      </td>
                    </tr>
                  )}
                  {aiOverview.recentLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="px-4 py-3 font-mono-num">{l.feature}</td>
                      <td className="px-4 py-3 text-slate-500 font-mono-num">{l.model}</td>
                      <td className="px-4 py-3 text-slate-500">{l.username ? `@${l.username}` : '—'}</td>
                      <td className="px-4 py-3">
                        <span className={l.status === 'ok' ? 'text-emerald-600' : 'text-rose-600'}>
                          {l.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono-num text-slate-500">
                        {l.inputChars} / {l.outputChars}
                      </td>
                      <td className="px-4 py-3 font-mono-num text-slate-500">{formatShortTime(l.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
