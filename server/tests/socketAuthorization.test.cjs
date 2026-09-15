const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { loadEnvironment } = require("../src/config/environment");
const { Session } = require("../src/models/sessionModel");
const { User } = require("../src/models/userModel");
const { Chat } = require("../src/models/chatModel");
const { Message } = require("../src/models/messageModel");
const { createSocketAuthenticator, registerSocketHandlers } = require("../src/socket/socketSecurity");

const secret = "socket-unit-secret-that-is-at-least-32-characters-long";
loadEnvironment({
  NODE_ENV: "test",
  MONGO_URI: "mongodb://127.0.0.1:27017/nexus_test",
  JWT_SECRET: secret,
  CLIENT_URLS: "http://localhost:3000",
});

const originals = {
  sessionExists: Session.exists,
  userExists: User.exists,
  chatExists: Chat.exists,
  chatFindOne: Chat.findOne,
  messageExists: Message.exists,
};
afterEach(() => {
  Session.exists = originals.sessionExists;
  User.exists = originals.userExists;
  Chat.exists = originals.chatExists;
  Chat.findOne = originals.chatFindOne;
  Message.exists = originals.messageExists;
});

const accessToken = (userId, sessionId = new mongoose.Types.ObjectId().toString()) => jwt.sign(
  { sid: sessionId, family: crypto.randomUUID(), type: "access" },
  secret,
  { subject: userId, issuer: "nexus-api", audience: "nexus-web", algorithm: "HS256", expiresIn: "15m" },
);

const authenticate = (cookie) => new Promise((resolve) => {
  const socket = { handshake: { headers: cookie ? { cookie } : {} }, data: {} };
  createSocketAuthenticator()(socket, (error) => resolve({ socket, error }));
});

const fakeSocket = (userId) => {
  const handlers = new Map();
  const joined = [];
  const left = [];
  const emitted = [];
  const socket = {
    id: "socket-test-id",
    data: { userId },
    async join(room) { joined.push(room); },
    async leave(room) { left.push(room); },
    emit(event, payload) { emitted.push({ event, payload }); },
    to(room) { return { emit(event, payload) { emitted.push({ room, event, payload }); } }; },
    on(event, handler) { handlers.set(event, handler); },
  };
  return { socket, handlers, joined, left, emitted };
};

const invoke = async (handlers, event, payload) => new Promise((resolve) => {
  handlers.get(event)(payload, resolve);
});

test("socket handshake rejects a missing cookie session", async () => {
  const result = await authenticate();
  assert.equal(result.error.message, "SESSION_REQUIRED");
});

test("socket handshake rejects an invalid access cookie", async () => {
  const result = await authenticate("nexus_access=invalid");
  assert.equal(result.error.message, "SESSION_INVALID");
});

test("socket handshake binds identity only from an active server-side session", async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  Session.exists = async () => ({ _id: new mongoose.Types.ObjectId() });
  User.exists = async () => ({ _id: new mongoose.Types.ObjectId(userId) });
  const result = await authenticate(`nexus_access=${accessToken(userId)}`);
  assert.equal(result.error, undefined);
  assert.equal(result.socket.data.userId, userId);
  assert.equal(typeof result.socket.data.sessionId, "string");
});

test("socket handshake rejects a deleted user", async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  Session.exists = async () => ({ _id: new mongoose.Types.ObjectId() });
  User.exists = async () => null;
  const result = await authenticate(`nexus_access=${accessToken(userId)}`);
  assert.equal(result.error.message, "SESSION_INVALID");
});

test("join and leave chat enforce membership and return structured acknowledgements", async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const chatId = new mongoose.Types.ObjectId().toString();
  const state = fakeSocket(userId);
  await registerSocketHandlers(state.socket);

  Chat.exists = async () => null;
  const denied = await invoke(state.handlers, "join chat", chatId);
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, "CHAT_ACCESS_DENIED");

  Chat.exists = async () => ({ _id: chatId });
  const joined = await invoke(state.handlers, "join chat", chatId);
  assert.equal(joined.ok, true);
  assert.ok(state.joined.includes(`chat:${chatId}`));
  const left = await invoke(state.handlers, "leave chat", chatId);
  assert.equal(left.ok, true);
  assert.ok(state.left.includes(`chat:${chatId}`));
});

test("emoji blasts validate input, authorize membership, and target only committed member rooms", async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const recipientId = new mongoose.Types.ObjectId();
  const chatId = new mongoose.Types.ObjectId().toString();
  const state = fakeSocket(userId);
  await registerSocketHandlers(state.socket);

  const invalid = await invoke(state.handlers, "emoji_blast", { chatId: "bad", emoji: "x" });
  assert.equal(invalid.error.code, "INVALID_EMOJI_BLAST");
  Chat.findOne = () => ({ async select() { return null; } });
  const denied = await invoke(state.handlers, "emoji_blast", { chatId, emoji: "🔥" });
  assert.equal(denied.error.code, "CHAT_ACCESS_DENIED");
  Chat.findOne = () => ({ async select() { return { users: [new mongoose.Types.ObjectId(userId), recipientId] }; } });
  const allowed = await invoke(state.handlers, "emoji_blast", { chatId, emoji: "🔥" });
  assert.equal(allowed.ok, true);
  assert.ok(state.emitted.some((entry) => entry.room === `user:${recipientId}` && entry.event === "emoji_blast"));
});

test("message notifications require a persisted message from the authenticated member", async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const recipientId = new mongoose.Types.ObjectId();
  const chatId = new mongoose.Types.ObjectId().toString();
  const messageId = new mongoose.Types.ObjectId().toString();
  const state = fakeSocket(userId);
  await registerSocketHandlers(state.socket);

  const invalid = await invoke(state.handlers, "new message", { messageId: "bad", chatId });
  assert.equal(invalid.error.code, "INVALID_MESSAGE_NOTIFICATION");
  Chat.findOne = () => ({ async select() { return { users: [new mongoose.Types.ObjectId(userId), recipientId] }; } });
  Message.exists = async () => ({ _id: messageId });
  const allowed = await invoke(state.handlers, "new message", { messageId, chatId });
  assert.equal(allowed.ok, true);
  assert.ok(state.emitted.some((entry) => entry.room === `user:${recipientId}` && entry.event === "message received"));
});

test("typing events validate membership and target only current member user rooms", async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const recipientId = new mongoose.Types.ObjectId();
  const chatId = new mongoose.Types.ObjectId().toString();
  const state = fakeSocket(userId);
  await registerSocketHandlers(state.socket);
  assert.equal((await invoke(state.handlers, "typing:start", "invalid")).error.code, "INVALID_CHAT_ID");
  Chat.findOne = () => ({ async select() { return null; } });
  assert.equal((await invoke(state.handlers, "typing:start", chatId)).error.code, "CHAT_ACCESS_DENIED");
  Chat.findOne = () => ({ async select() { return { users: [new mongoose.Types.ObjectId(userId), recipientId] }; } });
  assert.equal((await invoke(state.handlers, "typing:start", chatId)).ok, true);
  assert.ok(state.emitted.some((entry) => entry.room === `user:${recipientId}` && entry.event === "typing:update" && entry.payload.typing === true));
  assert.equal((await invoke(state.handlers, "typing:stop", chatId)).ok, true);
  assert.ok(state.emitted.some((entry) => entry.event === "typing:update" && entry.payload.typing === false));
});
