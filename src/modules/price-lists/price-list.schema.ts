import { z } from 'zod';
import {
  currencySchema,
  isoDateSchema,
  moneySchema,
  nonEmptyString,
  paginationSchema,
  positiveIntSchema,
  uuidSchema,
} from '../../common/validators/common.schema';

export const createPriceListSchema = z
  .object({
    name: nonEmptyString('Price list name', 120),
    code: nonEmptyString('Price list code', 32).transform((v) => v.toUpperCase()),
    customerTierId: uuidSchema.nullish(),
    currency: currencySchema,
    validFrom: isoDateSchema,
    validTo: isoDateSchema.nullish(),
    isActive: z.boolean().default(true),
  })
  .refine((v) => !v.validTo || v.validFrom <= v.validTo, {
    message: 'validFrom must be on or before validTo.',
    path: ['validFrom'],
  });

export const updatePriceListSchema = z
  .object({
    name: nonEmptyString('Price list name', 120).optional(),
    customerTierId: uuidSchema.nullish(),
    currency: currencySchema.optional(),
    validFrom: isoDateSchema.optional(),
    validTo: isoDateSchema.nullish(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const listPriceListsSchema = paginationSchema.extend({
  customerTierId: uuidSchema.optional(),
  currency: currencySchema.optional(),
  isActive: z.coerce.boolean().optional(),
});

/**
 * A price list item targets EITHER a product OR a variant, never both and
 * never neither. The database enforces the same rule with a
 * num_nonnulls(...) = 1 CHECK constraint.
 */
export const createPriceListItemSchema = z
  .object({
    productId: uuidSchema.nullish(),
    productVariantId: uuidSchema.nullish(),
    price: moneySchema,
    minimumQuantity: positiveIntSchema.default(1),
    maximumQuantity: positiveIntSchema.nullish(),
  })
  .refine((v) => Boolean(v.productId) !== Boolean(v.productVariantId), {
    message: 'Provide exactly one of productId or productVariantId.',
    path: ['productId'],
  })
  .refine((v) => v.maximumQuantity == null || v.maximumQuantity >= v.minimumQuantity, {
    message: 'maximumQuantity must be greater than or equal to minimumQuantity.',
    path: ['maximumQuantity'],
  });

export const updatePriceListItemSchema = z
  .object({
    price: moneySchema.optional(),
    minimumQuantity: positiveIntSchema.optional(),
    maximumQuantity: positiveIntSchema.nullish(),
  })
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const resolvePriceQuerySchema = z.object({
  productId: uuidSchema,
  productVariantId: uuidSchema.optional(),
  customerId: uuidSchema.optional(),
  quantity: z.coerce.number().int().positive().default(1),
  currency: currencySchema.default('USD'),
});

export type CreatePriceListInput = z.infer<typeof createPriceListSchema>;
export type UpdatePriceListInput = z.infer<typeof updatePriceListSchema>;
export type CreatePriceListItemInput = z.infer<typeof createPriceListItemSchema>;
export type UpdatePriceListItemInput = z.infer<typeof updatePriceListItemSchema>;
