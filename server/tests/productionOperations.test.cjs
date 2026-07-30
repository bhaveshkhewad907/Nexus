const assert = require("node:assert/strict");
const { test } = require("node:test");
const express = require("express");

const { getHealth } = require("../src/controllers/healthController");
const {
  AUTH_RATE_LIMIT,
  GENERAL_RATE_LIMIT,
  createRateLimiter,
} = require("../src/middlewares/rateLimiters");
const {
  createGracefulShutdown,
} = require("../src/operations/gracefulShutdown");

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
  };
}

test("health handler always returns HTTP 200 with uptime and database state", () => {
  const response = createResponse();

  getHealth({}, response);

  assert.equal(response.statusCode, 200);
  assert.ok(["ok", "degraded"].includes(response.body.status));
  assert.equal(typeof response.body.uptimeSeconds, "number");
  assert.equal(typeof response.body.database.readyState, "number");
  assert.equal(typeof response.body.database.status, "string");
  assert.equal(Number.isNaN(Date.parse(response.body.timestamp)), false);
});

test("production limiter policy is stricter for authentication", () => {
  assert.equal(GENERAL_RATE_LIMIT, 100);
  assert.equal(AUTH_RATE_LIMIT, 10);
  assert.ok(AUTH_RATE_LIMIT < GENERAL_RATE_LIMIT);
});

test("rate limiter returns 429 after the configured request budget", async () => {
  const app = express();
  app.use(
    createRateLimiter({
      limit: 2,
      message: "Test rate limit reached.",
      windowMs: 60_000,
    }),
  );
  app.get("/", (_req, res) => res.status(200).json({ ok: true }));

  const server = await new Promise((resolve) => {
    const listeningServer = app.listen(0, "127.0.0.1", () => {
      resolve(listeningServer);
    });
  });
  const address = server.address();

  try {
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}`;
    const responses = await Promise.all([
      fetch(url),
      fetch(url),
      fetch(url),
    ]);

    assert.deepEqual(
      responses.map((response) => response.status).sort(),
      [200, 200, 429],
    );
    const limitedResponse = responses.find(
      (response) => response.status === 429,
    );
    assert.ok(limitedResponse);
    assert.deepEqual(await limitedResponse.json(), {
      message: "Test rate limit reached.",
    });
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test("graceful shutdown drains traffic and disconnects MongoDB only once", async () => {
  const events = [];
  const exitCodes = [];
  const shutdown = createGracefulShutdown({
    closeTraffic: async () => {
      events.push("traffic");
    },
    disconnectDatabase: async () => {
      events.push("database");
    },
    exit: (code) => {
      exitCodes.push(code);
    },
    forceTimeoutMs: 1_000,
    logger: {
      info: () => {},
      error: () => {},
    },
  });

  await Promise.all([shutdown("SIGTERM"), shutdown("SIGINT")]);

  assert.deepEqual(events, ["traffic", "database"]);
  assert.deepEqual(exitCodes, [0]);
});
