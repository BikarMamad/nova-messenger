import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Brain,
  Check,
  Copy,
  FileText,
  History,
  Languages,
  Mic,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  apiFetch,
  buildRecordedAudioFile,
  copyText,
  createCrossBrowserAudioRecorder,
  formatShortTime,
  getAuthToken,
  uploadFile,
} from '../lib/api.ts';
import type { Language } from '../types.ts';

interface NovaAIViewProps {
  language: Language;
  initialPrompt?: string;
}

interface AiConversation {
  id: number;
  title: string;
  updatedAt: string;
}

interface AiMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  model?: string | null;
  attachmentUrl?: string | null;
  attachmentMime?: string | null;
  attachmentName?: string | null;
  createdAt?: string;
}

interface AiMemory {
  id: number;
  content: string;
  createdAt: string;
}

interface AiSettingsState {
  configured: boolean;
  globalEnabled: boolean;
  activeModel: string;
  settings: {
    enabled: boolean;
    preferredLanguage: string;
    responseStyle: string;
    memoryEnabled: boolean;
    allowPrivateChatAssist: boolean;
    allowTrainingConsent: boolean;
    voiceName: string;
    planTier: string;
  };
  usage: {
    usedToday: number;
    dailyLimit: number;
    planTier: string;
    limitsByPlan: { free: number; plus: number; pro: number };
  };
}

type StudioKind = 'message' | 'caption' | 'story' | 'channel_post' | 'poll' | 'announcement' | 'ideas';

