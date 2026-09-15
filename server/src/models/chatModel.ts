import mongoose, { Document, Schema, Types } from "mongoose";

export interface IChat extends Document {
  chatName: string;
  isGroupChat: boolean;
  users: Types.ObjectId[];
  directChatKey?: string;
  latestMessage?: Types.ObjectId;
  groupAdmin?: Types.ObjectId;
  memberships?: Array<{ user: Types.ObjectId; role: GroupRole; joinedAt: Date }>;
  createdAt?: Date;
  updatedAt?: Date;
  readStates?: Array<{
    user: Types.ObjectId;
    lastReadMessage?: Types.ObjectId;
    lastReadCreatedAt?: Date;
  }>;
}

export const GROUP_ROLES = ["owner", "admin", "member"] as const;
export type GroupRole = (typeof GROUP_ROLES)[number];

const membershipSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true },
  role: { type: String, enum: GROUP_ROLES, required: true },
  joinedAt: { type: Date, required: true, default: Date.now },
}, { _id: false });

const readStateSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true },
  lastReadMessage: { type: Schema.Types.ObjectId, ref: "Message" },
  lastReadCreatedAt: { type: Date },
}, { _id: false });

const chatSchema = new Schema(
  {
    chatName: { type: String, trim: true },
    isGroupChat: { type: Boolean, default: false },
    users: [{ type: Schema.Types.ObjectId, ref: "User" }],
    directChatKey: {
      type: String,
      select: false,
      maxlength: 49,
      match: /^[0-9a-f]{24}:[0-9a-f]{24}$/,
    },
    latestMessage: { type: Schema.Types.ObjectId, ref: "Message" },
    groupAdmin: { type: Schema.Types.ObjectId, ref: "User" }, // Required for managing groups
    memberships: {
      type: [membershipSchema],
      default: undefined,
      validate: [
        {
          validator: (memberships?: Array<{ user: Types.ObjectId }>) => !memberships || new Set(memberships.map((entry) => entry.user.toString())).size === memberships.length,
          message: "Group memberships must be unique",
        },
        {
          validator: (memberships?: Array<{ role: GroupRole }>) => !memberships?.length || memberships.filter((entry) => entry.role === "owner").length === 1,
          message: "A group must have exactly one owner",
        },
      ],
    },
    readStates: {
      type: [readStateSchema],
      default: undefined,
      select: false,
      validate: {
        validator: (states?: Array<{ user: Types.ObjectId }>) => !states || new Set(states.map((entry) => entry.user.toString())).size === states.length,
        message: "Chat read states must be unique per user",
      },
    },
  },
  { timestamps: true },
);

// Primary chat-list lookup: membership filtered and ordered by recent activity.
chatSchema.index(
  { users: 1, updatedAt: -1 },
  { name: "chats_by_member_and_updated_at" },
);

// A deterministic pair key lets MongoDB enforce one direct chat per user pair,
// even when multiple API requests race. Group chats never receive this field.
chatSchema.index(
  { directChatKey: 1 },
  {
    name: "unique_direct_chat_pair",
    unique: true,
    partialFilterExpression: {
      isGroupChat: false,
      directChatKey: { $type: "string" },
    },
  },
);

export const Chat = mongoose.model<IChat>("Chat", chatSchema);
