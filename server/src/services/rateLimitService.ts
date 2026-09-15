import { createHash } from "crypto";
import { createClient } from "redis";

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterMs: number;
}

export interface SharedRateLimiter {
  consume(namespace: string, identity: string, limit: number, windowMs: number): Promise<RateLimitDecision>;
}

const FIXED_WINDOW_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
return { count, ttl }
`;

const safeIdentity = (identity: string): string =>
  createHash("sha256").update(identity).digest("hex");

type RedisEvalClient = Pick<ReturnType<typeof createClient>, "eval">;

export const createRedisRateLimiter = (client: RedisEvalClient): SharedRateLimiter => ({
  async consume(namespace, identity, limit, windowMs) {
    const result = await client.eval(FIXED_WINDOW_SCRIPT, {
      keys: [`nexus:limit:${namespace}:${safeIdentity(identity)}`],
      arguments: [String(windowMs)],
    }) as [number, number];
    const count = Number(result[0]);
    const retryAfterMs = Math.max(1, Number(result[1]));
    return {
      allowed: count <= limit,
      limit,
      remaining: Math.max(0, limit - count),
      retryAfterMs,
    };
  },
});

export const createMemoryRateLimiter = (): SharedRateLimiter => {
  const counters = new Map<string, { count: number; resetAt: number }>();
  return {
    async consume(namespace, identity, limit, windowMs) {
      const now = Date.now();
      const key = `${namespace}:${identity}`;
      let counter = counters.get(key);
      if (!counter || counter.resetAt <= now) {
        counter = { count: 0, resetAt: now + windowMs };
        counters.set(key, counter);
      }
      counter.count += 1;
      return {
        allowed: counter.count <= limit,
        limit,
        remaining: Math.max(0, limit - counter.count),
        retryAfterMs: Math.max(1, counter.resetAt - now),
      };
    },
  };
};
