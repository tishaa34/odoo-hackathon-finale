import { z } from 'zod';
import { paginationSchema, dateRangeSchema, uuidSchema } from '../../common/validators/common.schema';

export const listAuditLogsSchema = paginationSchema
  .extend({
    entityType: z.string().trim().min(1).max(64).optional(),
    entityId: uuidSchema.optional(),
    userId: uuidSchema.optional(),
    action: z.string().trim().min(1).max(64).optional(),
  })
  .and(dateRangeSchema);

export type ListAuditLogsInput = z.infer<typeof listAuditLogsSchema>;
