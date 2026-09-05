import { test, expect } from "@playwright/test";
import {
  addProduct,
  approveThroughChain,
  confirmAction,
  CUSTOMER_NAME,
  HARDWARE_PRODUCT,
  SERVICE_PRODUCT,
  signIn,
  signInAsCustomer,
  signOut,
  USERS,
} from "./support";
/**
 * The full DealFlow360 demo walkthrough: a quote that breaches a category
 * ceiling, its approval, fulfillment, customer negotiation, the re-approval
 * that the breach triggers, and the invoice through to payment.
 *
 * Requires the backend running with a freshly seeded database.
 */
test.describe.configure({ mode: "serial" });
test("a governed deal travels from quotation to paid invoice", async ({
  page,
}) => {
  test.slow();
  let quotationId = "";
  let orderPath = "";
  await test.step("a rep builds a quotation that breaches the services ceiling", async () => {
    await signIn(page, USERS.rep);
    await page.getByRole("link", { name: "Quotations" }).click();
    await page.getByRole("link", { name: /New quotation/i }).click();
    await page
      .getByLabel("Customer")
      .selectOption({ label: new RegExp(CUSTOMER_NAME) });
    await page
      .getByRole("button", { name: /Create draft & add products/ })
      .click();
    await expect(page).toHaveURL(/\/quotations\/[\w-]+$/);
    quotationId = new URL(page.url()).pathname.split("/").pop()!;
    await addProduct(page, HARDWARE_PRODUCT, 12);
    await addProduct(page, SERVICE_PRODUCT, 1);
    // Hardware stays inside the 15% ceiling; the service breaches its 10% one.
    await page.getByLabel(`Discount for ${HARDWARE_PRODUCT}`).fill("12");
    await page.getByLabel(`Discount for ${SERVICE_PRODUCT}`).fill("18");
    await page.getByLabel(`Discount for ${SERVICE_PRODUCT}`).blur();
  });
  await test.step("the breach is visible before anything is submitted", async () => {
    await expect(page.getByText("Over +8 Pts")).toBeVisible();
    await expect(page.getByText("Ok").first()).toBeVisible();
    await expect(
      page.getByText(
        `${SERVICE_PRODUCT} discount exceeds its limit by 8 percentage points.`,
      ),
    ).toBeVisible();
  });
  await test.step("submitting routes the quote into the approval workflow", async () => {
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(
      page.getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
    await page.getByRole("button", { name: "Submit for approval" }).click();
    await expect(page).toHaveURL(new RegExp(`/approvals/${quotationId}$`));
    await expect(
      page.getByRole("heading", { name: "Why this quote was flagged" }),
    ).toBeVisible();
  });
  await test.step("the approvers the backend named clear the quote", async () => {
    await approveThroughChain(page, quotationId);
  });
  await test.step("the rep sends the quote and issues portal access", async () => {
    await signOut(page);
    await signIn(page, USERS.rep);
    await page.goto(`/quotations/${quotationId}`);
    await page
      .getByRole("button", { name: "Mark as sent to customer" })
      .click();
    await expect(
      page.getByText("SENT", { exact: false }).first(),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Create portal access token" })
      .click();
    const token = await page
      .getByRole("dialog")
      .getByLabel("Access token")
      .inputValue();
    expect(token).not.toEqual("");
    await test.step("the customer negotiates from an isolated portal", async () => {
      await signOut(page);
      await signInAsCustomer(page, token);
      // The internal workspace stays closed to a portal session.
      await page.goto("/dashboard");
      await expect(page.getByText("403 · Access restricted")).toBeVisible();
      await page.goto(`/portal/quotations/${quotationId}`);
      await expect(page.getByText("Margin", { exact: false })).toHaveCount(0);
      await page.getByLabel("Counter discount %").fill("25");
      await page
        .getByLabel("Customer comment")
        .fill("We need a deeper discount to sign this quarter.");
      await page.getByRole("button", { name: "Submit request" }).click();
      await expect(
        page.getByText(/requires internal approval|under review/i).first(),
      ).toBeVisible();
    });
  });
  await test.step("the negotiation re-enters approval and is cleared", async () => {
    await signOut(page);
    await signIn(page, USERS.manager);
    await page.goto(`/quotations/${quotationId}`);
    await confirmAction(
      page,
      "Accept requested terms",
      "Strategic account. Approved at the requested level.",
    );
    await approveThroughChain(page, quotationId);
  });
  await test.step("confirming the quote creates the order and its fulfillment", async () => {
    await signOut(page);
    await signIn(page, USERS.rep);
    await page.goto(`/quotations/${quotationId}`);
    await confirmAction(page, "Confirm & create order");
    await expect(page).toHaveURL(/\/fulfillment\/[\w-]+$/);
    orderPath = new URL(page.url()).pathname;
  });
  await test.step("operations accepts the suggested warehouse split", async () => {
    await signOut(page);
    await signIn(page, USERS.operations);
    await page.goto(orderPath);
    await expect(
      page.getByRole("heading", { name: "Recommended warehouse split" }),
    ).toBeVisible();
    await confirmAction(page, "Accept suggested split");
    await expect(page.getByText("Units allocated")).toBeVisible();
  });
  await test.step("finance records the payment and the invoice becomes paid", async () => {
    await signOut(page);
    await signIn(page, USERS.finance);
    await page.goto("/invoices");
    await page.getByRole("link", { name: /^INV-/ }).first().click();
    await expect(page).toHaveURL(/\/invoices\/[\w-]+$/);
    await page.getByRole("button", { name: "Record payment" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Reference").fill("E2E-PAYMENT-001");
    await dialog.getByRole("button", { name: "Confirm payment" }).click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByText("Paid", { exact: false }).first(),
    ).toBeVisible();
  });
  await test.step("deal health reflects the finished deal", async () => {
    await page.goto("/deal-health");
    await expect(
      page.getByRole("heading", { name: /Deal health/i }),
    ).toBeVisible();
  });
});
