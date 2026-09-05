import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { pageMeta, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './subscription.service';
import {
  cancelSubscriptionSchema,
  changeSubscriptionSchema,
  listSubscriptionsSchema,
  type CancelSubscriptionInput,
  type ChangeSubscriptionInput,
} from './subscription.schema';

export const subscriptionRouter = Router();

subscriptionRouter.use(authenticate);

subscriptionRouter.get(
  '/',
  requirePermission(Permission.SUBSCRIPTION_READ),
  validateQuery(listSubscriptionsSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as Parameters<typeof service.listSubscriptions>[0];
    const { items, total } = await service.listSubscriptions(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

subscriptionRouter.get(
  '/:id',
  requirePermission(Permission.SUBSCRIPTION_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await service.getSubscription(req.params.id)))),
);

/** Mid-cycle change; the backend computes proration from actual elapsed days. */
subscriptionRouter.post(
  '/:id/change',
  requirePermission(Permission.SUBSCRIPTION_WRITE),
  validateParams(idParamSchema),
  validateBody(changeSubscriptionSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.changeSubscription(req.params.id, req.body as ChangeSubscriptionInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

subscriptionRouter.post(
  '/:id/cancel',
  requirePermission(Permission.SUBSCRIPTION_WRITE),
  validateParams(idParamSchema),
  validateBody(cancelSubscriptionSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.cancelSubscription(req.params.id, req.body as CancelSubscriptionInput, requireAuth(req).userId, clientIp(req)))),
  ),
);
