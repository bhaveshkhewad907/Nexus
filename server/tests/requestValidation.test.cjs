const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  accessChatBodySchema,
  chatIdParamsSchema,
  createGroupChatBodySchema,
  createMessageBodySchema,
  loginBodySchema,
  messagePaginationQuerySchema,
  registerBodySchema,
  userSearchQuerySchema,
  markChatReadBodySchema,
  createUploadIntentBodySchema,
} = require("../src/validation/requestSchemas");
const {
  validateRequest,
} = require("../src/middlewares/validateRequest");
const { MAX_MESSAGE_LENGTH } = require("../src/config/limits");

function runValidation(schemas, requestOverrides = {}) {
  const request = {
    body: {},
    params: {},
    query: {},
    ...requestOverrides,
  };
  const response = {
    statusCode: 200,
    body: undefined,
    locals: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  let nextCalls = 0;

  validateRequest(schemas)(request, response, () => {
    nextCalls += 1;
  });

  return { request, response, nextCalls };
}

test("registration normalizes email before the controller receives it", () => {
  const result = runValidation(
    { body: registerBodySchema },
    {
      body: {
        name: "  Nexus User  ",
        email: "  User.Name@EXAMPLE.COM ",
        password: "CorrectHorse1!",
      },
    },
  );

  assert.equal(result.nextCalls, 1);
  assert.equal(result.request.body.name, "Nexus User");
  assert.equal(result.request.body.email, "user.name@example.com");
  assert.equal(result.response.statusCode, 200);
});

test("attachment intents reject unsafe media and malformed checksums", () => {
  const unsafe = createUploadIntentBodySchema.safeParse({
    chatId: "507f1f77bcf86cd799439011", clientUploadId: crypto.randomUUID(), fileName: "payload.svg",
    contentType: "image/svg+xml", size: 100, checksum: "not-a-checksum",
  });
  assert.equal(unsafe.success, false);
  const valid = createUploadIntentBodySchema.safeParse({
    chatId: "507f1f77bcf86cd799439011", clientUploadId: crypto.randomUUID(), fileName: "photo.webp",
    contentType: "image/webp", size: 100, checksum: `${"A".repeat(43)}=`,
  });
  assert.equal(valid.success, true);
});

test("messages permit ready attachment references but reject empty payloads", () => {
  assert.equal(createMessageBodySchema.safeParse({ chatId: "507f1f77bcf86cd799439011", clientMessageId: crypto.randomUUID(), content: "", attachments: [] }).success, false);
  assert.equal(createMessageBodySchema.safeParse({ chatId: "507f1f77bcf86cd799439011", clientMessageId: crypto.randomUUID(), attachments: ["507f1f77bcf86cd799439012"] }).success, true);
});

test("registration rejects passwords that do not satisfy every strength rule", () => {
  const result = runValidation(
    { body: registerBodySchema },
    {
      body: {
        name: "Nexus User",
        email: "user@example.com",
        password: "weakpassword",
      },
    },
  );

  assert.equal(result.nextCalls, 0);
  assert.equal(result.response.statusCode, 400);
  assert.equal(result.response.body.message, "Request validation failed");
  assert.ok(
    result.response.body.errors.some(
      (error) => error.path === "body.password",
    ),
  );
});

test("login normalizes email without applying registration password rules", () => {
  const result = runValidation(
    { body: loginBodySchema },
    {
      body: {
        email: " Existing.User@EXAMPLE.COM ",
        password: "legacy-password",
      },
    },
  );

  assert.equal(result.nextCalls, 1);
  assert.equal(result.request.body.email, "existing.user@example.com");
});

test("user search rejects oversized or unexpected query input", () => {
  const oversized = runValidation(
    { query: userSearchQuerySchema },
    { query: { search: "a".repeat(101) } },
  );
  const unexpected = runValidation(
    { query: userSearchQuerySchema },
    { query: { search: "nexus", admin: "true" } },
  );

  assert.equal(oversized.nextCalls, 0);
  assert.equal(oversized.response.statusCode, 400);
  assert.equal(unexpected.nextCalls, 0);
  assert.equal(unexpected.response.statusCode, 400);
});

test("direct-chat validation rejects malformed target user IDs", () => {
  const result = runValidation(
    { body: accessChatBodySchema },
    { body: { userId: "not-an-object-id" } },
  );

  assert.equal(result.nextCalls, 0);
  assert.equal(result.response.statusCode, 400);
  assert.equal(result.response.body.errors[0].path, "body.userId");
});

test("message history validation rejects malformed chat IDs", () => {
  const result = runValidation(
    { params: chatIdParamsSchema },
    { params: { chatId: "not-an-object-id" } },
  );

  assert.equal(result.nextCalls, 0);
  assert.equal(result.response.statusCode, 400);
  assert.equal(result.response.body.errors[0].path, "params.chatId");
});

test("message validation accepts the maximum content size after trimming", () => {
  const result = runValidation(
    { body: createMessageBodySchema },
    {
      body: {
        content: ` ${"a".repeat(MAX_MESSAGE_LENGTH)} `,
        chatId: "507f1f77bcf86cd799439011",
        clientMessageId: "550e8400-e29b-41d4-a716-446655440000",
      },
    },
  );

  assert.equal(result.nextCalls, 1);
  assert.equal(result.request.body.content.length, MAX_MESSAGE_LENGTH);
});

test("message validation rejects content over the maximum size", () => {
  const result = runValidation(
    { body: createMessageBodySchema },
    {
      body: {
        content: "a".repeat(MAX_MESSAGE_LENGTH + 1),
        chatId: "507f1f77bcf86cd799439011",
        clientMessageId: "550e8400-e29b-41d4-a716-446655440000",
      },
    },
  );

  assert.equal(result.nextCalls, 0);
  assert.equal(result.response.statusCode, 400);
  assert.ok(
    result.response.body.errors.some(
      (error) => error.path === "body.content",
    ),
  );
});

test("pagination rejects oversized limits and stores parsed defaults", () => {
  const invalid = runValidation(
    { query: messagePaginationQuerySchema },
    { query: { limit: "101" } },
  );

  assert.equal(invalid.nextCalls, 0);
  assert.equal(invalid.response.statusCode, 400);

  const valid = runValidation(
    { query: messagePaginationQuerySchema },
    { query: {} },
  );

  assert.equal(valid.nextCalls, 1);
  assert.deepEqual(valid.response.locals.validatedQuery, {
    limit: 20,
  });
});

test("group chat validation safely parses the legacy JSON users payload", () => {
  const result = runValidation(
    { body: createGroupChatBodySchema },
    {
      body: {
        name: "  Project Team  ",
        users: JSON.stringify([
          "507f1f77bcf86cd799439011",
          "507f191e810c19729de860ea",
        ]),
      },
    },
  );

  assert.equal(result.nextCalls, 1);
  assert.equal(result.request.body.name, "Project Team");
  assert.deepEqual(result.request.body.users, [
    "507f1f77bcf86cd799439011",
    "507f191e810c19729de860ea",
  ]);
});

test("group chat validation rejects duplicate members", () => {
  const duplicateId = "507f1f77bcf86cd799439011";
  const result = runValidation(
    { body: createGroupChatBodySchema },
    {
      body: {
        name: "Project Team",
        users: [duplicateId, duplicateId],
      },
    },
  );

  assert.equal(result.nextCalls, 0);
  assert.equal(result.response.statusCode, 400);
  assert.equal(result.response.body.errors[0].path, "body.users");
});

test("read cursor validation rejects malformed and unexpected message identifiers", () => {
  const malformed = runValidation({ body: markChatReadBodySchema }, { body: { messageId: "bad" } });
  const unexpected = runValidation({ body: markChatReadBodySchema }, { body: { messageId: "507f1f77bcf86cd799439011", userId: "507f191e810c19729de860ea" } });
  assert.equal(malformed.response.statusCode, 400);
  assert.equal(unexpected.response.statusCode, 400);
});
