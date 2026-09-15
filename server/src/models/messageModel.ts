import mongoose, { Document, Schema, Types } from "mongoose";
import { MAX_MESSAGE_LENGTH } from "../config/limits";

export interface IMessage extends Document {
  sender: Types.ObjectId;
  content: string;
  chat: Types.ObjectId;
  clientMessageId?: string;
  attachments: Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const messageSchema = new Schema(
  {
    sender: { type: Schema.Types.ObjectId, ref: "User", required: true },
    content: {
      type: String,
      trim: true,
      default: "",
      maxlength: MAX_MESSAGE_LENGTH,
    },
    chat: { type: Schema.Types.ObjectId, ref: "Chat", required: true },
    // Optional at schema level for backward compatibility with existing rows;
    // required by the Phase 1 creation API for all new messages.
    clientMessageId: { type: String, maxlength: 36 },
    attachments: {
      type: [{ type: Schema.Types.ObjectId, ref: "Attachment" }],
      default: [],
    },
  },
  { timestamps: true },
);

// Supports `find({ chat }).sort({ createdAt: -1 })` pagination without an
// in-memory sort. The `chat` prefix also covers chat-only lookups.
messageSchema.index(
  { chat: 1, createdAt: -1, _id: -1 },
  { name: "messages_by_chat_created_at_and_id" },
);
messageSchema.index(
  { sender: 1, clientMessageId: 1 },
  {
    name: "unique_message_idempotency_key",
    unique: true,
    partialFilterExpression: { clientMessageId: { $type: "string" } },
  },
);

export const Message = mongoose.model<IMessage>("Message", messageSchema);
