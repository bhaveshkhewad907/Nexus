import mongoose, { Document, Schema, Types } from "mongoose";

export interface IMessage extends Document {
  sender: Types.ObjectId;
  content: string;
  chat: Types.ObjectId;
}

const messageSchema = new Schema(
  {
    sender: { type: Schema.Types.ObjectId, ref: "User", required: true },
    content: { type: String, trim: true, required: true },
    chat: { type: Schema.Types.ObjectId, ref: "Chat", required: true },
  },
  { timestamps: true },
);

// PRODUCTION UPGRADE: When fetching a chat, we will query messages by `chat` ID.
// Adding an index makes this query lightning fast as the database grows.
messageSchema.index({ chat: 1 });

export const Message = mongoose.model<IMessage>("Message", messageSchema);
