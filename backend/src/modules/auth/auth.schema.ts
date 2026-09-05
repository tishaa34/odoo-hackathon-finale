import { z } from 'zod';
import { emailSchema, nonEmptyString, uuidSchema } from '../../common/validators/common.schema';

/**
 * Password policy. Enforced server side; the frontend may mirror it but is
 * never the authority.
 */
export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters.')
  .max(128, 'Password must not exceed 128 characters.')
  .refine((v) => /[a-z]/.test(v), 'Password must contain a lowercase letter.')
  .refine((v) => /[A-Z]/.test(v), 'Password must contain an uppercase letter.')
  .refine((v) => /[0-9]/.test(v), 'Password must contain a digit.');

export const signupSchema = z.object({
  name: nonEmptyString('Name', 120),
  email: emailSchema,
  password: passwordSchema,
  salesTeamId: uuidSchema.optional(),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required.'),
});

export const portalLoginSchema = z.object({
  email: emailSchema,
  token: z.string().min(1, 'An access token is required.'),
});

export const issuePortalTokenSchema = z.object({
  customerId: uuidSchema,
});

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type PortalLoginInput = z.infer<typeof portalLoginSchema>;
