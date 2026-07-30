import mongoose, { Document, Schema, Types } from "mongoose";

export interface IChat extends Document {
  chatName: string;
  isGroupChat: boolean;
  users: Types.ObjectId[];
  directChatKey?: string;
  latestMessage?: Types.ObjectId;
  groupAdmin?: Types.ObjectId;
}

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
