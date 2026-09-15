import mongoose, { Schema, Types } from "mongoose";
import type { GroupRole } from "./chatModel";

export interface IGroupAuditEvent {
  chat: Types.ObjectId;
  actor: Types.ObjectId;
  action: "created" | "renamed" | "members_added" | "member_removed" | "member_left" | "role_changed" | "ownership_transferred";
  targetUsers: Types.ObjectId[];
  fromRole?: GroupRole;
  toRole?: GroupRole;
  createdAt: Date;
}

const groupAuditEventSchema = new Schema<IGroupAuditEvent>({
  chat: { type: Schema.Types.ObjectId, ref: "Chat", required: true },
  actor: { type: Schema.Types.ObjectId, ref: "User", required: true },
  action: { type: String, required: true, enum: ["created", "renamed", "members_added", "member_removed", "member_left", "role_changed", "ownership_transferred"] },
  targetUsers: [{ type: Schema.Types.ObjectId, ref: "User" }],
  fromRole: { type: String, enum: ["owner", "admin", "member"] },
  toRole: { type: String, enum: ["owner", "admin", "member"] },
  createdAt: { type: Date, default: Date.now, immutable: true },
}, { versionKey: false });

groupAuditEventSchema.index({ chat: 1, createdAt: -1 }, { name: "group_audit_by_chat_and_time" });

export const GroupAuditEvent = mongoose.model<IGroupAuditEvent>("GroupAuditEvent", groupAuditEventSchema);
