import { z } from 'zod';
import { isoDateSchema, paginationSchema, positiveIntSchema, uuidSchema } from '../../common/validators/common.schema';

export const listSubscriptionsSchema = paginationSchema.extend({
  customerId: uuidSchema.optional(),
  orderId: uuidSchema.optional(),
  status: z.enum(['ACTIVE', 'PAUSED', 'CANCELLED', 'EXPIRED']).optional(),
});

/**
 * A mid-cycle change to quantity and/or plan. Proration is computed by the
 * backend from the actual elapsed and remaining days of the current period.
 */
export const changeSubscriptionSchema = z
  .object({
    quantity: positiveIntSchema.optional(),
    subscriptionPlanId: uuidSchema.optional(),
    effectiveDate: isoDateSchema.optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.quantity !== undefined || v.subscriptionPlanId !== undefined, {
    message: 'Provide a new quantity, a new plan, or both.',
  });

export const cancelSubscriptionSchema = z.object({
  reason: z.string().trim().min(1, 'A cancellation reason is required.').max(500),
  immediate: z.boolean().default(false),
});

export type ChangeSubscriptionInput = z.infer<typeof changeSubscriptionSchema>;
export type CancelSubscriptionInput = z.infer<typeof cancelSubscriptionSchema>;
