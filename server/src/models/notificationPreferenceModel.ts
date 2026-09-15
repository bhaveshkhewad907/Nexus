import mongoose, { Document, Schema, Types } from "mongoose";

export interface INotificationPreference extends Document {
  user: Types.ObjectId; pushEnabled: boolean; directMessages: boolean; groupMessages: boolean;
}
const schema = new Schema<INotificationPreference>({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  pushEnabled: { type: Boolean, default: false }, directMessages: { type: Boolean, default: true }, groupMessages: { type: Boolean, default: false },
}, { timestamps: true });
export const NotificationPreference = mongoose.model<INotificationPreference>("NotificationPreference", schema);
