import { NextFunction, Response } from "express";
import mongoose, { Types } from "mongoose";
import { AuthRequest } from "../middlewares/authMiddleware";
import { Message, IMessage } from "../models/messageModel";
import { Chat } from "../models/chatModel";
import { MAX_PAGE_SIZE } from "../config/limits";
import { AppError, sendApiError } from "../lib/apiError";
import { Attachment } from "../models/attachmentModel";
import { getEnvironment } from "../config/environment";
import { releaseMediaQuota } from "../services/mediaQuotaService";
import { createMessageNotificationRecords } from "../services/notificationService";
import { dispatchCommittedNotifications } from "../services/notificationRuntimeService";

interface MessageCursor {
  createdAt: Date;
  id: Types.ObjectId;
}

const encodeCursor = (message: { createdAt: Date; _id: unknown }): string =>
  Buffer.from(
    JSON.stringify({ createdAt: message.createdAt.toISOString(), id: String(message._id) }),
  ).toString("base64url");

const decodeCursor = (cursor?: string): MessageCursor | null => {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      createdAt?: unknown;
      id?: unknown;
    };
    if (typeof parsed.createdAt !== "string" || typeof parsed.id !== "string" || !Types.ObjectId.isValid(parsed.id)) {
      return null;
    }
    const createdAt = new Date(parsed.createdAt);
    if (Number.isNaN(createdAt.getTime())) return null;
    return { createdAt, id: new Types.ObjectId(parsed.id) };
  } catch {
    return null;
  }
};

const populateMessage = async (messageId: Types.ObjectId | string): Promise<IMessage> => {
  const message = await Message.findById(messageId)
    .populate("sender", "name pic email")
    .populate("attachments", "originalName verifiedContentType verifiedSize state")
    .populate({ path: "chat", populate: { path: "users", select: "name pic email" } });
  if (!message) throw new AppError(500, "MESSAGE_READ_FAILED", "The saved message could not be loaded");
  return message;
};

