import type { RedisClientType } from "redis";

const READY = "nexus:notifications:ready"; const PROCESSING = "nexus:notifications:processing"; const DEAD = "nexus:notifications:dead";
const HEARTBEAT = "nexus:notifications:worker:heartbeat";
const CLAIM = `local v=redis.call('ZRANGEBYSCORE',KEYS[1],'-inf',ARGV[1],'LIMIT',0,1)[1]; if not v then return false end; redis.call('ZREM',KEYS[1],v); redis.call('ZADD',KEYS[2],ARGV[2],v); return v`;
const REQUEUE = `local v=redis.call('ZRANGEBYSCORE',KEYS[1],'-inf',ARGV[1],'LIMIT',0,100); for _,x in ipairs(v) do redis.call('ZREM',KEYS[1],x); redis.call('ZADD',KEYS[2],ARGV[1],x) end; return #v`;
type Client = Pick<RedisClientType, "zAdd" | "zRem" | "zCard" | "zRangeByScore" | "zRangeWithScores" | "zRemRangeByScore" | "eval" | "set" | "get" | "expire">;
export interface QueueTelemetry { ready: number; processing: number; dead: number; oldestReadyAgeMs: number }

export interface NotificationQueue {
  enqueue(id: string, delayMs?: number): Promise<void>; claim(leaseMs: number): Promise<string | null>; acknowledge(id: string): Promise<void>;
  retry(id: string, delayMs: number): Promise<void>; deadLetter(id: string): Promise<void>; requeueExpired(): Promise<number>; replayDead(limit?: number): Promise<number>;
  pruneDead(olderThan: number): Promise<number>;
  heartbeat(ttlMs: number): Promise<void>; workerHealthy(): Promise<boolean>;
  markConversationActive(userId: string, chatId: string, socketId: string, ttlMs: number): Promise<void>; clearConversationActive(userId: string, chatId: string, socketId: string): Promise<void>;
  isConversationActive(userId: string, chatId: string): Promise<boolean>;
  telemetry(): Promise<QueueTelemetry>;
}
const activeKey = (userId: string, chatId: string) => `nexus:notifications:active:${userId}:${chatId}`;

export const createRedisNotificationQueue = (client: Client): NotificationQueue => ({
  async enqueue(id, delayMs = 0) { await client.zAdd(READY, [{ score: Date.now() + delayMs, value: id }]); },
  async claim(leaseMs) { const value = await client.eval(CLAIM, { keys: [READY, PROCESSING], arguments: [String(Date.now()), String(Date.now() + leaseMs)] }); return typeof value === "string" ? value : null; },
  async acknowledge(id) { await client.zRem(PROCESSING, id); },
  async retry(id, delayMs) { await client.zRem(PROCESSING, id); await client.zAdd(READY, [{ score: Date.now() + delayMs, value: id }]); },
  async deadLetter(id) { await client.zRem(PROCESSING, id); await client.zAdd(DEAD, [{ score: Date.now(), value: id }]); },
  async requeueExpired() { return Number(await client.eval(REQUEUE, { keys: [PROCESSING, READY], arguments: [String(Date.now())] })); },
  async replayDead(limit = 100) { const ids = await client.zRangeByScore(DEAD, 0, Date.now(), { LIMIT: { offset: 0, count: limit } }); for (const id of ids) { await client.zRem(DEAD, id); await client.zAdd(READY, [{ score: Date.now(), value: id }]); } return ids.length; },
  async pruneDead(olderThan) { return client.zRemRangeByScore(DEAD, 0, olderThan); },
  async heartbeat(ttlMs) { await client.set(HEARTBEAT, String(Date.now()), { PX: ttlMs }); }, async workerHealthy() { return Boolean(await client.get(HEARTBEAT)); },
  async markConversationActive(userId, chatId, socketId, ttlMs) { const key = activeKey(userId, chatId); await client.zAdd(key, [{ score: Date.now() + ttlMs, value: socketId }]); await client.expire(key, Math.ceil(ttlMs / 1000) + 5); },
  async clearConversationActive(userId, chatId, socketId) { await client.zRem(activeKey(userId, chatId), socketId); },
  async isConversationActive(userId, chatId) { const key = activeKey(userId, chatId); const expired=await client.zRangeByScore(key, 0, Date.now());if(expired.length)await client.zRem(key,expired); return (await client.zCard(key)) > 0; },
  async telemetry() { const [ready,processing,dead,oldest]=await Promise.all([client.zCard(READY),client.zCard(PROCESSING),client.zCard(DEAD),client.zRangeWithScores(READY,0,0)]);return{ready,processing,dead,oldestReadyAgeMs:oldest[0]?Math.max(0,Date.now()-oldest[0].score):0}; },
});

export const createMemoryNotificationQueue = (): NotificationQueue => {
  const ready = new Map<string, number>(); const processing = new Map<string, number>(); const dead = new Map<string, number>(); const active = new Map<string, Map<string, number>>(); let heartbeat = 0;
  return {
    async enqueue(id, delayMs = 0) { ready.set(id, Date.now() + delayMs); }, async claim(leaseMs) { const next = [...ready].filter(([, at]) => at <= Date.now()).sort((a,b) => a[1]-b[1])[0]; if (!next) return null; ready.delete(next[0]); processing.set(next[0], Date.now()+leaseMs); return next[0]; },
    async acknowledge(id) { processing.delete(id); }, async retry(id, delayMs) { processing.delete(id); ready.set(id, Date.now()+delayMs); }, async deadLetter(id) { processing.delete(id); dead.set(id, Date.now()); },
    async requeueExpired() { let count=0; for (const [id,at] of processing) if(at<=Date.now()){processing.delete(id);ready.set(id,Date.now());count++;} return count; }, async replayDead(limit=100){const ids=[...dead.keys()].slice(0,limit); ids.forEach(id=>{dead.delete(id);ready.set(id,Date.now());});return ids.length;},
    async pruneDead(olderThan){let count=0;for(const[id,at]of dead)if(at<=olderThan){dead.delete(id);count++;}return count;},
    async heartbeat(ttlMs){heartbeat=Date.now()+ttlMs;}, async workerHealthy(){return heartbeat>Date.now();},
    async markConversationActive(userId,chatId,socketId,ttlMs){const key=`${userId}:${chatId}`; const sockets=active.get(key)??new Map();sockets.set(socketId,Date.now()+ttlMs);active.set(key,sockets);}, async clearConversationActive(userId,chatId,socketId){active.get(`${userId}:${chatId}`)?.delete(socketId);},
    async isConversationActive(userId,chatId){const sockets=active.get(`${userId}:${chatId}`);if(!sockets)return false;for(const [id,at] of sockets)if(at<=Date.now())sockets.delete(id);return sockets.size>0;},
    async telemetry(){const oldest=Math.min(...ready.values());return{ready:ready.size,processing:processing.size,dead:dead.size,oldestReadyAgeMs:Number.isFinite(oldest)?Math.max(0,Date.now()-oldest):0};},
  };
};
