const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const mongoose = require("mongoose");
const express = require("express");
const request = require("supertest");
const { io: createSocketClient } = require("socket.io-client");
const { createClient } = require("redis");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const { loadEnvironment } = require("../../src/config/environment");
const { setRedisDependencyStatus } = require("../../src/config/dependencyState");
const { createRateLimiter } = require("../../src/middlewares/rateLimiters");
const { Chat } = require("../../src/models/chatModel");
const { Message } = require("../../src/models/messageModel");
const { Session } = require("../../src/models/sessionModel");
const { createNexusServerInstance } = require("../../src/runtime/serverInstance");

const redisUrl = process.env.TEST_REDIS_URL;
const externalMongoUri = process.env.TEST_MONGO_URI;
let replicaSet;
let instanceA;
let instanceB;
let baseUrlA;
let baseUrlB;

const socketAck = (socket, event, payload) => new Promise((resolve, reject) => {
  socket.timeout(5_000).emit(event, payload, (error, acknowledgement) => {
    if (error) reject(error);
    else resolve(acknowledgement);
  });
});

const waitForEvent = (socket, event, predicate = () => true) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    socket.off(event, handler);
    reject(new Error(`Timed out waiting for ${event}`));
  }, 8_000);
  const handler = (payload) => {
    if (!predicate(payload)) return;
    clearTimeout(timer);
    socket.off(event, handler);
    resolve(payload);
  };
  socket.on(event, handler);
});

const connectSocket = (baseUrl, cookieHeader, forwardedFor) => {
  const socket = createSocketClient(baseUrl, {
    transports: ["websocket"],
    extraHeaders: {
      Cookie: cookieHeader,
      Origin: "http://localhost:3000",
      "X-Forwarded-For": forwardedFor,
    },
    reconnection: false,
  });
  return new Promise((resolve, reject) => {
    socket.once("connected", () => resolve(socket));
    socket.once("connect_error", reject);
  });
};

const register = async (app, name, email) => {
  const agent = request.agent(app);
  const csrfResponse = await agent.get("/api/user/csrf").set("X-Forwarded-For", `10.1.0.${Math.floor(Math.random() * 200) + 1}`);
  const response = await agent
    .post("/api/user/register")
    .set("X-Forwarded-For", `10.2.0.${Math.floor(Math.random() * 200) + 1}`)
    .set("X-CSRF-Token", csrfResponse.body.csrfToken)
    .send({ name, email, password: "CorrectHorse1!" })
    .expect(201);
  return {
    agent,
    csrfToken: response.body.csrfToken,
    user: response.body.user,
    cookie: response.headers["set-cookie"].map((value) => value.split(";")[0]).join("; "),
  };
};

before(async () => {
  if (!redisUrl) return;
  if (!externalMongoUri) {
    replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  }
  const mongoUri = externalMongoUri || replicaSet.getUri("nexus_phase2a");
  loadEnvironment({
    NODE_ENV: "test",
    MONGO_URI: mongoUri,
    REDIS_URL: redisUrl,
    JWT_SECRET: "phase-2a-distributed-secret-that-is-at-least-32-characters",
    CLIENT_URLS: "http://localhost:3000",
    TRUST_PROXY: "1",
    SOCKET_EMOJI_RATE_LIMIT: "3",
  });
  await mongoose.connect(mongoUri);
  await mongoose.connection.dropDatabase();
  await Promise.all([Chat.createIndexes(), Message.createIndexes(), Session.createIndexes()]);
  instanceA = await createNexusServerInstance("integration-a");
  instanceB = await createNexusServerInstance("integration-b");
  baseUrlA = `http://127.0.0.1:${await instanceA.listen(0, "127.0.0.1")}`;
  baseUrlB = `http://127.0.0.1:${await instanceB.listen(0, "127.0.0.1")}`;
});

after(async () => {
  for (const instance of [instanceA, instanceB]) {
    if (!instance) continue;
    await instance.closeTraffic().catch(() => undefined);
    await instance.redisRuntime?.close().catch(() => undefined);
  }
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if (replicaSet) await replicaSet.stop();
  setRedisDependencyStatus("disabled");
});

