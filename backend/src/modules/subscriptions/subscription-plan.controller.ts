import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './subscription-plan.service';
import {
  createPlanSchema,
  listPlansSchema,
  setProductPlansSchema,
  updatePlanSchema,
  type CreatePlanInput,
  type ListPlansInput,
  type SetProductPlansInput,
  type UpdatePlanInput,
} from './subscription-plan.schema';

/**
 * Plan administration is an ADMIN surface: CONFIG_WRITE is held by no other
 * role. Reading is opened to CONFIG_READ so a rep can see which cadences a
 * product is sold on while quoting it.
 */
export const subscriptionPlanRouter = Router();

subscriptionPlanRouter.use(authenticate);

subscriptionPlanRouter.get(
  '/',
  requirePermission(Permission.CONFIG_READ),
  validateQuery(listPlansSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as ListPlansInput;
    const { items, total } = await service.listPlans(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

subscriptionPlanRouter.get(
  '/:id',
  requirePermission(Permission.CONFIG_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await service.getPlan(req.params.id)))),
);

subscriptionPlanRouter.post(
  '/',
  requirePermission(Permission.CONFIG_WRITE),
  validateBody(createPlanSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createPlan(req.body as CreatePlanInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

subscriptionPlanRouter.patch(
  '/:id',
  requirePermission(Permission.CONFIG_WRITE),
  validateParams(idParamSchema),
  validateBody(updatePlanSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(
      res,
      serialize(await service.updatePlan(req.params.id, req.body as UpdatePlanInput, requireAuth(req).userId, clientIp(req))),
    ),
  ),
);

/** Replaces the products a plan is offered on. */
subscriptionPlanRouter.put(
  '/:id/products',
  requirePermission(Permission.CONFIG_WRITE),
  validateParams(idParamSchema),
  validateBody(setProductPlansSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(
      res,
      serialize(
        await service.setPlanProducts(req.params.id, req.body as SetProductPlansInput, requireAuth(req).userId, clientIp(req)),
      ),
    ),
  ),
);

subscriptionPlanRouter.delete(
  '/:id',
  requirePermission(Permission.CONFIG_WRITE),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.deletePlan(req.params.id, requireAuth(req).userId, clientIp(req)))),
  ),
);
