import { z } from 'zod';
import { nonEmptyString, paginationSchema, percentSchema, uuidSchema } from '../../common/validators/common.schema';

export const approvalActionSchema = z.object({
  reason: z.string().trim().max(1000).optional(),
});

/** Rejection and return must always carry a reason: the trail has to explain why. */
export const approvalReasonRequiredSchema = z.object({
  reason: nonEmptyString('Reason', 1000),
});

export const listApprovalsSchema = paginationSchema.extend({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'RETURNED']).optional(),
  approvalLevel: z.enum(['NONE', 'SALES_MANAGER', 'FINANCE']).optional(),
  quotationId: uuidSchema.optional(),
  mine: z.coerce.boolean().optional(),
});

export const approvalChainStepSchema = z.object({
  stepOrder: z.number().int().positive(),
  role: z.enum(['SALES_MANAGER', 'FINANCE', 'ADMIN']),
  isRequired: z.boolean().default(true),
});

export const createApprovalRuleSchema = z
  .object({
    name: nonEmptyString('Rule name', 120),
    minRiskScore: percentSchema,
    maxRiskScore: percentSchema.nullish(),
    requiredLevel: z.enum(['NONE', 'SALES_MANAGER', 'FINANCE']),
    priority: z.number().int().min(0).max(1000).default(0),
    isActive: z.boolean().default(true),
    chain: z.array(approvalChainStepSchema).max(5).default([]),
  })
  .refine((v) => v.maxRiskScore == null || v.maxRiskScore >= v.minRiskScore, {
    message: 'maxRiskScore must be greater than or equal to minRiskScore.',
    path: ['maxRiskScore'],
  });

export const updateApprovalRuleSchema = z
  .object({
    name: nonEmptyString('Rule name', 120).optional(),
    minRiskScore: percentSchema.optional(),
    maxRiskScore: percentSchema.nullish(),
    requiredLevel: z.enum(['NONE', 'SALES_MANAGER', 'FINANCE']).optional(),
    priority: z.number().int().min(0).max(1000).optional(),
    isActive: z.boolean().optional(),
    chain: z.array(approvalChainStepSchema).max(5).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export type CreateApprovalRuleInput = z.infer<typeof createApprovalRuleSchema>;
export type UpdateApprovalRuleInput = z.infer<typeof updateApprovalRuleSchema>;
