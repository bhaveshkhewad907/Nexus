import webpush from "web-push";
import { getEnvironment } from "../config/environment";

export interface PushProvider { send(subscription: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string): Promise<{ statusCode: number }> }
export const createWebPushProvider = (): PushProvider => {
  const config = getEnvironment().notifications;
  if (!config.pushEnabled || !config.vapidPublicKey || !config.vapidPrivateKey || !config.vapidSubject) throw new Error("Web Push is not safely configured");
  webpush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
  return { async send(subscription, payload) { const response = await webpush.sendNotification(subscription, payload, { TTL: 60, urgency: "normal" }); return { statusCode: response.statusCode }; } };
};
