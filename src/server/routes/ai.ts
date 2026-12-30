import fs from 'node:fs';
import { Router } from 'express';
import { z } from 'zod';
import { and, desc, eq, gt, ilike, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  aiConversations,
  aiGlobalSettings,
  aiMemories,
  aiMessages,
  aiUsageLogs,
  aiUserSettings,
  conversationMembers,
  messages,
  profiles,
  users,
} from '../../db/schema.ts';
import {
  ai,
  ALLOWED_TEXT_MODELS,
  ALLOWED_TRANSCRIBE_MODELS,
  ALLOWED_TTS_MODELS,
  ALLOWED_VOICES,
  audioAi,
  formatGeminiError,
  isGeminiConfigured,
} from '../../lib/gemini.ts';
import { logAudit, requireAdmin, requireAuth, type AuthRequest } from '../auth.ts';
import { resolveSafeUploadPath } from '../uploads.ts';

export const aiRouter = Router();
aiRouter.use(requireAuth);

async function getGlobalConfig() {
  const rows = await db.select().from(aiGlobalSettings).limit(1);
  if (rows[0]) return rows[0];
  const [created] = await db.insert(aiGlobalSettings).values({}).returning();
  return created;
}

async function getUserConfig(userId: number) {
  const rows = await db.select().from(aiUserSettings).where(eq(aiUserSettings.userId, userId)).limit(1);
  if (rows[0]) return rows[0];
  const [created] = await db.insert(aiUserSettings).values({ userId }).returning();
  return created;
}

async function getDailyUsageCount(userId: number): Promise<number> {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const res = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(aiUsageLogs)
    .where(and(eq(aiUsageLogs.userId, userId), gt(aiUsageLogs.createdAt, startOfDay), eq(aiUsageLogs.status, 'ok')));
  return res[0]?.count ?? 0;
}

function getEffectiveLimit(
  userCfg: typeof aiUserSettings.$inferSelect,
  globalCfg: typeof aiGlobalSettings.$inferSelect,
): number {
  if (userCfg.customDailyLimit && userCfg.customDailyLimit > 0) return userCfg.customDailyLimit;
  if (userCfg.planTier === 'pro') return globalCfg.proDailyLimit;
  if (userCfg.planTier === 'plus') return globalCfg.plusDailyLimit;
  return globalCfg.freeDailyLimit;
}

async function checkAiQuota(userId: number, requireChatAssist = false) {
  if (!isGeminiConfigured()) {
    return {
      ok: false as const,
      status: 503,
      message: 'Nova AI is not configured on the server yet. Add GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  const [globalCfg, userCfg, usedToday] = await Promise.all([
    getGlobalConfig(),
    getUserConfig(userId),
    getDailyUsageCount(userId),
  ]);
  if (!globalCfg.enabled) {
    return { ok: false as const, status: 503, message: 'Nova AI is temporarily disabled by an administrator.' };
  }
  if (!userCfg.enabled) {
    return { ok: false as const, status: 403, message: 'You have disabled Nova AI in your settings.' };
  }
  if (requireChatAssist && !userCfg.allowPrivateChatAssist) {
    return {
      ok: false as const,
      status: 403,
      message: 'In-chat AI assistance is disabled in your AI preferences.',
    };
  }
  const dailyLimit = getEffectiveLimit(userCfg, globalCfg);
  if (usedToday >= dailyLimit) {
    return {
      ok: false as const,
      status: 429,
      message: `Daily AI usage limit reached (${usedToday}/${dailyLimit}). Upgrade your plan or wait until tomorrow.`,
    };
  }
  return { ok: true as const, globalCfg, userCfg, usedToday, dailyLimit };
}

function buildSystemInstruction(
  globalCfg: typeof aiGlobalSettings.$inferSelect,
  userCfg: typeof aiUserSettings.$inferSelect,
  memories: string[],
): string {
  const parts = [globalCfg.systemPersona];
  const styleMap: Record<string, string> = {
    balanced: 'Keep answers balanced, clear, and well-structured.',
    concise: 'Be brief, direct, and concise. Avoid fluff.',
    detailed: 'Provide thorough, well-explained answers with useful context and examples.',
    friendly: 'Use a warm, conversational, encouraging tone.',
    professional: 'Use a crisp, formal, executive tone suitable for workplace communication.',
    creative: 'Be imaginative, expressive, and engaging.',
  };
  if (styleMap[userCfg.responseStyle]) {
    parts.push(styleMap[userCfg.responseStyle]);
  }
  if (userCfg.preferredLanguage && userCfg.preferredLanguage !== 'auto') {
    const langNames: Record<string, string> = {
      fa: 'Persian (Farsi)',
      en: 'English',
      ar: 'Arabic',
      tr: 'Turkish',
      fr: 'French',
      de: 'German',
      es: 'Spanish',
    };
    parts.push(`Respond in ${langNames[userCfg.preferredLanguage] ?? userCfg.preferredLanguage} unless the user explicitly asks for another language.`);
  }
  if (userCfg.memoryEnabled && memories.length > 0) {
    parts.push(
      `User-provided memory notes to keep in mind (respect them naturally):\n${memories.map((m) => `- ${m}`).join('\n')}`,
    );
  }
  return parts.join('\n\n');
}

