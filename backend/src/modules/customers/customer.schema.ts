import { z } from 'zod';
import {
  emailSchema,
  nonEmptyString,
  paginationSchema,
  uuidSchema,
  partialForUpdate,
} from '../../common/validators/common.schema';

export const createCustomerSchema = z.object({
  name: nonEmptyString('Customer name', 160),
  email: emailSchema,
  phone: z.string().trim().max(32).optional(),
  companyName: z.string().trim().max(160).optional(),
  billingAddress: z.string().trim().max(500).optional(),
  shippingAddress: z.string().trim().max(500).optional(),
  customerTierId: uuidSchema,
  assignedSalesRepId: uuidSchema.optional(),
  isActive: z.boolean().default(true),
});

export const updateCustomerSchema = partialForUpdate(createCustomerSchema)
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const listCustomersSchema = paginationSchema.extend({
  search: z.string().trim().max(160).optional(),
  customerTierId: uuidSchema.optional(),
  assignedSalesRepId: uuidSchema.optional(),
  isActive: z.coerce.boolean().optional(),
});

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
export type ListCustomersInput = z.infer<typeof listCustomersSchema>;
