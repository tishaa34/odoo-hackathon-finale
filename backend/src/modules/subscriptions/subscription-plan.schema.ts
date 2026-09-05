import { z } from 'zod';
import {
  currencySchema,
  moneySchema,
  nonEmptyString,
  paginationSchema,
  uuidSchema,
} from '../../common/validators/common.schema';

export const billingIntervalSchema = z.enum(['MONTH', 'QUARTER', 'YEAR']);
export const cancellationPolicySchema = z.enum(['IMMEDIATE', 'END_OF_PERIOD']);

export const createPlanSchema = z.object({
  name: nonEmptyString('Plan name', 160),
  /** Uppercased so plan codes read consistently in the catalogue. */
  code: nonEmptyString('Plan code', 64).transform((v) => v.toUpperCase()),
  billingInterval: billingIntervalSchema,
  /**
   * How many intervals one billing period spans — 3 MONTHs and 1 QUARTER are
   * both legitimate ways to express a quarterly plan.
   */
  billingIntervalCount: z.number().int().positive().max(60).default(1),
  price: moneySchema,
  currency: currencySchema,
  prorationEnabled: z.boolean().default(true),
  cancellationPolicy: cancellationPolicySchema.default('END_OF_PERIOD'),
  partialRefundEnabled: z.boolean().default(false),
  isActive: z.boolean().default(true),
  /** Products this plan may be sold on. */
  productIds: z.array(uuidSchema).max(200).default([]),
});

export const updatePlanSchema = createPlanSchema
  .partial()
  // The code is the plan's stable identity in the catalogue and in generated
  // product plan codes; renaming it would orphan those references.
  .omit({ code: true })
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const listPlansSchema = paginationSchema.extend({
  search: z.string().trim().max(160).optional(),
  billingInterval: billingIntervalSchema.optional(),
  productId: uuidSchema.optional(),
  isActive: z.coerce.boolean().optional(),
});

export const setProductPlansSchema = z.object({
  productIds: z.array(uuidSchema).max(200),
});

/**
 * The three cadences a recurring product is priced on. Omitting a key leaves
 * that cadence untouched; passing null withdraws it. The distinction matters:
 * a partial form submission must not silently delete the yearly plan.
 */
export const recurringPricesSchema = z.object({
  MONTH: moneySchema.nullish(),
  QUARTER: moneySchema.nullish(),
  YEAR: moneySchema.nullish(),
});

export type CreatePlanInput = z.infer<typeof createPlanSchema>;
export type UpdatePlanInput = z.infer<typeof updatePlanSchema>;
export type ListPlansInput = z.infer<typeof listPlansSchema>;
export type SetProductPlansInput = z.infer<typeof setProductPlansSchema>;
export type RecurringPricesInput = z.infer<typeof recurringPricesSchema>;
