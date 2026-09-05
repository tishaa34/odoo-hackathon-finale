import { z } from 'zod';
import { discountPercentSchema, uuidSchema } from '../../common/validators/common.schema';

export const upsertTierCeilingSchema = z.object({
  customerTierId: uuidSchema,
  maxDiscountPercent: discountPercentSchema,
});

export const upsertCategoryCeilingSchema = z.object({
  categoryId: uuidSchema,
  maxDiscountPercent: discountPercentSchema,
});

export const updateCeilingSchema = z.object({
  maxDiscountPercent: discountPercentSchema,
});

export const effectiveCeilingQuerySchema = z.object({
  customerId: uuidSchema,
  categoryId: uuidSchema,
});

export type UpsertTierCeilingInput = z.infer<typeof upsertTierCeilingSchema>;
export type UpsertCategoryCeilingInput = z.infer<typeof upsertCategoryCeilingSchema>;
