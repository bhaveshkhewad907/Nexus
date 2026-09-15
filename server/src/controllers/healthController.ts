import { Request, Response } from "express";
import mongoose from "mongoose";
import { getMediaScannerDependencyStatus, getMediaStorageDependencyStatus, getNotificationWorkerDependencyStatus, getRedisDependencyStatus } from "../config/dependencyState";
import { telemetry } from "../config/telemetry";

export const getLiveness = (_req: Request, res: Response): void => {
  res.status(200).json({
    status: "ok",
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
};

export const getReadiness = (_req: Request, res: Response): void => {
  const databaseReady = mongoose.connection.readyState === 1;
  const redis = getRedisDependencyStatus();
  const mediaStorage = getMediaStorageDependencyStatus();
  const mediaScanner = getMediaScannerDependencyStatus();
  const notificationWorker = getNotificationWorkerDependencyStatus();
  const ready = databaseReady && redis !== "unavailable" && mediaStorage !== "unavailable" && mediaScanner !== "unavailable" && notificationWorker !== "unavailable";
  for (const [dependency, state] of Object.entries({ mongodb: databaseReady ? "connected" : "unavailable", redis, object_storage: mediaStorage, clamav: mediaScanner, notification_worker: notificationWorker })) {
    telemetry.gauge("nexus_dependency_health", "Dependency health where connected=1, disabled=0.5, unavailable=0", { dependency }, state === "connected" ? 1 : state === "disabled" ? 0.5 : 0);
  }
  res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    timestamp: new Date().toISOString(),
    dependencies: {
      database: databaseReady ? "connected" : "unavailable",
      redis,
      mediaStorage,
      mediaScanner,
      notificationWorker,
    },
  });
};
