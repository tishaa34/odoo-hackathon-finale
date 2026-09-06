import { z } from 'zod';
import {
  discountPercentSchema,
  nonEmptyString,
  paginationSchema,
  partialForUpdate,
} from '../../common/validators/common.schema';

export const createCustomerTierSchema = z.object({
  name: nonEmptyString('Tier name', 80),
  code: nonEmptyString('Tier code', 32).transform((v) => v.toUpperCase()),
  description: z.string().trim().max(500).optional(),
  /** Ceiling is a percentage: 0..99. Enforced here and by a CHECK constraint. */
  defaultDiscountCeiling: discountPercentSchema,
  isActive: z.boolean().default(true),
});

export const updateCustomerTierSchema = partialForUpdate(createCustomerTierSchema).refine(
  (v) => Object.keys(v).length > 0,
  'At least one field must be provided.',
);

export const listCustomerTiersSchema = paginationSchema.extend({
  isActive: z.coerce.boolean().optional(),
  search: z.string().trim().max(120).optional(),
});

export type CreateCustomerTierInput = z.infer<typeof createCustomerTierSchema>;
export type UpdateCustomerTierInput = z.infer<typeof updateCustomerTierSchema>;
