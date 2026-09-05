import { z } from 'zod';
import { nonEmptyString, paginationSchema, positiveIntSchema, uuidSchema } from '../../common/validators/common.schema';

export const listOrdersSchema = paginationSchema.extend({
  customerId: uuidSchema.optional(),
  status: z.enum(['CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED']).optional(),
});

export const overrideAllocationSchema = z.object({
  reason: nonEmptyString('Reason', 500),
  allocations: z
    .array(
      z.object({
        warehouseId: uuidSchema,
        productId: uuidSchema,
        productVariantId: uuidSchema.nullish(),
        quantity: positiveIntSchema,
      }),
    )
    .min(1, 'At least one allocation is required.')
    .max(200),
});

export type ListOrdersInput = z.infer<typeof listOrdersSchema>;
export type OverrideAllocationInput = z.infer<typeof overrideAllocationSchema>;
