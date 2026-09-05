import { z } from 'zod';
import {
  nonEmptyString,
  discountPercentSchema,
  paginationSchema,
  positiveIntSchema,
  uuidSchema,
} from '../../common/validators/common.schema';

/**
 * What a customer may ask for. Note there is no field here that lets a
 * customer set a price, a total, or anything about discount governance — they
 * request, the backend decides.
 */
export const createNegotiationSchema = z
  .object({
    quotationLineId: uuidSchema.nullish(),
    requestedDiscountPercent: discountPercentSchema.nullish(),
    requestedQuantity: positiveIntSchema.nullish(),
    message: z.string().trim().max(2000).optional(),
  })
  .refine(
    (v) => v.requestedDiscountPercent != null || v.requestedQuantity != null || (v.message && v.message.length > 0),
    { message: 'Provide a requested discount, a requested quantity, or a message.' },
  );

export const negotiationCommentSchema = z.object({
  message: nonEmptyString('Message', 2000),
});

/**
 * How an internal user answers a customer's ask.
 *
 * ACCEPT  — apply the terms and recalculate.
 * REJECT  — close the thread on the existing terms.
 * COUNTER — put a different offer back to the customer and leave the thread
 *           live. Nothing on the quotation changes until somebody accepts, so a
 *           counter is a proposal, not an edit. This is what lets a haggle run
 *           for more than one exchange instead of forcing a take-it-or-leave-it
 *           decision on the first message.
 */
export const resolveNegotiationSchema = z
  .object({
    action: z.enum(['ACCEPT', 'REJECT', 'COUNTER']),
    reason: z.string().trim().max(1000).optional(),
    /**
     * On ACCEPT: apply this discount rather than the one requested.
     * On COUNTER: the discount being offered back to the customer.
     */
    counterDiscountPercent: discountPercentSchema.nullish(),
    /** On COUNTER: the quantity being offered back, when it differs. */
    counterQuantity: positiveIntSchema.nullish(),
    /** On COUNTER: the message the customer reads alongside the offer. */
    counterMessage: z.string().trim().max(2000).optional(),
  })
  .refine(
    (v) => v.action !== 'COUNTER' || v.counterDiscountPercent != null || v.counterQuantity != null,
    { message: 'A counter-offer must state a discount or a quantity.', path: ['counterDiscountPercent'] },
  );

/**
 * The customer's answer to an internal counter-offer. Accepting is the only
 * way a counter reaches the quotation; countering again puts a fresh ask back
 * on the thread, which is what makes the exchange genuinely two-sided.
 */
export const respondToCounterSchema = z
  .object({
    action: z.enum(['ACCEPT', 'REJECT', 'COUNTER']),
    message: z.string().trim().max(2000).optional(),
    requestedDiscountPercent: discountPercentSchema.nullish(),
    requestedQuantity: positiveIntSchema.nullish(),
  })
  .refine(
    (v) => v.action !== 'COUNTER' || v.requestedDiscountPercent != null || v.requestedQuantity != null,
    { message: 'A counter must state a requested discount or quantity.', path: ['requestedDiscountPercent'] },
  );

export const listNegotiationsSchema = paginationSchema.extend({
  quotationId: uuidSchema.optional(),
  customerId: uuidSchema.optional(),
  status: z.enum(['OPEN', 'COUNTERED', 'ACCEPTED', 'REJECTED', 'SUPERSEDED']).optional(),
});

export type CreateNegotiationInput = z.infer<typeof createNegotiationSchema>;
export type ResolveNegotiationInput = z.infer<typeof resolveNegotiationSchema>;
export type RespondToCounterInput = z.infer<typeof respondToCounterSchema>;
