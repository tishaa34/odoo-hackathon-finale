import { Prisma } from '@prisma/client';

export type Decimal = Prisma.Decimal;
export type Numeric = Prisma.Decimal | number | string;

export const ZERO = new Prisma.Decimal(0);
export const HUNDRED = new Prisma.Decimal(100);

/**
 * All monetary and percentage arithmetic goes through Decimal. Native floats
 * are never used for money: 0.1 + 0.2 !== 0.3 is not acceptable on an invoice.
 */
export function dec(value: Numeric): Decimal {
  return value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
}

/** Money is stored with 2 decimal places; round half-up at every boundary. */
export function money(value: Numeric): Decimal {
  return dec(value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/** Percentages are stored with 2 decimal places. */
export function percent(value: Numeric): Decimal {
  return dec(value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/** Risk / score values, clamped to the documented 0..100 range. */
export function score(value: Numeric): Decimal {
  return clamp(dec(value), ZERO, HUNDRED).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

export function clamp(value: Decimal, min: Decimal, max: Decimal): Decimal {
  if (value.lessThan(min)) return min;
  if (value.greaterThan(max)) return max;
  return value;
}

export function max(a: Numeric, b: Numeric): Decimal {
  const x = dec(a);
  const y = dec(b);
  return x.greaterThan(y) ? x : y;
}

export function min(a: Numeric, b: Numeric): Decimal {
  const x = dec(a);
  const y = dec(b);
  return x.lessThan(y) ? x : y;
}

export function sum(values: Numeric[]): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(dec(v)), ZERO);
}

/**
 * Margin percentage guarded against division by zero. A line with zero net
 * revenue has no meaningful margin percentage, so it reports 0 rather than
 * NaN or Infinity.
 */
export function marginPercent(marginAmount: Numeric, revenue: Numeric): Decimal {
  const rev = dec(revenue);
  if (rev.isZero() || !rev.isFinite()) return ZERO;
  return percent(dec(marginAmount).dividedBy(rev).times(HUNDRED));
}

/** Ratio guarded against division by zero, used for risk weighting. */
export function safeRatio(numerator: Numeric, denominator: Numeric): Decimal {
  const d = dec(denominator);
  if (d.isZero() || !d.isFinite()) return ZERO;
  return dec(numerator).dividedBy(d);
}

/** Rejects NaN and Infinity, which must never enter a financial calculation. */
export function isSafeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** JSON-safe serialisation: Decimal renders as a fixed 2dp string, never a float. */
export function toMoneyString(value: Numeric): string {
  return money(value).toFixed(2);
}
