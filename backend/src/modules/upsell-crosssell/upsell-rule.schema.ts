import { z } from 'zod';
import { paginationSchema, percentSchema, uuidSchema } from '../../common/validators/common.schema';

export const upsellRuleTypeSchema = z.enum(['UPSELL', 'CROSS_SELL']);

export const createRuleSchema = z.object({
  sourceProductId: uuidSchema,
  suggestedProductId: uuidSchema,
  ruleType: upsellRuleTypeSchema,
  /**
   * Affinity, 0..100. Higher means "these are bought together more often" and
   * ranks the suggestion higher; it is a weight, not a probability.
   */
  score: z.number().finite().min(0).max(100).default(0),
  /**
   * The suggestion is suppressed when the deal's own margin on the suggested
   * product falls below this. Recommending something that erodes margin is
   * worse than recommending nothing.
   */
  minimumMarginPercent: percentSchema.default(0),
  isActive: z.boolean().default(true),
});

export const updateRuleSchema = createRuleSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'At least one field must be provided.');

export const listRulesSchema = paginationSchema.extend({
  sourceProductId: uuidSchema.optional(),
  suggestedProductId: uuidSchema.optional(),
  ruleType: upsellRuleTypeSchema.optional(),
  isActive: z.coerce.boolean().optional(),
});

export type CreateRuleInput = z.infer<typeof createRuleSchema>;
export type UpdateRuleInput = z.infer<typeof updateRuleSchema>;
export type ListRulesInput = z.infer<typeof listRulesSchema>;
