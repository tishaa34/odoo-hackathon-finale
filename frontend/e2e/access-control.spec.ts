import { test, expect } from "@playwright/test";
import { signIn, signOut, USERS } from "./support";
/**
 * Navigation is filtered by role, but the routes themselves must refuse access
 * too — hiding a link is not access control.
 */
test.describe("role-based access", () => {
  test("a sales rep cannot reach discount governance by URL", async ({
    page,
  }) => {
    await signIn(page, USERS.rep);
    await expect(
      page.getByRole("link", { name: "Discount & Approval" }),
    ).toHaveCount(0);
    await page.goto("/configuration/discounts");
    await expect(page.getByText("403 · Access restricted")).toBeVisible();
    await page.getByRole("link", { name: "Return to your workspace" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });
  test("operations sees fulfillment but not approvals", async ({ page }) => {
    await signIn(page, USERS.operations);
    await expect(page.getByRole("link", { name: "Fulfillment" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Approvals" })).toHaveCount(0);
    await page.goto("/approvals");
    await expect(page.getByText("403 · Access restricted")).toBeVisible();
  });
  test("an unauthenticated visitor is sent to sign in", async ({ page }) => {
    await page.goto("/quotations");
    await expect(page).toHaveURL(/\/login$/);
  });
  test("a restored session survives a reload", async ({ page }) => {
    await signIn(page, USERS.manager);
    await page.reload();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.locator(".profile-trigger")).toBeVisible();
    await signOut(page);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login$/);
  });
});
