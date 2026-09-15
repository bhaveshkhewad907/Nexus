import { randomUUID } from "crypto";
import { IncomingMessage } from "http";
import mongoose from "mongoose";
import { Server, Socket } from "socket.io";
import { User } from "../models/userModel";
import { Chat } from "../models/chatModel";
import { Message } from "../models/messageModel";
import { ACCESS_COOKIE, parseCookies } from "../lib/cookies";
import { verifyAccessToken } from "../services/sessionService";
import { logger } from "../config/logger";
import { getEnvironment } from "../config/environment";
import { createSingleInstanceSocketLimiter, type SocketEventLimiter } from "./socketLimiter";
import { createMemoryPresenceService, PRESENCE_HEARTBEAT_MS, type PresenceService } from "../services/presenceService";
import { emitPresenceSnapshot, publishPresenceTransition } from "../services/awarenessRealtimeService";
import { getNotificationQueue } from "../services/notificationRuntimeService";
import { telemetry } from "../config/telemetry";

type SocketMiddlewareNext = (error?: Error) => void;
interface SocketErrorContract {
  code: string;
  message: string;
  requestId: string;
  retryAfterSeconds?: number;
}
type SocketAcknowledgement = (result: { ok: true; requestId: string } | { ok: false; error: SocketErrorContract }) => void;

const ALLOWED_EMOJI_BLASTS = new Set(["❤️", "🔥", "😂", "👍", "🎉"]);
const localDevelopmentLimiter = createSingleInstanceSocketLimiter();
const localPresence = createMemoryPresenceService();
export const TYPING_EXPIRY_MS = 5_000;
const getUserRoom = (userId: string) => `user:${userId}`;
const getChatRoom = (chatId: string) => `chat:${chatId}`;
let activeSocketConnections = 0;
const observeSocketEvent = (event: string, startedAt: bigint): void => telemetry.observe("nexus_socket_event_duration_ms", "Socket event handling duration in milliseconds", { event }, Number(process.hrtime.bigint() - startedAt) / 1_000_000);

const acknowledgeError = (
  acknowledge: SocketAcknowledgement | undefined,
  requestId: string,
  code: string,
  message: string,
  retryAfterSeconds?: number,
): void => {
  if (code.includes("ACCESS_DENIED") || code.startsWith("SESSION_")) telemetry.increment("nexus_socket_authorization_failures_total", "Socket authorization failures", { code });
  if (code === "SOCKET_RATE_LIMITED" || code === "RATE_LIMIT_SERVICE_UNAVAILABLE") telemetry.increment("nexus_rate_limit_rejections_total", "Rate-limit rejections", { surface: "socket", action: code });
  acknowledge?.({ ok: false, error: { code, message, requestId, ...(retryAfterSeconds ? { retryAfterSeconds } : {}) } });
};

export const createConnectionAttemptGuard = (limiter: SocketEventLimiter = localDevelopmentLimiter) => {
  return (request: IncomingMessage, callback: (error: string | null | undefined, success: boolean) => void): void => {
    const forwardedFor = request.headers["x-forwarded-for"];
    const trustedForwardedAddress = getEnvironment().trustProxy && typeof forwardedFor === "string"
      ? forwardedFor.split(",")[0]?.trim()
      : undefined;
    const origin = typeof request.headers.origin === "string" ? request.headers.origin : undefined;
    if (origin && !getEnvironment().allowedOrigins.includes(origin)) {
      telemetry.increment("nexus_socket_connections_total", "Socket connection attempts", { outcome: "origin_rejected" });
      callback("ORIGIN_NOT_ALLOWED", false);
      return;
    }
    const key = trustedForwardedAddress || request.socket.remoteAddress || "unknown";
    void limiter.consume(key, "connection").then((result) => {
      if (!result.allowed) { telemetry.increment("nexus_rate_limit_rejections_total", "Rate-limit rejections", { surface: "socket", action: "connection" }); callback("SOCKET_RATE_LIMITED", false); }
      else callback(null, true);
    }).catch(() => { telemetry.increment("nexus_socket_connections_total", "Socket connection attempts", { outcome: "limiter_unavailable" }); callback("RATE_LIMIT_SERVICE_UNAVAILABLE", false); });
  };
};

