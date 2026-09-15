import dotenv from "dotenv";
dotenv.config();
import { hostname } from "node:os";
import mongoose from "mongoose";
import { loadEnvironment } from "./config/environment";
import { logger } from "./config/logger";
import { createRedisRuntime } from "./services/redisService";
import { createS3ObjectStorage } from "./services/objectStorageService";
import { createClamAvScanner } from "./services/clamAvScannerService";
import { MediaWorker } from "./services/mediaWorkerService";
import { Attachment } from "./models/attachmentModel";
import { MediaQuota } from "./models/mediaQuotaModel";

const start = async (): Promise<void> => {
  const environment = loadEnvironment();
  if (!environment.media.enabled || !environment.redisUrl) throw new Error("The media worker requires MEDIA_ENABLED and REDIS_URL");
  const instanceId = `${hostname()}:media:${process.pid}`;
  await mongoose.connect(environment.mongoUri);
  await Promise.all([Attachment.createIndexes(), MediaQuota.createIndexes()]);
  const redis = await createRedisRuntime(environment.redisUrl, instanceId);
  const storage = createS3ObjectStorage();
  const scanner = createClamAvScanner();
  await Promise.all([storage.checkReady(), scanner.checkReady()]);
  const worker = new MediaWorker(redis.mediaQueue, storage, scanner);
  worker.start();
  logger.info("media.worker.started", { instanceId });
  let stopping = false;
  const stop = async (signal: string): Promise<void> => {
    if (stopping) return; stopping = true; worker.stop();
    logger.info("media.worker.stopping", { instanceId, signal });
    await redis.close(); await mongoose.disconnect(); process.exit(0);
  };
  process.once("SIGINT", () => void stop("SIGINT"));
  process.once("SIGTERM", () => void stop("SIGTERM"));
};
void start().catch((error) => { logger.error("media.worker.startup_failed", { errorName: error instanceof Error ? error.name : "UnknownError" }); process.exit(1); });
