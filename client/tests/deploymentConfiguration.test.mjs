import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");

test("REST and Socket.IO URLs are sourced from public environment variables", () => {
  const apiSource = readFileSync(
    join(projectRoot, "src", "lib", "api.ts"),
    "utf8",
  );
  const chatBoxSource = readFileSync(
    join(projectRoot, "src", "components", "chat", "ChatBox.tsx"),
    "utf8",
  );

  assert.match(apiSource, /process\.env\.NEXT_PUBLIC_API_URL/);
  assert.match(chatBoxSource, /process\.env\.NEXT_PUBLIC_SOCKET_URL/);
  assert.doesNotMatch(apiSource, /localhost:5000/);
  assert.doesNotMatch(chatBoxSource, /localhost:5000/);
  assert.match(chatBoxSource, /transports:\s*\["websocket"\]/);
});

test("the tracked client environment template documents both deployment URLs", () => {
  const environmentTemplate = readFileSync(
    join(projectRoot, ".env.example"),
    "utf8",
  );

  assert.match(environmentTemplate, /^NEXT_PUBLIC_API_URL=.+\/api$/m);
  assert.match(environmentTemplate, /^NEXT_PUBLIC_SOCKET_URL=.+$/m);
});
