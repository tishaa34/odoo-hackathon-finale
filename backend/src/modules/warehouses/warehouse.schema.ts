import { z } from 'zod';
import {
  moneySchema,
  nonEmptyString,
  nonNegativeIntSchema,
  paginationSchema,
  uuidSchema,
  partialForUpdate,
} from '../../common/validators/common.schema';

export const createWarehouseSchema = z.object({
  name: nonEmptyString('Warehouse name', 120),
  code: nonEmptyString('Warehouse code', 32).transform((v) => v.toUpperCase()),
  address: z.string().trim().max(500).optional(),
  /**
   * Relative cost of shipping from this warehouse. Used to break ties in the
   * allocation algorithm; must never be negative.
   */
  shippingCostWeight: moneySchema,
  isActive: z.boolean().default(true),
});

export const updateWarehouseSchema = partialForUpdate(createWarehouseSchema)
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const listWarehousesSchema = paginationSchema.extend({
  isActive: z.coerce.boolean().optional(),
});

export const upsertInventorySchema = z
  .object({
    productId: uuidSchema,
    productVariantId: uuidSchema.nullish(),
    quantityOnHand: nonNegativeIntSchema,
    reorderLevel: nonNegativeIntSchema.default(0),
    reorderQuantity: nonNegativeIntSchema.default(0),
  })
  .strict();

/** Stock adjustments are deltas so two concurrent receipts cannot overwrite each other. */
export const adjustInventorySchema = z.object({
  productId: uuidSchema,
  productVariantId: uuidSchema.nullish(),
  delta: z.number().int().refine((n) => n !== 0, 'Delta must not be zero.'),
  reason: nonEmptyString('Reason', 300),
});

export type CreateWarehouseInput = z.infer<typeof createWarehouseSchema>;
export type UpdateWarehouseInput = z.infer<typeof updateWarehouseSchema>;
export type UpsertInventoryInput = z.infer<typeof upsertInventorySchema>;
export type AdjustInventoryInput = z.infer<typeof adjustInventorySchema>;
