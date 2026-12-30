import { GoogleGenAI } from '@google/genai';

export const ALLOWED_TEXT_MODELS = ['gemini-helium', 'gemini-3.5-flash-lite'] as const;
export const ALLOWED_TRANSCRIBE_MODELS = ['gemini-3.5-transcribe'] as const;
export const ALLOWED_TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'] as const;
export const ALLOWED_VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'] as const;

export const ai = new GoogleGenAI({
  apiKey: process.env['GEMINI_API_KEY'],
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export const audioAi = new GoogleGenAI({
  apiKey: process.env['GEMINI_API_KEY'],
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export function isGeminiConfigured(): boolean {
  return Boolean(process.env['GEMINI_API_KEY'] && process.env['GEMINI_API_KEY'].trim().length > 0);
}

export function formatGeminiError(error: unknown): { status: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  if (/API_KEY_INVALID|API key not valid/i.test(raw) || /GEMINI_API_KEY/i.test(raw)) {
    return {
      status: 400,
      message: 'The server AI API key is missing or invalid. Please check Settings > Secrets.',
    };
  }
  if (/PERMISSION_DENIED|403/.test(raw)) {
    return {
      status: 403,
      message: 'Permission denied by the AI service. Please verify your API key in Settings > Secrets.',
    };
  }
  if (/RESOURCE_EXHAUSTED|429|quota/i.test(raw)) {
    return {
      status: 429,
      message: 'AI rate limit or quota reached. Please wait a moment and try again.',
    };
  }
  return {
    status: 502,
    message: raw.slice(0, 260) || 'AI service request failed.',
  };
}
