import { createServer } from "http";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { Server } from "socket.io";
import { createApp } from "../src/app";
import { loadEnvironment } from "../src/config/environment";
import { Chat } from "../src/models/chatModel";
import { Message } from "../src/models/messageModel";
import { Session } from "../src/models/sessionModel";
import { createSocketAuthenticator, registerSocketHandlers } from "../src/socket/socketSecurity";
import { configureGroupRealtime } from "../src/services/groupRealtimeService";
import { createMemoryPresenceService } from "../src/services/presenceService";
import { configureReadRealtime } from "../src/services/readRealtimeService";
import { Attachment } from "../src/models/attachmentModel";
import { MediaQuota } from "../src/models/mediaQuotaModel";
import { createRedisRuntime, type RedisRuntime } from "../src/services/redisService";
import { createS3ObjectStorage } from "../src/services/objectStorageService";
import { createClamAvScanner } from "../src/services/clamAvScannerService";
import { configureMediaRuntime, clearMediaRuntime } from "../src/services/mediaRuntimeService";
import { MediaWorker } from "../src/services/mediaWorkerService";
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import webpush from "web-push";
import { Notification } from "../src/models/notificationModel";
import { NotificationPreference } from "../src/models/notificationPreferenceModel";
import { PushSubscription } from "../src/models/pushSubscriptionModel";
import { configureNotificationRuntime, clearNotificationRuntime } from "../src/services/notificationRuntimeService";
import { createMemoryNotificationQueue } from "../src/services/notificationQueueService";

const main = async (): Promise<void> => {
  const replicaSet = process.env.TEST_MONGO_URI
    ? null
    : await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  const mongoUri = process.env.TEST_MONGO_URI || replicaSet!.getUri("nexus_e2e");
  const mediaEnabled = process.env.TEST_MEDIA === "1";
  const notificationsEnabled = process.env.TEST_NOTIFICATIONS === "1";
  const vapid = notificationsEnabled ? webpush.generateVAPIDKeys() : undefined;
  const environment = loadEnvironment({
    NODE_ENV: "test",
    PORT: "5001",
    MONGO_URI: mongoUri,
    JWT_SECRET: "phase-1-e2e-secret-that-is-at-least-32-characters",
    CLIENT_URLS: "http://localhost:3000",
    HTTP_GENERAL_RATE_LIMIT: "10000",
    HTTP_AUTH_RATE_LIMIT: "100",
    ...(notificationsEnabled ? { REDIS_URL: process.env.TEST_REDIS_URL, PUSH_ENABLED: "true", VAPID_PUBLIC_KEY: vapid!.publicKey, VAPID_PRIVATE_KEY: vapid!.privateKey, VAPID_SUBJECT: "mailto:e2e@example.com" } : {}),
    ...(mediaEnabled ? {
      REDIS_URL: process.env.TEST_REDIS_URL,
      MEDIA_ENABLED: "true", S3_ENDPOINT: process.env.TEST_S3_ENDPOINT, S3_BUCKET: "nexus-e2e-media",
      S3_ACCESS_KEY_ID: process.env.TEST_S3_ACCESS_KEY_ID || "nexus-test", S3_SECRET_ACCESS_KEY: process.env.TEST_S3_SECRET_ACCESS_KEY || "nexus-test-secret", S3_FORCE_PATH_STYLE: "true",
      CLAMAV_HOST: process.env.TEST_CLAMAV_HOST || "127.0.0.1", MEDIA_SCAN_POLL_MS: "100",
    } : {}),
  });
  await mongoose.connect(mongoUri);
  await mongoose.connection.dropDatabase();
  await Promise.all([Chat.createIndexes(), Message.createIndexes(), Session.createIndexes(), Attachment.createIndexes(), MediaQuota.createIndexes(), Notification.createIndexes(), NotificationPreference.createIndexes(), PushSubscription.createIndexes()]);

  let redis: RedisRuntime | undefined; let mediaWorker: MediaWorker | undefined;
  if (mediaEnabled || notificationsEnabled) {
    redis = await createRedisRuntime(environment.redisUrl!, mediaEnabled ? "media-browser-e2e" : "notification-browser-e2e");
  }
  if (mediaEnabled) {
    const endpoint = environment.media.endpoint!;
    const s3 = new S3Client({ endpoint, region: "auto", forcePathStyle: true, credentials: { accessKeyId: environment.media.accessKeyId!, secretAccessKey: environment.media.secretAccessKey! } });
    await s3.send(new CreateBucketCommand({ Bucket: environment.media.bucket! })).catch((error: { name?: string }) => { if (error.name !== "BucketAlreadyOwnedByYou") throw error; });
    const storage = createS3ObjectStorage(); const scanner = createClamAvScanner(); await scanner.checkReady();
    configureMediaRuntime(storage, redis.mediaQueue); mediaWorker = new MediaWorker(redis.mediaQueue, storage, scanner); mediaWorker.start();
  }

  const app = express();
  let stop: () => Promise<void>;
  app.post("/__e2e/shutdown", (_request, response) => {
    response.set("Connection", "close").status(202).end();
    setImmediate(() => void stop());
  });
  app.use(createApp(redis?.limiter));
  const httpServer = createServer(app);
  const io = new Server(httpServer, { cors: { origin: "http://localhost:3000", credentials: true } });
  configureNotificationRuntime(redis?.notificationQueue ?? createMemoryNotificationQueue(), io);
  configureGroupRealtime(io);
  configureReadRealtime(io);
  io.use(createSocketAuthenticator());
  const presence = createMemoryPresenceService();
  io.on("connection", (socket) => void registerSocketHandlers(socket, undefined, "e2e", presence, io));
  httpServer.listen(5001, "127.0.0.1", () => console.log("Nexus E2E API ready on 5001"));

  let stopping = false;
  stop = async () => {
    if (stopping) return;
    stopping = true;
    await new Promise<void>((resolve) => io.close(() => resolve()));
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    mediaWorker?.stop(); clearMediaRuntime(); clearNotificationRuntime(); await redis?.close();
    await mongoose.disconnect();
    await replicaSet?.stop();
    process.exit(0);
  };
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
};

void main();
