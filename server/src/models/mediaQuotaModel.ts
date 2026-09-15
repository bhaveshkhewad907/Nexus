import { Schema, model } from "mongoose";

export interface IMediaQuota {
  _id: string;
  pendingBytes: number;
  updatedAt: Date;
}

const mediaQuotaSchema = new Schema<IMediaQuota>({
  _id: { type: String, required: true },
  pendingBytes: { type: Number, required: true, min: 0, default: 0 },
}, { timestamps: true });

export const MediaQuota = model<IMediaQuota>("MediaQuota", mediaQuotaSchema);
