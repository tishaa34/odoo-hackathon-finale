import { z } from 'zod';
import { emailSchema, nonEmptyString, paginationSchema, uuidSchema } from '../../common/validators/common.schema';
import { passwordSchema } from '../auth/auth.schema';

export const roleNameSchema = z.enum(['ADMIN', 'SALES_REP', 'SALES_MANAGER', 'FINANCE', 'OPERATIONS', 'CUSTOMER']);

/**
 * Administrative user creation. Unlike self-service signup, this DOES accept a
 * role — which is why it is restricted to holders of user:write (ADMIN only).
 */
export const createUserSchema = z.object({
  name: nonEmptyString('Name', 120),
  email: emailSchema,
  password: passwordSchema,
  role: roleNameSchema,
  salesTeamId: uuidSchema.nullish(),
  isActive: z.boolean().default(true),
});

export const updateUserSchema = z
  .object({
    name: nonEmptyString('Name', 120).optional(),
    role: roleNameSchema.optional(),
    salesTeamId: uuidSchema.nullish(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const listUsersSchema = paginationSchema.extend({
  role: roleNameSchema.optional(),
  salesTeamId: uuidSchema.optional(),
  isActive: z.coerce.boolean().optional(),
  search: z.string().trim().max(120).optional(),
});

export const createSalesTeamSchema = z.object({
  name: nonEmptyString('Team name', 120),
  description: z.string().trim().max(500).optional(),
  managerId: uuidSchema.nullish(),
  isActive: z.boolean().default(true),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type ListUsersInput = z.infer<typeof listUsersSchema>;
export type CreateSalesTeamInput = z.infer<typeof createSalesTeamSchema>;
