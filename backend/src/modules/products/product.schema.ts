import { z } from 'zod';
import {
  currencySchema,
  moneySchema,
  nonEmptyString,
  paginationSchema,
  percentSchema,
  uuidSchema,
  partialForUpdate,
} from '../../common/validators/common.schema';
import { recurringPricesSchema } from '../subscriptions/subscription-plan.schema';

export const productTypeSchema = z.enum(['ONE_TIME', 'RECURRING', 'HYBRID']);

export const createCategorySchema = z.object({
  name: nonEmptyString('Category name', 120),
  description: z.string().trim().max(500).optional(),
  isActive: z.boolean().default(true),
});

export const updateCategorySchema = partialForUpdate(createCategorySchema)
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

/**
 * basePrice is the price the customer is quoted, TAX INCLUSIVE. The quotation
 * calculator divides tax out of it before discounting, so a product listed at
 * 900 with 8% tax bills 833.33 + 66.67 = 900 — not 972.
 */
const productFields = {
  name: nonEmptyString('Product name', 160),
  sku: nonEmptyString('SKU', 64).transform((v) => v.toUpperCase()),
  categoryId: uuidSchema,
  description: z.string().trim().max(1000).optional(),
  /** Prices may never be negative. Mirrored by CHECK constraints. */
  basePrice: moneySchema,
  currency: currencySchema.default('USD'),
  costPrice: moneySchema,
  unit: nonEmptyString('Unit', 32).default('unit'),
  taxRate: percentSchema,
  productType: productTypeSchema,
  isActive: z.boolean().default(true),
  isPromoted: z.boolean().default(false),
};

/**
 * A RECURRING or HYBRID product is unsellable without a plan, so its cadence
 * prices are captured on the product itself and reconciled into subscription
 * plans by the service. Plan currency is independent of the catalog currency;
 * catalog prices and costs are converted by quotation price resolution.
 */
const recurringFields = {
  recurringPrices: recurringPricesSchema.optional(),
  recurringCurrency: currencySchema.default('USD'),
};

export const createProductSchema = z
  .object({ ...productFields, ...recurringFields })
  .refine(
    (v) =>
      v.productType === 'ONE_TIME' ||
      (v.recurringPrices != null &&
        [v.recurringPrices.MONTH, v.recurringPrices.QUARTER, v.recurringPrices.YEAR].some((p) => p != null)),
    {
      message: 'A recurring product needs at least one of a monthly, quarterly or yearly price.',
      path: ['recurringPrices'],
    },
  );

export const updateProductSchema = partialForUpdate(
  z.object({ ...productFields, ...recurringFields }),
)
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const listProductsSchema = paginationSchema.extend({
  search: z.string().trim().max(160).optional(),
  categoryId: uuidSchema.optional(),
  productType: productTypeSchema.optional(),
  isActive: z.coerce.boolean().optional(),
  isPromoted: z.coerce.boolean().optional(),
});

export const createVariantSchema = z.object({
  sku: nonEmptyString('SKU', 64).transform((v) => v.toUpperCase()),
  name: nonEmptyString('Variant name', 160),
  /**
   * Adjustments may be negative (a smaller pack costs less), but the resulting
   * price must not fall below zero. That is validated in the service against
   * the parent product's base price.
   */
  priceAdjustment: z.number().finite().min(-9_999_999).max(9_999_999).default(0),
  costPriceAdjustment: z.number().finite().min(-9_999_999).max(9_999_999).default(0),
  attributeValueIds: z.array(uuidSchema).max(10).default([]),
  isActive: z.boolean().default(true),
});

export const updateVariantSchema = partialForUpdate(createVariantSchema)
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const createAttributeSchema = z.object({
  name: nonEmptyString('Attribute name', 80),
  code: nonEmptyString('Attribute code', 32).transform((v) => v.toUpperCase()),
  values: z.array(nonEmptyString('Value', 80)).min(1, 'At least one value is required.').max(50),
});

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type ListProductsInput = z.infer<typeof listProductsSchema>;
export type CreateVariantInput = z.infer<typeof createVariantSchema>;
export type UpdateVariantInput = z.infer<typeof updateVariantSchema>;
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
