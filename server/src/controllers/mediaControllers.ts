import { randomUUID } from "node:crypto";
import path from "node:path";
import mongoose from "mongoose";
import type { NextFunction, Response } from "express";
import type { AuthRequest } from "../middlewares/authMiddleware";
import { Attachment, type IAttachment } from "../models/attachmentModel";
import { Chat } from "../models/chatModel";
import { getEnvironment } from "../config/environment";
import { AppError, sendApiError } from "../lib/apiError";
import { getMediaRuntime } from "../services/mediaRuntimeService";
import { presentAttachment } from "../services/attachmentPresentationService";
import { releaseMediaQuota, reserveMediaQuota } from "../services/mediaQuotaService";

const safeName = (value: string): string => path.basename(value.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 180);

const requireMedia = () => {
  if (!getEnvironment().media.enabled) throw new AppError(503, "MEDIA_DISABLED", "Attachments are unavailable");
  try { return getMediaRuntime(); } catch { throw new AppError(503, "MEDIA_UNAVAILABLE", "Attachment storage is temporarily unavailable"); }
};

const requireMembership = async (chatId: string, userId: string): Promise<void> => {
  if (!await Chat.exists({ _id: chatId, users: userId })) throw new AppError(403, "CHAT_ACCESS_DENIED", "You are not authorized to access this chat");
};

const rejectIntent = async (attachment: IAttachment, code: string): Promise<void> => {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const changed = await Attachment.updateOne(
        { _id: attachment._id, consumedByMessage: { $exists: false }, state: { $in: ["initiated", "uploaded", "scanning", "ready"] } },
        { $set: { state: "rejected", failureCode: code }, $setOnInsert: {} },
        { session },
      );
      if (changed.modifiedCount === 1 && !attachment.quotaReleased) {
        await releaseMediaQuota(String(attachment.uploader), String(attachment.chat), attachment.declaredSize, session);
        await Attachment.updateOne({ _id: attachment._id }, { $set: { quotaReleased: true } }, { session });
      }
    });
  } finally { await session.endSession(); }
};

export const createUploadIntent = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  if (!req.user) { sendApiError(res, 401, "AUTH_REQUIRED", "Authentication is required"); return; }
  try {
    const { storage } = requireMedia();
    const input = req.body as { chatId: string; clientUploadId: string; fileName: string; contentType: string; size: number; checksum: string };
    const media = getEnvironment().media;
    if (input.size > media.maxFileBytes) throw new AppError(413, "FILE_TOO_LARGE", "The file exceeds the configured upload limit");
    await requireMembership(input.chatId, String(req.user._id));

    let attachment = await Attachment.findOne({ uploader: req.user._id, clientUploadId: input.clientUploadId }).select("+storageKey +declaredChecksum +quotaReleased");
    let existing = Boolean(attachment);
    if (attachment) {
      const matches = String(attachment.chat) === input.chatId && attachment.originalName === safeName(input.fileName)
        && attachment.declaredContentType === input.contentType && attachment.declaredSize === input.size && attachment.declaredChecksum === input.checksum;
      if (!matches) throw new AppError(409, "UPLOAD_ID_CONFLICT", "This upload identifier was already used");
      if (attachment.state !== "initiated" || attachment.expiresAt.getTime() <= Date.now()) throw new AppError(409, "UPLOAD_NOT_REUSABLE", "This upload intent can no longer be reused");
    } else {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          await reserveMediaQuota(String(req.user!._id), input.chatId, input.size, { user: media.maxPendingBytesPerUser, chat: media.maxPendingBytesPerChat }, session);
          [attachment] = await Attachment.create([{
            uploader: req.user!._id, chat: input.chatId, clientUploadId: input.clientUploadId,
            originalName: safeName(input.fileName), declaredContentType: input.contentType,
            declaredSize: input.size, declaredChecksum: input.checksum, storageKey: `media/${randomUUID()}`,
            correlationId: String(res.locals.requestId),
            expiresAt: new Date(Date.now() + media.intentTtlMs),
          }], { session });
        });
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
        existing = true;
      } finally { await session.endSession(); }
      attachment = await Attachment.findOne({ uploader: req.user._id, clientUploadId: input.clientUploadId }).select("+storageKey +declaredChecksum +quotaReleased");
      if (existing && attachment && (String(attachment.chat) !== input.chatId || attachment.originalName !== safeName(input.fileName)
        || attachment.declaredContentType !== input.contentType || attachment.declaredSize !== input.size || attachment.declaredChecksum !== input.checksum)) {
        throw new AppError(409, "UPLOAD_ID_CONFLICT", "This upload identifier was already used");
      }
    }
    if (!attachment) throw new AppError(500, "UPLOAD_INTENT_FAILED", "The upload intent could not be created");
    if (attachment.state !== "initiated" || attachment.expiresAt.getTime() <= Date.now()) throw new AppError(409, "UPLOAD_NOT_REUSABLE", "This upload intent can no longer be reused");
    const upload = await storage.createUploadUrl({ key: attachment.storageKey, contentType: attachment.declaredContentType, size: attachment.declaredSize, checksum: attachment.declaredChecksum, intentId: String(attachment._id) });
    res.status(existing ? 200 : 201).json({ attachment: presentAttachment(attachment), upload });
  } catch (error) { next(error); }
};

