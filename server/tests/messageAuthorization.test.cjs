const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const mongoose = require("mongoose");

const userRoutes = require("../src/routes/userRoutes").default;
const { allMessages, sendMessage } = require("../src/controllers/messageControllers");
const { Chat } = require("../src/models/chatModel");
const { Message } = require("../src/models/messageModel");

const originals = {
  startSession: mongoose.startSession,
  chatExists: Chat.exists,
  chatFindOne: Chat.findOne,
  chatUpdateOne: Chat.updateOne,
  messageCreate: Message.create,
  messageFind: Message.find,
  messageFindOne: Message.findOne,
  messageFindById: Message.findById,
};

afterEach(() => {
  mongoose.startSession = originals.startSession;
  Chat.exists = originals.chatExists;
  Chat.findOne = originals.chatFindOne;
  Chat.updateOne = originals.chatUpdateOne;
  Message.create = originals.messageCreate;
  Message.find = originals.messageFind;
  Message.findOne = originals.messageFindOne;
  Message.findById = originals.messageFindById;
});

const response = () => ({
  statusCode: 200,
  body: undefined,
  locals: { requestId: "test-request" },
  status(code) { this.statusCode = code; return this; },
  send(payload) { this.body = payload; return this; },
  json(payload) { this.body = payload; return this; },
});

const authenticatedRequest = (overrides = {}) => ({
  user: { _id: new mongoose.Types.ObjectId() },
  body: {},
  params: {},
  query: {},
  ...overrides,
});

test("the public /all user route is not registered", () => {
  const paths = userRoutes.stack.map((layer) => layer.route?.path).filter(Boolean);
  assert.equal(paths.includes("/all"), false);
});

test("GET messages rejects an authenticated non-member before querying messages", async () => {
  const chatId = new mongoose.Types.ObjectId().toString();
  let queried = false;
  Chat.exists = async () => null;
  Message.find = () => { queried = true; throw new Error("must not query"); };
  const res = response();
  await allMessages(authenticatedRequest({ params: { chatId } }), res, (error) => { throw error; });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, "CHAT_ACCESS_DENIED");
  assert.equal(queried, false);
});

test("POST message rejects an authenticated non-member before starting a transaction", async () => {
  const chatId = new mongoose.Types.ObjectId().toString();
  let sessionStarted = false;
  Chat.exists = async () => null;
  mongoose.startSession = async () => { sessionStarted = true; throw new Error("must not start"); };
  const res = response();
  await sendMessage(authenticatedRequest({ body: {
    chatId,
    content: "Unauthorized message",
    clientMessageId: crypto.randomUUID(),
  } }), res, (error) => { throw error; });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, "CHAT_ACCESS_DENIED");
  assert.equal(sessionStarted, false);
});

test("GET messages uses deterministic reverse ordering for a verified member", async () => {
  const chatId = new mongoose.Types.ObjectId();
  const messages = [{
    _id: new mongoose.Types.ObjectId(),
    content: "Authorized message",
    sender: new mongoose.Types.ObjectId(),
    chat: chatId,
    createdAt: new Date(),
  }];
  let capturedSort;
  Chat.exists = async () => ({ _id: chatId });
  Message.find = () => ({
    populate() { return this; },
    sort(value) { capturedSort = value; return this; },
    async limit() { return messages; },
  });
  const res = response();
  res.locals.validatedQuery = { limit: 20 };
  await allMessages(authenticatedRequest({ params: { chatId: chatId.toString() } }), res, (error) => { throw error; });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(capturedSort, { createdAt: -1, _id: -1 });
  assert.deepEqual(res.body.messages, messages);
  assert.equal(res.body.hasMore, false);
});

test("POST message creates and updates the chat in one transaction", async () => {
  const chatId = new mongoose.Types.ObjectId();
  const messageId = new mongoose.Types.ObjectId();
  const clientMessageId = crypto.randomUUID();
  const savedMessage = {
    _id: messageId,
    sender: new mongoose.Types.ObjectId(),
    chat: { _id: chatId },
    content: "Authorized message",
    clientMessageId,
    createdAt: new Date(),
  };
  let transactionRan = false;
  let createPayload;

  Chat.exists = async () => ({ _id: chatId });
  mongoose.startSession = async () => ({
    async withTransaction(callback) { transactionRan = true; await callback(); },
    async endSession() {},
  });
  Chat.findOne = () => ({ select() { return this; }, async session() { return { _id: chatId }; } });
  Message.findOne = () => ({ async session() { return null; } });
  Message.create = async (payload) => {
    createPayload = payload[0];
    return [{ _id: messageId }];
  };
  Chat.updateOne = async () => ({ matchedCount: 1 });
  Message.findById = () => ({
    populate() { return this; },
    then(resolve) { resolve(savedMessage); },
  });

  const req = authenticatedRequest({
    body: { chatId: chatId.toString(), content: "Authorized message", clientMessageId },
  });
  savedMessage.sender = req.user._id;
  const res = response();
  await sendMessage(req, res, (error) => { throw error; });

  assert.equal(res.statusCode, 201);
  assert.equal(transactionRan, true);
  assert.equal(createPayload.clientMessageId, clientMessageId);
  assert.equal(createPayload.sender, req.user._id);
  assert.equal(res.body._id, messageId);
});
