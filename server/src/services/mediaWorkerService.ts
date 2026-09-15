import mongoose from "mongoose";
import { Attachment, type AttachmentState, type IAttachment } from "../models/attachmentModel";
import type { MediaQueue } from "./mediaQueueService";
import type { ObjectStorageService } from "./objectStorageService";
import type { MalwareScanner } from "./clamAvScannerService";
import { releaseMediaQuota } from "./mediaQuotaService";
import { getEnvironment } from "../config/environment";
import { logger } from "../config/logger";
import { telemetry } from "../config/telemetry";

const LEASE_MS = 120_000;

export class MediaWorker {
  private stopped = false;
  private loopTimer?: NodeJS.Timeout;
  private cleanupTimer?: NodeJS.Timeout;

  constructor(private readonly queue: MediaQueue, private readonly storage: ObjectStorageService, private readonly scanner: MalwareScanner) {}

  start(): void {
    this.stopped = false;
    void this.tick();
    this.cleanupTimer = setInterval(() => void this.cleanup().catch((error) => logger.error("media.cleanup.failed", { errorName: error instanceof Error ? error.name : "UnknownError" })), getEnvironment().media.cleanupIntervalMs);
    this.cleanupTimer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.loopTimer) clearTimeout(this.loopTimer);
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    const media = getEnvironment().media;
    try {
      await this.scanner.checkReady();
      await this.queue.heartbeat(Math.max(30_000, media.scanPollMs * 10));
      await this.queue.requeueExpired();
      const queueState = await this.queue.telemetry();
      telemetry.gauge("nexus_queue_depth", "Queue entries by state", { queue: "media", state: "ready" }, queueState.ready);
      telemetry.gauge("nexus_queue_depth", "Queue entries by state", { queue: "media", state: "processing" }, queueState.processing);
      telemetry.gauge("nexus_queue_oldest_ready_age_ms", "Age of oldest ready queue entry", { queue: "media" }, queueState.oldestReadyAgeMs);
      const id = await this.queue.claim(LEASE_MS);
      if (id) await this.process(id);
    } catch (error) {
      telemetry.increment("nexus_worker_processing_failures_total", "Worker processing or polling failures", { worker: "media" });
      logger.warn("media.worker.poll_failed", { errorName: error instanceof Error ? error.name : "UnknownError" });
    } finally {
      if (!this.stopped) {
        this.loopTimer = setTimeout(() => void this.tick(), media.scanPollMs);
        this.loopTimer.unref();
      }
    }
  }

  private async finalize(attachment: IAttachment, state: AttachmentState, outcome: "clean" | "infected" | "invalid" | "error", failureCode?: string, expectedStates: AttachmentState[] = ["scanning"]): Promise<void> {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const current = await Attachment.findOne({ _id: attachment._id, consumedByMessage: { $exists: false }, state: { $in: expectedStates } }).select("+quotaReleased").session(session);
        if (!current) return;
        current.state = state;
        current.scanOutcome = outcome;
        current.scanCompletedAt = new Date();
        current.failureCode = failureCode;
        if (!current.quotaReleased && state !== "ready") {
          await releaseMediaQuota(String(current.uploader), String(current.chat), current.declaredSize, session);
          current.quotaReleased = true;
        }
        await current.save({ session });
      });
    } finally { await session.endSession(); }
  }

  private async process(id: string): Promise<void> {
    const media = getEnvironment().media;
    const attachment = await Attachment.findOneAndUpdate(
      { _id: id, state: { $in: ["uploaded", "scanning"] }, scanAttempts: { $lt: media.scanMaxAttempts } },
      { $set: { state: "scanning" }, $inc: { scanAttempts: 1 } }, { returnDocument: "after" },
    ).select("+storageKey +declaredChecksum +quotaReleased +correlationId");
    if (!attachment) { await this.queue.acknowledge(id); return; }
    try {
      const result = await this.scanner.inspect(await this.storage.read(attachment.storageKey), media.maxFileBytes);
      const expectedHex = Buffer.from(attachment.declaredChecksum, "base64").toString("hex");
      const valid = result.clean && result.detectedContentType === attachment.declaredContentType
        && result.size === attachment.declaredSize && result.checksumHex === expectedHex;
      if (result.infected) {
        telemetry.increment("nexus_attachment_lifecycle_total", "Attachment lifecycle outcomes", { outcome: "infected" });
        logger.info("media.scan.completed", { attachmentId: id, correlationId: attachment.correlationId, outcome: "infected", attempts: attachment.scanAttempts });
        await this.finalize(attachment, "rejected", "infected", "MALWARE_DETECTED");
        await this.storage.delete(attachment.storageKey).catch(() => undefined);
      } else if (!valid) {
        telemetry.increment("nexus_attachment_lifecycle_total", "Attachment lifecycle outcomes", { outcome: "invalid" });
        logger.info("media.scan.completed", { attachmentId: id, correlationId: attachment.correlationId, outcome: "invalid", attempts: attachment.scanAttempts });
        await this.finalize(attachment, "rejected", "invalid", "CONTENT_VERIFICATION_FAILED");
        await this.storage.delete(attachment.storageKey).catch(() => undefined);
      } else {
        telemetry.increment("nexus_attachment_lifecycle_total", "Attachment lifecycle outcomes", { outcome: "ready" });
        logger.info("media.scan.completed", { attachmentId: id, correlationId: attachment.correlationId, outcome: "ready", attempts: attachment.scanAttempts });
        await Attachment.updateOne({ _id: attachment._id, state: "scanning", consumedByMessage: { $exists: false } }, { $set: {
          state: "ready", scanOutcome: "clean", scanCompletedAt: new Date(), verifiedContentType: result.detectedContentType,
          verifiedSize: result.size, verifiedChecksum: result.checksumHex,
        } });
        logger.info("media.scan.ready", { attachmentId: id, correlationId: attachment.correlationId, bytes: result.size, attempts: attachment.scanAttempts });
      }
      await this.queue.acknowledge(id);
    } catch (error) {
      if (attachment.scanAttempts < media.scanMaxAttempts) {
        telemetry.increment("nexus_queue_retries_total", "Queue retry attempts", { queue: "media" });
        await Attachment.updateOne({ _id: attachment._id, state: "scanning" }, { $set: { state: "uploaded", scanOutcome: "error", failureCode: "SCAN_RETRY" } });
        await this.queue.enqueue(id, Math.min(30_000, 1_000 * 2 ** attachment.scanAttempts));
      } else {
        telemetry.increment("nexus_attachment_lifecycle_total", "Attachment lifecycle outcomes", { outcome: "scan_failed" });
        await this.finalize(attachment, "failed", "error", "SCAN_UNAVAILABLE");
        await this.storage.delete(attachment.storageKey).catch(() => undefined);
      }
      await this.queue.acknowledge(id);
      logger.warn("media.scan.failed", { attachmentId: id, correlationId: attachment.correlationId, attempts: attachment.scanAttempts, errorName: error instanceof Error ? error.name : "UnknownError" });
    }
  }

  async cleanup(): Promise<void> {
    const expired = await Attachment.find({
      consumedByMessage: { $exists: false }, expiresAt: { $lte: new Date() }, state: { $in: ["initiated", "uploaded", "scanning", "ready"] },
    }).select("+storageKey +quotaReleased").limit(200);
    for (const attachment of expired) {
      await this.finalize(attachment, "expired", "error", "UPLOAD_EXPIRED", ["initiated", "uploaded", "scanning", "ready"]);
      await this.storage.delete(attachment.storageKey).catch(() => undefined);
      await this.queue.acknowledge(String(attachment._id)).catch(() => undefined);
    }
    const stranded = await Attachment.find({ state: { $in: ["uploaded", "scanning"] } }).select("_id").limit(200);
    for (const attachment of stranded) await this.queue.enqueue(String(attachment._id));
    const stored = await this.storage.list("media/");
    const known = new Set((await Attachment.find({}).select("+storageKey").lean()).map((attachment) => attachment.storageKey));
    const orphanCutoff = Date.now() - getEnvironment().media.intentTtlMs;
    const orphans = stored.filter((object) => !known.has(object.key) && (object.lastModified?.getTime() ?? 0) < orphanCutoff);
    for (const orphan of orphans) await this.storage.delete(orphan.key).catch(() => undefined);
    logger.info("media.cleanup.completed", { expired: expired.length, requeued: stranded.length, orphansDeleted: orphans.length });
  }
}
