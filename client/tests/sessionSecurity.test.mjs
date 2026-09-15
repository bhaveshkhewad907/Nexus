import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const apiSource = await readFile(new URL("../src/lib/api.ts", import.meta.url), "utf8");
const chatPageSource = await readFile(new URL("../src/app/chat/page.tsx", import.meta.url), "utf8");

test("authentication uses credentialed cookies and CSRF rather than bearer storage", () => {
  assert.match(apiSource, /withCredentials:\s*true/);
  assert.match(apiSource, /X-CSRF-Token/);
  assert.doesNotMatch(apiSource, /Authorization:\s*`Bearer/);
  assert.doesNotMatch(apiSource, /localStorage|sessionStorage/);
  assert.doesNotMatch(chatPageSource, /localStorage|JSON\.parse/);
});

test("the API client coordinates refresh and emits an explicit expired-session event", () => {
  assert.match(apiSource, /refreshPromise/);
  assert.match(apiSource, /SESSION_EXPIRED_EVENT/);
});
