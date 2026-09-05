import { test, expect } from "@playwright/test";
import { signIn, USERS, selectByOptionText } from "./support";

test("create and edit all-products and individual discounts with a 99% cap", async ({ page }) => {
  await signIn(page, USERS.admin);
  await page.goto("/price-lists");
  const name = `Discount list ${Date.now()}`;
  await page.getByRole("button", { name: "New price list", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Code", { exact: true }).fill(`DISC-${Date.now()}`);
  await dialog.getByLabel("Discount applies to").selectOption("all");
  const discount = dialog.getByLabel("All products discount (%)");
  // A three-digit discount cannot survive being typed: the field holds the
  // value at the 99% cap rather than letting an invalid figure be submitted.
  await discount.fill("101");
  await expect(discount).toHaveValue("99");
  await discount.fill("10");
  await dialog.getByRole("button", { name: "Create price list", exact: true }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).toContainText("10%");
  await row.getByRole("button", { name: "Edit price list", exact: true }).click();
  await expect(dialog.getByLabel("All products discount (%)")).toHaveValue("10");
  await dialog.getByLabel("All products discount (%)").fill("15");
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText("15%");
  await row.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Add product discount", exact: true }).click();
  await selectByOptionText(dialog.getByRole("combobox", { name: "Product", exact: true }), "ProBook 14 Laptop");
  await expect(dialog.getByLabel("Price (USD)")).toHaveCount(0);
  const individual = dialog.getByLabel("Product discount (%)");
  await individual.fill("101");
  await expect(individual).toHaveValue("99");
  await individual.fill("25");
  await dialog.getByRole("button", { name: "Save discount", exact: true }).click();
  await expect(dialog).toBeHidden();
  const productRow = page.getByRole("row").filter({ hasText: "ProBook 14 Laptop" });
  await expect(productRow).toContainText("25%");
  await productRow.getByRole("button", { name: "Edit discount", exact: true }).click();
  await expect(individual).toHaveValue("25");
  // 100 is one past the cap, so it lands on 99 — the deepest discount allowed.
  await individual.fill("100");
  await expect(individual).toHaveValue("99");
  await dialog.getByLabel("Maximum quantity").fill("5");
  await dialog.getByRole("button", { name: "Save discount", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(productRow).toContainText("99%");
  await page.reload();
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("row").filter({ hasText: "ProBook 14 Laptop" })).toContainText("99%");
});
