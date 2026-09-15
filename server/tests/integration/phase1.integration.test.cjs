const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { createServer } = require("node:http");
const mongoose = require("mongoose");
const request = require("supertest");
const { io: createSocketClient } = require("socket.io-client");
const { Server } = require("socket.io");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

const { loadEnvironment } = require("../../src/config/environment");
const { createApp } = require("../../src/app");
const { Chat } = require("../../src/models/chatModel");
const { Message } = require("../../src/models/messageModel");
const { Session } = require("../../src/models/sessionModel");
const {
  createSocketAuthenticator,
  registerSocketHandlers,
} = require("../../src/socket/socketSecurity");
const { configureGroupRealtime } = require("../../src/services/groupRealtimeService");
const { createMemoryPresenceService } = require("../../src/services/presenceService");
const { configureReadRealtime } = require("../../src/services/readRealtimeService");

let replicaSet;
let app;
let httpServer;
let ioServer;
let baseUrl;
const externalMongoUri = process.env.TEST_MONGO_URI;
let mongoUri;

const csrf = async (agent) => (await agent.get("/api/user/csrf")).body.csrfToken;
const register = async (agent, name, email) => {
  const proof = await csrf(agent);
  return agent
    .post("/api/user/register")
    .set("X-CSRF-Token", proof)
    .send({ name, email, password: "CorrectHorse1!" })
    .expect(201);
};

before(async () => {
  if (!externalMongoUri) {
    replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  }
  mongoUri = externalMongoUri || replicaSet.getUri("nexus_phase1");
  loadEnvironment({
    NODE_ENV: "test",
    PORT: "5001",
    MONGO_URI: mongoUri,
    JWT_SECRET: "phase-1-integration-secret-that-is-at-least-32-characters",
    CLIENT_URLS: "http://localhost:3000",
    HTTP_AUTH_RATE_LIMIT: "100",
  });
  await mongoose.connect(mongoUri);
  await mongoose.connection.dropDatabase();
  await Promise.all([Chat.createIndexes(), Message.createIndexes(), Session.createIndexes()]);
  app = createApp();
  httpServer = createServer(app);
  ioServer = new Server(httpServer, { cors: { origin: "http://localhost:3000", credentials: true } });
  configureGroupRealtime(ioServer);
  configureReadRealtime(ioServer);
  ioServer.use(createSocketAuthenticator());
  const presence = createMemoryPresenceService();
  ioServer.on("connection", (socket) => void registerSocketHandlers(socket, undefined, "integration", presence, ioServer));
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
});

after(async () => {
  if (ioServer) await new Promise((resolve) => ioServer.close(resolve));
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  if (replicaSet) await replicaSet.stop();
});

test("registration creates a cookie session, refresh rotates it, reuse revokes the family, and logout clears it", async () => {
  const agent = request.agent(app);
  const registration = await register(agent, "Session User", "session@example.com");
  const originalRefreshCookie = registration.headers["set-cookie"].find((cookie) => cookie.startsWith("nexus_refresh="));
  assert.ok(originalRefreshCookie);

  await agent.get("/api/user/me").expect(200);
  const refreshProof = registration.body.csrfToken;
  const refreshed = await agent.post("/api/user/refresh").set("X-CSRF-Token", refreshProof).send({}).expect(200);
  assert.notEqual(
    refreshed.headers["set-cookie"].find((cookie) => cookie.startsWith("nexus_refresh="))?.split(";")[0],
    originalRefreshCookie.split(";")[0],
  );

  const attackProofResponse = await request(app).get("/api/user/csrf");
  const attackCsrfCookie = attackProofResponse.headers["set-cookie"].find((cookie) => cookie.startsWith("nexus_csrf="));
  await request(app)
    .post("/api/user/refresh")
    .set("Cookie", [originalRefreshCookie.split(";")[0], attackCsrfCookie.split(";")[0]])
    .set("X-CSRF-Token", attackProofResponse.body.csrfToken)
    .send({})
    .expect(401)
    .expect((response) => assert.equal(response.body.error.code, "REFRESH_REUSE_DETECTED"));

  await agent.get("/api/user/me").expect(401);

  const logoutAgent = request.agent(app);
  const logoutRegistration = await register(logoutAgent, "Logout User", "logout@example.com");
  await logoutAgent.post("/api/user/logout").set("X-CSRF-Token", logoutRegistration.body.csrfToken).send({}).expect(200);
  await logoutAgent.get("/api/user/me").expect(401);
});

test("state-changing requests reject missing CSRF proof", async () => {
  await request(app)
    .post("/api/user/register")
    .send({ name: "No CSRF", email: "no-csrf@example.com", password: "CorrectHorse1!" })
    .expect(403)
    .expect((response) => assert.equal(response.body.error.code, "CSRF_REQUIRED"));
});

