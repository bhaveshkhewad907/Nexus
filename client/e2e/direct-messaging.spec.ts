import { expect, test, type Page } from "@playwright/test";

const apiOrigin = process.env.NEXUS_E2E_API_ORIGIN ?? "http://localhost:5001";

const register = async (page: Page, name: string, email: string) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Register" }).click();
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill("CorrectHorse1!");
  await page.getByRole("button", { name: "Create Account" }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.getByText(email)).toBeVisible();
};

test("two users can discover each other, exchange messages, page history, recover a session, and log out", async ({ browser }) => {
  const suffix = Date.now();
  const aliceContext = await browser.newContext();
  const bobContext = await browser.newContext();
  const alice = await aliceContext.newPage();
  const bob = await bobContext.newPage();

  await register(alice, "Alice E2E", `alice-${suffix}@example.com`);
  await register(bob, "Bob E2E", `bob-${suffix}@example.com`);

  await alice.getByRole("button", { name: "New conversation" }).click();
  await alice.getByPlaceholder("Search name or email…").fill(`bob-${suffix}@example.com`);
  await alice.getByRole("button", { name: "Search users" }).click();
  await alice.getByRole("button", { name: "Start a conversation with Bob E2E" }).click();
  await alice.getByPlaceholder("Type a message…").fill("hello from alice");
  await alice.getByRole("button", { name: "Send message" }).click();
  await expect(alice.getByText("hello from alice", { exact: true }).last()).toBeVisible();

  await expect(bob.getByText("Alice E2E")).toBeVisible();
  await expect(bob.getByLabel("1 unread messages")).toBeVisible();
  await bob.getByText("Alice E2E").click();
  await expect(bob.getByText("Online", { exact: true })).toBeVisible();
  await expect(bob.getByText("hello from alice", { exact: true }).last()).toBeVisible();
  await expect(alice.getByText("Seen", { exact: true })).toBeVisible();
  await bob.evaluate(() => {
    const events: string[] = [];
    (window as typeof window & { __typingEvents?: string[] }).__typingEvents = events;
    window.__nexusTestSocket?.onAnyOutgoing((event) => {
      if (event === "typing:start" || event === "typing:stop") events.push(event);
    });
  });
  await bob.getByPlaceholder("Type a message…").pressSequentially("typing preview", { delay: 30 });
  await expect(alice.getByText("Bob E2E is typing…")).toBeVisible();
  await bob.waitForTimeout(1_800);
  expect(await bob.evaluate(() => (window as typeof window & { __typingEvents?: string[] }).__typingEvents)).toEqual(["typing:start", "typing:stop"]);
  await bob.getByPlaceholder("Type a message…").fill("hello from bob");
  await bob.getByRole("button", { name: "Send message" }).click();
  await expect(alice.getByText("hello from bob", { exact: true }).last()).toBeVisible();

  await bob.getByPlaceholder("Type a message…").fill("reconnect draft");
  await expect(alice.getByText("Bob E2E is typing…")).toBeVisible();
  await bob.evaluate(() => window.__nexusTestSocket?.disconnect());
  await expect(bob.getByText("Connecting to realtime…")).toBeVisible();
  await expect(alice.getByText("Bob E2E is typing…")).toHaveCount(0);
  await bob.evaluate(() => window.__nexusTestSocket?.connect());
  await expect(bob.getByText("Online", { exact: true })).toBeVisible();
  await expect(alice.getByText("Bob E2E is typing…")).toBeVisible();
  await bob.getByPlaceholder("Type a message…").fill("");
  const fireBlast = alice.getByRole("button", { name: "Send fire emoji blast" }).first();
  await fireBlast.focus();
  await fireBlast.press("Enter");
  await expect(bob.locator("span.animate-emoji-blast").filter({ hasText: "🔥" })).toBeVisible();

  // Seed history through the real authenticated API to test pagination without
  // manufacturing dozens of React Query refetches in a UI behavior test.
  const csrfResponse = await alice.request.get(`${apiOrigin}/api/user/csrf`);
  const { csrfToken } = await csrfResponse.json();
  const chatsResponse = await alice.request.get(`${apiOrigin}/api/chat`);
  const [activeChat] = await chatsResponse.json();
  for (let index = 0; index < 20; index += 1) {
    const response = await alice.request.post(`${apiOrigin}/api/message`, {
      headers: { "X-CSRF-Token": csrfToken },
      data: {
        chatId: activeChat._id,
        content: `history ${index}`,
        clientMessageId: crypto.randomUUID(),
      },
    });
    expect(response.ok()).toBe(true);
  }
  await alice.reload();
  await alice.getByText("Bob E2E").click();
  await expect(alice.getByRole("button", { name: "Load older messages" })).toBeVisible();
  await alice.getByRole("button", { name: "Load older messages" }).click();
  await expect(alice.getByText("hello from alice", { exact: true }).last()).toBeVisible();

  const cookies = await aliceContext.cookies();
  await aliceContext.clearCookies({ name: "nexus_access" });
  await alice.reload();
  await expect(alice).toHaveURL(/\/chat$/);
  assertRefreshCookieWasPresent(cookies);

  await alice.getByRole("button", { name: "Log out" }).click();
  await expect(alice).toHaveURL("http://localhost:3000/");

  const anonymous = await browser.newPage();
  await anonymous.goto("/chat");
  await expect(anonymous).toHaveURL("http://localhost:3000/");
  await anonymous.close();
  await aliceContext.close();
  await bobContext.close();
});

function assertRefreshCookieWasPresent(cookies: Array<{ name: string }>) {
  expect(cookies.some((cookie) => cookie.name === "nexus_refresh")).toBe(true);
}
