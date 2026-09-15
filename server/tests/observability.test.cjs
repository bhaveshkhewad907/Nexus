const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { loadEnvironment } = require("../src/config/environment");
const { getMetrics, normalizeHttpPath, telemetry } = require("../src/config/telemetry");

const environment = (extra = {}) => loadEnvironment({ NODE_ENV: "test", MONGO_URI: "mongodb://127.0.0.1:27017/nexus", JWT_SECRET: "observability-test-secret-at-least-32-characters", CLIENT_URLS: "http://localhost:3000", ...extra });
const response = () => ({ statusCode: 200, headers: {}, body: "", status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; }, setHeader(name, value) { this.headers[name] = value; }, type() { return this; }, send(value) { this.body = value; return this; } });

test("metric dimensions normalize identifiers and never retain request values", () => {
  assert.equal(normalizeHttpPath("/api/chat/507f1f77bcf86cd799439011/read"), "/api/chat/:id/read");
  assert.equal(normalizeHttpPath("/api/items/123"), "/api/items/:number");
});

test("metrics endpoint is disabled by default and hides authorization failures", () => {
  environment(); telemetry.resetForTests(); telemetry.increment("nexus_test_total", "Test counter", { outcome: "safe" });
  const hidden = response(); getMetrics({ header: () => undefined }, hidden); assert.equal(hidden.statusCode, 404);
  environment({ METRICS_ENABLED: "true", METRICS_TOKEN: "a".repeat(32) });
  const unauthorized = response(); getMetrics({ header: () => "Bearer wrong" }, unauthorized); assert.equal(unauthorized.statusCode, 404);
  const allowed = response(); getMetrics({ header: () => `Bearer ${"a".repeat(32)}` }, allowed); assert.equal(allowed.statusCode, 200); assert.match(allowed.body, /nexus_test_total\{outcome="safe"\} 1/);
});

test("metrics configuration fails closed without a strong token", () => {
  assert.throws(() => environment({ METRICS_ENABLED: "true", METRICS_TOKEN: "short" }), /METRICS_TOKEN/);
});

test("smoke and load tooling explicitly block production and require dedicated accounts", () => {
  const smoke = readFileSync(resolve(__dirname, "../scripts/smoke.mjs"), "utf8");
  const load = readFileSync(resolve(__dirname, "../../ops/load/nexus.js"), "utf8");
  assert.match(smoke, /\["local", "staging"\]/);
  assert.match(smoke, /DEDICATED_ACCOUNTS_ONLY/);
  assert.match(load, /\["local", "staging"\]/);
  assert.match(load, /DEDICATED_ACCOUNTS_ONLY/);
});