test("message creation is transactional and idempotent, and cursor pagination stays stable during insertion", async () => {
  const alice = request.agent(app);
  const bob = request.agent(app);
  const aliceRegistration = await register(alice, "Alice", "alice@example.com");
  const bobRegistration = await register(bob, "Bob", "bob@example.com");
  let aliceProof = aliceRegistration.body.csrfToken;
  const bobId = bobRegistration.body.user._id;

  const chat = await alice.post("/api/chat").set("X-CSRF-Token", aliceProof).send({ userId: bobId }).expect(200);
  const chatId = chat.body._id;
  const firstKey = crypto.randomUUID();
  const first = await alice.post("/api/message").set("X-CSRF-Token", aliceProof)
    .send({ chatId, content: "first", clientMessageId: firstKey }).expect(201);
  const retry = await alice.post("/api/message").set("X-CSRF-Token", aliceProof)
    .send({ chatId, content: "first", clientMessageId: firstKey }).expect(200);
  assert.equal(retry.body._id, first.body._id);
  assert.equal(await Message.countDocuments({ chat: chatId }), 1);

  for (const content of ["second", "third"]) {
    await alice.post("/api/message").set("X-CSRF-Token", aliceProof)
      .send({ chatId, content, clientMessageId: crypto.randomUUID() }).expect(201);
  }
  const newestPage = await alice.get(`/api/message/${chatId}`).query({ limit: 2 }).expect(200);
  assert.equal(newestPage.body.messages.length, 2);
  assert.equal(newestPage.body.hasMore, true);

  const newest = await alice.post("/api/message").set("X-CSRF-Token", aliceProof)
    .send({ chatId, content: "inserted after cursor", clientMessageId: crypto.randomUUID() }).expect(201);
  const olderPage = await alice.get(`/api/message/${chatId}`)
    .query({ limit: 2, cursor: newestPage.body.nextCursor }).expect(200);
  const ids = [...newestPage.body.messages, ...olderPage.body.messages].map((message) => message._id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(olderPage.body.messages.some((message) => message.content === "first"));

  const bobChats = await bob.get("/api/chat").expect(200);
  assert.equal(bobChats.body.find((chat) => chat._id === chatId).unreadCount, 4);
  await bob.post(`/api/chat/${chatId}/read`).set("X-CSRF-Token", bobRegistration.body.csrfToken)
    .send({ messageId: new mongoose.Types.ObjectId().toString() }).expect(400);
  await bob.post(`/api/chat/${chatId}/read`).set("X-CSRF-Token", bobRegistration.body.csrfToken)
    .send({ messageId: newest.body._id }).expect(200).expect((response) => assert.equal(response.body.advanced, true));
  await bob.post(`/api/chat/${chatId}/read`).set("X-CSRF-Token", bobRegistration.body.csrfToken)
    .send({ messageId: first.body._id }).expect(200).expect((response) => assert.equal(response.body.advanced, false));
  const readChats = await bob.get("/api/chat").expect(200);
  assert.equal(readChats.body.find((chat) => chat._id === chatId).unreadCount, 0);
  const aliceChats = await alice.get("/api/chat").expect(200);
  assert.equal(aliceChats.body.find((chat) => chat._id === chatId).receipt.seen, true);

  const latestChat = await Chat.findById(chatId);
  assert.equal(latestChat.latestMessage.toString(), (await Message.findOne({ content: "inserted after cursor" }))._id.toString());
});

test("real Socket.IO connections use the active cookie session and enforce room authorization", async () => {
  const socketUser = request.agent(app);
  const response = await register(socketUser, "Socket User", "socket@example.com");
  const cookieHeader = response.headers["set-cookie"].map((cookie) => cookie.split(";")[0]).join("; ");
  const socket = createSocketClient(baseUrl, {
    transports: ["websocket"],
    extraHeaders: { Cookie: cookieHeader },
    reconnection: false,
  });
  await new Promise((resolve, reject) => {
    socket.once("connected", resolve);
    socket.once("connect_error", reject);
  });
  const result = await new Promise((resolve) => socket.timeout(5_000).emit("join chat", new mongoose.Types.ObjectId().toString(), (error, ack) => resolve(error ? null : ack)));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "CHAT_ACCESS_DENIED");
  socket.disconnect();

  const unauthorized = createSocketClient(baseUrl, { transports: ["websocket"], reconnection: false });
  const error = await new Promise((resolve) => unauthorized.once("connect_error", resolve));
  assert.equal(error.message, "SESSION_REQUIRED");
  unauthorized.close();
});

test("readiness becomes non-2xx while MongoDB is unavailable", async () => {
  await request(app).get("/ready").expect(200);
  await mongoose.disconnect();
  await request(app).get("/ready").expect(503);
  await mongoose.connect(mongoUri);
});

