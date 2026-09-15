const assert = require("node:assert/strict");
const { test } = require("node:test");
const express = require("express");

const { getLiveness, getReadiness } = require("../src/controllers/healthController");
const { setRedisDependencyStatus } = require("../src/config/dependencyState");
const {
  AUTH_RATE_LIMIT,
  GENERAL_RATE_LIMIT,
  createRateLimiter,
} = require("../src/middlewares/rateLimiters");
const {
  createGracefulShutdown,
} = require("../src/operations/gracefulShutdown");
const { createRedisRuntime } = require("../src/services/redisService");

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

test("liveness always returns HTTP 200 while readiness reflects database state", () => {
  const response = createResponse();

  getLiveness({}, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.status, "ok");
  assert.equal(typeof response.body.uptimeSeconds, "number");
  assert.equal(Number.isNaN(Date.parse(response.body.timestamp)), false);

  const readiness = createResponse();
  getReadiness({}, readiness);
  assert.ok([200, 503].includes(readiness.statusCode));
  assert.ok(["ready", "not_ready"].includes(readiness.body.status));
});

test("readiness reports Redis separately and fails while distributed coordination is unavailable", () => {
  setRedisDependencyStatus("unavailable");
  const response = createResponse();
  getReadiness({}, response);
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.dependencies.redis, "unavailable");
  setRedisDependencyStatus("disabled");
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
    const payload = await limitedResponse.json();
    assert.equal(payload.error.code, "RATE_LIMITED");
    assert.equal(payload.error.message, "Test rate limit reached.");
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test("rate limiter fails closed with a stable retry contract when Redis is unavailable", async () => {
  const app = express();
  app.use(createRateLimiter({
    limit: 2,
    message: "unused",
    limiter: { consume: async () => { throw new Error("redis unavailable"); } },
  }));
  app.get("/", (_req, res) => res.status(200).json({ ok: true }));

  let server;
  const url = await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
  try {
    const response = await fetch(url);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("retry-after"), "1");
    const payload = await response.json();
    assert.equal(payload.error.code, "RATE_LIMIT_SERVICE_UNAVAILABLE");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("graceful shutdown drains traffic and disconnects MongoDB only once", async () => {
  const events = [];
  const exitCodes = [];
  const shutdown = createGracefulShutdown({
    closeTraffic: async () => {
      events.push("traffic");
    },
    disconnectCoordination: async () => {
      events.push("coordination");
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

  assert.deepEqual(events, ["traffic", "coordination", "database"]);
  assert.deepEqual(exitCodes, [0]);
});

test("Redis runtime initialization rejects an unavailable coordination service", async () => {
  await assert.rejects(
    createRedisRuntime("redis://127.0.0.1:1", "startup-failure-test"),
  );
});
