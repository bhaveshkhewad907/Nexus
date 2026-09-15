import type { RedisClientType } from "redis";

export const PRESENCE_TTL_MS = 45_000;
export const PRESENCE_HEARTBEAT_MS = 15_000;
export const PRESENCE_SWEEP_MS = 10_000;

export interface PresenceService {
  connect(userId: string, socketId: string): Promise<boolean>;
  heartbeat(userId: string, socketId: string): Promise<boolean>;
  disconnect(userId: string, socketId: string): Promise<boolean>;
  onlineUsers(userIds: string[]): Promise<string[]>;
  sweep(): Promise<string[]>;
}

const userKey = (userId: string) => `nexus:presence:user:${userId}`;
const socketKey = (socketId: string) => `nexus:presence:socket:${socketId}`;
const EXPIRATIONS = "nexus:presence:expirations";
const member = (userId: string, socketId: string) => `${userId}|${socketId}`;

const CONNECT_SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
local wasOffline = redis.call('ZCARD', KEYS[1]) == 0
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[3])
redis.call('PEXPIRE', KEYS[1], ARGV[4])
redis.call('SET', KEYS[2], ARGV[5], 'PX', ARGV[6])
redis.call('ZADD', KEYS[3], ARGV[2], ARGV[7])
return wasOffline and 1 or 0
`;
const DISCONNECT_SCRIPT = `
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[2])
redis.call('DEL', KEYS[2])
redis.call('ZREM', KEYS[3], ARGV[3])
local offline = redis.call('ZCARD', KEYS[1]) == 0
if offline then redis.call('DEL', KEYS[1]) end
return offline and 1 or 0
`;
const ONLINE_SCRIPT = `redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1]); return redis.call('ZCARD', KEYS[1])`;
const SWEEP_SCRIPT = `
local expired = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 200)
local offline = {}
local seen = {}
for _, value in ipairs(expired) do
  local split = string.find(value, '|', 1, true)
  if split then
    local user = string.sub(value, 1, split - 1)
    local socket = string.sub(value, split + 1)
    local ukey = 'nexus:presence:user:' .. user
    redis.call('ZREM', ukey, socket)
    redis.call('DEL', 'nexus:presence:socket:' .. socket)
    redis.call('ZREM', KEYS[1], value)
    redis.call('ZREMRANGEBYSCORE', ukey, '-inf', ARGV[1])
    if redis.call('ZCARD', ukey) == 0 and not seen[user] then
      redis.call('DEL', ukey)
      table.insert(offline, user)
      seen[user] = true
    end
  end
end
return offline
`;

type EvalClient = Pick<RedisClientType, "eval">;

export const createRedisPresenceService = (client: EvalClient): PresenceService => ({
  async connect(userId, socketId) {
    const now = Date.now(); const expiry = now + PRESENCE_TTL_MS;
    return Number(await client.eval(CONNECT_SCRIPT, { keys: [userKey(userId), socketKey(socketId), EXPIRATIONS],
      arguments: [String(now), String(expiry), socketId, String(PRESENCE_TTL_MS * 2), userId, String(PRESENCE_TTL_MS), member(userId, socketId)] })) === 1;
  },
  async heartbeat(userId, socketId) {
    const now = Date.now(); const expiry = now + PRESENCE_TTL_MS;
    return Number(await client.eval(CONNECT_SCRIPT, { keys: [userKey(userId), socketKey(socketId), EXPIRATIONS],
      arguments: [String(now), String(expiry), socketId, String(PRESENCE_TTL_MS * 2), userId, String(PRESENCE_TTL_MS), member(userId, socketId)] })) === 1;
  },
  async disconnect(userId, socketId) {
    return Number(await client.eval(DISCONNECT_SCRIPT, { keys: [userKey(userId), socketKey(socketId), EXPIRATIONS],
      arguments: [socketId, String(Date.now()), member(userId, socketId)] })) === 1;
  },
  async onlineUsers(userIds) {
    const result: string[] = [];
    for (const userId of [...new Set(userIds)]) {
      if (Number(await client.eval(ONLINE_SCRIPT, { keys: [userKey(userId)], arguments: [String(Date.now())] })) > 0) result.push(userId);
    }
    return result;
  },
  async sweep() {
    return await client.eval(SWEEP_SCRIPT, { keys: [EXPIRATIONS], arguments: [String(Date.now())] }) as string[];
  },
});

export const createMemoryPresenceService = (): PresenceService => {
  const users = new Map<string, Map<string, number>>();
  const clean = (userId: string) => {
    const sockets = users.get(userId); if (!sockets) return false;
    for (const [id, expiry] of sockets) if (expiry <= Date.now()) sockets.delete(id);
    if (!sockets.size) { users.delete(userId); return false; } return true;
  };
  return {
    async connect(userId, socketId) { const wasOnline = clean(userId); const sockets = users.get(userId) ?? new Map(); sockets.set(socketId, Date.now() + PRESENCE_TTL_MS); users.set(userId, sockets); return !wasOnline; },
    async heartbeat(userId, socketId) { const wasOnline = clean(userId); const sockets = users.get(userId) ?? new Map(); sockets.set(socketId, Date.now() + PRESENCE_TTL_MS); users.set(userId, sockets); return !wasOnline; },
    async disconnect(userId, socketId) { users.get(userId)?.delete(socketId); return !clean(userId); },
    async onlineUsers(ids) { return [...new Set(ids)].filter(clean); },
    async sweep() { const offline: string[] = []; for (const id of users.keys()) if (!clean(id)) offline.push(id); return offline; },
  };
};
