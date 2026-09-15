import { createServer, type Server as HttpServer } from "http";
import { Server as SocketServer } from "socket.io";
import { createApp } from "../app";
import { getEnvironment } from "../config/environment";
import { setMediaScannerDependencyStatus, setMediaStorageDependencyStatus, setNotificationWorkerDependencyStatus, setRedisDependencyStatus } from "../config/dependencyState";
import { createMemoryRateLimiter } from "../services/rateLimitService";
import { createRedisRuntime, type RedisRuntime } from "../services/redisService";
import { createSocketLimiter } from "../socket/socketLimiter";
import { createConnectionAttemptGuard, createSocketAuthenticator, registerSocketHandlers } from "../socket/socketSecurity";
import { configureGroupRealtime } from "../services/groupRealtimeService";
import { configureReadRealtime } from "../services/readRealtimeService";
import { createMemoryPresenceService, PRESENCE_SWEEP_MS } from "../services/presenceService";
import { publishPresenceTransition } from "../services/awarenessRealtimeService";
import { logger } from "../config/logger";
import { createS3ObjectStorage } from "../services/objectStorageService";
import { clearMediaRuntime, configureMediaRuntime } from "../services/mediaRuntimeService";
import { clearNotificationRuntime, configureNotificationRuntime } from "../services/notificationRuntimeService";
import { createMemoryNotificationQueue } from "../services/notificationQueueService";
import { telemetry } from "../config/telemetry";

export interface NexusServerInstance {
  httpServer: HttpServer;
  io: SocketServer;
  redisRuntime?: RedisRuntime;
  listen: (port?: number, host?: string) => Promise<number>;
  closeTraffic: () => Promise<void>;
}

export const createNexusServerInstance = async (instanceId: string): Promise<NexusServerInstance> => {
  const environment = getEnvironment();
  const redisRuntime = environment.redisUrl
    ? await createRedisRuntime(environment.redisUrl, instanceId)
    : undefined;
  if (!redisRuntime) setRedisDependencyStatus("disabled");
  let mediaHealthTimer: NodeJS.Timeout | undefined;
  let notificationHealthTimer: NodeJS.Timeout | undefined;
  if (environment.media.enabled) {
    if (!redisRuntime) throw new Error("Media requires Redis coordination");
    const storage = createS3ObjectStorage();
    await storage.checkReady();
    setMediaStorageDependencyStatus("connected");
    configureMediaRuntime(storage, redisRuntime.mediaQueue);
    const refreshMediaHealth = async (): Promise<void> => {
      try { await storage.checkReady(); setMediaStorageDependencyStatus("connected"); }
      catch { setMediaStorageDependencyStatus("unavailable"); }
      setMediaScannerDependencyStatus(await redisRuntime.mediaQueue.workerHealthy() ? "connected" : "unavailable");
      const state = await redisRuntime.mediaQueue.telemetry();
      telemetry.gauge("nexus_queue_depth", "Queue entries by state", { queue: "media", state: "ready" }, state.ready);
      telemetry.gauge("nexus_queue_depth", "Queue entries by state", { queue: "media", state: "processing" }, state.processing);
      telemetry.gauge("nexus_queue_oldest_ready_age_ms", "Age of oldest ready queue entry", { queue: "media" }, state.oldestReadyAgeMs);
    };
    await refreshMediaHealth();
    mediaHealthTimer = setInterval(() => void refreshMediaHealth().catch(() => setMediaScannerDependencyStatus("unavailable")), 10_000);
    mediaHealthTimer.unref();
  } else {
    clearMediaRuntime();
    setMediaStorageDependencyStatus("disabled");
    setMediaScannerDependencyStatus("disabled");
  }

  const sharedLimiter = redisRuntime?.limiter ?? createMemoryRateLimiter();
  const socketLimiter = createSocketLimiter(sharedLimiter);
  const presence = redisRuntime?.presence ?? createMemoryPresenceService();
  const app = createApp(sharedLimiter);
  const httpServer = createServer(app);
  const io = new SocketServer(httpServer, {
    pingTimeout: 60_000,
    transports: ["websocket"],
    cors: { origin: environment.allowedOrigins, credentials: true, methods: ["GET", "POST"] },
    allowRequest: createConnectionAttemptGuard(socketLimiter),
  });
  if (redisRuntime) io.adapter(redisRuntime.adapter);
  configureNotificationRuntime(redisRuntime?.notificationQueue ?? createMemoryNotificationQueue(), io);
  if (environment.notifications.pushEnabled && redisRuntime) {
    const refresh = async () => { setNotificationWorkerDependencyStatus(await redisRuntime.notificationQueue.workerHealthy() ? "connected" : "unavailable"); const state=await redisRuntime.notificationQueue.telemetry();for(const [name,value]of Object.entries({ready:state.ready,processing:state.processing,dead:state.dead}))telemetry.gauge("nexus_queue_depth","Queue entries by state",{queue:"notifications",state:name},value);telemetry.gauge("nexus_queue_oldest_ready_age_ms","Age of oldest ready queue entry",{queue:"notifications"},state.oldestReadyAgeMs); };
    await refresh(); notificationHealthTimer=setInterval(()=>void refresh().catch(()=>setNotificationWorkerDependencyStatus("unavailable")),10_000);notificationHealthTimer.unref();
  } else setNotificationWorkerDependencyStatus("disabled");
  configureGroupRealtime(io);
  configureReadRealtime(io);
  io.use(createSocketAuthenticator());
  io.on("connection", (socket) => void registerSocketHandlers(socket, socketLimiter, instanceId, presence, io).catch((error) => {
    logger.error("socket.initialization.failed", {
      connectionId: socket.id,
      instanceId,
      error: error instanceof Error ? error.message : "Unknown socket initialization error",
    });
    socket.disconnect(true);
  }));
  const sweepTimer = setInterval(() => void presence.sweep().then(async (offlineUsers) => {
    for (const userId of offlineUsers) await publishPresenceTransition(io, userId, false);
  }).catch(() => undefined), PRESENCE_SWEEP_MS);
  sweepTimer.unref();

  const closeTraffic = (): Promise<void> => new Promise((resolve, reject) => {
    clearInterval(sweepTimer);
    if (mediaHealthTimer) clearInterval(mediaHealthTimer);
    if (notificationHealthTimer) clearInterval(notificationHealthTimer);
    clearMediaRuntime();
    clearNotificationRuntime();
    void io.close((error) => {
      const errorCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (error && errorCode !== "ERR_SERVER_NOT_RUNNING") reject(error);
      else resolve();
    });
  });

  return {
    httpServer,
    io,
    redisRuntime,
    listen: (port = environment.port, host) => new Promise((resolve, reject) => {
      const onError = (error: Error): void => reject(error);
      httpServer.once("error", onError);
      httpServer.listen(port, host, () => {
        httpServer.off("error", onError);
        const address = httpServer.address();
        if (!address || typeof address === "string") reject(new Error("Server did not bind to a TCP port"));
        else resolve(address.port);
      });
    }),
    closeTraffic,
  };
};
