const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createMemoryPresenceService } = require("../src/services/presenceService");

test("presence transitions occur only on first connection and last disconnection", async () => {
  const presence = createMemoryPresenceService();
  assert.equal(await presence.connect("user-a", "socket-1"), true);
  assert.equal(await presence.connect("user-a", "socket-2"), false);
  assert.deepEqual(await presence.onlineUsers(["user-a", "user-b"]), ["user-a"]);
  assert.equal(await presence.disconnect("user-a", "socket-1"), false);
  assert.equal(await presence.disconnect("user-a", "socket-2"), true);
  assert.deepEqual(await presence.onlineUsers(["user-a"]), []);
});
