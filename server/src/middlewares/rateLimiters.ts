import type { NextFunction, Request, RequestHandler, Response } from "express";
import { getEnvironment } from "../config/environment";
import { sendApiError } from "../lib/apiError";
import { createMemoryRateLimiter, type SharedRateLimiter } from "../services/rateLimitService";
import { telemetry } from "../config/telemetry";

export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1_000;
export const GENERAL_RATE_LIMIT = 100;
export const AUTH_RATE_LIMIT = 10;

interface LimiterOptions {
  limit: number;
  message: string;
  windowMs?: number;
  namespace?: string;
  limiter?: SharedRateLimiter;
}

export const createRateLimiter = ({
  limit,
  message,
  windowMs = RATE_LIMIT_WINDOW_MS,
  namespace = "test",
  limiter = createMemoryRateLimiter(),
}: LimiterOptions): RequestHandler =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.method === "OPTIONS") {
      next();
      return;
    }
    try {
      const result = await limiter.consume(namespace, req.ip || req.socket.remoteAddress || "unknown", limit, windowMs);
      res.setHeader("RateLimit-Limit", String(result.limit));
      res.setHeader("RateLimit-Remaining", String(result.remaining));
      if (result.allowed) {
        next();
        return;
      }
      const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1_000));
      telemetry.increment("nexus_rate_limit_rejections_total", "Rate-limit rejections", { surface: "http", action: namespace });
      res.setHeader("Retry-After", String(retryAfterSeconds));
      sendApiError(res, 429, "RATE_LIMITED", message, { retryAfterSeconds });
    } catch {
      const retryAfterSeconds = 1;
      res.setHeader("Retry-After", String(retryAfterSeconds));
      sendApiError(res, 503, "RATE_LIMIT_SERVICE_UNAVAILABLE", "Request protection is temporarily unavailable. Please retry shortly.", { retryAfterSeconds });
    }
  };

export const createHttpRateLimiters = (limiter?: SharedRateLimiter): {
  apiRateLimiter: RequestHandler;
  authRateLimiter: RequestHandler;
  mediaIntentRateLimiter: RequestHandler;
  mediaCompletionRateLimiter: RequestHandler;
} => {
  const environment = getEnvironment();
  const activeLimiter = limiter ?? createMemoryRateLimiter();
  return {
    apiRateLimiter: createRateLimiter({
      limiter: activeLimiter,
      namespace: "http:general",
      limit: environment.limits.httpGeneral,
      windowMs: environment.limits.httpWindowMs,
      message: "Too many API requests. Please try again later.",
    }),
    authRateLimiter: createRateLimiter({
      limiter: activeLimiter,
      namespace: "http:auth",
      limit: environment.limits.httpAuth,
      windowMs: environment.limits.httpWindowMs,
      message: "Too many authentication attempts. Please try again later.",
    }),
    mediaIntentRateLimiter: createRateLimiter({
      limiter: activeLimiter, namespace: "http:media:intent", limit: environment.media.intentRateLimit,
      windowMs: environment.limits.httpWindowMs, message: "Too many upload intents. Please try again later.",
    }),
    mediaCompletionRateLimiter: createRateLimiter({
      limiter: activeLimiter, namespace: "http:media:complete", limit: environment.media.completionRateLimit,
      windowMs: environment.limits.httpWindowMs, message: "Too many upload completion requests. Please try again later.",
    }),
  };
};