test("group roles govern management and removal immediately revokes REST and socket access", async () => {
  const owner = request.agent(app); const admin = request.agent(app); const member = request.agent(app); const leaver = request.agent(app); const newcomer = request.agent(app);
  const ownerRegistration = await register(owner, "Group Owner", "group-owner@example.com");
  const adminRegistration = await register(admin, "Group Admin", "group-admin@example.com");
  const memberRegistration = await register(member, "Group Member", "group-member@example.com");
  const leaverRegistration = await register(leaver, "Group Leaver", "group-leaver@example.com");
  const newcomerRegistration = await register(newcomer, "Group Newcomer", "group-newcomer@example.com");
  await owner.post("/api/chat/group").set("X-CSRF-Token", ownerRegistration.body.csrfToken)
    .send({ name: "Invalid Team", users: [new mongoose.Types.ObjectId().toString()] }).expect(400);
  const group = await owner.post("/api/chat/group").set("X-CSRF-Token", ownerRegistration.body.csrfToken)
    .send({ name: "Nexus Team", users: [adminRegistration.body.user._id, memberRegistration.body.user._id, leaverRegistration.body.user._id] }).expect(201);
  assert.equal(group.body.memberships.filter((membership) => membership.role === "owner").length, 1);
  await member.patch(`/api/chat/group/${group.body._id}`).set("X-CSRF-Token", memberRegistration.body.csrfToken)
    .send({ name: "Unauthorized" }).expect(403);
  await owner.patch(`/api/chat/group/${group.body._id}/members/${adminRegistration.body.user._id}/role`)
    .set("X-CSRF-Token", ownerRegistration.body.csrfToken).send({ role: "admin" }).expect(200);
  await admin.delete(`/api/chat/group/${group.body._id}/members/${ownerRegistration.body.user._id}`)
    .set("X-CSRF-Token", adminRegistration.body.csrfToken).expect(403);
  const groupMessage = await member.post("/api/message").set("X-CSRF-Token", memberRegistration.body.csrfToken)
    .send({ chatId: group.body._id, content: "group awareness", clientMessageId: crypto.randomUUID() }).expect(201);
  assert.equal((await owner.get("/api/chat").expect(200)).body.find((chat) => chat._id === group.body._id).unreadCount, 1);
  await owner.post(`/api/chat/${group.body._id}/read`).set("X-CSRF-Token", ownerRegistration.body.csrfToken)
    .send({ messageId: groupMessage.body._id }).expect(200);
  assert.equal((await member.get("/api/chat").expect(200)).body.find((chat) => chat._id === group.body._id).receipt.aggregateReadCount, 1);
  await owner.post(`/api/chat/group/${group.body._id}/members`).set("X-CSRF-Token", ownerRegistration.body.csrfToken)
    .send({ users: [newcomerRegistration.body.user._id] }).expect(200);
  assert.equal((await newcomer.get("/api/chat").expect(200)).body.find((chat) => chat._id === group.body._id).unreadCount, 0);
  await leaver.post(`/api/chat/group/${group.body._id}/leave`).set("X-CSRF-Token", leaverRegistration.body.csrfToken).expect(204);
  await leaver.get(`/api/chat/group/${group.body._id}`).expect(404);

  const memberCookie = memberRegistration.headers["set-cookie"].map((cookie) => cookie.split(";")[0]).join("; ");
  const memberSocket = createSocketClient(baseUrl, { transports: ["websocket"], extraHeaders: { Cookie: memberCookie }, reconnection: false });
  await new Promise((resolve, reject) => { memberSocket.once("connected", resolve); memberSocket.once("connect_error", reject); });
  assert.equal((await new Promise((resolve) => memberSocket.emit("join chat", group.body._id, resolve))).ok, true);
  await admin.delete(`/api/chat/group/${group.body._id}/members/${memberRegistration.body.user._id}`)
    .set("X-CSRF-Token", adminRegistration.body.csrfToken).expect(200);
  await member.get(`/api/message/${group.body._id}`).expect(403);
  await member.post("/api/message").set("X-CSRF-Token", memberRegistration.body.csrfToken)
    .send({ chatId: group.body._id, content: "blocked", clientMessageId: crypto.randomUUID() }).expect(403);
  await member.post(`/api/chat/${group.body._id}/read`).set("X-CSRF-Token", memberRegistration.body.csrfToken)
    .send({ messageId: groupMessage.body._id }).expect(403);
  assert.equal((await new Promise((resolve) => memberSocket.emit("join chat", group.body._id, resolve))).error.code, "CHAT_ACCESS_DENIED");
  assert.equal((await new Promise((resolve) => memberSocket.emit("emoji_blast", { chatId: group.body._id, emoji: "🔥" }, resolve))).error.code, "CHAT_ACCESS_DENIED");
  memberSocket.disconnect();

  await owner.post(`/api/chat/group/${group.body._id}/ownership`).set("X-CSRF-Token", ownerRegistration.body.csrfToken)
    .send({ userId: adminRegistration.body.user._id }).expect(200);
  await admin.post(`/api/chat/group/${group.body._id}/leave`).set("X-CSRF-Token", adminRegistration.body.csrfToken).expect(409);
  await owner.post(`/api/chat/group/${group.body._id}/leave`).set("X-CSRF-Token", ownerRegistration.body.csrfToken).expect(204);
});