async function logUsage(
  userId: number,
  feature: string,
  model: string,
  inputChars: number,
  outputChars: number,
  status: 'ok' | 'error' = 'ok',
  errorMessage?: string,
) {
  try {
    await db.insert(aiUsageLogs).values({
      userId,
      feature,
      model,
      inputChars,
      outputChars,
      status,
      errorMessage: errorMessage?.slice(0, 300) ?? null,
    });
  } catch (err) {
    console.error('Failed to log AI usage:', err);
  }
}

function readUploadAsBase64(url: string): { base64: string; resolvedPath: string } | null {
  if (!url.startsWith('/api/uploads/')) return null;
  const filename = url.slice('/api/uploads/'.length);
  const safePath = resolveSafeUploadPath(filename);
  if (!safePath || !fs.existsSync(safePath)) return null;
  const buf = fs.readFileSync(safePath);
  return { base64: buf.toString('base64'), resolvedPath: safePath };
}

// --- SETTINGS & QUOTA ---
aiRouter.get('/settings', async (req: AuthRequest, res) => {
  try {
    const userId = req.authUser!.id;
    const [globalCfg, userCfg, usedToday] = await Promise.all([
      getGlobalConfig(),
      getUserConfig(userId),
      getDailyUsageCount(userId),
    ]);
    const dailyLimit = getEffectiveLimit(userCfg, globalCfg);
    res.json({
      configured: isGeminiConfigured(),
      globalEnabled: globalCfg.enabled,
      activeModel: globalCfg.defaultModel,
      settings: userCfg,
      usage: {
        usedToday,
        dailyLimit,
        planTier: userCfg.planTier,
        limitsByPlan: {
          free: globalCfg.freeDailyLimit,
          plus: globalCfg.plusDailyLimit,
          pro: globalCfg.proDailyLimit,
        },
      },
    });
  } catch (error) {
    console.error('AI settings get error:', error);
    res.status(500).json({ error: 'Failed to load AI settings.' });
  }
});

aiRouter.patch('/settings', async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      enabled: z.boolean().optional(),
      preferredLanguage: z.enum(['auto', 'fa', 'en', 'ar', 'tr', 'fr', 'de', 'es']).optional(),
      responseStyle: z.enum(['balanced', 'concise', 'detailed', 'friendly', 'professional', 'creative']).optional(),
      memoryEnabled: z.boolean().optional(),
      allowPrivateChatAssist: z.boolean().optional(),
      allowTrainingConsent: z.boolean().optional(),
      voiceName: z.enum(ALLOWED_VOICES).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid AI settings update.' });
      return;
    }

    const userId = req.authUser!.id;
    await getUserConfig(userId);
    const [updated] = await db
      .update(aiUserSettings)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(aiUserSettings.userId, userId))
      .returning();
    res.json({ settings: updated });
  } catch (error) {
    console.error('AI settings update error:', error);
    res.status(500).json({ error: 'Failed to save AI settings.' });
  }
});

// --- MEMORIES ---
aiRouter.get('/memories', async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(aiMemories)
      .where(eq(aiMemories.userId, req.authUser!.id))
      .orderBy(desc(aiMemories.createdAt));
    res.json({ memories: rows });
  } catch (error) {
    console.error('AI memories error:', error);
    res.status(500).json({ error: 'Failed to load memories.' });
  }
});

aiRouter.post('/memories', async (req: AuthRequest, res) => {
  try {
    const schema = z.object({ content: z.string().trim().min(2).max(400) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Memory note must be 2–400 characters.' });
      return;
    }
    const [created] = await db
      .insert(aiMemories)
      .values({ userId: req.authUser!.id, content: parsed.data.content })
      .returning();
    res.status(201).json({ memory: created });
  } catch (error) {
    console.error('Add memory error:', error);
    res.status(500).json({ error: 'Failed to save memory.' });
  }
});

aiRouter.delete('/memories/:id', async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    await db.delete(aiMemories).where(and(eq(aiMemories.id, id), eq(aiMemories.userId, req.authUser!.id)));
    res.json({ deleted: true });
  } catch (error) {
    console.error('Delete memory error:', error);
    res.status(500).json({ error: 'Failed to delete memory.' });
  }
});

