import mongoose, { Document, Schema, Types } from "mongoose";

export interface IPushSubscription extends Document {
  user: Types.ObjectId; endpointHash: string; endpoint?: string; p256dh?: string; auth?: string; expiresAt?: Date; lastSuccessAt?: Date;
}
const schema = new Schema<IPushSubscription>({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true },
  endpointHash: { type: String, required: true, maxlength: 64 },
  endpoint: { type: String, required: true, select: false, maxlength: 4096 },
  p256dh: { type: String, required: true, select: false, maxlength: 256 },
  auth: { type: String, required: true, select: false, maxlength: 256 },
  expiresAt: Date, lastSuccessAt: Date,
}, { timestamps: true });
schema.index({ endpointHash: 1 }, { unique: true, name: "push_endpoint_owner" });
schema.index({ user: 1, updatedAt: -1 }, { name: "push_by_user" });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, partialFilterExpression: { expiresAt: { $type: "date" } }, name: "push_expiry" });
export const PushSubscription = mongoose.model<IPushSubscription>("PushSubscription", schema);