export function NovaAIView({ language, initialPrompt }: NovaAIViewProps) {
  const isFa = language === 'fa';
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [historyQuery, setHistoryQuery] = useState('');
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const [attachment, setAttachment] = useState<{ url: string; mimeType: string; fileName: string } | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState('');
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [speakingId, setSpeakingId] = useState<number | null>(null);

  const [panelTab, setPanelTab] = useState<'chat' | 'studio' | 'memory' | 'prefs'>('chat');
  const [aiState, setAiState] = useState<AiSettingsState | null>(null);
  const [memories, setMemories] = useState<AiMemory[]>([]);
  const [newMemory, setNewMemory] = useState('');

  // Studio generator state
  const [studioKind, setStudioKind] = useState<StudioKind>('channel_post');
  const [studioTopic, setStudioTopic] = useState('');
  const [studioLang, setStudioLang] = useState(isFa ? 'Persian' : 'auto');
  const [studioOutput, setStudioOutput] = useState('');
  const [studioBusy, setStudioBusy] = useState(false);
  const [studioCopied, setStudioCopied] = useState(false);

  // Voice recording for STT / voice chat
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showMobileHistory, setShowMobileHistory] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedMimeRef = useRef<string>('audio/mp4');
  const audioChunksRef = useRef<Blob[]>([]);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  async function loadSettings() {
    try {
      const data = await apiFetch<AiSettingsState>('/api/ai/settings');
      setAiState(data);
    } catch {
      // ignore
    }
  }

  async function loadConversations() {
    try {
      const data = await apiFetch<{ conversations: AiConversation[] }>(
        `/api/ai/conversations?q=${encodeURIComponent(historyQuery)}`,
      );
      setConversations(data.conversations);
    } catch {
      // ignore
    }
  }

  async function loadMemories() {
    try {
      const data = await apiFetch<{ memories: AiMemory[] }>('/api/ai/memories');
      setMemories(data.memories);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadSettings();
    void loadMemories();
  }, []);

  useEffect(() => {
    void loadConversations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyQuery]);

  useEffect(() => {
    if (!activeConvId) {
      setMessages([]);
      return;
    }
    void apiFetch<{ messages: AiMessage[] }>(`/api/ai/conversations/${activeConvId}/messages`)
      .then((d) => setMessages(d.messages))
      .catch(() => {});
  }, [activeConvId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streaming]);

  async function streamPrompt(textToSend: string, options?: { replaceLastAssistant?: boolean }) {
    if (streaming) return;
    const attached = options?.replaceLastAssistant ? null : attachment;
    if (!textToSend.trim() && !attached) return;

    setError('');
    setStreaming(true);

    const tempAssistantId = -Date.now();
    if (options?.replaceLastAssistant) {
      setMessages((prev) => {
        const trimmed = prev[prev.length - 1]?.role === 'assistant' ? prev.slice(0, -1) : prev;
        return [...trimmed, { id: tempAssistantId, role: 'assistant', content: '' }];
      });
    } else {
      setMessages((prev) => [
        ...prev,
        {
          id: tempAssistantId - 1,
          role: 'user',
          content: textToSend,
          attachmentUrl: attached?.url,
          attachmentMime: attached?.mimeType,
          attachmentName: attached?.fileName,
        },
        { id: tempAssistantId, role: 'assistant', content: '' },
      ]);
      setPrompt('');
      setAttachment(null);
    }

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const token = getAuthToken();
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch('/api/ai/chat/stream', {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          conversationId: activeConvId ?? undefined,
          prompt: textToSend,
          attachment: attached ?? undefined,
          replaceLastAssistant: options?.replaceLastAssistant,
        }),
      });

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `AI request failed (${res.status})`);
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('Streaming unavailable.');

      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';

        for (const rawEvent of events) {
          const line = rawEvent.trim();
          if (!line.startsWith('data:')) continue;
          const payload = JSON.parse(line.slice(5).trim()) as {
            type: string;
            text?: string;
            error?: string;
            conversationId?: number;
            message?: AiMessage | null;
          };

          if (payload.type === 'meta' && payload.conversationId && !activeConvId) {
            setActiveConvId(payload.conversationId);
          } else if (payload.type === 'delta' && payload.text) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === tempAssistantId ? { ...m, content: m.content + payload.text } : m,
              ),
            );
          } else if (payload.type === 'error') {
            setError(payload.error || 'AI error occurred.');
          } else if (payload.type === 'done' && payload.message) {
            setMessages((prev) =>
              prev.map((m) => (m.id === tempAssistantId ? payload.message! : m)),
            );
          }
        }
      }

      void loadConversations();
      void loadSettings();
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Streaming failed.');
        setMessages((prev) => prev.filter((m) => m.id !== tempAssistantId || m.content.trim().length > 0));
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }

  function handleStopGeneration() {
    abortRef.current?.abort();
    setStreaming(false);
  }

  async function handleFileSelect(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setError('');
    try {
      const uploaded = await uploadFile(file);
      setAttachment({ url: uploaded.url, mimeType: uploaded.mimeType, fileName: uploaded.fileName });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function toggleVoicePrompt() {
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError(
        isFa
          ? 'ضبط صدا در این مرورگر پشتیبانی نمی‌شود.'
          : 'Voice recording is not supported in this browser.',
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const { recorder: mr, mimeType } = createCrossBrowserAudioRecorder(stream);
      recordedMimeRef.current = mimeType;
      audioChunksRef.current = [];
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      mr.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        if (audioChunksRef.current.length === 0) return;
        setTranscribing(true);
        try {
          const { file, mimeType: normalizedMime } = buildRecordedAudioFile(
            audioChunksRef.current,
            recordedMimeRef.current,
            'nova-voice',
          );
          const uploaded = await uploadFile(file);
          const data = await apiFetch<{ transcript: string }>('/api/ai/transcribe', {
            method: 'POST',
            body: JSON.stringify({ url: uploaded.url, mimeType: normalizedMime }),
          });
          if (data.transcript) {
            setPrompt((p) => (p ? `${p} ${data.transcript}` : data.transcript));
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Voice transcription failed.');
        } finally {
          setTranscribing(false);
        }
      };
      mr.start();
      recorderRef.current = mr;
      setRecording(true);
    } catch {
      setError(isFa ? 'دسترسی به میکروفون لازم است.' : 'Microphone permission is required for voice input.');
    }
  }

  async function handleSpeak(msg: AiMessage) {
    if (speakingId === msg.id) {
      audioPlayerRef.current?.pause();
      setSpeakingId(null);
      return;
    }
    setSpeakingId(msg.id);
    setError('');
    try {
      const data = await apiFetch<{ mimeType: string; audioBase64: string }>('/api/ai/tts', {
        method: 'POST',
        body: JSON.stringify({ text: msg.content.slice(0, 1500) }),
      });
      const audio = new Audio(`data:${data.mimeType};base64,${data.audioBase64}`);
      audioPlayerRef.current = audio;
      audio.onended = () => setSpeakingId(null);
      audio.onerror = () => setSpeakingId(null);
      await audio.play();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Speech synthesis failed.');
      setSpeakingId(null);
    }
  }

  async function handleGenerateStudio(e: FormEvent) {
    e.preventDefault();
    if (!studioTopic.trim()) return;
    setStudioBusy(true);
    setError('');
    try {
      const data = await apiFetch<{ content: string }>('/api/ai/generate', {
        method: 'POST',
        body: JSON.stringify({ kind: studioKind, topic: studioTopic.trim(), language: studioLang }),
      });
      setStudioOutput(data.content);
      void loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Generation failed.');
    } finally {
      setStudioBusy(false);
    }
  }

  async function handleUpdatePref(patch: Record<string, unknown>) {
    try {
      await apiFetch('/api/ai/settings', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      void loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update AI preference.');
    }
  }

  const starterPrompts = isFa
    ? [
        'یک پست حرفه‌ای برای کانال معرفی محصول جدید بنویس',
        'این متن را به انگلیسی روان ترجمه کن: فردا ساعت ۱۰ جلسه داریم',
        '۵ ایده خلاقانه برای افزایش تعامل گروه طراحی پیشنهاد بده',
        'یک نظرسنجی کوتاه برای انتخاب زمان جلسه تیمی بساز',
      ]
    : [
        'Draft a crisp announcement for our upcoming release channel post',
        'Translate to natural Persian: Looking forward to meeting you tomorrow',
        'Suggest 5 engaging discussion ideas for a product design group',
        'Create a quick team poll to pick our Friday workshop time',
      ];

  const usagePct = aiState
    ? Math.min(100, Math.round((aiState.usage.usedToday / Math.max(1, aiState.usage.dailyLimit)) * 100))
    : 0;

  return (
    <div className="flex-1 flex min-h-0 h-full overflow-hidden bg-white dark:bg-[#0B1117] relative">
      {/* Mobile backdrop for History Drawer */}
      {showMobileHistory && (
        <div
          className="fixed inset-0 z-30 bg-black/45 lg:hidden"
          onClick={() => setShowMobileHistory(false)}
          aria-hidden="true"
        />
      )}

      {/* Left History Sidebar (overlay drawer on mobile/tablet, static on desktop) */}
      <aside
        className={`${
          showMobileHistory ? 'flex fixed inset-y-0 start-0 z-40 shadow-2xl' : 'hidden'
        } lg:flex lg:static lg:shadow-none w-72 max-w-[85vw] flex-col border-e border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0F161E] shrink-0 pt-safe pb-safe`}
      >
        <div className="p-4 space-y-3 border-b border-slate-200/80 dark:border-slate-800">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--nova-accent)]" />
              <h2 className="text-sm font-semibold tracking-tight">Nova AI</h2>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setActiveConvId(null);
                  setMessages([]);
                  setPanelTab('chat');
                  setShowMobileHistory(false);
                }}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800"
                title={isFa ? 'گفتگوی جدید' : 'New AI chat'}
              >
                <Plus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setShowMobileHistory(false)}
                className="lg:hidden p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
                aria-label="Close history"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={historyQuery}
              onChange={(e) => setHistoryQuery(e.target.value)}
              placeholder={isFa ? 'جستجوی تاریخچه...' : 'Search history...'}
              className="w-full h-9 ps-8 pe-2.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {conversations.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-8">
              {isFa ? 'تاریخچه‌ای ثبت نشده' : 'No saved chats yet'}
            </p>
          ) : (
            conversations.map((c) => (
              <div
                key={c.id}
                className={`group flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs cursor-pointer ${
                  activeConvId === c.id
                    ? 'bg-[var(--nova-accent-soft)] text-[var(--nova-accent)] font-medium'
                    : 'hover:bg-slate-200/60 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300'
                }`}
                onClick={() => {
                  setActiveConvId(c.id);
                  setPanelTab('chat');
                  setShowMobileHistory(false);
                }}
              >
                <span className="truncate flex-1">{c.title}</span>
                <button
                  type="button"
                  onClick={async (ev) => {
                    ev.stopPropagation();
                    await apiFetch(`/api/ai/conversations/${c.id}`, { method: 'DELETE' });
                    if (activeConvId === c.id) setActiveConvId(null);
                    void loadConversations();
                  }}
                  className="opacity-100 lg:opacity-0 lg:group-hover:opacity-100 p-1 text-slate-400 hover:text-rose-500 shrink-0"
                  aria-label="Delete conversation"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>

        {/* Daily Usage Meter */}
        {aiState && (
          <div className="p-4 border-t border-slate-200/80 dark:border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span className="capitalize">{aiState.usage.planTier} plan</span>
              <span className="font-mono-num">
                {aiState.usage.usedToday}/{aiState.usage.dailyLimit}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-[var(--nova-accent)] transition-all"
                style={{ width: `${usagePct}%` }}
              />
            </div>
          </div>
        )}
      </aside>

      {/* Main Nova AI Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top bar */}
        <header className="min-h-14 pt-safe px-3 sm:px-6 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] flex items-center justify-between gap-2 sm:gap-4 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setShowMobileHistory(true)}
              className="lg:hidden p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              aria-label={isFa ? 'تاریخچه گفتگوها' : 'Open history'}
            >
              <History className="w-4 h-4" />
            </button>
            <div className="w-8 h-8 rounded-lg bg-[var(--nova-accent-soft)] text-[var(--nova-accent)] hidden sm:flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold leading-tight truncate">Nova AI</h1>
              <p className="text-[10px] sm:text-[11px] text-slate-500 font-mono-num truncate">
                {aiState?.activeModel || 'gemini-helium'}
                <span aria-hidden="true" className="hidden sm:inline"> · </span>
                <span className="hidden sm:inline">{isFa ? 'فارسی · English · العربية' : 'Multilingual'}</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg overflow-x-auto no-scrollbar shrink-0">
            {[
              { id: 'chat', label: isFa ? 'گفتگو' : 'Chat', icon: Sparkles },
              { id: 'studio', label: isFa ? 'تولید محتوا' : 'Studio', icon: Wand2 },
              { id: 'memory', label: isFa ? 'حافظه' : 'Memory', icon: Brain },
              { id: 'prefs', label: isFa ? 'تنظیمات' : 'Preferences', icon: SlidersHorizontal },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setPanelTab(item.id as typeof panelTab)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 sm:py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                    panelTab === item.id
                      ? 'bg-white dark:bg-[#131B24] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{item.label}</span>
                </button>
              );
            })}
          </div>
        </header>

        {error && (
          <div className="px-4 py-2.5 bg-rose-50 dark:bg-rose-950/50 border-b border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
            <span>{error}</span>
            <button type="button" onClick={() => setError('')}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* TAB: CHAT */}
        {panelTab === 'chat' && (
          <>
            <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
              <div className="max-w-3xl mx-auto space-y-5">
                {messages.length === 0 ? (
                  <div className="py-10 sm:py-16 space-y-8 text-center">
                    <div className="space-y-2">
                      <div className="w-12 h-12 mx-auto rounded-2xl bg-[var(--nova-accent-soft)] text-[var(--nova-accent)] flex items-center justify-center">
                        <Sparkles className="w-6 h-6" />
                      </div>
                      <h2 className="text-2xl font-semibold tracking-tight [text-wrap:balance]">
                        {isFa ? 'چطور می‌توانم کمکتان کنم؟' : 'How can Nova AI help today?'}
                      </h2>
                      <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                        {isFa
                          ? 'پاسخ‌دهی زنده، تحلیل تصویر و PDF، تبدیل صدا به متن، ترجمه و نگارش حرفه‌ای به فارسی، انگلیسی و عربی.'
                          : 'Ask anything, analyze images or PDFs, transcribe voice notes, translate, summarize, and draft content.'}
                      </p>
                    </div>
                    <div className="grid sm:grid-cols-2 gap-3 text-start">
                      {starterPrompts.map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => void streamPrompt(p)}
                          className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-[var(--nova-accent)]/60 bg-slate-50/50 dark:bg-[#131B24] text-xs leading-relaxed text-slate-700 dark:text-slate-300 transition-colors"
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  messages.map((m, idx) => {
                    const isUser = m.role === 'user';
                    const isLastAssistant = !isUser && idx === messages.length - 1;
                    return (
                      <div
                        key={m.id}
                        className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} gap-1.5`}
                      >
                        <div
                          className={`max-w-[88%] sm:max-w-[80%] rounded-2xl px-4 py-3 text-[14px] leading-relaxed ${
                            isUser
                              ? 'bg-[var(--nova-bubble-out)] text-white rounded-ee-sm'
                              : 'bg-slate-50 dark:bg-[#131B24] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800 rounded-es-sm'
                          }`}
                        >
                          {m.attachmentUrl && (
                            <div className="mb-2 flex items-center gap-2 text-xs opacity-90">
                              {m.attachmentMime?.startsWith('image/') ? (
                                <img
                                  src={m.attachmentUrl}
                                  alt={m.attachmentName || 'Attachment'}
                                  referrerPolicy="no-referrer"
                                  className="max-h-48 rounded-lg object-cover"
                                />
                              ) : (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-white/15">
                                  <FileText className="w-3.5 h-3.5" /> {m.attachmentName}
                                </span>
                              )}
                            </div>
                          )}
                          <p className="whitespace-pre-wrap break-words">
                            {m.content}
                            {isLastAssistant && streaming && (
                              <span className="inline-block w-1.5 h-4 ms-1 bg-[var(--nova-accent)] animate-pulse align-middle rounded-xs" />
                            )}
                          </p>
                        </div>

                        {!isUser && m.content && !(isLastAssistant && streaming) && (
                          <div className="flex items-center gap-1 text-[11px] text-slate-400">
                            <button
                              type="button"
                                onClick={() => {
                                void copyText(m.content);
                                setCopiedId(m.id);
                                setTimeout(() => setCopiedId(null), 1500);
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200"
                            >
                              {copiedId === m.id ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                              <span>{copiedId === m.id ? 'Copied' : 'Copy'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSpeak(m)}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 ${
                                speakingId === m.id ? 'text-[var(--nova-accent)]' : ''
                              }`}
                            >
                              <Volume2 className="w-3 h-3" />
                              <span>{speakingId === m.id ? 'Stop' : 'Speak'}</span>
                            </button>
                            {isLastAssistant && (
                              <button
                                type="button"
                                onClick={() => {
                                  const lastUser = [...messages].reverse().find((x) => x.role === 'user');
                                  if (lastUser) void streamPrompt(lastUser.content, { replaceLastAssistant: true });
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200"
                              >
                                <RefreshCw className="w-3 h-3" />
                                <span>Regenerate</span>
                              </button>
                            )}
                            {m.createdAt && (
                              <span className="font-mono-num px-1">{formatShortTime(m.createdAt)}</span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                <div ref={bottomRef} />
              </div>
            </div>

            {/* Composer */}
            <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B24] px-2.5 sm:px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shrink-0">
              <div className="max-w-3xl mx-auto space-y-2">
                {attachment && (
                  <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs">
                    <FileText className="w-3.5 h-3.5 text-[var(--nova-accent)]" />
                    <span className="truncate max-w-[220px]">{attachment.fileName}</span>
                    <button type="button" onClick={() => setAttachment(null)}>
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void streamPrompt(prompt);
                  }}
                  className="flex items-center gap-2"
                >
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    title="Attach image or PDF"
                    className="p-2.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 disabled:opacity-50"
                  >
                    <Paperclip className="w-4 h-4" />
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*,application/pdf,text/plain"
                    className="hidden"
                    onChange={(e) => {
                      void handleFileSelect(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={transcribing}
                    onClick={() => void toggleVoicePrompt()}
                    title="Voice input (Speech to Text)"
                    className={`p-2.5 rounded-lg shrink-0 transition-colors ${
                      recording
                        ? 'bg-rose-600 text-white'
                        : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {recording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                  <input
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder={
                      transcribing
                        ? isFa ? 'در حال تبدیل صدا به متن...' : 'Transcribing voice...'
                        : isFa ? 'از نوا هوش مصنوعی بپرسید...' : 'Message Nova AI...'
                    }
                    className="flex-1 min-w-0 h-11 px-3 sm:px-4 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1117] focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40"
                  />
                  {streaming ? (
                    <button
                      type="button"
                      onClick={handleStopGeneration}
                      className="h-11 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
                    >
                      <Square className="w-3.5 h-3.5" />
                      <span>{isFa ? 'توقف' : 'Stop'}</span>
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={!prompt.trim() && !attachment}
                      className="h-11 px-4 rounded-xl bg-[var(--nova-accent)] hover:bg-[var(--nova-accent-hover)] text-white inline-flex items-center justify-center shrink-0 disabled:opacity-50"
                    >
                      <Send className="w-4 h-4" />
                    </button>
                  )}
                </form>
              </div>
            </footer>
          </>
        )}

        {/* TAB: CONTENT STUDIO */}
        {panelTab === 'studio' && (
          <div className="flex-1 overflow-y-auto p-4 sm:p-8 pb-safe">
            <div className="max-w-3xl mx-auto space-y-6">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold">{isFa ? 'استودیو تولید محتوای نوا' : 'Content Studio'}</h2>
                <p className="text-xs text-slate-500">
                  {isFa
                    ? 'پیام، کپشن، استوری، پست کانال، نظرسنجی، اطلاعیه و ایده تولید کنید.'
                    : 'Generate messages, captions, stories, channel posts, polls, announcements, and ideas.'}
                </p>
              </div>

              <form onSubmit={handleGenerateStudio} className="space-y-4 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'message', label: 'Message' },
                      { id: 'caption', label: 'Caption' },
                      { id: 'story', label: 'Story' },
                      { id: 'channel_post', label: 'Channel Post' },
                      { id: 'poll', label: 'Poll' },
                      { id: 'announcement', label: 'Announcement' },
                      { id: 'ideas', label: 'Ideas' },
                    ] as { id: StudioKind; label: string }[]
                  ).map((k) => (
                    <button
                      key={k.id}
                      type="button"
                      onClick={() => setStudioKind(k.id)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                        studioKind === k.id
                          ? 'bg-[var(--nova-accent)] text-white border-transparent'
                          : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {k.label}
                    </button>
                  ))}
                </div>

                <textarea
                  rows={3}
                  required
                  value={studioTopic}
                  onChange={(e) => setStudioTopic(e.target.value)}
                  placeholder={isFa ? 'موضوع یا جزئیات مورد نظر را بنویسید...' : 'Describe the topic, audience, or key points...'}
                  className="w-full p-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40"
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs">
                    <Languages className="w-4 h-4 text-slate-400" />
                    <select
                      value={studioLang}
                      onChange={(e) => setStudioLang(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1117]"
                    >
                      <option value="auto">Auto language</option>
                      <option value="Persian">فارسی (Persian)</option>
                      <option value="English">English</option>
                      <option value="Arabic">العربية (Arabic)</option>
                      <option value="Turkish">Türkçe</option>
                      <option value="French">Français</option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={studioBusy}
                    className="px-5 py-2 text-xs font-medium rounded-lg bg-[var(--nova-accent)] text-white disabled:opacity-60 inline-flex items-center gap-2"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    {studioBusy ? 'Generating...' : 'Generate'}
                  </button>
                </div>
              </form>

              {studioOutput && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 bg-slate-50/50 dark:bg-[#131B24]">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-500">Generated draft</span>
                    <button
                      type="button"
                      onClick={() => {
                        void copyText(studioOutput);
                        setStudioCopied(true);
                        setTimeout(() => setStudioCopied(false), 1500);
                      }}
                      className="inline-flex items-center gap-1 text-xs text-[var(--nova-accent)]"
                    >
                      {studioCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {studioCopied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <p className="text-sm whitespace-pre-wrap leading-relaxed">{studioOutput}</p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB: MEMORY */}
        {panelTab === 'memory' && (
          <div className="flex-1 overflow-y-auto p-4 sm:p-8 pb-safe">
            <div className="max-w-2xl mx-auto space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
                <div>
                  <h2 className="text-lg font-semibold">{isFa ? 'حافظه کاربر' : 'Controlled Memory'}</h2>
                  <p className="text-xs text-slate-500">
                    {isFa
                      ? 'فقط نکاتی که خودتان اضافه می‌کنید برای شخصی‌سازی پاسخ‌ها استفاده می‌شوند.'
                      : 'Notes you explicitly save here guide Nova AI across chats. Delete them anytime.'}
                  </p>
                </div>
                {aiState && (
                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={aiState.settings.memoryEnabled}
                      onChange={(e) => void handleUpdatePref({ memoryEnabled: e.target.checked })}
                      className="accent-[var(--nova-accent)] w-4 h-4"
                    />
                    <span>Enabled</span>
                  </label>
                )}
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newMemory.trim()) return;
                  await apiFetch('/api/ai/memories', {
                    method: 'POST',
                    body: JSON.stringify({ content: newMemory.trim() }),
                  });
                  setNewMemory('');
                  void loadMemories();
                }}
                className="flex gap-2"
              >
                <input
                  value={newMemory}
                  onChange={(e) => setNewMemory(e.target.value)}
                  placeholder={isFa ? 'مثلاً: همیشه پاسخ‌ها را کوتاه و رسمی بنویس' : 'e.g. I prefer concise technical replies in Persian'}
                  className="flex-1 h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent"
                />
                <button type="submit" className="px-4 h-10 text-xs font-medium rounded-lg bg-[var(--nova-accent)] text-white">
                  Save
                </button>
              </form>

              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                {memories.length === 0 ? (
                  <p className="p-6 text-xs text-slate-500 text-center">No saved memory notes yet.</p>
                ) : (
                  memories.map((m) => (
                    <div key={m.id} className="p-4 flex items-center justify-between gap-3">
                      <p className="text-sm">{m.content}</p>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/ai/memories/${m.id}`, { method: 'DELETE' });
                          void loadMemories();
                        }}
                        className="p-1.5 text-slate-400 hover:text-rose-500"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB: PREFERENCES & QUOTA */}
        {panelTab === 'prefs' && aiState && (
          <div className="flex-1 overflow-y-auto p-4 sm:p-8 pb-safe">
            <div className="max-w-2xl mx-auto space-y-6">
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                <h2 className="text-base font-semibold">Nova AI Preferences</h2>

                <label className="flex items-center justify-between text-sm">
                  <span>Enable Nova AI for my account</span>
                  <input
                    type="checkbox"
                    checked={aiState.settings.enabled}
                    onChange={(e) => void handleUpdatePref({ enabled: e.target.checked })}
                    className="accent-[var(--nova-accent)] w-4 h-4"
                  />
                </label>

                <label className="flex items-center justify-between text-sm">
                  <span>Allow AI tools inside private & group chats</span>
                  <input
                    type="checkbox"
                    checked={aiState.settings.allowPrivateChatAssist}
                    onChange={(e) => void handleUpdatePref({ allowPrivateChatAssist: e.target.checked })}
                    className="accent-[var(--nova-accent)] w-4 h-4"
                  />
                </label>

                <label className="flex items-center justify-between text-sm">
                  <span>Allow using my AI chats for model improvement</span>
                  <input
                    type="checkbox"
                    checked={aiState.settings.allowTrainingConsent}
                    onChange={(e) => void handleUpdatePref({ allowTrainingConsent: e.target.checked })}
                    className="accent-[var(--nova-accent)] w-4 h-4"
                  />
                </label>

                <div className="grid sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <label className="space-y-1 text-xs">
                    <span className="text-slate-500">Default language</span>
                    <select
                      value={aiState.settings.preferredLanguage}
                      onChange={(e) => void handleUpdatePref({ preferredLanguage: e.target.value })}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1117]"
                    >
                      <option value="auto">Auto</option>
                      <option value="fa">فارسی (Persian)</option>
                      <option value="en">English</option>
                      <option value="ar">العربية (Arabic)</option>
                      <option value="tr">Türkçe</option>
                      <option value="fr">Français</option>
                      <option value="de">Deutsch</option>
                    </select>
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="text-slate-500">Response style</span>
                    <select
                      value={aiState.settings.responseStyle}
                      onChange={(e) => void handleUpdatePref({ responseStyle: e.target.value })}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1117]"
                    >
                      <option value="balanced">Balanced</option>
                      <option value="concise">Concise</option>
                      <option value="detailed">Detailed</option>
                      <option value="friendly">Friendly</option>
                      <option value="professional">Professional</option>
                      <option value="creative">Creative</option>
                    </select>
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="text-slate-500">TTS Voice</span>
                    <select
                      value={aiState.settings.voiceName}
                      onChange={(e) => void handleUpdatePref({ voiceName: e.target.value })}
                      className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1117]"
                    >
                      <option value="Kore">Kore</option>
                      <option value="Puck">Puck</option>
                      <option value="Charon">Charon</option>
                      <option value="Fenrir">Fenrir</option>
                      <option value="Zephyr">Zephyr</option>
                    </select>
                  </label>
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
                <h3 className="text-sm font-semibold">Usage & Plans</h3>
                <div className="grid sm:grid-cols-3 gap-3 text-xs">
                  {(['free', 'plus', 'pro'] as const).map((tier) => (
                    <div
                      key={tier}
                      className={`p-3.5 rounded-lg border ${
                        aiState.usage.planTier === tier
                          ? 'border-[var(--nova-accent)] bg-[var(--nova-accent-soft)]'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <p className="font-semibold capitalize">{tier}</p>
                      <p className="font-mono-num text-slate-500 pt-1">
                        {aiState.usage.limitsByPlan[tier]} requests / day
                      </p>
                      {aiState.usage.planTier === tier && (
                        <p className="text-[11px] text-[var(--nova-accent)] pt-1 font-medium">Current plan</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
