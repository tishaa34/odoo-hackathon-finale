# Product and quotation currency

Apply the additive migration and regenerate the client before starting the updated API:

```sh
npm run migrate:deploy
npm run prisma:generate
```

Existing products default to USD, matching the original catalog convention. Product create/update accepts `currency` alongside `basePrice` and `costPrice`. Variant price and cost adjustments use the parent product's currency. Changing the product currency records a newly denominated catalog price; it does not automatically translate the numeric catalog fields.

Quotation pricing first looks for an applicable tier or default price list **in the quotation currency**. Those explicit prices remain unchanged. Otherwise, the catalog base price plus any variant adjustment converts into the quotation currency. Catalog cost always converts into the quotation currency so margin compares matching units. Conversion uses Decimal arithmetic without rounding exchange rates; existing quotation money/tax rounding happens afterwards.

Price lists can now specify `allProductsDiscountPercent` (nullable) and individual items can specify `discountPercent`, both from 0 to 100. Discounts apply to the current converted catalogue price plus variant adjustment. Within a tier/default scope, the newest applicable list wins (then code for ties). Within that list, variant rules take precedence over product rules, and individual rules take precedence over the all-products discount. Quantity ranges still apply. An individual discount replaces, rather than compounds with, the all-products discount. An all-products discount also covers products created later. Set the list discount to `null` to use individual rules only.

Existing fixed-price items remain valid; editing one through the UI replaces its fixed amount with a catalogue percentage discount. The API retains legacy `price` support but rejects requests containing both `price` and `discountPercent`. List details and item discounts/quantity ranges support PATCH. Apply the `20260906100000_price_list_discounts` migration and regenerate Prisma before starting this version of the API.

Every recalculation shares one lazily loaded rate snapshot. Same-currency prices require no provider request. Missing rates, stale caches after a failed refresh, and inconsistent publication dates reject foreign-currency pricing instead of assuming parity. Saving or changing a quotation's currency recalculates the complete quotation atomically. Viewing its risk breakdown does not reprice saved terms. Product prices are never modified by quotation conversion.

The currency reference endpoint, `GET /api/v1/exchange-rates/currencies`, requires `config:read` and works without a live rate fetch. The default supported dropdown currencies match the [provider's currency catalog](https://api.frankfurter.dev/v1/currencies). No standalone converter is rendered in the frontend.

Dashboard analytics can switch between pipeline stages, approval states, representative volumes, and won/open/closed counts. Reports can switch between the overview, pipeline distribution, and sales team performance while retaining the existing report filters.

Regression tests: `tests/integration/product-currency.test.ts`, `frontend/src/lib/analytics.test.ts`, and `frontend/e2e/currency-analytics.spec.ts`. Provider values in integration tests are deterministic fixtures; production pricing uses the configured provider. The browser test requires seeded records and available exchange rates in its test backend.
