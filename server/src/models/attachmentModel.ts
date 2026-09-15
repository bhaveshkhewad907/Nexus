import { Document, Schema, Types, model } from "mongoose";

export const ATTACHMENT_STATES = ["initiated", "uploaded", "scanning", "ready", "rejected", "expired", "failed", "cancelled"] as const;
export type AttachmentState = (typeof ATTACHMENT_STATES)[number];

export interface IAttachment extends Document {
  uploader: Types.ObjectId;
  chat: Types.ObjectId;
  clientUploadId: string;
  originalName: string;
  declaredContentType: string;
  declaredSize: number;
  declaredChecksum: string;
  storageKey: string;
  state: AttachmentState;
  expiresAt: Date;
  verifiedContentType?: string;
  verifiedSize?: number;
  verifiedChecksum?: string;
  scanAttempts: number;
  scanOutcome?: "clean" | "infected" | "invalid" | "error";
  scanCompletedAt?: Date;
  failureCode?: string;
  consumedByMessage?: Types.ObjectId;
  consumedAt?: Date;
  quotaReleased: boolean;
  createdAt: Date;
  updatedAt: Date;
  correlationId?: string;
}

const attachmentSchema = new Schema<IAttachment>({
  uploader: { type: Schema.Types.ObjectId, ref: "User", required: true, immutable: true },
  chat: { type: Schema.Types.ObjectId, ref: "Chat", required: true, immutable: true },
  clientUploadId: { type: String, required: true, maxlength: 36, immutable: true },
  originalName: { type: String, required: true, maxlength: 180, immutable: true },
  declaredContentType: { type: String, required: true, maxlength: 64, immutable: true },
  declaredSize: { type: Number, required: true, min: 1, immutable: true },
  declaredChecksum: { type: String, required: true, maxlength: 44, immutable: true, select: false },
  storageKey: { type: String, required: true, maxlength: 180, immutable: true, select: false },
  state: { type: String, enum: ATTACHMENT_STATES, required: true, default: "initiated" },
  expiresAt: { type: Date, required: true },
  verifiedContentType: { type: String, maxlength: 64 },
  verifiedSize: { type: Number, min: 1 },
  verifiedChecksum: { type: String, maxlength: 64, select: false },
  scanAttempts: { type: Number, required: true, min: 0, default: 0 },
  scanOutcome: { type: String, enum: ["clean", "infected", "invalid", "error"] },
  scanCompletedAt: Date,
  failureCode: { type: String, maxlength: 80 },
  consumedByMessage: { type: Schema.Types.ObjectId, ref: "Message" },
  consumedAt: Date,
  quotaReleased: { type: Boolean, required: true, default: false, select: false },
  correlationId: { type: String, maxlength: 128, select: false },
}, { timestamps: true });

attachmentSchema.set("toJSON", {
  transform: (_document, returned) => {
    const value = returned as unknown as Record<string, unknown>;
    value.fileName = value.originalName;
    value.contentType = value.verifiedContentType ?? value.declaredContentType;
    value.size = value.verifiedSize ?? value.declaredSize;
    for (const field of ["uploader", "chat", "clientUploadId", "originalName", "declaredContentType", "declaredSize", "declaredChecksum", "storageKey", "verifiedContentType", "verifiedSize", "verifiedChecksum", "scanAttempts", "scanOutcome", "scanCompletedAt", "failureCode", "quotaReleased", "correlationId", "__v"]) delete value[field];
    return value;
  },
});

attachmentSchema.index({ uploader: 1, clientUploadId: 1 }, { unique: true, name: "unique_attachment_upload_intent" });
attachmentSchema.index({ chat: 1, uploader: 1, state: 1 }, { name: "attachments_by_chat_uploader_state" });
attachmentSchema.index({ state: 1, expiresAt: 1 }, { name: "attachments_by_state_expiry" });
attachmentSchema.index({ consumedByMessage: 1 }, { name: "attachments_by_message", sparse: true });

export const Attachment = model<IAttachment>("Attachment", attachmentSchema);
