import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { Socket } from "socket.io";
import { User } from "../models/userModel";
import { Chat } from "../models/chatModel";
import { Message } from "../models/messageModel";

type SocketMiddlewareNext = (error?: Error) => void;
type SocketAcknowledgement = (result: {
  ok: boolean;
  error?: string;
}) => void;

const ALLOWED_EMOJI_BLASTS = new Set(["❤️", "🔥", "😂", "👍", "🎉"]);

const getUserRoom = (userId: string) => `user:${userId}`;
const getChatRoom = (chatId: string) => `chat:${chatId}`;

const getDocumentId = (value: unknown): string | null => {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || !("_id" in value)) return null;

  const id = (value as { _id?: unknown })._id;
  return typeof id === "string" ? id : null;
};

export const createSocketAuthenticator =
  (jwtSecret: string) =>
  async (socket: Socket, next: SocketMiddlewareNext): Promise<void> => {
    const token = socket.handshake.auth?.token;

    if (typeof token !== "string" || !token.trim()) {
      next(new Error("Authentication required"));
      return;
    }

    try {
      const decoded = jwt.verify(token, jwtSecret);
      const userId =
        typeof decoded !== "string" && typeof decoded.id === "string"
          ? decoded.id
          : null;

      if (!userId || !mongoose.isValidObjectId(userId)) {
        next(new Error("Authentication failed"));
        return;
      }

      const user = await User.exists({ _id: userId });

      if (!user) {
        next(new Error("Authentication failed"));
        return;
      }

      socket.data.userId = user._id.toString();
      next();
    } catch {
      next(new Error("Authentication failed"));
    }
  };

export const registerSocketHandlers = async (socket: Socket): Promise<void> => {
  const authenticatedUserId = socket.data.userId as string;

  await socket.join(getUserRoom(authenticatedUserId));
  socket.emit("connected");
  console.log(
    `[Socket] Authenticated user ${authenticatedUserId} connected as ${socket.id}`,
  );

  socket.on(
    "join chat",
    async (chatId: unknown, acknowledge?: SocketAcknowledgement) => {
      if (
        typeof chatId !== "string" ||
        !mongoose.isValidObjectId(chatId)
      ) {
        acknowledge?.({ ok: false, error: "Invalid chat ID" });
        return;
      }

      try {
        const chatMembership = await Chat.exists({
          _id: chatId,
          users: authenticatedUserId,
        });

        if (!chatMembership) {
          acknowledge?.({
            ok: false,
            error: "Not authorized to join this chat",
          });
          return;
        }

        await socket.join(getChatRoom(chatId));
        acknowledge?.({ ok: true });
      } catch (error) {
        console.error("[Socket] Failed to authorize chat room join", error);
        acknowledge?.({ ok: false, error: "Unable to join chat" });
      }
    },
  );

  socket.on(
    "new message",
    async (
      newMessageReceived: unknown,
      acknowledge?: SocketAcknowledgement,
    ) => {
      if (!newMessageReceived || typeof newMessageReceived !== "object") {
        acknowledge?.({ ok: false, error: "Invalid message payload" });
        return;
      }

      const payload = newMessageReceived as {
        _id?: unknown;
        chat?: unknown;
        sender?: unknown;
      };
      const messageId = getDocumentId({ _id: payload._id });
      const chatId = getDocumentId(payload.chat);
      const senderId = getDocumentId(payload.sender);

      if (
        !messageId ||
        !chatId ||
        !senderId ||
        !mongoose.isValidObjectId(messageId) ||
        !mongoose.isValidObjectId(chatId) ||
        senderId !== authenticatedUserId
      ) {
        acknowledge?.({ ok: false, error: "Invalid message payload" });
        return;
      }

      try {
        const chat = await Chat.findOne({
          _id: chatId,
          users: authenticatedUserId,
        }).select("users");

        if (!chat) {
          acknowledge?.({
            ok: false,
            error: "Not authorized to publish to this chat",
          });
          return;
        }

        const persistedMessage = await Message.exists({
          _id: messageId,
          chat: chatId,
          sender: authenticatedUserId,
        });

        if (!persistedMessage) {
          acknowledge?.({ ok: false, error: "Message not found" });
          return;
        }

        for (const userId of chat.users) {
          const recipientId = userId.toString();
          if (recipientId === authenticatedUserId) continue;

          socket
            .to(getUserRoom(recipientId))
            .emit("message received", newMessageReceived);
        }

        acknowledge?.({ ok: true });
      } catch (error) {
        console.error("[Socket] Failed to broadcast message", error);
        acknowledge?.({ ok: false, error: "Unable to broadcast message" });
      }
    },
  );

  socket.on(
    "emoji_blast",
    async (
      rawPayload: unknown,
      acknowledge?: SocketAcknowledgement,
    ) => {
      if (!rawPayload || typeof rawPayload !== "object") {
        acknowledge?.({ ok: false, error: "Invalid emoji blast payload" });
        return;
      }

      const payload = rawPayload as {
        chatId?: unknown;
        emoji?: unknown;
      };
      const chatId =
        typeof payload.chatId === "string" ? payload.chatId : "";
      const emoji =
        typeof payload.emoji === "string" ? payload.emoji.trim() : "";

      if (
        !mongoose.isValidObjectId(chatId) ||
        !ALLOWED_EMOJI_BLASTS.has(emoji)
      ) {
        acknowledge?.({ ok: false, error: "Invalid emoji blast payload" });
        return;
      }

      try {
        const chatMembership = await Chat.exists({
          _id: chatId,
          users: authenticatedUserId,
        });

        if (!chatMembership) {
          acknowledge?.({
            ok: false,
            error: "Not authorized to react in this chat",
          });
          return;
        }

        socket.to(getChatRoom(chatId)).emit("emoji_blast", {
          chatId,
          emoji,
          senderId: authenticatedUserId,
        });
        acknowledge?.({ ok: true });
      } catch (error) {
        console.error("[Socket] Failed to broadcast emoji blast", error);
        acknowledge?.({ ok: false, error: "Unable to broadcast emoji blast" });
      }
    },
  );

  socket.on("disconnect", () => {
    console.log(
      `[Socket] Authenticated user ${authenticatedUserId} disconnected`,
    );
  });
};
