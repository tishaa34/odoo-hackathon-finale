import { test, expect } from "@playwright/test";
import { navLink, selectByOptionText, signIn, USERS } from "./support";

test("catalog currency persists and quotation prices convert without changing it", async ({
  page,
}) => {
  await signIn(page, USERS.admin);
  const token = await page.evaluate(
    () =>
      JSON.parse(sessionStorage.getItem("dealflow360.session")!).state
        .token as string,
  );
  const rates = await page.request.get("/api/v1/exchange-rates", {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(rates.ok()).toBeTruthy();
  const rateBody = await rates.json();
  const eur = Number(
    rateBody.data.rates.find(
      (r: { quoteCurrency: string }) => r.quoteCurrency === "EUR",
    ).rate,
  );
  await navLink(page, "Products").click();
  await page.getByRole("link", { name: "New product", exact: true }).click();
  const name = `Currency product ${Date.now()}`;
  await page.getByLabel("Product name").fill(name);
  await page.getByLabel("SKU").fill(`FX-${Date.now()}`);
  await selectByOptionText(
    page.getByRole("combobox", { name: "Category", exact: true }),
    "Hardware",
  );
  await page.getByLabel("Price unit / currency").selectOption("USD");
  await page.getByLabel("Price (incl. tax)", { exact: false }).fill("100");
  await page.getByLabel("Cost price", { exact: false }).fill("60");
  await page.getByLabel("Tax %", { exact: false }).fill("0");
  await page.getByRole("button", { name: "Save product", exact: true }).click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}$/);
  const productUrl = page.url();
  await expect(page.getByLabel("Price unit / currency")).toHaveValue("USD");
  await page.reload();
  await expect(page.getByLabel("Price unit / currency")).toHaveValue("USD");
  await navLink(page, "Quotations").click();
  await page.getByRole("link", { name: "New quotation", exact: true }).click();
  await selectByOptionText(
    page.getByRole("combobox", { name: "Customer", exact: true }),
    "Acme",
  );
  await page.getByLabel("Currency", { exact: false }).selectOption("EUR");
  await page
    .getByRole("button", { name: "Create draft & add products" })
    .click();
  await expect(page).toHaveURL(/\/quotations\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Add product", exact: true }).click();
  await selectByOptionText(
    page
      .getByRole("dialog")
      .getByRole("combobox", { name: "Product", exact: true }),
    name,
  );
  await page.getByRole("button", { name: "Add to quote", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  const quoteRow = page.getByRole("row").filter({ hasText: name });
  await expect(quoteRow).toContainText(
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "EUR",
    }).format(100 * eur),
  );
  await expect(
    page.getByRole("columnheader", { name: "Unit price (EUR)" }),
  ).toBeVisible();
  await page.getByLabel("Quotation currency").selectOption("USD");
  await expect(
    page.getByRole("columnheader", { name: "Unit price (USD)" }),
  ).toBeVisible();
  await expect(quoteRow).toContainText("$100.00");
  await page.goto(productUrl);
  await expect(page.getByLabel("Price unit / currency")).toHaveValue("USD");
  await expect(
    page.getByLabel("Price (incl. tax)", { exact: false }),
  ).toHaveValue("100");
});

test("analytics view selection updates content and no converter is rendered", async ({
  page,
}) => {
  await signIn(page, USERS.admin);
  await expect(
    page.getByRole("heading", { name: "Pipeline by stage" }),
  ).toBeVisible();
  await page.getByLabel("Analytics view").selectOption("team");
  await expect(
    page.getByRole("heading", { name: "Quotations by sales representative" }),
  ).toBeVisible();
  await page.getByLabel("Analytics view").selectOption("conversion");
  await expect(
    page.getByRole("heading", { name: "Won vs. open vs. closed" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /converter|exchange rates/i }),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await navLink(page, "Reports").click();
  await expect(
    page.getByRole("heading", { name: "Reports", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Analytics view").selectOption("team");
  await expect(
    page.getByRole("heading", { name: "Sales team performance" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Pipeline & approval distribution" }),
  ).toHaveCount(0);
});
