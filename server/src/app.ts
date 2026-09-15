import express, { Application } from "express";
import cors from "cors";
import helmet from "helmet";
import userRoutes from "./routes/userRoutes";
import chatRoutes from "./routes/chatRoutes";
import messageRoutes from "./routes/messageRoutes";
import mediaRoutes from "./routes/mediaRoutes";
import notificationRoutes from "./routes/notificationRoutes";
import { getLiveness, getReadiness } from "./controllers/healthController";
import { createHttpRateLimiters } from "./middlewares/rateLimiters";
import { errorHandler, notFound } from "./middlewares/errorMiddleware";
import { requestContext } from "./middlewares/requestContext";
import { requireCsrf } from "./middlewares/csrfMiddleware";
import { getEnvironment } from "./config/environment";
import { sendApiError } from "./lib/apiError";
import type { SharedRateLimiter } from "./services/rateLimitService";
import { getMetrics } from "./config/telemetry";

export const isAllowedOrigin = (origin: string | undefined, allowedOrigins: string[]): boolean =>
  origin === undefined || allowedOrigins.includes(origin);

export const createApp = (sharedRateLimiter?: SharedRateLimiter): Application => {
  const environment = getEnvironment();
  const app = express();
  const { apiRateLimiter, authRateLimiter, mediaIntentRateLimiter, mediaCompletionRateLimiter } = createHttpRateLimiters(sharedRateLimiter);

  if (environment.trustProxy) {
    const numericTrustProxy = Number(environment.trustProxy);
    app.set("trust proxy", Number.isInteger(numericTrustProxy) ? numericTrustProxy : environment.trustProxy);
  }

  app.use(requestContext);
  app.use(helmet());
  app.use(cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin, environment.allowedOrigins)) callback(null, true);
      else callback(new Error("Origin is not allowed"));
    },
    credentials: true,
    allowedHeaders: ["Content-Type", "X-CSRF-Token", "X-Request-ID", "Traceparent"],
    exposedHeaders: ["X-Request-ID", "Traceparent"],
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    maxAge: 600,
  }));
  app.use(express.json({ limit: "32kb" }));

  app.get("/live", getLiveness);
  app.get("/ready", getReadiness);
  app.get("/health", getLiveness);
  if (environment.observability.metricsEnabled) app.get("/internal/metrics", getMetrics);

  app.use("/api/user/register", authRateLimiter);
  app.use("/api/user/login", authRateLimiter);
  app.use("/api/user/refresh", authRateLimiter);
  app.use("/api/media/intents", mediaIntentRateLimiter);
  app.use("/api/media/:attachmentId/complete", mediaCompletionRateLimiter);
  app.use("/api", apiRateLimiter);
  app.use("/api", requireCsrf);

  app.use("/api/user", userRoutes);
  app.use("/api/chat", chatRoutes);
  app.use("/api/message", messageRoutes);
  app.use("/api/media", mediaRoutes);
  app.use("/api/notifications", notificationRoutes);

  app.use(notFound);
  app.use((error: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof Error && error.message === "Origin is not allowed") {
      sendApiError(res, 403, "ORIGIN_NOT_ALLOWED", "Request origin is not allowed");
      return;
    }
    errorHandler(error, req, res, next);
  });
  return app;
};
