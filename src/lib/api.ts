let activeToken: string | null = null;

export function setAuthToken(token: string | null) {
  activeToken = token;
}

export function getAuthToken(): string | null {
  return activeToken;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (activeToken) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }
  if (typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, { ...options, headers });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { error: text || 'Unexpected server response' };
  }

  if (!res.ok) {
    const errMsg = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }

  return data as T;
}

export async function uploadFile(file: File): Promise<{
  fileName: string;
  mimeType: string;
  fileSize: number;
  storagePath: string;
  url: string;
}> {
  const form = new FormData();
  form.append('file', file);
  const headers = new Headers();
  if (activeToken) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }
  const res = await fetch('/api/uploads', {
    method: 'POST',
    headers,
    body: form,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { error: res.status === 413 ? 'File is too large (max 25 MB).' : text || 'Upload failed' };
  }
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `Upload failed (${res.status})`);
  }
  return data as {
    fileName: string;
    mimeType: string;
    fileSize: number;
    storagePath: string;
    url: string;
  };
}

/**
 * Picks a MediaRecorder MIME type supported by the current browser.
 * Chrome/Android prefer audio/webm; iOS Safari requires audio/mp4.
 */
export function getPreferredAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/aac',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // continue checking
    }
  }
  return '';
}

export function createCrossBrowserAudioRecorder(stream: MediaStream): {
  recorder: MediaRecorder;
  mimeType: string;
} {
  const preferred = getPreferredAudioMimeType();
  const recorder = preferred
    ? new MediaRecorder(stream, { mimeType: preferred })
    : new MediaRecorder(stream);
  return {
    recorder,
    mimeType: (recorder.mimeType || preferred || 'audio/mp4').split(';')[0].trim().toLowerCase(),
  };
}

export function buildRecordedAudioFile(
  chunks: Blob[],
  recordedMimeType: string,
  prefix = 'voice',
): { file: File; mimeType: string } {
  const cleanMime = (recordedMimeType || chunks[0]?.type || 'audio/mp4').split(';')[0].trim().toLowerCase();
  const ext = cleanMime.includes('webm')
    ? 'webm'
    : cleanMime.includes('ogg')
      ? 'ogg'
      : cleanMime.includes('aac')
        ? 'aac'
        : 'm4a';
  const normalizedMime = cleanMime === 'audio/x-m4a' ? 'audio/mp4' : cleanMime;
  const blob = new Blob(chunks, { type: normalizedMime });
  const file = new File([blob], `${prefix}-${Date.now()}.${ext}`, { type: normalizedMime });
  return { file, mimeType: normalizedMime };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for Safari/non-secure contexts
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.top = '0';
    textarea.style.left = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function formatShortTime(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
