const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const mongoose = require("mongoose");

const userRoutes = require("../src/routes/userRoutes").default;
const {
  allMessages,
  sendMessage,
} = require("../src/controllers/messageControllers");
const { Chat } = require("../src/models/chatModel");
const { Message } = require("../src/models/messageModel");

const originalMethods = {
  chatExists: Chat.exists,
  chatFindByIdAndUpdate: Chat.findByIdAndUpdate,
  messageCountDocuments: Message.countDocuments,
  messageCreate: Message.create,
  messageFind: Message.find,
};

afterEach(() => {
  Chat.exists = originalMethods.chatExists;
  Chat.findByIdAndUpdate = originalMethods.chatFindByIdAndUpdate;
  Message.countDocuments = originalMethods.messageCountDocuments;
  Message.create = originalMethods.messageCreate;
  Message.find = originalMethods.messageFind;
});

function createResponse() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function createAuthenticatedRequest(overrides = {}) {
  return {
    user: { _id: new mongoose.Types.ObjectId() },
    body: {},
    params: {},
    query: {},
    ...overrides,
  };
}

test("the public /all user route is not registered", () => {
  const registeredPaths = userRoutes.stack
    .map((layer) => layer.route?.path)
    .filter(Boolean);

  assert.equal(registeredPaths.includes("/all"), false);
});

test("GET messages rejects an authenticated non-member before querying messages", async () => {
  const chatId = new mongoose.Types.ObjectId().toString();
  let messageQueryExecuted = false;

  Chat.exists = async () => null;
  Message.find = () => {
    messageQueryExecuted = true;
    throw new Error("Message query must not execute for a non-member");
  };

  const request = createAuthenticatedRequest({ params: { chatId } });
  const response = createResponse();

  await allMessages(request, response);

  assert.equal(response.statusCode, 403);
  assert.deepEqual(response.body, {
    message: "Not authorized to access this chat",
  });
  assert.equal(messageQueryExecuted, false);
});

test("POST message rejects an authenticated non-member before creating a message", async () => {
  const chatId = new mongoose.Types.ObjectId().toString();
  let messageCreated = false;

  Chat.exists = async () => null;
  Message.create = async () => {
    messageCreated = true;
    throw new Error("Message creation must not execute for a non-member");
  };

  const request = createAuthenticatedRequest({
    body: { chatId, content: "Unauthorized message" },
  });
  const response = createResponse();

  await sendMessage(request, response);

  assert.equal(response.statusCode, 403);
  assert.deepEqual(response.body, {
    message: "Not authorized to access this chat",
  });
  assert.equal(messageCreated, false);
});

test("GET messages returns data for a verified chat member", async () => {
  const chatId = new mongoose.Types.ObjectId();
  const senderId = new mongoose.Types.ObjectId();
  const messages = [
    {
      _id: new mongoose.Types.ObjectId(),
      content: "Authorized message",
      sender: senderId,
      chat: chatId,
    },
  ];
  let membershipFilter;
  let messageFilter;

  Chat.exists = async (filter) => {
    membershipFilter = filter;
    return { _id: chatId };
  };
  Message.find = (filter) => {
    messageFilter = filter;
    return {
      populate() {
        return this;
      },
      sort() {
        return this;
      },
      skip() {
        return this;
      },
      async limit() {
        return messages;
      },
    };
  };
  Message.countDocuments = async () => 1;

  const request = createAuthenticatedRequest({
    params: { chatId: chatId.toString() },
  });
  const response = createResponse();

  await allMessages(request, response);

  assert.equal(response.statusCode, 200);
  assert.equal(membershipFilter._id, chatId.toString());
  assert.equal(membershipFilter.users, request.user._id);
  assert.equal(messageFilter.chat, chatId);
  assert.deepEqual(response.body.messages, messages);
  assert.equal(response.body.hasMore, false);
});

test("POST message creates data for a verified chat member", async () => {
  const chatId = new mongoose.Types.ObjectId();
  const messageId = new mongoose.Types.ObjectId();
  let createPayload;
  let updateId;
  let updatePayload;

  Chat.exists = async () => ({ _id: chatId });
  Message.create = async (payload) => {
    createPayload = payload;
    return {
      _id: messageId,
      ...payload,
      async populate() {
        return this;
      },
    };
  };
  Chat.findByIdAndUpdate = async (id, payload) => {
    updateId = id;
    updatePayload = payload;
    return { _id: id };
  };

  const request = createAuthenticatedRequest({
    body: {
      chatId: chatId.toString(),
      content: "  Authorized message  ",
    },
  });
  const response = createResponse();

  await sendMessage(request, response);

  assert.equal(response.statusCode, 200);
  assert.equal(createPayload.sender, request.user._id);
  assert.equal(createPayload.chat, chatId);
  assert.equal(createPayload.content, "Authorized message");
  assert.equal(updateId, chatId);
  assert.deepEqual(updatePayload, { latestMessage: messageId });
  assert.equal(response.body._id, messageId);
});
