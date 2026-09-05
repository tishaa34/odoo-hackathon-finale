import { z } from 'zod';
import { percentSchema, uuidSchema } from '../../common/validators/common.schema';

export const upsertTierCeilingSchema = z.object({
  customerTierId: uuidSchema,
  maxDiscountPercent: percentSchema,
});

export const upsertCategoryCeilingSchema = z.object({
  categoryId: uuidSchema,
  maxDiscountPercent: percentSchema,
});

export const updateCeilingSchema = z.object({
  maxDiscountPercent: percentSchema,
});

export const effectiveCeilingQuerySchema = z.object({
  customerId: uuidSchema,
  categoryId: uuidSchema,
});

export type UpsertTierCeilingInput = z.infer<typeof upsertTierCeilingSchema>;
export type UpsertCategoryCeilingInput = z.infer<typeof upsertCategoryCeilingSchema>;
