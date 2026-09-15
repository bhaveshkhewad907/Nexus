import { expect, test, type Page } from "@playwright/test";

const register = async (page: Page, name: string, email: string) => {
  await page.goto("/"); await page.getByRole("tab", { name: "Register" }).click();
  await page.getByLabel("Full name").fill(name); await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password").fill("CorrectHorse1!"); await page.getByRole("button", { name: "Create Account" }).click();
  await expect(page).toHaveURL(/\/chat$/);
};

test("create, message, govern, transfer, remove, and leave a group", async ({ browser }) => {
  const suffix = Date.now();
  const ownerContext = await browser.newContext(); const adminContext = await browser.newContext(); const memberContext = await browser.newContext();
  const owner = await ownerContext.newPage(); const admin = await adminContext.newPage(); const member = await memberContext.newPage();
  try {
  await register(owner, "Group Owner E2E", `group-owner-${suffix}@example.com`);
  await register(admin, "Group Admin E2E", `group-admin-${suffix}@example.com`);
  await register(member, "Group Member E2E", `group-member-${suffix}@example.com`);

  await owner.getByRole("button", { name: "Create a group" }).click();
  await owner.getByLabel("Group name").fill("Launch Team");
  for (const [email, name] of [[`group-admin-${suffix}@example.com`, "Group Admin E2E"], [`group-member-${suffix}@example.com`, "Group Member E2E"]]) {
    await owner.getByRole("textbox", { name: "Search users" }).fill(email); await owner.getByRole("button", { name: "Search users" }).click();
    await owner.getByRole("button", { name }).click();
  }
  await owner.getByRole("button", { name: "Create group" }).click();
  await expect(owner.getByText("Launch Team").first()).toBeVisible();
  await expect(admin.getByText("Launch Team")).toBeVisible(); await admin.getByText("Launch Team").click();
  await admin.getByPlaceholder("Type a message…").fill("group typing"); await expect(owner.getByText("Group Admin E2E is typing…")).toBeVisible();
  await admin.getByPlaceholder("Type a message…").fill("hello group"); await admin.getByRole("button", { name: "Send message" }).click();
  await expect(owner.getByText("hello group", { exact: true }).last()).toBeVisible();
  await expect(member.getByLabel("1 unread messages")).toBeVisible();
  await expect(admin.getByText("Read by 1", { exact: true })).toBeVisible();

  await owner.getByRole("button", { name: "Open group information" }).click();
  await expect(owner.getByLabel("Online").first()).toBeVisible();
  const adminRow = owner.getByRole("listitem").filter({ hasText: "Group Admin E2E" });
  await adminRow.getByRole("button", { name: "Promote" }).click(); await expect(adminRow.getByText("admin", { exact: true })).toBeVisible();
  const memberRow = owner.getByRole("listitem").filter({ hasText: "Group Member E2E" });
  owner.once("dialog", (dialog) => dialog.accept()); await memberRow.getByRole("button", { name: "Remove" }).click();
  await expect(memberRow).toHaveCount(0);
  await expect(member.getByText("Launch Team")).toHaveCount(0);
  await adminRow.getByRole("button", { name: "Make owner" }).click();
  owner.once("dialog", (dialog) => dialog.accept()); await owner.getByRole("button", { name: "Leave group" }).click();
  await expect(owner.getByText("Launch Team")).toHaveCount(0);
  await expect(admin.getByText("Launch Team").first()).toBeVisible();
  } finally {
    await ownerContext.close(); await adminContext.close(); await memberContext.close();
  }
});
