import { getEnvironment } from "../config/environment";
import { createMemoryRateLimiter, type RateLimitDecision, type SharedRateLimiter } from "../services/rateLimitService";

export type SocketAction = "connection" | "join" | "notification" | "emoji" | "typing";

export interface SocketEventLimiter {
  consume(key: string, action: SocketAction): Promise<RateLimitDecision>;
}

export const createSocketLimiter = (sharedLimiter: SharedRateLimiter): SocketEventLimiter => ({
  consume(key, action) {
    const { limits } = getEnvironment();
    const rules: Record<SocketAction, { limit: number; windowMs: number }> = {
      connection: { limit: limits.socketConnection, windowMs: limits.socketConnectionWindowMs },
      join: { limit: limits.socketJoin, windowMs: limits.socketEventWindowMs },
      notification: { limit: limits.socketMessage, windowMs: limits.socketEventWindowMs },
      emoji: { limit: limits.socketEmoji, windowMs: limits.socketEventWindowMs },
      typing: { limit: limits.socketTyping, windowMs: limits.socketEventWindowMs },
    };
    const rule = rules[action];
    return sharedLimiter.consume(`socket:${action}`, key, rule.limit, rule.windowMs);
  },
});

export const createSingleInstanceSocketLimiter = (): SocketEventLimiter =>
  createSocketLimiter(createMemoryRateLimiter());
