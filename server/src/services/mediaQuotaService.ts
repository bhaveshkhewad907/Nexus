import type { ClientSession } from "mongoose";
import { MediaQuota } from "../models/mediaQuotaModel";
import { AppError } from "../lib/apiError";

const reserveOne = async (key: string, bytes: number, limit: number, session: ClientSession): Promise<void> => {
  const result = await MediaQuota.updateOne(
    { _id: key, pendingBytes: { $lte: limit - bytes } },
    { $inc: { pendingBytes: bytes } },
    { session },
  );
  if (result.matchedCount !== 1) throw new AppError(409, "MEDIA_QUOTA_EXCEEDED", "The pending attachment quota would be exceeded");
};

export const reserveMediaQuota = async (
  userId: string,
  chatId: string,
  bytes: number,
  limits: { user: number; chat: number },
  session: ClientSession,
): Promise<void> => {
  // Both counters must exist before the first transactional read establishes
  // its snapshot. This also avoids duplicate-key aborts on concurrent first uploads.
  await Promise.all([
    MediaQuota.updateOne({ _id: `user:${userId}` }, { $setOnInsert: { pendingBytes: 0 } }, { upsert: true }),
    MediaQuota.updateOne({ _id: `chat:${chatId}` }, { $setOnInsert: { pendingBytes: 0 } }, { upsert: true }),
  ]);
  await reserveOne(`user:${userId}`, bytes, limits.user, session);
  await reserveOne(`chat:${chatId}`, bytes, limits.chat, session);
};

export const releaseMediaQuota = async (userId: string, chatId: string, bytes: number, session?: ClientSession): Promise<void> => {
  // MongoDB does not support parallel operations within one transaction.
  await MediaQuota.updateOne({ _id: `user:${userId}` }, [{ $set: { pendingBytes: { $max: [0, { $subtract: ["$pendingBytes", bytes] }] } } }], { session, updatePipeline: true });
  await MediaQuota.updateOne({ _id: `chat:${chatId}` }, [{ $set: { pendingBytes: { $max: [0, { $subtract: ["$pendingBytes", bytes] }] } } }], { session, updatePipeline: true });
};
