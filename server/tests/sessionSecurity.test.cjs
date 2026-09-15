const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadEnvironment } = require("../src/config/environment");
const { requireCsrf } = require("../src/middlewares/csrfMiddleware");

const response = () => ({
  statusCode: 200,
  body: undefined,
  locals: { requestId: "csrf-test" },
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.body = payload; return this; },
});

test("production environment rejects missing and unsafe frontend origins", () => {
  assert.throws(() => loadEnvironment({
    NODE_ENV: "production",
    MONGO_URI: "mongodb://example.invalid/nexus",
    JWT_SECRET: "a-production-secret-with-more-than-32-characters",
  }), /CLIENT_URLS is required/);
  assert.throws(() => loadEnvironment({
    NODE_ENV: "production",
    MONGO_URI: "mongodb://example.invalid/nexus",
    JWT_SECRET: "a-production-secret-with-more-than-32-characters",
    CLIENT_URLS: "http://localhost:3000",
    REDIS_URL: "redis://localhost:6379",
  }), /must use HTTPS/);
  assert.throws(() => loadEnvironment({
    NODE_ENV: "production",
    MONGO_URI: "mongodb://example.invalid/nexus",
    JWT_SECRET: "a-production-secret-with-more-than-32-characters",
    CLIENT_URLS: "https://nexus.example.com",
  }), /REDIS_URL is required/);
});

test("CSRF middleware rejects missing proof with a stable error contract", () => {
  const res = response();
  let nextCalls = 0;
  requireCsrf({ method: "POST", headers: {}, header: () => undefined }, res, () => { nextCalls += 1; });
  assert.equal(nextCalls, 0);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, "CSRF_REQUIRED");
  assert.equal(res.body.error.requestId, "csrf-test");
});

test("CSRF middleware accepts matching cookie and header proof", () => {
  const res = response();
  let nextCalls = 0;
  const token = "csrf-proof";
  requireCsrf({
    method: "POST",
    headers: { cookie: `nexus_csrf=${token}` },
    header: (name) => name === "x-csrf-token" ? token : undefined,
  }, res, () => { nextCalls += 1; });
  assert.equal(nextCalls, 1);
  assert.equal(res.statusCode, 200);
});
