import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { calls, conversationMembers, users } from '../db/schema.ts';
import { resolveUserFromToken, type AuthenticatedUser } from './auth.ts';

interface ClientSocket extends WebSocket {
  userId?: number;
  user?: AuthenticatedUser;
  isAlive?: boolean;
}

const userSockets = new Map<number, Set<ClientSocket>>();

export function getOnlineUserIds(): number[] {
  return Array.from(userSockets.keys());
}

export function isUserOnline(userId: number): boolean {
  const set = userSockets.get(userId);
  return Boolean(set && set.size > 0);
}

export function sendToUser(userId: number, payload: Record<string, unknown>): void {
  const sockets = userSockets.get(userId);
  if (!sockets) return;
  const serialized = JSON.stringify(payload);
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(serialized);
    }
  }
}

export async function broadcastToConversation(
  conversationId: number,
  payload: Record<string, unknown>,
  excludeUserId?: number,
): Promise<void> {
  try {
    const members = await db
      .select({ userId: conversationMembers.userId })
      .from(conversationMembers)
      .where(eq(conversationMembers.conversationId, conversationId));
    for (const m of members) {
      if (excludeUserId && m.userId === excludeUserId) continue;
      sendToUser(m.userId, payload);
    }
  } catch (err) {
    console.error('WS broadcast error:', err);
  }
}

export function broadcastPresence(userId: number, isOnline: boolean, lastSeenAt: string): void {
  const payload = JSON.stringify({
    type: 'presence:update',
    userId,
    isOnline,
    lastSeenAt,
  });
  for (const sockets of userSockets.values()) {
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      }
    }
  }
}

export function initWebSocketServer(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ server, path: '/ws' });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients as Set<ClientSocket>) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, 30000);

  wss.on('close', () => clearInterval(heartbeat));

  wss.on('connection', (ws: ClientSocket) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const authTimeout = setTimeout(() => {
      if (!ws.userId) {
        ws.close(4001, 'Authentication timeout');
      }
    }, 10000);

    ws.on('message', async (raw) => {
      try {
        const data = JSON.parse(raw.toString()) as Record<string, unknown>;
        const type = String(data.type ?? '');

        if (type === 'auth') {
          const token = typeof data.token === 'string' ? data.token : '';
          const user = await resolveUserFromToken(token);
          if (!user) {
            ws.send(JSON.stringify({ type: 'auth:error', error: 'Unauthorized' }));
            ws.close(4003, 'Unauthorized');
            return;
          }
          clearTimeout(authTimeout);
          ws.userId = user.id;
          ws.user = user;

          let set = userSockets.get(user.id);
          const wasOffline = !set || set.size === 0;
          if (!set) {
            set = new Set();
            userSockets.set(user.id, set);
          }
          set.add(ws);

          ws.send(
            JSON.stringify({
              type: 'auth:ok',
              userId: user.id,
              onlineUserIds: getOnlineUserIds(),
            }),
          );

          if (wasOffline) {
            const now = new Date();
            void db
              .update(users)
              .set({ isOnline: true, lastSeenAt: now })
              .where(eq(users.id, user.id))
              .catch(() => {});
            broadcastPresence(user.id, true, now.toISOString());
          }
          return;
        }

        if (!ws.userId || !ws.user) {
          ws.send(JSON.stringify({ type: 'error', error: 'Not authenticated' }));
          return;
        }

        const currentUserId = ws.userId;

        if (type === 'typing:start' || type === 'typing:stop') {
          const conversationId = Number(data.conversationId);
          if (!Number.isInteger(conversationId) || conversationId <= 0) return;

          const membership = await db
            .select({ id: conversationMembers.id })
            .from(conversationMembers)
            .where(
              and(
                eq(conversationMembers.conversationId, conversationId),
                eq(conversationMembers.userId, currentUserId),
              ),
            )
            .limit(1);
          if (!membership.length) return;

          await broadcastToConversation(
            conversationId,
            {
              type,
              conversationId,
              userId: currentUserId,
              displayName: ws.user.displayName,
            },
            currentUserId,
          );
          return;
        }

        // WebRTC signaling events
        if (
          type === 'call:invite' ||
          type === 'call:accept' ||
          type === 'call:reject' ||
          type === 'call:end' ||
          type === 'webrtc:offer' ||
          type === 'webrtc:answer' ||
          type === 'webrtc:ice-candidate'
        ) {
          const targetUserId = Number(data.targetUserId);
          const callId = data.callId ? Number(data.callId) : undefined;
          if (!Number.isInteger(targetUserId) || targetUserId <= 0) return;

          if (callId && (type === 'call:accept' || type === 'call:reject' || type === 'call:end')) {
            const callRows = await db.select().from(calls).where(eq(calls.id, callId)).limit(1);
            const callRec = callRows[0];
            if (callRec && (callRec.callerId === currentUserId || callRec.calleeId === currentUserId)) {
              const now = new Date();
              if (type === 'call:accept') {
                await db
                  .update(calls)
                  .set({ status: 'active', answeredAt: now })
                  .where(eq(calls.id, callId));
              } else if (type === 'call:reject') {
                await db
                  .update(calls)
                  .set({ status: 'rejected', endedAt: now })
                  .where(eq(calls.id, callId));
              } else if (type === 'call:end') {
                const startRef = callRec.answeredAt ?? callRec.startedAt;
                const durationSeconds = callRec.answeredAt
                  ? Math.max(0, Math.round((now.getTime() - startRef.getTime()) / 1000))
                  : 0;
                await db
                  .update(calls)
                  .set({
                    status: callRec.answeredAt ? 'ended' : 'missed',
                    endedAt: now,
                    durationSeconds,
                  })
                  .where(eq(calls.id, callId));
              }
            }
          }

          sendToUser(targetUserId, {
            ...data,
            fromUserId: currentUserId,
            fromUser: {
              id: ws.user.id,
              displayName: ws.user.displayName,
              username: ws.user.username,
              avatarUrl: ws.user.avatarUrl,
            },
          });
        }
      } catch (err) {
        console.error('WS message handling error:', err);
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (!ws.userId) return;
      const uid = ws.userId;
      const set = userSockets.get(uid);
      if (set) {
        set.delete(ws);
        if (set.size === 0) {
          userSockets.delete(uid);
          const now = new Date();
          void db
            .update(users)
            .set({ isOnline: false, lastSeenAt: now })
            .where(eq(users.id, uid))
            .catch(() => {});
          broadcastPresence(uid, false, now.toISOString());
        }
      }
    });
  });

  return wss;
}
