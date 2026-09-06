import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { format, isValid } from "date-fns";
export const cn = (...values: ClassValue[]) => twMerge(clsx(values));
export const money = (
  value: string | number | null | undefined,
  currency = "USD",
) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
    Number(value ?? 0),
  );
export const date = (value?: string | null) =>
  value && isValid(new Date(value))
    ? format(new Date(value), "MMM d, yyyy")
    : "—";
export const label = (value?: string | null) =>
  value
    ? value
        .toLowerCase()
        .replaceAll("_", " ")
        .replace(/\b\w/g, (c) => c.toUpperCase())
    : "—";

/**
 * What to call a line: the product, and the configuration of it being sold.
 *
 * Stock, pricing and allocation are all held per variant, so two rows of the
 * same product are genuinely different things. Printing the product name alone
 * makes them look like a duplicate.
 */
export const productLabel = (row: {
  product: { name: string };
  productVariant?: { name: string } | null;
}) =>
  row.productVariant ? `${row.product.name} — ${row.productVariant.name}` : row.product.name;

/**
 * Discount percentages are capped at two digits. A three-digit figure is
 * never a real discount — it is a typo or a slipped decimal point — and a
 * 100% discount gives the goods away, so the ceiling stops one short of it.
 *
 * Mirrors `discountPercentSchema` on the API, which rejects anything above
 * this regardless of what the browser allows.
 */
export const MAX_DISCOUNT_PERCENT = 99;

/** True when `value` is a discount the API will accept. */
export const isValidDiscount = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= MAX_DISCOUNT_PERCENT;
};

/**
 * Holds a typed discount inside 0…99.
 *
 * `max` on a number input is advisory — the browser still accepts a typed
 * 100 and only complains on submit — so every discount field runs its value
 * through this instead, and a third digit simply cannot be entered.
 */
export const clampDiscount = (value: string): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(Math.max(n, 0), MAX_DISCOUNT_PERCENT);
};