// --- CONVERSATIONS & HISTORY ---
aiRouter.get('/conversations', async (req: AuthRequest, res) => {
  try {
    const q = String(req.query.q ?? '').trim();
    const userId = req.authUser!.id;
    const rows = q
      ? await db
          .select()
          .from(aiConversations)
          .where(and(eq(aiConversations.userId, userId), ilike(aiConversations.title, `%${q}%`)))
          .orderBy(desc(aiConversations.updatedAt))
          .limit(50)
      : await db
          .select()
          .from(aiConversations)
          .where(eq(aiConversations.userId, userId))
          .orderBy(desc(aiConversations.updatedAt))
          .limit(50);
    res.json({ conversations: rows });
  } catch (error) {
    console.error('AI conversations error:', error);
    res.status(500).json({ error: 'Failed to load AI history.' });
  }
});

aiRouter.post('/conversations', async (req: AuthRequest, res) => {
  try {
    const title = typeof req.body?.title === 'string' && req.body.title.trim()
      ? req.body.title.trim().slice(0, 80)
      : 'New conversation';
    const [created] = await db
      .insert(aiConversations)
      .values({ userId: req.authUser!.id, title })
      .returning();
    res.status(201).json({ conversation: created });
  } catch (error) {
    console.error('Create AI conv error:', error);
    res.status(500).json({ error: 'Failed to create AI chat.' });
  }
});

aiRouter.delete('/conversations/:id', async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    await db
      .delete(aiConversations)
      .where(and(eq(aiConversations.id, id), eq(aiConversations.userId, req.authUser!.id)));
    res.json({ deleted: true });
  } catch (error) {
    console.error('Delete AI conv error:', error);
    res.status(500).json({ error: 'Failed to delete conversation.' });
  }
});

aiRouter.get('/conversations/:id/messages', async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const conv = (
      await db
        .select()
        .from(aiConversations)
        .where(and(eq(aiConversations.id, id), eq(aiConversations.userId, req.authUser!.id)))
        .limit(1)
    )[0];
    if (!conv) {
      res.status(404).json({ error: 'AI conversation not found.' });
      return;
    }
    const msgs = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.aiConversationId, id))
      .orderBy(aiMessages.id);
    res.json({ conversation: conv, messages: msgs });
  } catch (error) {
    console.error('AI messages error:', error);
    res.status(500).json({ error: 'Failed to load AI messages.' });
  }
});

