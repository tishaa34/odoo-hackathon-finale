import { expect, type Locator, type Page } from "@playwright/test";
/**
 * Shared credentials for the seeded demo workspace. The backend must be running
 * against a freshly seeded database (`npm run db:setup` in ../backend).
 */
export const DEMO_PASSWORD = "DealFlow2026!";
export const USERS = {
  rep: "rep@dealflow360.test",
  manager: "manager@dealflow360.test",
  finance: "finance@dealflow360.test",
  operations: "ops@dealflow360.test",
};
export const CUSTOMER_EMAIL = "procurement@acme.test";
export const CUSTOMER_NAME = "Acme Corporation";
export const HARDWARE_PRODUCT = "ProBook 14 Laptop";
export const SERVICE_PRODUCT = "Onboarding & Setup Service";
export async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}
export async function signInAsCustomer(page: Page, token: string) {
  await page.goto("/login");
  await page.getByRole("button", { name: "Customer portal" }).click();
  await page.getByLabel("Email address").fill(CUSTOMER_EMAIL);
  await page.getByLabel("One-time access token").fill(token);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/portal$/);
}
export async function signOut(page: Page) {
  const trigger = page.locator(".profile-trigger");
  if (await trigger.isVisible().catch(() => false)) {
    await trigger.click();
    await page.getByRole("menuitem", { name: "Log out" }).click();
  }
  await page.evaluate(() => sessionStorage.clear());
  await page.goto("/login");
  await expect(page).toHaveURL(/\/login$/);
}
/** Runs a confirmation dialog opened by the named trigger button. */
export async function confirmAction(page: Page, name: string, reason?: string) {
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name, exact: true }).first().click();
  await expect(dialog).toBeVisible();
  if (reason) await dialog.getByRole("textbox").fill(reason);
  await dialog.getByRole("button", { name, exact: true }).click();
  await expect(dialog).toBeHidden();
}
/**
 * Options carry a trailing descriptor ("ProBook 14 Laptop · One Time"), so the
 * option is located by its text and selected by the value it actually holds.
 */
export async function selectByOptionText(
  select: Locator,
  text: string,
): Promise<void> {
  const value = await select
    .locator("option", { hasText: text })
    .first()
    .getAttribute("value");
  expect(value, `no option matching "${text}"`).toBeTruthy();
  await select.selectOption(value!);
}
export async function addProduct(
  page: Page,
  product: string,
  quantity: number,
) {
  await page.getByRole("button", { name: "Add product" }).click();
  const dialog = page.getByRole("dialog");
  await selectByOptionText(dialog.getByLabel("Product"), product);
  await dialog.getByLabel("Quantity").fill(String(quantity));
  await dialog.getByRole("button", { name: "Add to quote" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("cell", { name: product })).toBeVisible();
}
/**
 * Walks the approval chain the backend actually asked for: the manager always
 * acts first, and finance only when the workflow is still pending afterwards.
 */
export async function approveThroughChain(page: Page, quotationId: string) {
  for (const approver of [USERS.manager, USERS.finance]) {
    await signOut(page);
    await signIn(page, approver);
    await page.goto(`/approvals/${quotationId}`);
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    if (!(await approve.isVisible().catch(() => false))) return;
    await confirmAction(page, "Approve", "Commercially acceptable.");
    await expect(page.getByText(/Approved/i).first()).toBeVisible();
  }
}
