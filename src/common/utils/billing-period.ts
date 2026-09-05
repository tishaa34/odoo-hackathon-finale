import { BillingInterval } from '@prisma/client';

/**
 * Billing period arithmetic.
 *
 * Periods are half-open [periodStart, periodEnd): a monthly period starting
 * 15 Jan ends 15 Feb, and the next starts exactly where the last ended, so no
 * day is ever billed twice or skipped.
 */
export function addInterval(from: Date, interval: BillingInterval, count: number): Date {
  const next = new Date(from.getTime());

  switch (interval) {
    case BillingInterval.MONTH:
      next.setUTCMonth(next.getUTCMonth() + count);
      break;
    case BillingInterval.QUARTER:
      next.setUTCMonth(next.getUTCMonth() + 3 * count);
      break;
    case BillingInterval.YEAR:
      next.setUTCFullYear(next.getUTCFullYear() + count);
      break;
  }

  // Guard month-end rollover: 31 Jan + 1 month must be 28/29 Feb, not 3 March.
  if (interval !== BillingInterval.YEAR && next.getUTCDate() !== from.getUTCDate()) {
    next.setUTCDate(0);
  }

  return next;
}

/** Whole days in a period; always at least 1 so proration cannot divide by zero. */
export function daysBetween(start: Date, end: Date): number {
  const ms = end.getTime() - start.getTime();
  return Math.max(1, Math.round(ms / 86_400_000));
}

/** How many periods to generate up front so the UI shows a real schedule. */
export function periodsPerYear(interval: BillingInterval, count: number): number {
  const base = interval === BillingInterval.MONTH ? 12 : interval === BillingInterval.QUARTER ? 4 : 1;
  return Math.max(1, Math.floor(base / Math.max(1, count)));
}