test("two instances share authenticated events, rooms, reconnects, limits, authorization, and failure state", { skip: !redisUrl }, async () => {
  const alice = await register(instanceA.httpServer, "Alice Scale", "alice-scale@example.com");
  const bob = await register(instanceB.httpServer, "Bob Scale", "bob-scale@example.com");
  const charlie = await register(instanceA.httpServer, "Charlie Scale", "charlie-scale@example.com");

  const chatResponse = await alice.agent
    .post("/api/chat")
    .set("X-Forwarded-For", "10.3.0.1")
    .set("X-CSRF-Token", alice.csrfToken)
    .send({ userId: bob.user._id })
    .expect(200);
  const chatId = chatResponse.body._id;

  const aliceSocketA = await connectSocket(baseUrlA, alice.cookie, "10.4.0.1");
  let unauthorizedPresence = false;
  const bobOnline = waitForEvent(aliceSocketA, "presence:update", (payload) => payload.userId === bob.user._id && payload.online === true);
  const charlieSocketA = await connectSocket(baseUrlA, charlie.cookie, "10.4.0.3");
  charlieSocketA.on("presence:update", (payload) => { if (payload.userId === bob.user._id) unauthorizedPresence = true; });
  const bobSocketB = await connectSocket(baseUrlB, bob.cookie, "10.4.0.2");
  await bobOnline;
  assert.equal((await socketAck(aliceSocketA, "join chat", chatId)).ok, true);
  assert.equal((await socketAck(bobSocketB, "join chat", chatId)).ok, true);
  assert.equal((await socketAck(charlieSocketA, "join chat", chatId)).error.code, "CHAT_ACCESS_DENIED");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(unauthorizedPresence, false);

  const typingStarted = waitForEvent(aliceSocketA, "typing:update", (payload) => payload.chatId === chatId && payload.typing === true);
  assert.equal((await socketAck(bobSocketB, "typing:start", chatId)).ok, true);
  assert.equal((await typingStarted).userId, bob.user._id);
  const typingStopped = waitForEvent(aliceSocketA, "typing:update", (payload) => payload.chatId === chatId && payload.typing === false);
  assert.equal((await socketAck(bobSocketB, "typing:stop", chatId)).ok, true);
  await typingStopped;
  const typingExpired = waitForEvent(aliceSocketA, "typing:update", (payload) => payload.chatId === chatId && payload.typing === false);
  assert.equal((await socketAck(bobSocketB, "typing:start", chatId)).ok, true);
  await typingExpired;

  const notificationRefresh = waitForEvent(aliceSocketA, "notification:new", (payload) => payload.refresh === true);
  const message = await bob.agent
    .post("/api/message")
    .set("X-Forwarded-For", "10.5.0.1")
    .set("X-CSRF-Token", bob.csrfToken)
    .send({ chatId, content: "distributed proof", clientMessageId: crypto.randomUUID() })
    .expect(201);
  await notificationRefresh;
  const messageReceived = waitForEvent(aliceSocketA, "message received", (payload) => payload.messageId === message.body._id);
  assert.equal((await socketAck(bobSocketB, "new message", { chatId, messageId: message.body._id })).ok, true);
  assert.equal((await messageReceived).chatId, chatId);
  const readUpdate = waitForEvent(bobSocketB, "read-state:update", (payload) => payload.chatId === chatId && payload.messageId === message.body._id);
  await alice.agent.post(`/api/chat/${chatId}/read`).set("X-CSRF-Token", alice.csrfToken)
    .set("X-Forwarded-For", "10.5.0.2").send({ messageId: message.body._id }).expect(200);
  assert.equal((await readUpdate).readerId, alice.user._id);

  let unauthorizedReceived = false;
  charlieSocketA.once("emoji_blast", () => { unauthorizedReceived = true; });
  const firstBlast = waitForEvent(aliceSocketA, "emoji_blast", (payload) => payload.chatId === chatId);
  assert.equal((await socketAck(bobSocketB, "emoji_blast", { chatId, emoji: "🔥" })).ok, true);
  assert.equal((await firstBlast).emoji, "🔥");
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(unauthorizedReceived, false);
  assert.equal((await socketAck(charlieSocketA, "emoji_blast", { chatId, emoji: "🔥" })).error.code, "CHAT_ACCESS_DENIED");

  aliceSocketA.disconnect();
  const aliceSocketB = await connectSocket(baseUrlB, alice.cookie, "10.4.0.4");
  assert.equal((await socketAck(aliceSocketB, "join chat", chatId)).ok, true);
  const restoredBlast = waitForEvent(aliceSocketB, "emoji_blast", (payload) => payload.chatId === chatId);
  assert.equal((await socketAck(bobSocketB, "emoji_blast", { chatId, emoji: "❤️" })).ok, true);
  await restoredBlast;

  const bobSocketA = await connectSocket(baseUrlA, bob.cookie, "10.4.0.5");
  assert.equal((await socketAck(bobSocketA, "join chat", chatId)).ok, true);
  assert.equal((await socketAck(bobSocketA, "emoji_blast", { chatId, emoji: "👍" })).ok, true);
  const socketLimited = await socketAck(bobSocketB, "emoji_blast", { chatId, emoji: "🎉" });
  assert.equal(socketLimited.error.code, "SOCKET_RATE_LIMITED");
  assert.ok(socketLimited.error.retryAfterSeconds >= 1);

  const probeA = express().use(createRateLimiter({
    limiter: instanceA.redisRuntime.limiter,
    namespace: "integration:http-shared",
    limit: 2,
    windowMs: 60_000,
    message: "Shared test limit",
  })).get("/", (_req, res) => res.json({ ok: true }));
  const probeB = express().use(createRateLimiter({
    limiter: instanceB.redisRuntime.limiter,
    namespace: "integration:http-shared",
    limit: 2,
    windowMs: 60_000,
    message: "Shared test limit",
  })).get("/", (_req, res) => res.json({ ok: true }));
  await request(probeA).get("/").expect(200);
  await request(probeB).get("/").expect(200);
  const limited = await request(probeA).get("/").expect(429);
  assert.equal(limited.body.error.code, "RATE_LIMITED");
  assert.ok(limited.body.error.details.retryAfterSeconds >= 1);

  const deniedPublish = await socketAck(charlieSocketA, "new message", { chatId, messageId: message.body._id });
  assert.equal(deniedPublish.error.code, "MESSAGE_ACCESS_DENIED");

  const owner = await register(instanceA.httpServer, "Distributed Owner", "distributed-owner@example.com");
  const member = await register(instanceB.httpServer, "Distributed Member", "distributed-member@example.com");
  const ownerSocket = await connectSocket(baseUrlA, owner.cookie, "10.8.0.1");
  const memberSocket = await connectSocket(baseUrlB, member.cookie, "10.8.0.2");
  const addedEvent = waitForEvent(memberSocket, "group changed", (payload) => payload.type === "created");
  const group = await owner.agent.post("/api/chat/group").set("X-CSRF-Token", owner.csrfToken)
    .set("X-Forwarded-For", "10.8.0.1").send({ name: "Distributed Group", users: [member.user._id] }).expect(201);
  assert.equal((await addedEvent).chatId, group.body._id);
  assert.equal((await socketAck(memberSocket, "join chat", group.body._id)).ok, true);
  const groupTyping = waitForEvent(ownerSocket, "typing:update", (payload) => payload.chatId === group.body._id && payload.typing === true);
  assert.equal((await socketAck(memberSocket, "typing:start", group.body._id)).ok, true);
  await groupTyping;
  const removedEvent = waitForEvent(memberSocket, "group removed", (payload) => payload.chatId === group.body._id);
  await owner.agent.delete(`/api/chat/group/${group.body._id}/members/${member.user._id}`)
    .set("X-CSRF-Token", owner.csrfToken).set("X-Forwarded-For", "10.8.0.1").expect(200);
  await removedEvent;
  assert.equal((await socketAck(memberSocket, "join chat", group.body._id)).error.code, "CHAT_ACCESS_DENIED");
  assert.equal((await socketAck(memberSocket, "typing:start", group.body._id)).error.code, "CHAT_ACCESS_DENIED");
  let removedTypingLeak = false;
  memberSocket.once("typing:update", () => { removedTypingLeak = true; });
  assert.equal((await socketAck(ownerSocket, "typing:start", group.body._id)).ok, true);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(removedTypingLeak, false);
  memberSocket.disconnect();
  ownerSocket.disconnect();

  const multi = await register(instanceA.httpServer, "Multi Device", "multi-device@example.com");
  await alice.agent.post("/api/chat").set("X-CSRF-Token", alice.csrfToken).set("X-Forwarded-For", "10.9.0.1")
    .send({ userId: multi.user._id }).expect(200);
  const multiOnline = waitForEvent(aliceSocketB, "presence:update", (payload) => payload.userId === multi.user._id && payload.online === true);
  const multiA = await connectSocket(baseUrlA, multi.cookie, "10.9.0.2");
  await multiOnline;
  const multiB = await connectSocket(baseUrlB, multi.cookie, "10.9.0.3");
  let prematureOffline = false;
  aliceSocketB.once("presence:update", (payload) => { if (payload.userId === multi.user._id && payload.online === false) prematureOffline = true; });
  multiA.disconnect(); await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(prematureOffline, false);
  const multiOffline = waitForEvent(aliceSocketB, "presence:update", (payload) => payload.userId === multi.user._id && payload.online === false);
  multiB.disconnect(); await multiOffline;

  const admin = createClient({ url: redisUrl, socket: { reconnectStrategy: false } });
  admin.on("error", () => undefined);
  await admin.connect();
  const stale = await register(instanceA.httpServer, "Stale Presence", "stale-presence@example.com");
  await instanceA.redisRuntime.presence.connect(stale.user._id, "stale-test-socket");
  await admin.zAdd("nexus:presence:expirations", [{ score: Date.now() - 1, value: `${stale.user._id}|stale-test-socket` }]);
  assert.ok((await instanceB.redisRuntime.presence.sweep()).includes(stale.user._id));
  assert.deepEqual(await instanceA.redisRuntime.presence.onlineUsers([stale.user._id]), []);

  await admin.sendCommand(["SHUTDOWN", "NOSAVE"]).catch(() => undefined);
  if (admin.isOpen) admin.destroy();
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  const readiness = await request(instanceA.httpServer).get("/ready").expect(503);
  assert.equal(readiness.body.dependencies.redis, "unavailable");
  const failedClosed = await request(instanceA.httpServer).get("/api/user/csrf").expect(503);
  assert.equal(failedClosed.body.error.code, "RATE_LIMIT_SERVICE_UNAVAILABLE");
  const realtimeFailedClosed = await socketAck(bobSocketB, "join chat", chatId);
  assert.equal(realtimeFailedClosed.error.code, "RATE_LIMIT_SERVICE_UNAVAILABLE");

  aliceSocketB.disconnect();
  bobSocketA.disconnect();
  bobSocketB.disconnect();
  charlieSocketA.disconnect();
});
