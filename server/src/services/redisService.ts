import { createAdapter } from "@socket.io/redis-adapter";
import { createClient } from "redis";
import { logger } from "../config/logger";
import { setRedisDependencyStatus } from "../config/dependencyState";
import { createRedisRateLimiter, type SharedRateLimiter } from "./rateLimitService";
import { createRedisPresenceService, type PresenceService } from "./presenceService";
import { createRedisMediaQueue, type MediaQueue } from "./mediaQueueService";
import { createRedisNotificationQueue, type NotificationQueue } from "./notificationQueueService";

export interface RedisRuntime {
  adapter: ReturnType<typeof createAdapter>;
  limiter: SharedRateLimiter;
  presence: PresenceService;
  mediaQueue: MediaQueue;
  notificationQueue: NotificationQueue;
  close: () => Promise<void>;
}

export const createRedisRuntime = async (redisUrl: string, instanceId: string): Promise<RedisRuntime> => {
  setRedisDependencyStatus("unavailable");
  const commandClient = createClient({
    url: redisUrl,
    socket: {
      connectTimeout: 5_000,
      reconnectStrategy: (retries) => retries >= 3 ? false : Math.min(250 * 2 ** retries, 2_000),
    },
  });
  const publisher = commandClient.duplicate();
  const subscriber = commandClient.duplicate();
  const clients = [commandClient, publisher, subscriber];
  let outageLogged = false;

  const refreshStatus = (): void => {
    const ready = clients.every((client) => client.isReady);
    setRedisDependencyStatus(ready ? "connected" : "unavailable");
    if (ready) outageLogged = false;
  };
  for (const client of clients) {
    client.on("ready", refreshStatus);
    client.on("end", refreshStatus);
    client.on("error", () => {
      setRedisDependencyStatus("unavailable");
      if (!outageLogged) {
        outageLogged = true;
        logger.error("redis.connection.unavailable", { instanceId });
      }
    });
    client.on("reconnecting", () => {
      setRedisDependencyStatus("unavailable");
    });
  }

  try {
    await Promise.all(clients.map((client) => client.connect()));
    await commandClient.ping();
  } catch (error) {
    for (const client of clients) {
      if (client.isOpen) client.destroy();
    }
    throw error;
  }
  setRedisDependencyStatus("connected");
  logger.info("redis.connected", { instanceId, connectionCount: clients.length });

  return {
    adapter: createAdapter(publisher, subscriber),
    limiter: createRedisRateLimiter(commandClient),
    presence: createRedisPresenceService(commandClient),
    mediaQueue: createRedisMediaQueue(commandClient),
    notificationQueue: createRedisNotificationQueue(commandClient),
    close: async () => {
      setRedisDependencyStatus("unavailable");
      await Promise.all(clients.map(async (client) => {
        if (client.isReady) await client.close();
        else if (client.isOpen) client.destroy();
      }));
      logger.info("redis.closed", { instanceId });
    },
  };
};