export const sendMessage = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  if (!req.user) {
    sendApiError(res, 401, "AUTH_REQUIRED", "Authentication is required");
    return;
  }

  const { content, chatId, clientMessageId, attachments = [] } = req.body as {
    content: string;
    chatId: string;
    clientMessageId: string;
    attachments: string[];
  };
  const userId = req.user._id;
  const initialMembership = await Chat.exists({ _id: chatId, users: userId });
  if (!initialMembership) {
    sendApiError(res, 403, "CHAT_ACCESS_DENIED", "You are not authorized to access this chat");
    return;
  }
  const databaseSession = await mongoose.startSession();
  let persistedId: Types.ObjectId | null = null;
  let wasExisting = false;
  let notificationIds: string[] = [];
  let notificationRecipients: string[] = [];

  try {
    await databaseSession.withTransaction(async () => {
      const chat = await Chat.findOne({ _id: chatId, users: userId }).select("_id users isGroupChat").session(databaseSession);
      if (!chat) throw new AppError(403, "CHAT_ACCESS_DENIED", "You are not authorized to access this chat");

      const existing = await Message.findOne({ sender: userId, clientMessageId }).session(databaseSession);
      if (existing) {
        const existingAttachments = (existing.attachments ?? []).map(String);
        if (existing.chat.toString() !== chatId || existing.content !== content
          || existingAttachments.length !== attachments.length || existingAttachments.some((id, index) => id !== attachments[index])) {
          throw new AppError(409, "IDEMPOTENCY_KEY_CONFLICT", "This message identifier was already used");
        }
        persistedId = existing._id as Types.ObjectId;
        wasExisting = true;
        return;
      }

      const media = attachments.length > 0 ? getEnvironment().media : undefined;
      if (media && attachments.length > media.maxAttachmentsPerMessage) throw new AppError(422, "ATTACHMENT_LIMIT_EXCEEDED", "Too many attachments were selected");
      const readyAttachments = attachments.length === 0 ? [] : await Attachment.find({
        _id: { $in: attachments }, uploader: userId, chat: chat._id, state: "ready", consumedByMessage: { $exists: false },
      }).select("declaredSize +quotaReleased").session(databaseSession);
      if (readyAttachments.length !== attachments.length) throw new AppError(409, "ATTACHMENT_NOT_READY", "Every attachment must be ready, owned by you, and unused");
      const totalBytes = readyAttachments.reduce((sum, attachment) => sum + attachment.declaredSize, 0);
      if (media && totalBytes > media.maxMessageBytes) throw new AppError(413, "MESSAGE_ATTACHMENTS_TOO_LARGE", "The attachments exceed the per-message limit");

      const [created] = await Message.create(
        [{ sender: userId, content, chat: chat._id, clientMessageId, attachments }],
        { session: databaseSession },
      );
      if (attachments.length > 0) {
        const consumed = await Attachment.updateMany(
          { _id: { $in: attachments }, uploader: userId, chat: chat._id, state: "ready", consumedByMessage: { $exists: false } },
          { $set: { consumedByMessage: created._id, consumedAt: new Date() } }, { session: databaseSession },
        );
        if (consumed.modifiedCount !== attachments.length) throw new AppError(409, "ATTACHMENT_CHANGED", "An attachment changed while sending the message");
        for (const attachment of readyAttachments) {
          if (!attachment.quotaReleased) {
            await releaseMediaQuota(String(userId), chatId, attachment.declaredSize, databaseSession);
            await Attachment.updateOne({ _id: attachment._id }, { $set: { quotaReleased: true } }, { session: databaseSession });
          }
        }
      }
      const updated = await Chat.updateOne(
        { _id: chat._id, users: userId },
        { $set: { latestMessage: created._id } },
        { session: databaseSession },
      );
      if (updated.matchedCount !== 1) {
        throw new AppError(409, "CHAT_CHANGED", "The conversation changed while sending the message");
      }
      const notifications = await createMessageNotificationRecords(chat, created._id as Types.ObjectId, userId, databaseSession, String(res.locals.requestId));
      notificationIds = notifications.map((notification) => String(notification._id));
      notificationRecipients = notifications.map((notification) => String(notification.recipient));
      persistedId = created._id as Types.ObjectId;
    });

    if (!persistedId) throw new AppError(500, "MESSAGE_WRITE_FAILED", "The message could not be saved");
    const message = await populateMessage(persistedId);
    if (!wasExisting && notificationIds.length) void dispatchCommittedNotifications(notificationIds, notificationRecipients);
    res.status(wasExisting ? 200 : 201).json(message);
  } catch (error) {
    next(error);
  } finally {
    await databaseSession.endSession();
  }
};

export const allMessages = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  if (!req.user) {
    sendApiError(res, 401, "AUTH_REQUIRED", "Authentication is required");
    return;
  }

  try {
    const { chatId } = req.params;
    const chatMembership = await Chat.exists({ _id: chatId, users: req.user._id });
    if (!chatMembership) {
      sendApiError(res, 403, "CHAT_ACCESS_DENIED", "You are not authorized to access this chat");
      return;
    }

    const validatedQuery = res.locals.validatedQuery as { cursor?: string; limit?: number } | undefined;
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, validatedQuery?.limit ?? 20));
    const cursor = decodeCursor(validatedQuery?.cursor);
    if (validatedQuery?.cursor && !cursor) {
      sendApiError(res, 400, "INVALID_CURSOR", "The message cursor is invalid");
      return;
    }

    const olderThan = cursor
      ? {
          $or: [
            { createdAt: { $lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
          ],
        }
      : {};
    const results = await Message.find({ chat: chatMembership._id, ...olderThan })
      .populate("sender", "name pic email")
      .populate("attachments", "originalName verifiedContentType verifiedSize state")
      .populate("chat")
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1);
    const hasMore = results.length > limit;
    const messages = hasMore ? results.slice(0, limit) : results;
    const oldest = messages.length > 0 ? messages[messages.length - 1] : undefined;

    res.status(200).json({
      messages,
      hasMore,
      nextCursor: hasMore && oldest ? encodeCursor(oldest) : null,
    });
  } catch (error) {
    next(error);
  }
};
