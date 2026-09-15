import { createHash } from "crypto";
import { Types, type ClientSession } from "mongoose";
import { Chat, type IChat } from "../models/chatModel";
import { Notification, type NotificationType } from "../models/notificationModel";
import { NotificationPreference } from "../models/notificationPreferenceModel";
import { PushSubscription } from "../models/pushSubscriptionModel";
import { getEnvironment } from "../config/environment";

export const notificationExpiry = (): Date => new Date(Date.now() + getEnvironment().notifications.retentionDays * 86_400_000);
export const ensureNotificationPreferences = async (userId: string) => NotificationPreference.findOneAndUpdate({ user: userId }, { $setOnInsert: { user: userId } }, { upsert: true, returnDocument: "after", setDefaultsOnInsert: true });

export const createMessageNotificationRecords = async (chat: IChat, messageId: Types.ObjectId, actorId: Types.ObjectId, session: ClientSession, correlationId?: string) => {
  const type: NotificationType = chat.isGroupChat ? "group_message" : "direct_message";
  const recipients = (chat.users ?? []).filter((id) => !id.equals(actorId));
  if (!recipients.length) return [];
  return Notification.insertMany(recipients.map((recipient) => ({ recipient, type, actor: actorId, chat: chat._id, sourceMessage: messageId,
    eventKey: `message:${messageId}`, correlationId, expiresAt: notificationExpiry(), pushState: getEnvironment().notifications.pushEnabled ? "pending" : "not_applicable", ...(getEnvironment().notifications.pushEnabled ? { nextPushAttemptAt: new Date() } : {}) })), { session });
};

export const createGovernanceNotifications = async (chat: IChat, actorId: string, type: NotificationType, eventKey: string) => {
  const recipients = chat.users.map((member) => String((member as unknown as { _id?: unknown })._id ?? member)).filter((id) => id !== actorId);
  if (!recipients.length) return [];
  await Notification.bulkWrite(recipients.map((recipient) => ({ updateOne: { filter: { recipient: new Types.ObjectId(recipient), eventKey }, update: { $setOnInsert: {
    recipient: new Types.ObjectId(recipient), type, actor: new Types.ObjectId(actorId), chat: chat._id, eventKey, expiresAt: notificationExpiry(), pushState: "not_applicable",
  } }, upsert: true } })), { ordered: false });
  return Notification.find({ recipient: { $in: recipients }, eventKey }).select("_id recipient");
};

export const suppressRevokedChatNotifications = async (chatId: string, userIds: string[]) => {
  if (!userIds.length) return;
  await Notification.updateMany({ chat: chatId, recipient: { $in: userIds }, pushState: "pending" }, { $set: { pushState: "suppressed", lastPushCode: "MEMBERSHIP_REVOKED" } });
};

export const endpointDigest = (endpoint: string): string => createHash("sha256").update(endpoint).digest("hex");
export const currentAuthorizedNotification = async (notificationId: string, userId: string) => {
  const notification = await Notification.findOne({ _id: notificationId, recipient: userId });
  if (!notification) return null;
  const allowed = await Chat.exists({ _id: notification.chat, users: userId });
  return allowed ? notification : null;
};
export const removeUserSubscriptions = async (userId: string): Promise<void> => { await PushSubscription.deleteMany({ user: userId }); };
