import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './upsell-rule.service';
import {
  createRuleSchema,
  listRulesSchema,
  updateRuleSchema,
  type CreateRuleInput,
  type ListRulesInput,
  type UpdateRuleInput,
} from './upsell-rule.schema';

/**
 * Recommendation rules are merchandising configuration, so writing them is an
 * ADMIN surface (CONFIG_WRITE). Reading is open to CONFIG_READ so a rep can
 * see why a product was recommended to them.
 */
export const upsellRuleRouter = Router();

upsellRuleRouter.use(authenticate);

upsellRuleRouter.get(
  '/',
  requirePermission(Permission.CONFIG_READ),
  validateQuery(listRulesSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as ListRulesInput;
    const { items, total } = await service.listRules(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

upsellRuleRouter.get(
  '/:id',
  requirePermission(Permission.CONFIG_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await service.getRule(req.params.id)))),
);

upsellRuleRouter.post(
  '/',
  requirePermission(Permission.CONFIG_WRITE),
  validateBody(createRuleSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createRule(req.body as CreateRuleInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

upsellRuleRouter.patch(
  '/:id',
  requirePermission(Permission.CONFIG_WRITE),
  validateParams(idParamSchema),
  validateBody(updateRuleSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(
      res,
      serialize(await service.updateRule(req.params.id, req.body as UpdateRuleInput, requireAuth(req).userId, clientIp(req))),
    ),
  ),
);

upsellRuleRouter.delete(
  '/:id',
  requirePermission(Permission.CONFIG_WRITE),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.deleteRule(req.params.id, requireAuth(req).userId, clientIp(req)))),
  ),
);
