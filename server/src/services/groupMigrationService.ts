import { Chat } from "../models/chatModel";
import { logger } from "../config/logger";

export const backfillLegacyGroupMemberships = async (): Promise<number> => {
  const groups = await Chat.find({ isGroupChat: true, $or: [
    { memberships: { $exists: false } }, { memberships: { $size: 0 } },
  ] }).select("users groupAdmin createdAt");
  let migrated = 0;
  for (const group of groups) {
    if (!group.users.length) continue;
    const configured = group.groupAdmin?.toString();
    const ownerId = group.users.some((id) => id.toString() === configured) ? configured! : group.users[0].toString();
    const result = await Chat.updateOne(
      { _id: group._id, $or: [{ memberships: { $exists: false } }, { memberships: { $size: 0 } }] },
      { $set: {
        groupAdmin: ownerId,
        memberships: group.users.map((user) => ({
          user, role: user.toString() === ownerId ? "owner" : "member", joinedAt: group.createdAt ?? new Date(),
        })),
      } },
    );
    migrated += result.modifiedCount;
  }
  if (migrated) logger.info("groups.memberships.backfilled", { count: migrated });
  return migrated;
};

export const backfillChatReadStates = async (): Promise<number> => {
  const chats = await Chat.find({ $or: [{ readStates: { $exists: false } }, { readStates: { $size: 0 } }] })
    .select("+readStates users latestMessage");
  let migrated = 0;
  const migratedAt = new Date();
  for (const chat of chats) {
    const result = await Chat.updateOne(
      { _id: chat._id, $or: [{ readStates: { $exists: false } }, { readStates: { $size: 0 } }] },
      { $set: { readStates: chat.users.map((user) => ({
        user,
        ...(chat.latestMessage ? { lastReadMessage: chat.latestMessage, lastReadCreatedAt: migratedAt } : {}),
      })) } },
    );
    migrated += result.modifiedCount;
  }
  if (migrated) logger.info("chats.read_states.backfilled", { count: migrated });
  return migrated;
};
