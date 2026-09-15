interface ShutdownLogger {
  info: (message: string) => void;
  error: (message: string, error?: unknown) => void;
}

interface GracefulShutdownOptions {
  closeTraffic: () => Promise<void>;
  disconnectDatabase: () => Promise<void>;
  disconnectCoordination?: () => Promise<void>;
  exit?: (code: number) => void;
  forceTimeoutMs?: number;
  logger?: ShutdownLogger;
}

export const createGracefulShutdown = ({
  closeTraffic,
  disconnectDatabase,
  disconnectCoordination = async () => undefined,
  exit = (code) => process.exit(code),
  forceTimeoutMs = 10_000,
  logger = console,
}: GracefulShutdownOptions) => {
  let shutdownPromise: Promise<void> | null = null;

  return (signal: NodeJS.Signals): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      logger.info(`[Shutdown] ${signal} received; draining traffic`);

      const forceExitTimer = setTimeout(() => {
        logger.error("[Shutdown] Graceful shutdown timed out");
        exit(1);
      }, forceTimeoutMs);
      forceExitTimer.unref();

      try {
        // Socket.IO closes its attached HTTP server after disconnecting clients.
        await closeTraffic();
        await disconnectCoordination();
        await disconnectDatabase();
        clearTimeout(forceExitTimer);
        logger.info("[Shutdown] HTTP, Socket.IO, Redis, and MongoDB closed");
        exit(0);
      } catch (error) {
        clearTimeout(forceExitTimer);
        logger.error("[Shutdown] Graceful shutdown failed", error);
        exit(1);
      }
    })();

    return shutdownPromise;
  };
};
