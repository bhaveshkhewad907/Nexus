import type { RedisClientType } from "redis";

const READY = "nexus:media:scan:ready";
const PROCESSING = "nexus:media:scan:processing";
const WORKER_HEARTBEAT = "nexus:media:worker:heartbeat";
const CLAIM_SCRIPT = `
local item = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 1)[1]
if not item then return false end
redis.call('ZREM', KEYS[1], item)
redis.call('ZADD', KEYS[2], ARGV[2], item)
return item
`;
const ACK_SCRIPT = `redis.call('ZREM', KEYS[1], ARGV[1]); return 1`;
const REQUEUE_EXPIRED_SCRIPT = `
local items = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 100)
for _, item in ipairs(items) do
  redis.call('ZREM', KEYS[1], item)
  redis.call('ZADD', KEYS[2], ARGV[1], item)
end
return #items
`;

type MediaRedisClient = Pick<RedisClientType, "zAdd" | "zCard" | "zRangeWithScores" | "eval" | "set" | "get">;

export interface QueueTelemetry { ready: number; processing: number; dead: number; oldestReadyAgeMs: number }

export interface MediaQueue {
  enqueue(attachmentId: string, delayMs?: number): Promise<void>;
  claim(leaseMs: number): Promise<string | null>;
  acknowledge(attachmentId: string): Promise<void>;
  requeueExpired(): Promise<number>;
  heartbeat(ttlMs: number): Promise<void>;
  workerHealthy(): Promise<boolean>;
  telemetry(): Promise<QueueTelemetry>;
}

export const createRedisMediaQueue = (client: MediaRedisClient): MediaQueue => ({
  async enqueue(attachmentId, delayMs = 0) {
    await client.zAdd(READY, [{ score: Date.now() + delayMs, value: attachmentId }]);
  },
  async claim(leaseMs) {
    const result = await client.eval(CLAIM_SCRIPT, { keys: [READY, PROCESSING], arguments: [String(Date.now()), String(Date.now() + leaseMs)] });
    return typeof result === "string" ? result : null;
  },
  async acknowledge(attachmentId) {
    await client.eval(ACK_SCRIPT, { keys: [PROCESSING], arguments: [attachmentId] });
  },
  async requeueExpired() {
    return Number(await client.eval(REQUEUE_EXPIRED_SCRIPT, { keys: [PROCESSING, READY], arguments: [String(Date.now())] }));
  },
  async heartbeat(ttlMs) {
    await client.set(WORKER_HEARTBEAT, String(Date.now()), { PX: ttlMs });
  },
  async workerHealthy() { return Boolean(await client.get(WORKER_HEARTBEAT)); },
  async telemetry() {
    const [ready, processing, oldest] = await Promise.all([client.zCard(READY), client.zCard(PROCESSING), client.zRangeWithScores(READY, 0, 0)]);
    return { ready, processing, dead: 0, oldestReadyAgeMs: oldest[0] ? Math.max(0, Date.now() - oldest[0].score) : 0 };
  },
});
