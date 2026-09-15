const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const mongoose = require("mongoose");

const {
  accessChat,
  buildDirectChatKey,
  fetchChats,
} = require("../src/controllers/chatControllers");
const { Chat } = require("../src/models/chatModel");
const { Message } = require("../src/models/messageModel");
const { User } = require("../src/models/userModel");

const originalMethods = {
  chatFind: Chat.find,
  chatFindOne: Chat.findOne,
  chatFindOneAndUpdate: Chat.findOneAndUpdate,
  userExists: User.exists,
};

afterEach(() => {
  Chat.find = originalMethods.chatFind;
  Chat.findOne = originalMethods.chatFindOne;
  Chat.findOneAndUpdate = originalMethods.chatFindOneAndUpdate;
  User.exists = originalMethods.userExists;
});

function createResponse() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
}

function createChatDocument(data) {
  return {
    ...data,
    populateCalls: [],
    async populate(...args) {
      this.populateCalls.push(args);
      return this;
    },
  };
}

function findSchemaIndex(model, expectedFields) {
  return model.schema
    .indexes()
    .find(
      ([fields]) =>
        JSON.stringify(fields) === JSON.stringify(expectedFields),
    );
}

test("message cursor pagination has a deterministic chat, createdAt, and id index", () => {
  const index = findSchemaIndex(Message, { chat: 1, createdAt: -1, _id: -1 });

  assert.ok(index);
  assert.equal(index[1].name, "messages_by_chat_created_at_and_id");
});

test("message retries have a unique sender and client identifier index", () => {
  const index = findSchemaIndex(Message, { sender: 1, clientMessageId: 1 });
  assert.ok(index);
  assert.equal(index[1].unique, true);
});

test("chat membership queries have a member and recency compound index", () => {
  const index = findSchemaIndex(Chat, { users: 1, updatedAt: -1 });

  assert.ok(index);
  assert.equal(index[1].name, "chats_by_member_and_updated_at");
});

test("group membership model rejects duplicates and requires exactly one owner", async () => {
  const owner = new mongoose.Types.ObjectId();
  const duplicate = new Chat({ chatName: "Duplicate", isGroupChat: true, users: [owner], memberships: [
    { user: owner, role: "owner" }, { user: owner, role: "member" },
  ] });
  await assert.rejects(() => duplicate.validate(), /unique/);
  const ownerless = new Chat({ chatName: "Ownerless", isGroupChat: true, users: [owner], memberships: [{ user: owner, role: "member" }] });
  await assert.rejects(() => ownerless.validate(), /exactly one owner/);
});

test("chat read state is private by default and rejects duplicate user cursors", async () => {
  assert.equal(Chat.schema.path("readStates").options.select, false);
  const user = new mongoose.Types.ObjectId();
  const chat = new Chat({ chatName: "Read state", users: [user], readStates: [{ user }, { user }] });
  await assert.rejects(() => chat.validate(), /unique per user/);
});

test("chat listing uses direct membership equality and reverse-recency sort", async () => {
  const currentUserId = new mongoose.Types.ObjectId();
  let capturedFilter;
  let capturedSort;

  Chat.find = (filter) => {
    capturedFilter = filter;
    return {
      select() {
        return this;
      },
      populate() {
        return this;
      },
      async sort(sort) {
        capturedSort = sort;
        return [];
      },
    };
  };

  const request = { user: { _id: currentUserId } };
  const response = createResponse();

  await fetchChats(request, response);

  assert.deepEqual(capturedFilter, { users: currentUserId });
  assert.deepEqual(capturedSort, { updatedAt: -1 });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, []);
});

test("direct chats have a unique partial index on the deterministic pair key", () => {
  const index = findSchemaIndex(Chat, { directChatKey: 1 });

  assert.ok(index);
  assert.equal(index[1].name, "unique_direct_chat_pair");
  assert.equal(index[1].unique, true);
  assert.deepEqual(index[1].partialFilterExpression, {
    isGroupChat: false,
    directChatKey: { $type: "string" },
  });
});

test("direct-chat keys are identical regardless of request direction", () => {
  const firstUserId = new mongoose.Types.ObjectId().toString();
  const secondUserId = new mongoose.Types.ObjectId().toString();

  assert.equal(
    buildDirectChatKey(firstUserId, secondUserId.toUpperCase()),
    buildDirectChatKey(secondUserId, firstUserId),
  );
});

test("direct-chat creation uses one atomic upsert with a deterministic key", async () => {
  const currentUserId = new mongoose.Types.ObjectId().toString();
  const targetUserId = new mongoose.Types.ObjectId().toString();
  const canonicalKey = buildDirectChatKey(currentUserId, targetUserId);
  const chatDocument = createChatDocument({
    _id: new mongoose.Types.ObjectId(),
    users: [currentUserId, targetUserId],
  });
  let capturedFilter;
  let capturedUpdate;
  let capturedOptions;

  User.exists = async () => ({ _id: targetUserId });
  Chat.findOneAndUpdate = async (filter, update, options) => {
    capturedFilter = filter;
    capturedUpdate = update;
    capturedOptions = options;
    return chatDocument;
  };

  const request = {
    user: { _id: new mongoose.Types.ObjectId(currentUserId) },
    body: { userId: targetUserId },
  };
  const response = createResponse();

  await accessChat(request, response);

  assert.equal(response.statusCode, 200);
  assert.equal(capturedFilter.$or[0].directChatKey, canonicalKey);
  assert.deepEqual(capturedUpdate.$set, { directChatKey: canonicalKey });
  assert.deepEqual(
    capturedUpdate.$setOnInsert.users,
    [currentUserId, targetUserId].sort(),
  );
  assert.equal(capturedOptions.upsert, true);
  assert.equal(capturedOptions.returnDocument, "after");
  assert.equal(capturedOptions.runValidators, true);
  assert.equal(response.body, chatDocument);
  assert.equal(chatDocument.populateCalls.length, 2);
});

test("a duplicate-key race returns the concurrently created canonical chat", async () => {
  const currentUserId = new mongoose.Types.ObjectId().toString();
  const targetUserId = new mongoose.Types.ObjectId().toString();
  const canonicalKey = buildDirectChatKey(currentUserId, targetUserId);
  const winningChat = createChatDocument({
    _id: new mongoose.Types.ObjectId(),
    users: [currentUserId, targetUserId],
  });
  let retryFilter;

  User.exists = async () => ({ _id: targetUserId });
  Chat.findOneAndUpdate = async () => {
    const duplicateKeyError = new Error("duplicate key");
    duplicateKeyError.code = 11000;
    throw duplicateKeyError;
  };
  Chat.findOne = async (filter) => {
    retryFilter = filter;
    return winningChat;
  };

  const request = {
    user: { _id: new mongoose.Types.ObjectId(currentUserId) },
    body: { userId: targetUserId },
  };
  const response = createResponse();

  await accessChat(request, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(retryFilter, { directChatKey: canonicalKey });
  assert.equal(response.body, winningChat);
});
