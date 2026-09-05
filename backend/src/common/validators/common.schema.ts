import { z } from 'zod';

/**
 * Reusable primitives. Every endpoint composes its input schema from these so
 * that "discount is 0..100" is defined exactly once.
 */

export const uuidSchema = z.string().uuid('Must be a valid UUID.');

export const emailSchema = z
  .string()
  .trim()
  .min(1, 'Email is required.')
  .max(320)
  .email('Must be a valid email address.')
  .transform((v) => v.toLowerCase());

export const nonEmptyString = (label = 'Value', maxLength = 255) =>
  z.string().trim().min(1, `${label} must not be empty.`).max(maxLength);

/** Rejects NaN and Infinity explicitly — z.number() alone accepts Infinity. */
export const finiteNumber = z
  .number()
  .refine((n) => Number.isFinite(n), 'Must be a finite number.');

export const percentSchema = finiteNumber
  .min(0, 'Must be at least 0.')
  .max(100, 'Must not exceed 100.');

/**
 * A discount percentage, capped at two digits.
 *
 * Separate from percentSchema because not every percentage in the system is a
 * discount: tax rates, risk scores and margin floors legitimately reach 100.
 * A discount does not — three digits is a slipped decimal point, and 100%
 * gives the goods away — so the ceiling stops one short of it. The UI caps its
 * discount fields at the same figure; this is what enforces it.
 */
export const MAX_DISCOUNT_PERCENT = 99;

export const discountPercentSchema = finiteNumber
  .min(0, 'Must be at least 0.')
  .max(MAX_DISCOUNT_PERCENT, `Must not exceed ${MAX_DISCOUNT_PERCENT}.`);

export const moneySchema = finiteNumber
  .min(0, 'Must not be negative.')
  .max(9_999_999_999.99, 'Value is out of range.');

export const positiveIntSchema = z
  .number()
  .int('Must be a whole number.')
  .positive('Must be greater than 0.')
  .max(1_000_000, 'Value is out of range.');

export const nonNegativeIntSchema = z
  .number()
  .int('Must be a whole number.')
  .min(0, 'Must not be negative.')
  .max(100_000_000, 'Value is out of range.');

/** ISO 4217 shape: exactly three uppercase letters. */
export const currencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Must be a valid 3-letter ISO currency code.');

export const isoDateSchema = z.coerce.date({ message: 'Must be a valid date.' });

export const paginationSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(200).default(25),
});

export const idParamSchema = z.object({ id: uuidSchema });

/** Shared reporting/list filters used across quotations, orders and reports. */
export const dateRangeSchema = z
  .object({
    dateFrom: isoDateSchema.optional(),
    dateTo: isoDateSchema.optional(),
  })
  .refine((v) => !v.dateFrom || !v.dateTo || v.dateFrom <= v.dateTo, {
    message: 'dateFrom must be on or before dateTo.',
    path: ['dateFrom'],
  });

export type Pagination = z.infer<typeof paginationSchema>;

export function paginationArgs(p: Pagination) {
  return { skip: (p.page - 1) * p.pageSize, take: p.pageSize };
}
