import { z } from 'zod';
import {
  nonEmptyString,
  paginationSchema,
  percentSchema,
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
    requestedDiscountPercent: percentSchema.nullish(),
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

export const resolveNegotiationSchema = z.object({
  /** ACCEPT applies the requested terms and recalculates; REJECT does not. */
  action: z.enum(['ACCEPT', 'REJECT']),
  reason: z.string().trim().max(1000).optional(),
  /** A counter-offer: accept, but at this discount rather than the requested one. */
  counterDiscountPercent: percentSchema.nullish(),
});

export const listNegotiationsSchema = paginationSchema.extend({
  quotationId: uuidSchema.optional(),
  customerId: uuidSchema.optional(),
  status: z.enum(['OPEN', 'ACCEPTED', 'REJECTED', 'SUPERSEDED']).optional(),
});

export type CreateNegotiationInput = z.infer<typeof createNegotiationSchema>;
export type ResolveNegotiationInput = z.infer<typeof resolveNegotiationSchema>;