export const createSocketAuthenticator = () =>
  async (socket: Socket, next: SocketMiddlewareNext): Promise<void> => {
    const token = parseCookies(socket.handshake.headers.cookie)[ACCESS_COOKIE];
    if (!token) {
      telemetry.increment("nexus_socket_connections_total", "Socket connection attempts", { outcome: "session_required" });
      next(new Error("SESSION_REQUIRED"));
      return;
    }

    const claims = await verifyAccessToken(token);
    if (!claims) {
      telemetry.increment("nexus_socket_connections_total", "Socket connection attempts", { outcome: "session_invalid" });
      next(new Error("SESSION_INVALID"));
      return;
    }

    const user = await User.exists({ _id: claims.sub });
    if (!user) {
      telemetry.increment("nexus_socket_connections_total", "Socket connection attempts", { outcome: "user_missing" });
      next(new Error("SESSION_INVALID"));
      return;
    }

    socket.data.userId = user._id.toString();
    socket.data.sessionId = claims.sid;
    socket.data.accessExpiresAt = typeof claims.exp === "number" ? claims.exp * 1_000 : Date.now();
    next();
  };

export const registerSocketHandlers = async (
  socket: Socket,
  limiter: SocketEventLimiter = localDevelopmentLimiter,
  instanceId = "local",
  presence: PresenceService = localPresence,
  io?: Server,
): Promise<void> => {
  const authenticatedUserId = socket.data.userId as string;
  const activeChats = new Set<string>();
  const notificationQueue = getNotificationQueue();
  await socket.join(getUserRoom(authenticatedUserId));
  const transitionedOnline = io ? await presence.connect(authenticatedUserId, socket.id) : false;
  if (io && transitionedOnline) await publishPresenceTransition(io, authenticatedUserId, true);
  if (io) await emitPresenceSnapshot(socket, presence, authenticatedUserId);
  const heartbeatTimer = io ? setInterval(() => void presence.heartbeat(authenticatedUserId, socket.id).then((onlineAgain) => {
    for (const chatId of activeChats) void notificationQueue.markConversationActive(authenticatedUserId, chatId, socket.id, 45_000).catch(() => undefined);
    if (io && onlineAgain) return publishPresenceTransition(io, authenticatedUserId, true);
  }).catch(() => undefined), PRESENCE_HEARTBEAT_MS) : null;
  heartbeatTimer?.unref();
  const typingTimers = new Map<string, NodeJS.Timeout>();
  const accessExpiresAt = socket.data.accessExpiresAt as number | undefined;
  const expiryTimer = Number.isFinite(accessExpiresAt)
    ? setTimeout(() => socket.disconnect(true), Math.max(1_000, accessExpiresAt! - Date.now()))
    : null;
  expiryTimer?.unref();
  socket.emit("connected", { connectionId: socket.id });
  logger.info("socket.connected", {
    connectionId: socket.id,
    userId: authenticatedUserId,
    instanceId,
    transport: socket.conn?.transport?.name ?? "unknown",
  });
  activeSocketConnections += 1;
  telemetry.increment("nexus_socket_connections_total", "Socket connection attempts", { outcome: "connected" });
  telemetry.gauge("nexus_socket_active_connections", "Active Socket.IO connections on this process", {}, activeSocketConnections);

  socket.on("join chat", async (chatId: unknown, acknowledge?: SocketAcknowledgement) => {
    const eventStartedAt = process.hrtime.bigint();
    const requestId = randomUUID();
    let decision;
    try {
      decision = await limiter.consume(authenticatedUserId, "join");
    } catch {
      acknowledgeError(acknowledge, requestId, "RATE_LIMIT_SERVICE_UNAVAILABLE", "Realtime protection is temporarily unavailable");
      return;
    }
    if (!decision.allowed) {
      acknowledgeError(acknowledge, requestId, "SOCKET_RATE_LIMITED", "Too many room requests", Math.ceil(decision.retryAfterMs / 1_000));
      return;
    }
    if (typeof chatId !== "string" || !mongoose.isValidObjectId(chatId)) {
      acknowledgeError(acknowledge, requestId, "INVALID_CHAT_ID", "The chat identifier is invalid");
      return;
    }

    try {
      const chatMembership = await Chat.exists({ _id: chatId, users: authenticatedUserId });
      if (!chatMembership) {
        acknowledgeError(acknowledge, requestId, "CHAT_ACCESS_DENIED", "You are not authorized to join this chat");
        return;
      }
      await socket.join(getChatRoom(chatId));
      activeChats.add(chatId);
      await notificationQueue.markConversationActive(authenticatedUserId, chatId, socket.id, 45_000);
      observeSocketEvent("join_chat", eventStartedAt);
      acknowledge?.({ ok: true, requestId });
    } catch {
      logger.error("socket.join.failed", { connectionId: socket.id, requestId, instanceId });
      acknowledgeError(acknowledge, requestId, "SOCKET_JOIN_FAILED", "The chat room could not be joined");
    }
  });

  socket.on("leave chat", async (chatId: unknown, acknowledge?: SocketAcknowledgement) => {
    const eventStartedAt = process.hrtime.bigint();
    const requestId = randomUUID();
    if (typeof chatId !== "string" || !mongoose.isValidObjectId(chatId)) {
      acknowledgeError(acknowledge, requestId, "INVALID_CHAT_ID", "The chat identifier is invalid");
      return;
    }
    await socket.leave(getChatRoom(chatId));
    activeChats.delete(chatId);
    await notificationQueue.clearConversationActive(authenticatedUserId, chatId, socket.id).catch(() => undefined);
    observeSocketEvent("leave_chat", eventStartedAt);
    acknowledge?.({ ok: true, requestId });
  });

  socket.on("presence:refresh", async (acknowledge?: SocketAcknowledgement) => {
    const eventStartedAt = process.hrtime.bigint();
    const requestId = randomUUID();
    try {
      const decision = await limiter.consume(authenticatedUserId, "join");
      if (!decision.allowed) { acknowledgeError(acknowledge, requestId, "SOCKET_RATE_LIMITED", "Too many presence refreshes", Math.ceil(decision.retryAfterMs / 1_000)); return; }
      if (io) await emitPresenceSnapshot(socket, presence, authenticatedUserId);
      observeSocketEvent("presence_refresh", eventStartedAt);
      acknowledge?.({ ok: true, requestId });
    } catch { acknowledgeError(acknowledge, requestId, "PRESENCE_REFRESH_FAILED", "Presence could not be refreshed"); }
  });

  socket.on("new message", async (rawPayload: unknown, acknowledge?: SocketAcknowledgement) => {
    const eventStartedAt = process.hrtime.bigint();
    const requestId = randomUUID();
    let decision;
    try {
      decision = await limiter.consume(authenticatedUserId, "notification");
    } catch {
      acknowledgeError(acknowledge, requestId, "RATE_LIMIT_SERVICE_UNAVAILABLE", "Realtime protection is temporarily unavailable");
      return;
    }
    if (!decision.allowed) {
      acknowledgeError(acknowledge, requestId, "SOCKET_RATE_LIMITED", "Too many message notifications", Math.ceil(decision.retryAfterMs / 1_000));
      return;
    }
    if (!rawPayload || typeof rawPayload !== "object") {
      acknowledgeError(acknowledge, requestId, "INVALID_MESSAGE_NOTIFICATION", "The message notification is invalid");
      return;
    }
    const payload = rawPayload as { messageId?: unknown; chatId?: unknown };
    const messageId = typeof payload.messageId === "string" ? payload.messageId : "";
    const chatId = typeof payload.chatId === "string" ? payload.chatId : "";
    if (!mongoose.isValidObjectId(messageId) || !mongoose.isValidObjectId(chatId)) {
      acknowledgeError(acknowledge, requestId, "INVALID_MESSAGE_NOTIFICATION", "The message notification is invalid");
      return;
    }

    try {
      const chat = await Chat.findOne({ _id: chatId, users: authenticatedUserId }).select("users");
      const persistedMessage = chat
        ? await Message.exists({ _id: messageId, chat: chatId, sender: authenticatedUserId })
        : null;
      if (!chat || !persistedMessage) {
        acknowledgeError(acknowledge, requestId, "MESSAGE_ACCESS_DENIED", "The message cannot be published to this chat");
        return;
      }

      for (const userId of chat.users) {
        const recipientId = userId.toString();
        if (recipientId !== authenticatedUserId) {
          socket.to(getUserRoom(recipientId)).emit("message received", { messageId, chatId });
        }
      }
      observeSocketEvent("new_message", eventStartedAt);
      acknowledge?.({ ok: true, requestId });
    } catch {
      logger.error("socket.message_notification.failed", { connectionId: socket.id, requestId, instanceId });
      acknowledgeError(acknowledge, requestId, "MESSAGE_NOTIFICATION_FAILED", "The message notification could not be delivered");
    }
  });

  socket.on("emoji_blast", async (rawPayload: unknown, acknowledge?: SocketAcknowledgement) => {
    const eventStartedAt = process.hrtime.bigint();
    const requestId = randomUUID();
    let decision;
    try {
      decision = await limiter.consume(authenticatedUserId, "emoji");
    } catch {
      acknowledgeError(acknowledge, requestId, "RATE_LIMIT_SERVICE_UNAVAILABLE", "Realtime protection is temporarily unavailable");
      return;
    }
    if (!decision.allowed) {
      acknowledgeError(acknowledge, requestId, "SOCKET_RATE_LIMITED", "Too many emoji blasts", Math.ceil(decision.retryAfterMs / 1_000));
      return;
    }
    if (!rawPayload || typeof rawPayload !== "object") {
      acknowledgeError(acknowledge, requestId, "INVALID_EMOJI_BLAST", "The emoji blast is invalid");
      return;
    }
    const payload = rawPayload as { chatId?: unknown; emoji?: unknown };
    const chatId = typeof payload.chatId === "string" ? payload.chatId : "";
    const emoji = typeof payload.emoji === "string" ? payload.emoji.trim() : "";
    if (!mongoose.isValidObjectId(chatId) || !ALLOWED_EMOJI_BLASTS.has(emoji)) {
      acknowledgeError(acknowledge, requestId, "INVALID_EMOJI_BLAST", "The emoji blast is invalid");
      return;
    }

    try {
      const chat = await Chat.findOne({ _id: chatId, users: authenticatedUserId }).select("users");
      if (!chat) {
        acknowledgeError(acknowledge, requestId, "CHAT_ACCESS_DENIED", "You are not authorized to react in this chat");
        return;
      }
      // Private user rooms are derived from the committed membership projection,
      // so stale chat-room membership cannot leak an event during eviction.
      for (const userId of chat.users) {
        const recipientId = userId.toString();
        if (recipientId !== authenticatedUserId) {
          socket.to(getUserRoom(recipientId)).emit("emoji_blast", { chatId, emoji, senderId: authenticatedUserId });
        }
      }
      observeSocketEvent("emoji_blast", eventStartedAt);
      acknowledge?.({ ok: true, requestId });
    } catch {
      logger.error("socket.emoji.failed", { connectionId: socket.id, requestId, instanceId });
      acknowledgeError(acknowledge, requestId, "EMOJI_BLAST_FAILED", "The emoji blast could not be delivered");
    }
  });

  const broadcastTyping = async (chatId: string, typing: boolean): Promise<boolean> => {
    const chat = await Chat.findOne({ _id: chatId, users: authenticatedUserId }).select("users");
    if (!chat) return false;
    const payload = { chatId, userId: authenticatedUserId, typing, expiresAt: typing ? Date.now() + TYPING_EXPIRY_MS : null };
    for (const member of chat.users) {
      const recipientId = member.toString();
      if (recipientId !== authenticatedUserId) socket.to(getUserRoom(recipientId)).emit("typing:update", payload);
    }
    return true;
  };

  const handleTyping = async (typing: boolean, rawChatId: unknown, acknowledge?: SocketAcknowledgement): Promise<void> => {
    const eventStartedAt = process.hrtime.bigint();
    const requestId = randomUUID();
    let decision;
    try { decision = await limiter.consume(authenticatedUserId, "typing"); }
    catch { acknowledgeError(acknowledge, requestId, "RATE_LIMIT_SERVICE_UNAVAILABLE", "Realtime protection is temporarily unavailable"); return; }
    if (!decision.allowed) { acknowledgeError(acknowledge, requestId, "SOCKET_RATE_LIMITED", "Too many typing updates", Math.ceil(decision.retryAfterMs / 1_000)); return; }
    if (typeof rawChatId !== "string" || !mongoose.isValidObjectId(rawChatId)) { acknowledgeError(acknowledge, requestId, "INVALID_CHAT_ID", "The chat identifier is invalid"); return; }
    try {
      const authorized = await broadcastTyping(rawChatId, typing);
      if (!authorized) { acknowledgeError(acknowledge, requestId, "CHAT_ACCESS_DENIED", "You are not authorized to type in this chat"); return; }
      const existing = typingTimers.get(rawChatId); if (existing) clearTimeout(existing);
      if (typing) {
        const timer = setTimeout(() => { typingTimers.delete(rawChatId); void broadcastTyping(rawChatId, false); }, TYPING_EXPIRY_MS);
        timer.unref(); typingTimers.set(rawChatId, timer);
      } else typingTimers.delete(rawChatId);
      observeSocketEvent(typing ? "typing_start" : "typing_stop", eventStartedAt);
      acknowledge?.({ ok: true, requestId });
    } catch { acknowledgeError(acknowledge, requestId, "TYPING_UPDATE_FAILED", "The typing update could not be delivered"); }
  };
  socket.on("typing:start", (chatId: unknown, acknowledge?: SocketAcknowledgement) => void handleTyping(true, chatId, acknowledge));
  socket.on("typing:stop", (chatId: unknown, acknowledge?: SocketAcknowledgement) => void handleTyping(false, chatId, acknowledge));

  socket.on("disconnect", (reason) => {
    activeSocketConnections = Math.max(0, activeSocketConnections - 1);
    telemetry.increment("nexus_socket_disconnections_total", "Socket disconnections", { reason: String(reason).slice(0, 40) });
    telemetry.gauge("nexus_socket_active_connections", "Active Socket.IO connections on this process", {}, activeSocketConnections);
    if (expiryTimer) clearTimeout(expiryTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    for (const [chatId, timer] of typingTimers) { clearTimeout(timer); void broadcastTyping(chatId, false); }
    typingTimers.clear();
    for (const chatId of activeChats) void notificationQueue.clearConversationActive(authenticatedUserId, chatId, socket.id).catch(() => undefined);
    activeChats.clear();
    if (io) void presence.disconnect(authenticatedUserId, socket.id).then((offline) => {
      if (io && offline) return publishPresenceTransition(io, authenticatedUserId, false);
    }).catch(() => undefined);
    logger.info("socket.disconnected", { connectionId: socket.id, userId: authenticatedUserId, reason, instanceId });
  });
};
