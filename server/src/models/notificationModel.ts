import mongoose, { Document, Schema, Types } from "mongoose";

export const NOTIFICATION_TYPES = ["direct_message", "group_message", "group_created", "members_added", "member_removed", "member_left", "ownership_transferred", "role_changed", "renamed"] as const;
export type NotificationType = typeof NOTIFICATION_TYPES[number];

export interface INotification extends Document {
  recipient: Types.ObjectId; type: NotificationType; actor?: Types.ObjectId; chat: Types.ObjectId;
  sourceMessage?: Types.ObjectId; eventKey: string; readAt?: Date; expiresAt: Date;
  pushState: "pending" | "delivered" | "suppressed" | "dead" | "not_applicable";
  pushAttempts: number; nextPushAttemptAt?: Date; lastPushCode?: string; createdAt: Date;
  correlationId?: string;
}

const notificationSchema = new Schema<INotification>({
  recipient: { type: Schema.Types.ObjectId, ref: "User", required: true },
  type: { type: String, enum: NOTIFICATION_TYPES, required: true },
  actor: { type: Schema.Types.ObjectId, ref: "User" },
  chat: { type: Schema.Types.ObjectId, ref: "Chat", required: true },
  sourceMessage: { type: Schema.Types.ObjectId, ref: "Message" },
  eventKey: { type: String, required: true, maxlength: 180 },
  readAt: Date,
  expiresAt: { type: Date, required: true },
  pushState: { type: String, enum: ["pending", "delivered", "suppressed", "dead", "not_applicable"], required: true },
  pushAttempts: { type: Number, default: 0, min: 0 }, nextPushAttemptAt: Date, lastPushCode: { type: String, maxlength: 64 },
  correlationId: { type: String, maxlength: 128, select: false },
}, { timestamps: true, toJSON: { transform: (_document, value: Record<string, unknown>) => { delete value.eventKey; delete value.sourceMessage; delete value.pushState; delete value.pushAttempts; delete value.nextPushAttemptAt; delete value.lastPushCode; delete value.expiresAt; delete value.correlationId; return value; } } });
notificationSchema.index({ recipient: 1, createdAt: -1, _id: -1 }, { name: "notifications_inbox" });
notificationSchema.index({ recipient: 1, readAt: 1, createdAt: -1 }, { name: "notifications_unread" });
notificationSchema.index({ recipient: 1, eventKey: 1 }, { name: "notifications_idempotency", unique: true });
notificationSchema.index({ expiresAt: 1 }, { name: "notifications_retention", expireAfterSeconds: 0 });
notificationSchema.index({ pushState: 1, nextPushAttemptAt: 1 }, { name: "notifications_delivery_recovery" });

export const Notification = mongoose.model<INotification>("Notification", notificationSchema);
