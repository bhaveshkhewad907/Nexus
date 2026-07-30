import { rateLimit } from "express-rate-limit";

export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1_000;
export const GENERAL_RATE_LIMIT = 100;
export const AUTH_RATE_LIMIT = 10;

interface LimiterOptions {
  limit: number;
  message: string;
  windowMs?: number;
}

export const createRateLimiter = ({
  limit,
  message,
  windowMs = RATE_LIMIT_WINDOW_MS,
}: LimiterOptions) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: (req) => req.method === "OPTIONS",
    handler: (_req, res) => {
      res.status(429).json({ message });
    },
  });

export const apiRateLimiter = createRateLimiter({
  limit: GENERAL_RATE_LIMIT,
  message: "Too many API requests. Please try again later.",
});

// Login and registration share this stricter per-IP budget.
export const authRateLimiter = createRateLimiter({
  limit: AUTH_RATE_LIMIT,
  message: "Too many authentication attempts. Please try again later.",
});
