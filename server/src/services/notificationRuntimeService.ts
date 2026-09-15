import type { Server } from "socket.io";
import { logger } from "../config/logger";
import type { NotificationQueue } from "./notificationQueueService";
import { createMemoryNotificationQueue } from "./notificationQueueService";

let queue: NotificationQueue | undefined; let io: Server | undefined;
const localQueue = createMemoryNotificationQueue();
export const configureNotificationRuntime = (configuredQueue: NotificationQueue, server?: Server): void => { queue = configuredQueue; io = server; };
export const clearNotificationRuntime = (): void => { queue = undefined; io = undefined; };
export const getNotificationQueue = (): NotificationQueue => queue ?? localQueue;
export const dispatchCommittedNotifications = async (ids: string[], recipients: string[]): Promise<void> => {
  recipients.forEach((recipient) => io?.to(`user:${recipient}`).emit("notification:new", { refresh: true }));
  await Promise.all(ids.map((id) => queue?.enqueue(id).catch(() => logger.error("notification.enqueue.failed", { notificationId: id }))));
};
