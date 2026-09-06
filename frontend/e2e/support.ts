import { expect, type Locator, type Page } from "@playwright/test";
/**
 * Shared credentials for the seeded demo workspace. The backend must be running
 * against a freshly seeded database (`npm run db:setup` in ../backend).
 */
export const DEMO_PASSWORD = "DealFlow2026!";
export const USERS = {
  admin: "admin@dealflow360.test",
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
/** Sidebar entries share their text with dashboard shortcuts, so scope to the nav. */
export function navLink(page: Page, name: string): Locator {
  return page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name, exact: true });
}
export async function signOut(page: Page) {
  // A dialog left open would swallow the click on the profile menu.
  if (
    await page
      .getByRole("dialog")
      .isVisible()
      .catch(() => false)
  ) {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  }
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
): Promise<string> {
  const option = select.locator("option", { hasText: text }).first();
  await option.waitFor({ state: "attached" });
  const value = await option.getAttribute("value");
  expect(value, `no option matching "${text}"`).toBeTruthy();
  await select.selectOption(value!);
  return value!;
}
/**
 * The surrounding panel remounts when its query resolves, which resets the
 * select's React state. Retry until the choice sticks, proven by the action the
 * selection is supposed to enable.
 */
export async function selectUntilEnabled(
  select: Locator,
  text: string,
  enables: Locator,
): Promise<void> {
  await expect(async () => {
    await selectByOptionText(select, text);
    await expect(enables).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 30000 });
}
/**
 * The searchable-combobox counterpart of selectUntilEnabled: open the list,
 * narrow it by typing, then click the option. Retried for the same reason —
 * the surrounding panel remounts when its query resolves, which closes the
 * list and drops the choice.
 */
export async function chooseFromCombobox(
  page: Page,
  trigger: Locator,
  text: string,
  enables: Locator,
): Promise<void> {
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") {
      await trigger.click();
    }
    await page.getByPlaceholder(/^Search/i).fill(text);
    await page.getByRole("option").filter({ hasText: text }).first().click();
    await expect(enables).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 30000 });
}
export async function addProduct(
  page: Page,
  product: string,
  quantity: number,
) {
  await page.getByRole("button", { name: "Add product" }).click();
  const dialog = page.getByRole("dialog");
  await selectUntilEnabled(
    dialog.getByLabel("Product"),
    product,
    dialog.getByRole("button", { name: "Add to quote" }),
  );
  await dialog.getByLabel("Quantity").fill(String(quantity));
  await dialog.getByRole("button", { name: "Add to quote" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel(`Quantity for ${product}`)).toHaveValue(
    String(quantity),
  );
}
/**
 * Walks the approval chain the backend actually asked for: the manager acts
 * first, and finance only when a stage is still pending afterwards. Whether a
 * role can act is decided by the workflow, so a missing Approve button is a
 * legitimate outcome — but no approver acting at all is not.
 */
export async function approveThroughChain(page: Page, quotationId: string) {
  let approvals = 0;
  for (const approver of [USERS.manager, USERS.finance]) {
    await signOut(page);
    await signIn(page, approver);
    await page.goto(`/approvals/${quotationId}`);
    // The actions render only after the approval and risk queries resolve.
    await expect(
      page.getByRole("heading", { name: "Approval workflow" }),
    ).toBeVisible();
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    const canAct = await approve
      .waitFor({ state: "visible", timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    if (!canAct) continue;
    await confirmAction(page, "Approve", "Commercially acceptable.");
    await expect(approve).toBeHidden();
    approvals += 1;
  }
  expect(
    approvals,
    "no approver was able to act on the quotation",
  ).toBeGreaterThan(0);
}
