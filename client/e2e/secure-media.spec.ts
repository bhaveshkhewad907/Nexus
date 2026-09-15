import { expect, test, type Page } from "@playwright/test";

test.skip(process.env.TEST_MEDIA !== "1", "Requires disposable Redis, MinIO, and ClamAV");
const apiOrigin = process.env.NEXUS_E2E_API_ORIGIN ?? "http://localhost:5001";
const register = async (page: Page, name: string, email: string) => {
  await page.goto("/"); await page.getByRole("tab", { name: "Register" }).click();
  await page.getByLabel("Full name").fill(name); await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill("CorrectHorse1!"); await page.getByRole("button", { name: "Create Account" }).click();
  await expect(page).toHaveURL(/\/chat$/);
};

test("a clean image progresses through scanning, sends without text, and is downloadable by its chat member", async ({ browser }) => {
  const suffix = Date.now(); const aliceContext = await browser.newContext(); const bobContext = await browser.newContext(); const outsiderContext = await browser.newContext();
  const alice = await aliceContext.newPage(); const bob = await bobContext.newPage(); const outsider = await outsiderContext.newPage();
  try {
    await register(alice, "Media Browser Alice", `media-browser-alice-${suffix}@example.com`);
    await register(bob, "Media Browser Bob", `media-browser-bob-${suffix}@example.com`);
    await alice.getByRole("button", { name: "New conversation" }).click();
    await alice.getByPlaceholder("Search name or email…").fill(`media-browser-bob-${suffix}@example.com`);
    await alice.getByRole("button", { name: "Search users" }).click(); await alice.getByRole("button", { name: "Start a conversation with Media Browser Bob" }).click();
    const png = Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), Buffer.from("browser-media")]);
    await alice.locator('input[type="file"]').setInputFiles({ name: "browser-proof.png", mimeType: "image/png", buffer: png });
    await expect(alice.getByText("Security scanning…")).toBeVisible(); await expect(alice.getByText("Ready", { exact: true })).toBeVisible({ timeout: 30_000 });
    await alice.locator('input[type="file"]').setInputFiles({ name: "browser-proof.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nNexus browser proof\n%%EOF") });
    await expect(alice.getByText("Ready", { exact: true })).toHaveCount(2, { timeout: 30_000 });
    const sentResponse = alice.waitForResponse((response) => response.request().method() === "POST" && /\/api\/message\/?$/.test(response.url()));
    await alice.getByRole("button", { name: "Send message" }).click();
    const sentMessage = await (await sentResponse).json() as { attachments: Array<{ _id: string }> };
    await expect(alice.getByRole("button", { name: "Open attachment browser-proof.png" })).toBeVisible();
    await expect(alice.getByRole("button", { name: "Open attachment browser-proof.pdf" })).toBeVisible();
    await expect(bob.getByText("Media Browser Alice")).toBeVisible(); await bob.getByText("Media Browser Alice").click();
    const attachment = bob.getByRole("button", { name: "Open attachment browser-proof.png" }); await expect(attachment).toBeVisible();
    await expect(bob.getByRole("button", { name: "Open attachment browser-proof.pdf" })).toBeVisible();
    const popupPromise = bob.waitForEvent("popup"); await attachment.click(); const popup = await popupPromise; await expect(popup).toHaveURL(/X-Amz-Signature=/);
    await popup.close();
    await register(outsider, "Media Browser Outsider", `media-browser-outsider-${suffix}@example.com`);
    const denied = await outsiderContext.request.get(`${apiOrigin}/api/media/${sentMessage.attachments[0]._id}/download`);
    expect(denied.status()).toBe(403);
    await alice.getByRole("button", { name: "Attach files" }).click();
    await alice.locator('input[type="file"]').setInputFiles({ name: "unsafe.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg onload=alert(1)></svg>") });
    await expect(alice.getByText(/Choose a JPEG/)).toBeVisible();
    await alice.getByRole("button", { name: "Retry unsafe.svg" }).click(); await expect(alice.getByText(/Choose a JPEG/)).toBeVisible();
  } finally { await aliceContext.close(); await bobContext.close(); await outsiderContext.close(); }
});
