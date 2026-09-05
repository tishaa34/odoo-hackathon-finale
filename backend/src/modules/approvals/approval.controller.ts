import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './approval.service';
import * as ruleService from './approval-rule.service';
import {
  approvalActionSchema,
  approvalReasonRequiredSchema,
  createApprovalRuleSchema,
  listApprovalsSchema,
  updateApprovalRuleSchema,
  type CreateApprovalRuleInput,
  type UpdateApprovalRuleInput,
} from './approval.schema';

export const approvalRouter = Router();
export const approvalRuleRouter = Router();

approvalRouter.use(authenticate);
approvalRuleRouter.use(authenticate);

// --- Approval rules (configuration) ----------------------------------

approvalRuleRouter.get(
  '/',
  requirePermission(Permission.DISCOUNT_GOVERNANCE_READ),
  asyncHandler(async (_req, res) => sendSuccess(res, serialize(await ruleService.listApprovalRules()))),
);

approvalRuleRouter.post(
  '/',
  requirePermission(Permission.APPROVAL_RULE_WRITE),
  validateBody(createApprovalRuleSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await ruleService.createApprovalRule(req.body as CreateApprovalRuleInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

approvalRuleRouter.patch(
  '/:id',
  requirePermission(Permission.APPROVAL_RULE_WRITE),
  validateParams(idParamSchema),
  validateBody(updateApprovalRuleSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await ruleService.updateApprovalRule(req.params.id, req.body as UpdateApprovalRuleInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

// --- Approval requests -------------------------------------------------

approvalRouter.get(
  '/',
  requirePermission(Permission.APPROVAL_READ),
  validateQuery(listApprovalsSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as service.ListApprovalsQuery;
    const { items, total } = await service.listApprovals(q, requireAuth(req));
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

approvalRouter.get(
  '/:id',
  requirePermission(Permission.APPROVAL_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await service.getApproval(req.params.id)))),
);

/**
 * Acting on an approval additionally requires the permission matching the
 * request's level, checked inside the service against the request itself: a
 * sales manager cannot approve a step that requires finance.
 */
approvalRouter.post(
  '/:id/approve',
  requirePermission(Permission.APPROVAL_READ),
  validateParams(idParamSchema),
  validateBody(approvalActionSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.approve(req.params.id, requireAuth(req), (req.body as { reason?: string }).reason, clientIp(req)))),
  ),
);

approvalRouter.post(
  '/:id/reject',
  requirePermission(Permission.APPROVAL_READ),
  validateParams(idParamSchema),
  validateBody(approvalReasonRequiredSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.reject(req.params.id, requireAuth(req), (req.body as { reason: string }).reason, clientIp(req)))),
  ),
);

approvalRouter.post(
  '/:id/return',
  requirePermission(Permission.APPROVAL_READ),
  validateParams(idParamSchema),
  validateBody(approvalReasonRequiredSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.returnForRevision(req.params.id, requireAuth(req), (req.body as { reason: string }).reason, clientIp(req)))),
  ),
);