export const completeUpload = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  if (!req.user) { sendApiError(res, 401, "AUTH_REQUIRED", "Authentication is required"); return; }
  try {
    const { storage, queue } = requireMedia();
    const attachment = await Attachment.findOne({ _id: req.params.attachmentId, uploader: req.user._id }).select("+storageKey +declaredChecksum +quotaReleased");
    if (!attachment) throw new AppError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
    await requireMembership(String(attachment.chat), String(req.user._id));
    if (attachment.state === "uploaded") await queue.enqueue(String(attachment._id));
    if (["uploaded", "scanning", "ready"].includes(attachment.state)) { res.json({ attachment: presentAttachment(attachment) }); return; }
    if (attachment.state !== "initiated" || attachment.expiresAt.getTime() <= Date.now()) throw new AppError(409, "UPLOAD_NOT_COMPLETABLE", "This upload cannot be completed");
    const object = await storage.head(attachment.storageKey);
    const valid = object && object.size === attachment.declaredSize && object.contentType === attachment.declaredContentType
      && object.metadata.intent === String(attachment._id) && (!object.checksumSha256 || object.checksumSha256 === attachment.declaredChecksum);
    if (!valid) {
      await rejectIntent(attachment, "OBJECT_VERIFICATION_FAILED");
      if (object) await storage.delete(attachment.storageKey).catch(() => undefined);
      throw new AppError(422, "OBJECT_VERIFICATION_FAILED", "The uploaded object did not match the upload intent");
    }
    await Attachment.updateOne({ _id: attachment._id, state: "initiated" }, { $set: { state: "uploaded" } });
    await queue.enqueue(String(attachment._id));
    attachment.state = "uploaded";
    res.json({ attachment: presentAttachment(attachment) });
  } catch (error) { next(error); }
};

export const getAttachment = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  if (!req.user) { sendApiError(res, 401, "AUTH_REQUIRED", "Authentication is required"); return; }
  try {
    requireMedia();
    const attachment = await Attachment.findById(req.params.attachmentId);
    if (!attachment) throw new AppError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
    await requireMembership(String(attachment.chat), String(req.user._id));
    if (String(attachment.uploader) !== String(req.user._id) && !attachment.consumedByMessage) throw new AppError(403, "ATTACHMENT_ACCESS_DENIED", "You cannot access this attachment");
    res.json({ attachment: presentAttachment(attachment) });
  } catch (error) { next(error); }
};

export const getAttachmentDownload = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  if (!req.user) { sendApiError(res, 401, "AUTH_REQUIRED", "Authentication is required"); return; }
  try {
    const { storage } = requireMedia();
    const attachment = await Attachment.findById(req.params.attachmentId).select("+storageKey");
    if (!attachment || attachment.state !== "ready") throw new AppError(404, "ATTACHMENT_NOT_READY", "Attachment is not available");
    await requireMembership(String(attachment.chat), String(req.user._id));
    if (String(attachment.uploader) !== String(req.user._id) && !attachment.consumedByMessage) throw new AppError(403, "ATTACHMENT_ACCESS_DENIED", "You cannot access this attachment");
    res.json(await storage.createDownloadUrl(attachment.storageKey, attachment.originalName, attachment.verifiedContentType!));
  } catch (error) { next(error); }
};

export const cancelUpload = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  if (!req.user) { sendApiError(res, 401, "AUTH_REQUIRED", "Authentication is required"); return; }
  try {
    const { storage } = requireMedia();
    const attachment = await Attachment.findOne({ _id: req.params.attachmentId, uploader: req.user._id }).select("+storageKey +quotaReleased");
    if (!attachment) throw new AppError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found");
    if (attachment.consumedByMessage) throw new AppError(409, "ATTACHMENT_ALREADY_USED", "A sent attachment cannot be cancelled");
    if (!attachment.quotaReleased) {
      await rejectIntent(attachment, "CANCELLED");
      const cancelled = await Attachment.updateOne({ _id: attachment._id, consumedByMessage: { $exists: false }, state: "rejected", failureCode: "CANCELLED" }, { $set: { state: "cancelled" } });
      if (cancelled.modifiedCount !== 1) throw new AppError(409, "ATTACHMENT_CHANGED", "The attachment changed while being cancelled");
    }
    await storage.delete(attachment.storageKey).catch(() => undefined);
    res.status(204).end();
  } catch (error) { next(error); }
};