// --- DEDICATED STREAMING AI CHAT (Text + Images + PDFs + Memory + Multi-turn) ---
aiRouter.post('/chat/stream', async (req: AuthRequest, res) => {
  const userId = req.authUser!.id;
  const schema = z.object({
    conversationId: z.number().int().positive().optional(),
    prompt: z.string().trim().max(8000).default(''),
    attachment: z
      .object({
        url: z.string().max(500),
        mimeType: z.string().max(120),
        fileName: z.string().max(255),
      })
      .optional(),
    replaceLastAssistant: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.prompt && !parsed.data.attachment)) {
    res.status(400).json({ error: 'Provide a prompt or an attachment.' });
    return;
  }

  const quota = await checkAiQuota(userId);
  if (!quota.ok) {
    res.status(quota.status).json({ error: quota.message });
    return;
  }

  // Ensure conversation exists & belongs to user
  let convId = parsed.data.conversationId;
  if (convId) {
    const owned = (
      await db
        .select()
        .from(aiConversations)
        .where(and(eq(aiConversations.id, convId), eq(aiConversations.userId, userId)))
        .limit(1)
    )[0];
    if (!owned) {
      res.status(404).json({ error: 'AI conversation not found.' });
      return;
    }
  } else {
    const titleSeed = (parsed.data.prompt || parsed.data.attachment?.fileName || 'New conversation').slice(0, 56);
    const [created] = await db
      .insert(aiConversations)
      .values({ userId, title: titleSeed })
      .returning();
    convId = created.id;
  }

  // If regenerating, drop the last assistant message
  if (parsed.data.replaceLastAssistant) {
    const lastMsgs = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.aiConversationId, convId))
      .orderBy(desc(aiMessages.id))
      .limit(1);
    if (lastMsgs[0]?.role === 'assistant') {
      await db.delete(aiMessages).where(eq(aiMessages.id, lastMsgs[0].id));
    }
  } else {
    await db.insert(aiMessages).values({
      aiConversationId: convId,
      role: 'user',
      content: parsed.data.prompt,
      attachmentUrl: parsed.data.attachment?.url ?? null,
      attachmentMime: parsed.data.attachment?.mimeType ?? null,
      attachmentName: parsed.data.attachment?.fileName ?? null,
    });
  }

  // Load recent conversation history for context replay (stateless store: false)
  const historyRows = (
    await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.aiConversationId, convId))
      .orderBy(desc(aiMessages.id))
      .limit(16)
  ).reverse();

  const memRows = quota.userCfg.memoryEnabled
    ? await db.select({ content: aiMemories.content }).from(aiMemories).where(eq(aiMemories.userId, userId)).limit(20)
    : [];

  const systemInstruction = buildSystemInstruction(
    quota.globalCfg,
    quota.userCfg,
    memRows.map((m) => m.content),
  );

  // Build typed input steps for Interactions API
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const stepsInput: any[] = [];
  for (let i = 0; i < historyRows.length; i++) {
    const row = historyRows[i];
    const isLast = i === historyRows.length - 1;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const contentParts: any[] = [];
    if (isLast && row.attachmentUrl && row.attachmentMime) {
      const fileData = readUploadAsBase64(row.attachmentUrl);
      if (fileData) {
        if (row.attachmentMime.startsWith('image/')) {
          contentParts.push({
            type: 'image',
            mime_type: row.attachmentMime,
            data: fileData.base64,
          });
        } else if (row.attachmentMime === 'application/pdf') {
          contentParts.push({
            type: 'document',
            mime_type: 'application/pdf',
            data: fileData.base64,
          });
        } else if (row.attachmentMime.startsWith('text/')) {
          const txt = Buffer.from(fileData.base64, 'base64').toString('utf8').slice(0, 12000);
          contentParts.push({
            type: 'text',
            text: `Attached file (${row.attachmentName}):\n${txt}`,
          });
        }
      }
    }
    if (row.content) {
      contentParts.push({ type: 'text', text: row.content });
    }
    if (!contentParts.length) continue;

    stepsInput.push({
      type: row.role === 'assistant' ? 'model_output' : 'user_input',
      content: contentParts,
    });
  }

  // Configure SSE headers
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let aborted = false;
  req.on('close', () => {
    aborted = true;
  });

  const model = quota.globalCfg.defaultModel || 'gemini-helium';
  let fullText = '';

  const sendEvent = (payload: Record<string, unknown>) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  sendEvent({ type: 'meta', conversationId: convId, model });

  try {
    const stream = await ai.interactions.create({
      model,
      input: stepsInput,
      system_instruction: systemInstruction,
      stream: true,
      store: false,
    });

    for await (const event of stream) {
      if (aborted) break;
      if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
        fullText += event.delta.text;
        sendEvent({ type: 'delta', text: event.delta.text });
      }
    }

    if (fullText.trim()) {
      const [savedAssistant] = await db
        .insert(aiMessages)
        .values({
          aiConversationId: convId,
          role: 'assistant',
          content: fullText,
          model,
        })
        .returning();
      await db
        .update(aiConversations)
        .set({ updatedAt: new Date() })
        .where(eq(aiConversations.id, convId));
      await logUsage(userId, parsed.data.attachment ? 'analyze_file' : 'chat', model, parsed.data.prompt.length, fullText.length);
      sendEvent({ type: 'done', message: savedAssistant, conversationId: convId });
    } else {
      sendEvent({ type: 'done', message: null, conversationId: convId });
    }
  } catch (error) {
    console.error('AI stream error:', error);
    const fmt = formatGeminiError(error);
    await logUsage(userId, 'chat', model, parsed.data.prompt.length, 0, 'error', fmt.message);
    sendEvent({ type: 'error', error: fmt.message });
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

// --- INSTANT TRANSLATION ---
aiRouter.post('/translate', async (req: AuthRequest, res) => {
  const schema = z.object({
    text: z.string().trim().min(1).max(6000),
    targetLanguage: z.string().trim().min(2).max(40),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide text and a target language.' });
    return;
  }

  const quota = await checkAiQuota(req.authUser!.id, true);
  if (!quota.ok) {
    res.status(quota.status).json({ error: quota.message });
    return;
  }

  const model = quota.globalCfg.defaultModel || 'gemini-helium';
  try {
    const interaction = await ai.interactions.create({
      model,
      input: parsed.data.text,
      system_instruction: `Translate the provided message accurately and naturally into ${parsed.data.targetLanguage}. Return ONLY the translated text without quotes, labels, or explanations.`,
      generation_config: { thinking_level: 'low' },
      store: false,
    });
    const translated = interaction.output_text?.trim() ?? '';
    await logUsage(req.authUser!.id, 'translate', model, parsed.data.text.length, translated.length);
    res.json({ translation: translated });
  } catch (error) {
    const fmt = formatGeminiError(error);
    await logUsage(req.authUser!.id, 'translate', model, parsed.data.text.length, 0, 'error', fmt.message);
    res.status(fmt.status).json({ error: fmt.message });
  }
});

// --- REWRITE / PROOFREAD / IMPROVE ---
aiRouter.post('/rewrite', async (req: AuthRequest, res) => {
  const schema = z.object({
    text: z.string().trim().min(1).max(6000),
    tone: z.enum(['improve', 'fix_grammar', 'shorter', 'longer', 'formal', 'friendly', 'persian_polish']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide text and a rewrite style.' });
    return;
  }

  const quota = await checkAiQuota(req.authUser!.id, true);
  if (!quota.ok) {
    res.status(quota.status).json({ error: quota.message });
    return;
  }

  const toneInstructions: Record<string, string> = {
    improve: 'Rewrite to improve clarity, flow, and impact while preserving the original language and meaning.',
    fix_grammar: 'Correct spelling, grammar, and punctuation errors only, preserving the original voice and language.',
    shorter: 'Make this text noticeably more concise while keeping the core message and same language.',
    longer: 'Expand this text slightly with clear, helpful detail while preserving the original language.',
    formal: 'Rewrite in a polished, professional, formal tone in the same language.',
    friendly: 'Rewrite in a warm, natural, friendly tone in the same language.',
    persian_polish: 'Polish and rewrite in fluent, natural modern Persian (Farsi) with clean spelling and half-spaces.',
  };

  const model = quota.globalCfg.defaultModel || 'gemini-helium';
  try {
    const interaction = await ai.interactions.create({
      model,
      input: parsed.data.text,
      system_instruction: `${toneInstructions[parsed.data.tone]} Return ONLY the rewritten text.`,
      generation_config: { thinking_level: 'low' },
      store: false,
    });
    const rewritten = interaction.output_text?.trim() ?? '';
    await logUsage(req.authUser!.id, 'rewrite', model, parsed.data.text.length, rewritten.length);
    res.json({ rewritten });
  } catch (error) {
    const fmt = formatGeminiError(error);
    await logUsage(req.authUser!.id, 'rewrite', model, parsed.data.text.length, 0, 'error', fmt.message);
    res.status(fmt.status).json({ error: fmt.message });
  }
});

// --- SMART REPLY SUGGESTIONS ---
aiRouter.post('/smart-replies', async (req: AuthRequest, res) => {
  const schema = z.object({
    conversationId: z.number().int().positive(),
    consent: z.literal(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Explicit permission is required to generate reply suggestions.' });
    return;
  }

  const userId = req.authUser!.id;
  const quota = await checkAiQuota(userId, true);
  if (!quota.ok) {
    res.status(quota.status).json({ error: quota.message });
    return;
  }

  const member = (
    await db
      .select()
      .from(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, parsed.data.conversationId), eq(conversationMembers.userId, userId)))
      .limit(1)
  )[0];
  if (!member) {
    res.status(403).json({ error: 'Not authorized for this conversation.' });
    return;
  }

  const recent = (
    await db
      .select({
        senderId: messages.senderId,
        content: messages.content,
        isEncrypted: messages.isEncrypted,
        isDeleted: messages.isDeleted,
        senderName: profiles.displayName,
      })
      .from(messages)
      .leftJoin(profiles, eq(profiles.userId, messages.senderId))
      .where(eq(messages.conversationId, parsed.data.conversationId))
      .orderBy(desc(messages.id))
      .limit(10)
  )
    .reverse()
    .filter((m) => !m.isDeleted && !m.isEncrypted && m.content.trim());

  if (!recent.length) {
    res.json({ suggestions: [] });
    return;
  }

  const transcript = recent
    .map((m) => `${m.senderId === userId ? 'Me' : m.senderName || 'Other'}: ${m.content}`)
    .join('\n');

  const model = quota.globalCfg.defaultModel || 'gemini-helium';
  try {
    const interaction = await ai.interactions.create({
      model,
      input: transcript,
      system_instruction:
        'Suggest exactly 3 short, natural, context-appropriate replies the user ("Me") could send next, matching the language of the conversation.',
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            suggestions: {
              type: 'array',
              items: { type: 'string' },
            },
          },
          required: ['suggestions'],
        },
      },
      generation_config: { thinking_level: 'low' },
      store: false,
    });
    const raw = interaction.output_text?.trim() || '{"suggestions":[]}';
    const data = JSON.parse(raw) as { suggestions?: string[] };
    const suggestions = Array.isArray(data.suggestions) ? data.suggestions.slice(0, 3) : [];
    await logUsage(userId, 'smart_reply', model, transcript.length, raw.length);
    res.json({ suggestions });
  } catch (error) {
    const fmt = formatGeminiError(error);
    res.status(fmt.status).json({ error: fmt.message });
  }
});

// --- SUMMARIZE PRIVATE OR GROUP CONVERSATION ---
aiRouter.post('/summarize-conversation', async (req: AuthRequest, res) => {
  const schema = z.object({
    conversationId: z.number().int().positive(),
    consent: z.literal(true),
    messageLimit: z.number().int().min(5).max(150).default(60),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Explicit user permission is required before summarizing a conversation.' });
    return;
  }

  const userId = req.authUser!.id;
  const quota = await checkAiQuota(userId, true);
  if (!quota.ok) {
    res.status(quota.status).json({ error: quota.message });
    return;
  }

  const member = (
    await db
      .select()
      .from(conversationMembers)
      .where(and(eq(conversationMembers.conversationId, parsed.data.conversationId), eq(conversationMembers.userId, userId)))
      .limit(1)
  )[0];
  if (!member) {
    res.status(403).json({ error: 'Not authorized for this conversation.' });
    return;
  }

  const rows = (
    await db
      .select({
        content: messages.content,
        isEncrypted: messages.isEncrypted,
        isDeleted: messages.isDeleted,
        senderName: profiles.displayName,
        username: users.username,
      })
      .from(messages)
      .leftJoin(users, eq(users.id, messages.senderId))
      .leftJoin(profiles, eq(profiles.userId, messages.senderId))
      .where(eq(messages.conversationId, parsed.data.conversationId))
      .orderBy(desc(messages.id))
      .limit(parsed.data.messageLimit)
  )
    .reverse()
    .filter((m) => !m.isDeleted && !m.isEncrypted && m.content.trim());

  if (!rows.length) {
    res.status(400).json({
      error: 'No readable unencrypted messages available to summarize (end-to-end encrypted messages remain private).',
    });
    return;
  }

  const transcript = rows.map((m) => `${m.senderName || m.username || 'Member'}: ${m.content}`).join('\n');
  const model = quota.globalCfg.defaultModel || 'gemini-helium';
  try {
    const interaction = await ai.interactions.create({
      model,
      input: transcript,
      system_instruction:
        'Summarize this chat conversation clearly in the same primary language used by the participants. Include: 1) Brief overview, 2) Key decisions or points, 3) Action items (if any).',
      store: false,
    });
    const summary = interaction.output_text?.trim() ?? '';
    await logUsage(userId, 'group_summary', model, transcript.length, summary.length);
    res.json({ summary, messageCount: rows.length });
  } catch (error) {
    const fmt = formatGeminiError(error);
    res.status(fmt.status).json({ error: fmt.message });
  }
});

// --- GENERATE CONTENT (Messages, Captions, Stories, Channel Posts, Polls, Ideas, Announcements) ---
aiRouter.post('/generate', async (req: AuthRequest, res) => {
  const schema = z.object({
    kind: z.enum(['message', 'caption', 'story', 'channel_post', 'poll', 'announcement', 'ideas']),
    topic: z.string().trim().min(2).max(2000),
    language: z.string().trim().max(40).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide content type and topic.' });
    return;
  }

  const quota = await checkAiQuota(req.authUser!.id);
  if (!quota.ok) {
    res.status(quota.status).json({ error: quota.message });
    return;
  }

  const prompts: Record<string, string> = {
    message: 'Write a clear, ready-to-send chat message about the topic.',
    caption: 'Write an engaging social/messaging caption with relevant tone.',
    story: 'Write a short, punchy 24-hour story text update (max 35 words).',
    channel_post: 'Write a well-structured broadcast channel post with a strong headline and concise body.',
    poll: 'Create a clear poll question followed by 4 concise voting options.',
    announcement: 'Write a polished group/team announcement with key details and next steps.',
    ideas: 'Generate 5 creative, practical ideas related to the topic.',
  };

  const langHint = parsed.data.language && parsed.data.language !== 'auto'
    ? ` Write in ${parsed.data.language}.`
    : ' Match the language of the topic.';

  const model = quota.globalCfg.defaultModel || 'gemini-helium';
  try {
    const interaction = await ai.interactions.create({
      model,
      input: parsed.data.topic,
      system_instruction: `${prompts[parsed.data.kind]}${langHint}`,
      store: false,
    });
    const output = interaction.output_text?.trim() ?? '';
    await logUsage(req.authUser!.id, 'generate', model, parsed.data.topic.length, output.length);
    res.json({ content: output });
  } catch (error) {
    const fmt = formatGeminiError(error);
    res.status(fmt.status).json({ error: fmt.message });
  }
});

// --- VOICE MESSAGE TRANSCRIPTION (gemini-3.5-transcribe on v1beta) ---
aiRouter.post('/transcribe', async (req: AuthRequest, res) => {
  const schema = z.object({
    url: z.string().max(500),
    mimeType: z.string().max(120).default('audio/webm'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid audio attachment URL.' });
    return;
  }

  const quota = await checkAiQuota(req.authUser!.id, true);
  if (!quota.ok) {
    res.status(quota.status).json({ error: quota.message });
    return;
  }

  const fileData = readUploadAsBase64(parsed.data.url);
  if (!fileData) {
    res.status(404).json({ error: 'Audio file not found.' });
    return;
  }

  const rawMime = parsed.data.mimeType.split(';')[0].trim().toLowerCase();
  const normalizedAudioMime = rawMime === 'audio/x-m4a' || rawMime === 'audio/m4a' ? 'audio/mp4' : rawMime || 'audio/mp4';

  const model = quota.globalCfg.transcriptionModel || 'gemini-3.5-transcribe';
  try {
    const interaction = await audioAi.interactions.create({
      model,
      input: [
        {
          type: 'audio',
          data: fileData.base64,
          mime_type: normalizedAudioMime,
        },
        {
          type: 'text',
          text: 'Transcribe this audio accurately in its original spoken language (Persian, Arabic, English, or other). Return only the transcript.',
        },
      ],
      store: false,
    });
    const transcript = interaction.output_text?.trim() ?? '';
    await logUsage(req.authUser!.id, 'transcribe', model, fileData.base64.length, transcript.length);
    res.json({ transcript });
  } catch (error) {
    const fmt = formatGeminiError(error);
    await logUsage(req.authUser!.id, 'transcribe', model, fileData.base64.length, 0, 'error', fmt.message);
    res.status(fmt.status).json({ error: fmt.message });
  }
});

// --- TEXT TO SPEECH (gemini-3.8-flash-lite-tts on v1beta, returns WAV) ---
aiRouter.post('/tts', async (req: AuthRequest, res) => {
  const schema = z.object({
    text: z.string().trim().min(1).max(1800),
    voice: z.enum(ALLOWED_VOICES).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide text to speak.' });
    return;
  }

  const quota = await checkAiQuota(req.authUser!.id);
  if (!quota.ok) {
    res.status(quota.status).json({ error: quota.message });
    return;
  }

  const model = quota.globalCfg.ttsModel || 'gemini-3.8-flash-lite-tts';
  const voice = parsed.data.voice ?? (quota.userCfg.voiceName || 'Kore');
  try {
    const interaction = await audioAi.interactions.create({
      model,
      input: [
        {
          type: 'text',
          text: parsed.data.text,
          annotations: [
            {
              type: 'speech_metadata',
              style: 'Warm, clear, natural assistant voice',
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [{ voice }],
      },
      store: false,
    });
    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({ error: 'Audio synthesis returned empty output.' });
      return;
    }
    await logUsage(req.authUser!.id, 'tts', model, parsed.data.text.length, audio.data.length);
    res.json({
      mimeType: audio.mime_type || 'audio/wav',
      audioBase64: audio.data,
    });
  } catch (error) {
    const fmt = formatGeminiError(error);
    await logUsage(req.authUser!.id, 'tts', model, parsed.data.text.length, 0, 'error', fmt.message);
    res.status(fmt.status).json({ error: fmt.message });
  }
});

// --- ADMIN AI MANAGEMENT (No API Key inputs — server env managed) ---
aiRouter.get('/admin/overview', requireAdmin(), async (_req, res) => {
  try {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [globalCfg, totalCalls, errorCalls, byFeature, recentLogs, userPlans] = await Promise.all([
      getGlobalConfig(),
      db.select({ count: sql<number>`count(*)::int` }).from(aiUsageLogs),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(aiUsageLogs)
        .where(eq(aiUsageLogs.status, 'error')),
      db
        .select({
          feature: aiUsageLogs.feature,
          count: sql<number>`count(*)::int`,
        })
        .from(aiUsageLogs)
        .where(gt(aiUsageLogs.createdAt, sevenDaysAgo))
        .groupBy(aiUsageLogs.feature),
      db
        .select({
          id: aiUsageLogs.id,
          feature: aiUsageLogs.feature,
          model: aiUsageLogs.model,
          status: aiUsageLogs.status,
          errorMessage: aiUsageLogs.errorMessage,
          inputChars: aiUsageLogs.inputChars,
          outputChars: aiUsageLogs.outputChars,
          createdAt: aiUsageLogs.createdAt,
          username: users.username,
        })
        .from(aiUsageLogs)
        .leftJoin(users, eq(users.id, aiUsageLogs.userId))
        .orderBy(desc(aiUsageLogs.createdAt))
        .limit(50),
      db
        .select({
          userId: aiUserSettings.userId,
          planTier: aiUserSettings.planTier,
          enabled: aiUserSettings.enabled,
          username: users.username,
          email: users.email,
        })
        .from(aiUserSettings)
        .innerJoin(users, eq(users.id, aiUserSettings.userId))
        .limit(100),
    ]);

    res.json({
      configured: isGeminiConfigured(),
      globalSettings: globalCfg,
      options: {
        textModels: ALLOWED_TEXT_MODELS,
        transcribeModels: ALLOWED_TRANSCRIBE_MODELS,
        ttsModels: ALLOWED_TTS_MODELS,
      },
      stats: {
        totalRequests: totalCalls[0]?.count ?? 0,
        errorCount: errorCalls[0]?.count ?? 0,
      },
      byFeature,
      recentLogs,
      userPlans,
    });
  } catch (error) {
    console.error('Admin AI overview error:', error);
    res.status(500).json({ error: 'Failed to load AI analytics.' });
  }
});

aiRouter.patch('/admin/settings', requireAdmin(), async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      enabled: z.boolean().optional(),
      defaultModel: z.enum(ALLOWED_TEXT_MODELS).optional(),
      transcriptionModel: z.enum(ALLOWED_TRANSCRIBE_MODELS).optional(),
      ttsModel: z.enum(ALLOWED_TTS_MODELS).optional(),
      freeDailyLimit: z.number().int().min(1).max(10000).optional(),
      plusDailyLimit: z.number().int().min(1).max(50000).optional(),
      proDailyLimit: z.number().int().min(1).max(100000).optional(),
      systemPersona: z.string().trim().min(10).max(2000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid AI configuration.' });
      return;
    }

    const current = await getGlobalConfig();
    const [updated] = await db
      .update(aiGlobalSettings)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(aiGlobalSettings.id, current.id))
      .returning();

    await logAudit(req.authUser!.id, 'admin.ai_settings_updated', 'ai_global_settings', current.id, parsed.data, req.ip);
    res.json({ globalSettings: updated });
  } catch (error) {
    console.error('Admin AI settings error:', error);
    res.status(500).json({ error: 'Failed to update AI settings.' });
  }
});

aiRouter.patch('/admin/users/:userId/plan', requireAdmin(), async (req: AuthRequest, res) => {
  try {
    const userId = Number(req.params.userId);
    const schema = z.object({
      planTier: z.enum(['free', 'plus', 'pro']),
      customDailyLimit: z.number().int().min(1).max(100000).nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || !Number.isInteger(userId)) {
      res.status(400).json({ error: 'Invalid plan update.' });
      return;
    }
    await getUserConfig(userId);
    await db
      .update(aiUserSettings)
      .set({
        planTier: parsed.data.planTier,
        customDailyLimit: parsed.data.customDailyLimit ?? null,
        updatedAt: new Date(),
      })
      .where(eq(aiUserSettings.userId, userId));
    await logAudit(req.authUser!.id, 'admin.ai_plan_updated', 'user', userId, parsed.data, req.ip);
    res.json({ updated: true });
  } catch (error) {
    console.error('Admin AI plan error:', error);
    res.status(500).json({ error: 'Failed to update user AI plan.' });
  }
});
