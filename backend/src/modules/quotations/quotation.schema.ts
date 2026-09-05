import { z } from 'zod';
import {
  currencySchema,
  dateRangeSchema,
  isoDateSchema,
  discountPercentSchema,
  paginationSchema,
  positiveIntSchema,
  uuidSchema,
} from '../../common/validators/common.schema';

export const quotationStatusSchema = z.enum([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'RETURNED_FOR_REVISION',
  'SENT',
  'UNDER_NEGOTIATION',
  'CONFIRMED',
  'CANCELLED',
  'EXPIRED',
]);

/**
 * A quotation line accepts only what a seller genuinely chooses: what to sell,
 * how many, and how much to discount. Prices, taxes, margins, ceilings and
 * totals are never accepted from the client — the backend derives them.
 */
export const quotationLineInputSchema = z.object({
  productId: uuidSchema,
  productVariantId: uuidSchema.nullish(),
  description: z.string().trim().max(500).optional(),
  quantity: positiveIntSchema,
  discountPercent: discountPercentSchema.default(0),
  subscriptionPlanId: uuidSchema.nullish(),
});

export const createQuotationSchema = z.object({
  customerId: uuidSchema,
  currency: currencySchema.default('USD'),
  validUntil: isoDateSchema.optional(),
  salesRepId: uuidSchema.optional(),
  lines: z.array(quotationLineInputSchema).max(200).default([]),
});

export const updateQuotationSchema = z
  .object({
    customerId: uuidSchema.optional(),
    currency: currencySchema.optional(),
    validUntil: isoDateSchema.nullish(),
    salesRepId: uuidSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const updateQuotationLineSchema = z
  .object({
    quantity: positiveIntSchema.optional(),
    discountPercent: discountPercentSchema.optional(),
    description: z.string().trim().max(500).nullish(),
    productVariantId: uuidSchema.nullish(),
    subscriptionPlanId: uuidSchema.nullish(),
  })
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const listQuotationsSchema = paginationSchema
  .extend({
    status: quotationStatusSchema.optional(),
    customerId: uuidSchema.optional(),
    salesRepId: uuidSchema.optional(),
    salesTeamId: uuidSchema.optional(),
    approvalRequired: z.coerce.boolean().optional(),
    search: z.string().trim().max(120).optional(),
  })
  .and(dateRangeSchema);

export const submitQuotationSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export type CreateQuotationInput = z.infer<typeof createQuotationSchema>;
export type UpdateQuotationInput = z.infer<typeof updateQuotationSchema>;
export type QuotationLineInput = z.infer<typeof quotationLineInputSchema>;
export type UpdateQuotationLineInput = z.infer<typeof updateQuotationLineSchema>;
export type ListQuotationsInput = z.infer<typeof listQuotationsSchema>;
