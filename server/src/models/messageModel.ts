import mongoose, { Document, Schema, Types } from "mongoose";
import { MAX_MESSAGE_LENGTH } from "../config/limits";

export interface IMessage extends Document {
  sender: Types.ObjectId;
  content: string;
  chat: Types.ObjectId;
}

const messageSchema = new Schema(
  {
    sender: { type: Schema.Types.ObjectId, ref: "User", required: true },
    content: {
      type: String,
      trim: true,
      required: true,
      maxlength: MAX_MESSAGE_LENGTH,
    },
    chat: { type: Schema.Types.ObjectId, ref: "Chat", required: true },
  },
  { timestamps: true },
);

// Supports `find({ chat }).sort({ createdAt: -1 })` pagination without an
// in-memory sort. The `chat` prefix also covers chat-only lookups.
messageSchema.index(
  { chat: 1, createdAt: -1 },
  { name: "messages_by_chat_and_created_at" },
);

export const Message = mongoose.model<IMessage>("Message", messageSchema);
