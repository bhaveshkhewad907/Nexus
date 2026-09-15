import dotenv from "dotenv";
dotenv.config();

import { hostname } from "os";
import mongoose from "mongoose";
import { loadEnvironment } from "./config/environment";
import { logger } from "./config/logger";
import { Chat } from "./models/chatModel";
import { Message } from "./models/messageModel";
import { Session } from "./models/sessionModel";
import { createGracefulShutdown } from "./operations/gracefulShutdown";
import { createNexusServerInstance } from "./runtime/serverInstance";
import { GroupAuditEvent } from "./models/groupAuditEventModel";
import { Attachment } from "./models/attachmentModel";
import { MediaQuota } from "./models/mediaQuotaModel";
import { backfillChatReadStates, backfillLegacyGroupMemberships } from "./services/groupMigrationService";
import { Notification } from "./models/notificationModel";
import { NotificationPreference } from "./models/notificationPreferenceModel";
import { PushSubscription } from "./models/pushSubscriptionModel";

const start = async (): Promise<void> => {
  let environment;
  try {
    environment = loadEnvironment();
  } catch (error) {
    logger.error("server.configuration.invalid", {
      reason: error instanceof Error ? error.message : "unknown_configuration_error",
    });
    process.exit(1);
  }

  const instanceId = process.env.RENDER_INSTANCE_ID || `${hostname()}:${process.pid}`;
  try {
    await mongoose.connect(environment.mongoUri);
    await Promise.all([Chat.createIndexes(), Message.createIndexes(), Session.createIndexes(), GroupAuditEvent.createIndexes(), Attachment.createIndexes(), MediaQuota.createIndexes(), Notification.createIndexes(), NotificationPreference.createIndexes(), PushSubscription.createIndexes()]);
    await backfillLegacyGroupMemberships();
    await backfillChatReadStates();
  } catch (error) {
    logger.error("server.startup.failed", {
      reason: "database_or_index_initialization_failed",
      errorName: error instanceof Error ? error.name : "UnknownError",
      instanceId,
    });
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
  }

  let serverInstance;
  try {
    serverInstance = await createNexusServerInstance(instanceId);
  } catch (error) {
    logger.error("server.startup.failed", {
      reason: "redis_coordination_initialization_failed",
      errorName: error instanceof Error ? error.name : "UnknownError",
      instanceId,
    });
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
  }

  const shutdown = createGracefulShutdown({
    closeTraffic: serverInstance.closeTraffic,
    disconnectCoordination: () => serverInstance.redisRuntime?.close() ?? Promise.resolve(),
    disconnectDatabase: () => mongoose.disconnect(),
    logger: {
      info: (message) => logger.info("server.shutdown", { message, instanceId }),
      error: (message) => logger.error("server.shutdown.failed", { message, instanceId }),
    },
  });
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    const port = await serverInstance.listen(environment.port);
    logger.info("server.started", {
      environment: environment.nodeEnv,
      port,
      allowedOriginCount: environment.allowedOrigins.length,
      instanceId,
      transport: "websocket",
      distributedRealtime: Boolean(serverInstance.redisRuntime),
    });
  } catch (error) {
    logger.error("server.startup.failed", {
      reason: "listener_initialization_failed",
      errorName: error instanceof Error ? error.name : "UnknownError",
      instanceId,
    });
    await serverInstance.redisRuntime?.close().catch(() => undefined);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
  }
};

void start();
