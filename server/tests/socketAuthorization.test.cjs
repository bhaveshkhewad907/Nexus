const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const {
  createSocketAuthenticator,
  registerSocketHandlers,
} = require("../src/socket/socketSecurity");
const { User } = require("../src/models/userModel");
const { Chat } = require("../src/models/chatModel");
const { Message } = require("../src/models/messageModel");

const JWT_SECRET = "socket-test-secret";
const originalMethods = {
  userExists: User.exists,
  chatExists: Chat.exists,
  chatFindOne: Chat.findOne,
  messageExists: Message.exists,
};

afterEach(() => {
  User.exists = originalMethods.userExists;
  Chat.exists = originalMethods.chatExists;
  Chat.findOne = originalMethods.chatFindOne;
  Message.exists = originalMethods.messageExists;
});

function createSocket({ token, userId } = {}) {
  const handlers = new Map();
  const joinedRooms = [];
  const emittedEvents = [];
  const broadcasts = [];

  return {
    id: "socket-test-id",
    handshake: { auth: token ? { token } : {} },
    data: userId ? { userId } : {},
    handlers,
    joinedRooms,
    emittedEvents,
    broadcasts,
    async join(room) {
      joinedRooms.push(room);
    },
    emit(event, payload) {
      emittedEvents.push({ event, payload });
    },
    on(event, handler) {
      handlers.set(event, handler);
    },
    to(room) {
      return {
        emit(event, payload) {
          broadcasts.push({ room, event, payload });
        },
      };
    },
  };
}

async function authenticate(socket) {
  let middlewareError;
  await createSocketAuthenticator(JWT_SECRET)(socket, (error) => {
    middlewareError = error;
  });
  return middlewareError;
}

test("socket handshake rejects a missing JWT", async () => {
  const socket = createSocket();

  const error = await authenticate(socket);

  assert.equal(error?.message, "Authentication required");
  assert.equal(socket.data.userId, undefined);
});

test("socket handshake rejects an invalid JWT", async () => {
  const socket = createSocket({ token: "not-a-valid-token" });

  const error = await authenticate(socket);

  assert.equal(error?.message, "Authentication failed");
  assert.equal(socket.data.userId, undefined);
});

test("socket handshake binds identity from a verified JWT and database user", async () => {
  const userId = new mongoose.Types.ObjectId();
  const token = jwt.sign({ id: userId.toString() }, JWT_SECRET);
  let userFilter;

  User.exists = async (filter) => {
    userFilter = filter;
    return { _id: userId };
  };

  const socket = createSocket({ token });
  const error = await authenticate(socket);

  assert.equal(error, undefined);
  assert.equal(userFilter._id, userId.toString());
  assert.equal(socket.data.userId, userId.toString());
});

test("socket handshake rejects a valid JWT for a deleted user", async () => {
  const userId = new mongoose.Types.ObjectId();
  const token = jwt.sign({ id: userId.toString() }, JWT_SECRET);

  User.exists = async () => null;

  const socket = createSocket({ token });
  const error = await authenticate(socket);

  assert.equal(error?.message, "Authentication failed");
  assert.equal(socket.data.userId, undefined);
});

test("join chat rejects a non-member without joining the chat room", async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const chatId = new mongoose.Types.ObjectId().toString();
  const socket = createSocket({ userId });

  Chat.exists = async () => null;

  await registerSocketHandlers(socket);

  let acknowledgement;
  await socket.handlers.get("join chat")(chatId, (result) => {
    acknowledgement = result;
  });

  assert.deepEqual(acknowledgement, {
    ok: false,
    error: "Not authorized to join this chat",
  });
  assert.deepEqual(socket.joinedRooms, [`user:${userId}`]);
});

test("join chat allows a verified member into the namespaced room", async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const chatId = new mongoose.Types.ObjectId().toString();
  const socket = createSocket({ userId });
  let membershipFilter;

  Chat.exists = async (filter) => {
    membershipFilter = filter;
    return { _id: chatId };
  };

  await registerSocketHandlers(socket);

  let acknowledgement;
  await socket.handlers.get("join chat")(chatId, (result) => {
    acknowledgement = result;
  });

  assert.equal(membershipFilter._id, chatId);
  assert.equal(membershipFilter.users, userId);
  assert.deepEqual(acknowledgement, { ok: true });
  assert.deepEqual(socket.joinedRooms, [
    `user:${userId}`,
    `chat:${chatId}`,
  ]);
});

