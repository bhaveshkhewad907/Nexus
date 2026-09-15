import dotenv from "dotenv";
import { hostname } from "node:os";
import { z } from "zod";
import { loadEnvironment } from "./config/environment";
import { logger } from "./config/logger";
import { createRedisRuntime } from "./services/redisService";

dotenv.config();

const argumentsSchema = z.tuple([
  z.literal("replay-dead"),
  z.coerce.number().int().min(1).max(1_000).default(100),
]);

const run = async (): Promise<void> => {
  const parsed = argumentsSchema.safeParse([process.argv[2], process.argv[3] ?? 100]);
  if (!parsed.success) {
    throw new Error("Usage: notificationOps replay-dead [limit: 1-1000]");
  }

  const environment = loadEnvironment();
  if (!environment.redisUrl) throw new Error("REDIS_URL is required for notification operations");

  const runtime = await createRedisRuntime(
    environment.redisUrl,
    `${hostname()}:notification-ops:${process.pid}`,
  );
  try {
    const replayed = await runtime.notificationQueue.replayDead(parsed.data[1]);
    logger.info("notification.dead_letter.replayed", { replayed });
  } finally {
    await runtime.close();
  }
};

void run().catch((error) => {
  logger.error("notification.operation.failed", {
    errorName: error instanceof Error ? error.name : "UnknownError",
  });
  process.exitCode = 1;
});
