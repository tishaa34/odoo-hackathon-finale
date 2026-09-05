import { Router } from 'express';
import { prisma } from '../../database/prisma';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateQuery } from '../../common/middleware/validate';
import { authenticate, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { pageMeta, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import { listAuditLogsSchema, type ListAuditLogsInput } from './audit.schema';
import { paginationArgs } from '../../common/validators/common.schema';

export const auditRouter = Router();

auditRouter.use(authenticate);

/** GET /audit-logs — read-only trail; there is deliberately no write endpoint. */
auditRouter.get(
  '/',
  requirePermission(Permission.AUDIT_READ),
  validateQuery(listAuditLogsSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as ListAuditLogsInput;

    const where = {
      ...(q.entityType ? { entityType: q.entityType } : {}),
      ...(q.entityId ? { entityId: q.entityId } : {}),
      ...(q.userId ? { userId: q.userId } : {}),
      ...(q.action ? { action: q.action } : {}),
      ...(q.dateFrom || q.dateTo
        ? { createdAt: { ...(q.dateFrom ? { gte: q.dateFrom } : {}), ...(q.dateTo ? { lte: q.dateTo } : {}) } }
        : {}),
    };

    const [items, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: { user: { select: { id: true, name: true, email: true } } },
        ...paginationArgs(q),
      }),
      prisma.auditLog.count({ where }),
    ]);

    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);