test("emoji blast rejects malformed chat and emoji payloads before querying", async () => {
  const authenticatedUserId = new mongoose.Types.ObjectId().toString();
  const socket = createSocket({ userId: authenticatedUserId });
  let chatQueried = false;

  Chat.exists = async () => {
    chatQueried = true;
    return { _id: new mongoose.Types.ObjectId() };
  };

  await registerSocketHandlers(socket);

  let acknowledgement;
  await socket.handlers.get("emoji_blast")(
    { chatId: "not-a-chat-id", emoji: "not-an-emoji" },
    (result) => {
      acknowledgement = result;
    },
  );

  assert.deepEqual(acknowledgement, {
    ok: false,
    error: "Invalid emoji blast payload",
  });
  assert.equal(chatQueried, false);
  assert.deepEqual(socket.broadcasts, []);
});

test("emoji blast rejects an authenticated non-member", async () => {
  const authenticatedUserId = new mongoose.Types.ObjectId().toString();
  const chatId = new mongoose.Types.ObjectId().toString();
  const socket = createSocket({ userId: authenticatedUserId });
  let membershipFilter;

  Chat.exists = async (filter) => {
    membershipFilter = filter;
    return null;
  };

  await registerSocketHandlers(socket);

  let acknowledgement;
  await socket.handlers.get("emoji_blast")(
    { chatId, emoji: "🔥" },
    (result) => {
      acknowledgement = result;
    },
  );

  assert.equal(membershipFilter._id, chatId);
  assert.equal(membershipFilter.users, authenticatedUserId);
  assert.deepEqual(acknowledgement, {
    ok: false,
    error: "Not authorized to react in this chat",
  });
  assert.deepEqual(socket.broadcasts, []);
});

test("emoji blast broadcasts an ephemeral payload only to the authorized chat room", async () => {
  const authenticatedUserId = new mongoose.Types.ObjectId().toString();
  const chatId = new mongoose.Types.ObjectId().toString();
  const socket = createSocket({ userId: authenticatedUserId });

  Chat.exists = async () => ({ _id: chatId });

  await registerSocketHandlers(socket);

  let acknowledgement;
  await socket.handlers.get("emoji_blast")(
    { chatId, emoji: "❤️" },
    (result) => {
      acknowledgement = result;
    },
  );

  assert.deepEqual(acknowledgement, { ok: true });
  assert.deepEqual(socket.broadcasts, [
    {
      room: `chat:${chatId}`,
      event: "emoji_blast",
      payload: {
        chatId,
        emoji: "❤️",
        senderId: authenticatedUserId,
      },
    },
  ]);
});

test("new message rejects a payload whose sender is not the authenticated user", async () => {
  const authenticatedUserId = new mongoose.Types.ObjectId().toString();
  const otherUserId = new mongoose.Types.ObjectId().toString();
  const chatId = new mongoose.Types.ObjectId().toString();
  const messageId = new mongoose.Types.ObjectId().toString();
  const socket = createSocket({ userId: authenticatedUserId });
  let chatQueried = false;

  Chat.findOne = () => {
    chatQueried = true;
    throw new Error("Chat lookup must not run for an impersonated sender");
  };

  await registerSocketHandlers(socket);

  let acknowledgement;
  await socket.handlers.get("new message")(
    {
      _id: messageId,
      chat: { _id: chatId },
      sender: { _id: otherUserId },
    },
    (result) => {
      acknowledgement = result;
    },
  );

  assert.deepEqual(acknowledgement, {
    ok: false,
    error: "Invalid message payload",
  });
  assert.equal(chatQueried, false);
  assert.deepEqual(socket.broadcasts, []);
});

test("new message broadcasts only after chat and persisted-message verification", async () => {
  const authenticatedUserId = new mongoose.Types.ObjectId();
  const recipientId = new mongoose.Types.ObjectId();
  const chatId = new mongoose.Types.ObjectId();
  const messageId = new mongoose.Types.ObjectId();
  const socket = createSocket({
    userId: authenticatedUserId.toString(),
  });
  let chatFilter;
  let messageFilter;

  Chat.findOne = (filter) => {
    chatFilter = filter;
    return {
      async select() {
        return { users: [authenticatedUserId, recipientId] };
      },
    };
  };
  Message.exists = async (filter) => {
    messageFilter = filter;
    return { _id: messageId };
  };

  await registerSocketHandlers(socket);

  const payload = {
    _id: messageId.toString(),
    chat: { _id: chatId.toString() },
    sender: { _id: authenticatedUserId.toString() },
    content: "Verified message",
  };
  let acknowledgement;

  await socket.handlers.get("new message")(payload, (result) => {
    acknowledgement = result;
  });

  assert.equal(chatFilter._id, chatId.toString());
  assert.equal(chatFilter.users, authenticatedUserId.toString());
  assert.equal(messageFilter._id, messageId.toString());
  assert.equal(messageFilter.chat, chatId.toString());
  assert.equal(messageFilter.sender, authenticatedUserId.toString());
  assert.deepEqual(acknowledgement, { ok: true });
  assert.deepEqual(socket.broadcasts, [
    {
      room: `user:${recipientId.toString()}`,
      event: "message received",
      payload,
    },
  ]);
});
