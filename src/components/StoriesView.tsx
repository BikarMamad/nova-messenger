import { useEffect, useState, type FormEvent } from 'react';
import { Eye, Plus, Trash2, X, ImagePlus, Send } from 'lucide-react';
import { Avatar } from './Avatar.tsx';
import { apiFetch, formatShortTime, uploadFile } from '../lib/api.ts';
import type { Language, StoryItem, UserSummary } from '../types.ts';
import { getDict } from '../i18n.ts';

interface StoriesViewProps {
  currentUser: UserSummary;
  language: Language;
  stories: StoryItem[];
  onRefresh: () => void;
  onReplyStory: (story: StoryItem, text: string) => Promise<void>;
}

const STORY_COLORS = ['#0F172A', '#0369A1', '#0F766E', '#3730A3', '#9F1239', '#78350F'];
const QUICK_REACTIONS = ['❤️', '🔥', '👍', '👏', '😮'];

export function StoriesView({
  currentUser,
  language,
  stories,
  onRefresh,
  onReplyStory,
}: StoriesViewProps) {
  const t = getDict(language);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [mediaType, setMediaType] = useState<'text' | 'image' | 'video'>('text');
  const [caption, setCaption] = useState('');
  const [bgColor, setBgColor] = useState(STORY_COLORS[0]);
  const [privacy, setPrivacy] = useState<'everyone' | 'contacts'>('everyone');
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [viewers, setViewers] = useState<{ viewerId: number; displayName: string; username: string; reaction: string | null; viewedAt: string }[]>([]);
  const [showViewers, setShowViewers] = useState(false);
  const [error, setError] = useState('');

  const activeStory = viewerIndex !== null ? stories[viewerIndex] : null;

  useEffect(() => {
    if (!activeStory) return;
    void apiFetch(`/api/stories/${activeStory.id}/view`, { method: 'POST', body: JSON.stringify({}) }).catch(() => {});
    setShowViewers(false);
    setViewers([]);
  }, [activeStory?.id]);

  async function handleFileSelect(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setError('');
    try {
      const uploaded = await uploadFile(file);
      setMediaUrl(uploaded.url);
      setMediaType(file.type.startsWith('video/') ? 'video' : 'image');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function handlePublish(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (mediaType === 'text' && !caption.trim()) {
      setError('Write a caption for your story.');
      return;
    }
    if ((mediaType === 'image' || mediaType === 'video') && !mediaUrl) {
      setError('Upload a file first.');
      return;
    }
    try {
      await apiFetch('/api/stories', {
        method: 'POST',
        body: JSON.stringify({ mediaType, mediaUrl, caption: caption.trim(), bgColor, privacy }),
      });
      setCreateOpen(false);
      setCaption('');
      setMediaUrl(null);
      setMediaType('text');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish story.');
    }
  }

  async function handleReact(emoji: string) {
    if (!activeStory) return;
    await apiFetch(`/api/stories/${activeStory.id}/view`, {
      method: 'POST',
      body: JSON.stringify({ reaction: emoji }),
    });
    onRefresh();
  }

  async function handleLoadViewers() {
    if (!activeStory) return;
    const data = await apiFetch<{ viewers: typeof viewers }>(`/api/stories/${activeStory.id}/viewers`);
    setViewers(data.viewers);
    setShowViewers(true);
  }

  async function handleDeleteStory() {
    if (!activeStory) return;
    await apiFetch(`/api/stories/${activeStory.id}`, { method: 'DELETE' });
    setViewerIndex(null);
    onRefresh();
  }

  async function handleReplySubmit(e: FormEvent) {
    e.preventDefault();
    if (!activeStory || !replyText.trim()) return;
    await onReplyStory(activeStory, replyText.trim());
    setReplyText('');
    setViewerIndex(null);
  }

  return (
    <div className="flex-1 flex flex-col bg-white dark:bg-[#0B1117] overflow-y-auto p-4 pt-safe sm:p-8 min-w-0">
      <div className="max-w-4xl w-full mx-auto space-y-6">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight">{t.stories}</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {language === 'fa' ? 'محتوای موقت ۲۴ ساعته' : '24-hour updates with privacy controls'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium text-white rounded-lg bg-[var(--nova-accent)] hover:bg-[var(--nova-accent-hover)] transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>{t.newStory}</span>
          </button>
        </div>

        {stories.length === 0 ? (
          <div className="py-20 text-center space-y-3 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
            <p className="text-sm text-slate-500 dark:text-slate-400">{t.noStories}</p>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {t.newStory}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
            {stories.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setViewerIndex(idx)}
                className="group relative aspect-[3/4] rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 text-start flex flex-col justify-between transition-transform hover:scale-[1.01]"
                style={{ backgroundColor: s.bgColor || '#0F172A' }}
              >
                {s.mediaType === 'image' && s.mediaUrl && (
                  <img
                    src={s.mediaUrl}
                    alt={s.caption || 'Story'}
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                )}
                {s.mediaType === 'video' && s.mediaUrl && (
                  <video src={s.mediaUrl} muted playsInline preload="metadata" className="absolute inset-0 w-full h-full object-cover" />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/15 to-black/40" />

                <div className="relative z-10 p-3 flex items-center gap-2">
                  <Avatar
                    src={s.avatarUrl}
                    name={s.displayName}
                    size="xs"
                    ring={!s.viewedByMe}
                  />
                  <div className="min-w-0 text-white">
                    <p className="text-xs font-medium truncate">{s.displayName}</p>
                    <p className="text-[10px] text-slate-300 font-mono-num">{formatShortTime(s.createdAt)}</p>
                  </div>
                </div>

                <div className="relative z-10 p-3 text-white space-y-1">
                  {s.caption && <p className="text-xs line-clamp-3 leading-snug">{s.caption}</p>}
                  <p className="text-[11px] text-slate-300 font-mono-num flex items-center gap-1">
                    <Eye className="w-3 h-3" /> {s.viewCount}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Create Story Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 pb-safe overflow-y-auto">
          <form
            onSubmit={handlePublish}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl bg-white dark:bg-[#131B24] border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">{t.newStory}</h2>
              <button type="button" onClick={() => setCreateOpen(false)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              {(['text', 'image', 'video'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setMediaType(kind)}
                  className={`flex-1 py-1.5 text-xs font-medium rounded-md capitalize transition-colors ${
                    mediaType === kind
                      ? 'bg-white dark:bg-[#131B24] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500'
                  }`}
                >
                  {kind}
                </button>
              ))}
            </div>

            {mediaType === 'text' && (
              <div className="flex items-center gap-2">
                {STORY_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setBgColor(hex)}
                    className={`w-7 h-7 rounded-full border-2 ${
                      bgColor === hex ? 'border-white ring-2 ring-[var(--nova-accent)]' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            )}

            {(mediaType === 'image' || mediaType === 'video') && (
              <label className="flex flex-col items-center justify-center gap-2 py-8 px-4 border border-dashed border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40">
                <ImagePlus className="w-6 h-6 text-slate-400" />
                <span className="text-xs text-slate-500">
                  {uploading ? 'Uploading...' : mediaUrl ? 'Media ready — click to replace' : `Select ${mediaType} file`}
                </span>
                <input
                  type="file"
                  accept={mediaType === 'image' ? 'image/*' : 'video/*'}
                  className="hidden"
                  onChange={(e) => void handleFileSelect(e.target.files?.[0])}
                />
              </label>
            )}

            <textarea
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              rows={3}
              placeholder={language === 'fa' ? 'متن استوری را بنویسید...' : 'Write a caption...'}
              className="w-full p-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40"
            />

            <div className="flex items-center justify-between gap-2 text-xs">
              <label className="text-slate-500">{t.privacy}</label>
              <select
                value={privacy}
                onChange={(e) => setPrivacy(e.target.value as 'everyone' | 'contacts')}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B1117]"
              >
                <option value="everyone">Everyone</option>
                <option value="contacts">Contacts only</option>
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={uploading}
                className="px-4 py-2 text-xs font-medium text-white rounded-lg bg-[var(--nova-accent)] hover:bg-[var(--nova-accent-hover)] disabled:opacity-50"
              >
                {t.create}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Fullscreen Story Viewer */}
      {activeStory && viewerIndex !== null && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-2 pt-safe pb-safe sm:p-4">
          <div
            className="relative w-full max-w-sm h-[88dvh] max-h-[820px] rounded-2xl overflow-hidden flex flex-col justify-between shadow-2xl"
            style={{ backgroundColor: activeStory.bgColor || '#0F172A' }}
          >
            {activeStory.mediaType === 'image' && activeStory.mediaUrl && (
              <img src={activeStory.mediaUrl} alt="" referrerPolicy="no-referrer" className="absolute inset-0 w-full h-full object-cover" />
            )}
            {activeStory.mediaType === 'video' && activeStory.mediaUrl && (
              <video src={activeStory.mediaUrl} controls autoPlay playsInline className="absolute inset-0 w-full h-full object-cover" />
            )}
            <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-transparent to-black/80 pointer-events-none" />

            <div className="relative z-10 p-4 flex items-center justify-between text-white">
              <div className="flex items-center gap-2.5">
                <Avatar src={activeStory.avatarUrl} name={activeStory.displayName} size="sm" />
                <div>
                  <p className="text-sm font-medium leading-tight">{activeStory.displayName}</p>
                  <p className="text-[11px] text-slate-300 font-mono-num">{formatShortTime(activeStory.createdAt)}</p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                {activeStory.userId === currentUser.id && (
                  <>
                    <button
                      type="button"
                      onClick={handleLoadViewers}
                      className="p-2 rounded-lg hover:bg-white/15 flex items-center gap-1 text-xs font-mono-num"
                    >
                      <Eye className="w-4 h-4" />
                      {activeStory.viewCount}
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteStory}
                      className="p-2 rounded-lg hover:bg-rose-600/80"
                      aria-label={t.delete}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setViewerIndex(null)}
                  className="p-2 rounded-lg hover:bg-white/15"
                  aria-label="Close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {activeStory.mediaType === 'text' && (
              <div className="relative z-10 px-6 text-center text-white text-xl font-medium leading-relaxed">
                {activeStory.caption}
              </div>
            )}

            <div className="relative z-10 p-4 space-y-3 text-white">
              {activeStory.mediaType !== 'text' && activeStory.caption && (
                <p className="text-sm leading-snug">{activeStory.caption}</p>
              )}

              {activeStory.userId !== currentUser.id && (
                <>
                  <div className="flex items-center justify-center gap-2">
                    {QUICK_REACTIONS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => void handleReact(emoji)}
                        className={`w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 transition-transform hover:scale-110 ${
                          activeStory.myReaction === emoji ? 'ring-2 ring-white' : ''
                        }`}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                  <form onSubmit={handleReplySubmit} className="flex items-center gap-2">
                    <input
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      placeholder={t.reply}
                      className="flex-1 h-9 px-3 text-xs rounded-full bg-white/15 border border-white/25 text-white placeholder:text-slate-300 focus:outline-none"
                    />
                    <button type="submit" className="w-9 h-9 rounded-full bg-[var(--nova-accent)] flex items-center justify-center">
                      <Send className="w-4 h-4" />
                    </button>
                  </form>
                </>
              )}

              {showViewers && (
                <div className="max-h-40 overflow-y-auto rounded-xl bg-black/80 p-3 space-y-2 border border-white/10">
                  <p className="text-xs text-slate-300 font-medium">Viewers ({viewers.length})</p>
                  {viewers.map((v) => (
                    <div key={v.viewerId} className="flex items-center justify-between text-xs">
                      <span>{v.displayName}</span>
                      <span className="flex items-center gap-2 text-slate-400">
                        {v.reaction && <span>{v.reaction}</span>}
                        <span className="font-mono-num">{formatShortTime(v.viewedAt)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Prev / Next arrows */}
            {viewerIndex > 0 && (
              <button
                type="button"
                onClick={() => setViewerIndex(viewerIndex - 1)}
                className="absolute start-2.5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center text-2xl leading-none"
                aria-label="Previous story"
              >
                ‹
              </button>
            )}
            {viewerIndex < stories.length - 1 && (
              <button
                type="button"
                onClick={() => setViewerIndex(viewerIndex + 1)}
                className="absolute end-2.5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center text-2xl leading-none"
                aria-label="Next story"
              >
                ›
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
