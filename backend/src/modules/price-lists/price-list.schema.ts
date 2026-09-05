import { z } from 'zod';
import {
  currencySchema,
  isoDateSchema,
  discountPercentSchema,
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
    allProductsDiscountPercent: discountPercentSchema.nullish(),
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
    code: nonEmptyString('Price list code', 32).transform((v) => v.toUpperCase()).optional(),
    allProductsDiscountPercent: discountPercentSchema.nullish(),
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
    // Keep fixed-price API compatibility for existing integrations.
    price: moneySchema.optional(),
    discountPercent: discountPercentSchema.optional(),
    minimumQuantity: positiveIntSchema.default(1),
    maximumQuantity: positiveIntSchema.nullish(),
  })
  .refine((v) => (v.price !== undefined) !== (v.discountPercent !== undefined), {
    message: 'Provide exactly one of discountPercent or price.',
    path: ['discountPercent'],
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
    discountPercent: discountPercentSchema.optional(),
    minimumQuantity: positiveIntSchema.optional(),
    maximumQuantity: positiveIntSchema.nullish(),
  })
  .refine((v) => v.price === undefined || v.discountPercent === undefined, {
    message: 'Provide either discountPercent or price, not both.',
    path: ['discountPercent'],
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
