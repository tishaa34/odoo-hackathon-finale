import { test, expect } from "@playwright/test";
import { navLink, selectByOptionText, signIn, signOut, USERS } from "./support";
/**
 * /products/new is a separate route from /products/:id and carries no route
 * parameter, so the page must recognise the creation form by its path.
 */
test("an authorised user can create a product from the catalogue", async ({
  page,
}) => {
  const sku = `HW-E2E-${Date.now().toString().slice(-8)}`;
  const name = `Workshop Dock ${sku.slice(-4)}`;
  await signIn(page, USERS.admin);
  await navLink(page, "Products").click();
  await expect(page).toHaveURL(/\/products$/);
  await page.getByRole("link", { name: "New product" }).click();
  await expect(page).toHaveURL(/\/products\/new$/);
  // The creation form, not the catalogue list, must be on screen.
  await expect(
    page.getByRole("heading", { name: "New product" }),
  ).toBeVisible();
  await page.getByLabel("Product name").fill(name);
  await page.getByLabel("SKU").fill(sku);
  await page.getByLabel("Unit").fill("unit");
  await selectByOptionText(page.getByLabel("Category"), "Hardware");
  await page.getByLabel("Price", { exact: true }).fill("480");
  await page.getByLabel("Cost price").fill("310");
  await page.getByLabel("Tax %").fill("8");
  await page.getByRole("button", { name: /Save product/ }).click();
  // Saving lands on the saved product, which is then listed in the catalogue.
  await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await navLink(page, "Products").click();
  // The detail page has its own tables; wait for the catalogue before searching.
  await expect(page).toHaveURL(/\/products$/);
  await page.getByPlaceholder("Search records…").fill(name);
  await expect(
    page.getByRole("link", { name: new RegExp(name) }),
  ).toBeVisible();
});
test("a sales rep cannot open the product creation form", async ({ page }) => {
  await signIn(page, USERS.rep);
  await page.goto("/products/new");
  await expect(page.getByText("403 · Access restricted")).toBeVisible();
  await signOut(page);
});
