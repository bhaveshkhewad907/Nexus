import mongoose, { Document, Schema, Types } from "mongoose";

export interface ISession extends Document {
  user: Types.ObjectId;
  refreshTokenHash: string;
  familyId: string;
  deviceId: string;
  expiresAt: Date;
  revokedAt?: Date;
  revokeReason?: string;
  lastRotatedAt: Date;
}

const sessionSchema = new Schema<ISession>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    refreshTokenHash: { type: String, required: true, select: false },
    familyId: { type: String, required: true, index: true },
    deviceId: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date },
    revokeReason: { type: String, maxlength: 80 },
    lastRotatedAt: { type: Date, required: true },
  },
  { timestamps: true },
);

sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "expired_sessions_ttl" });
sessionSchema.index({ user: 1, familyId: 1 }, { name: "sessions_by_user_and_family" });

export const Session = mongoose.model<ISession>("Session", sessionSchema);
