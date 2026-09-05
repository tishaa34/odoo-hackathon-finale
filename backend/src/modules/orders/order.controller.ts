import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { pageMeta, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './order.service';
import * as fulfillmentService from '../fulfillment/fulfillment.service';
import { getBillingScheduleForOrder } from '../subscriptions/subscription.service';
import { listOrdersSchema, overrideAllocationSchema, type ListOrdersInput, type OverrideAllocationInput } from './order.schema';

export const orderRouter = Router();

orderRouter.use(authenticate);

orderRouter.get(
  '/',
  requirePermission(Permission.ORDER_READ),
  validateQuery(listOrdersSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as ListOrdersInput;
    const { items, total } = await service.listOrders(q, requireAuth(req));
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

orderRouter.get(
  '/:id',
  requirePermission(Permission.ORDER_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await service.getOrder(req.params.id, requireAuth(req))))),
);

// --- Fulfillment ------------------------------------------------------

orderRouter.get(
  '/:id/fulfillment',
  requirePermission(Permission.FULFILLMENT_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await fulfillmentService.getFulfillment(req.params.id)))),
);

/** Runs the allocation algorithm and reserves the resulting split. */
orderRouter.post(
  '/:id/allocate',
  requirePermission(Permission.FULFILLMENT_WRITE),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await fulfillmentService.allocateOrder(req.params.id, requireAuth(req).userId, clientIp(req)))),
  ),
);

/** Replaces the recommended split with an operator's own. */
orderRouter.post(
  '/:id/override-allocation',
  requirePermission(Permission.FULFILLMENT_WRITE),
  validateParams(idParamSchema),
  validateBody(overrideAllocationSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as OverrideAllocationInput;
    const result = await fulfillmentService.overrideAllocation(
      req.params.id,
      body.allocations,
      body.reason,
      requireAuth(req).userId,
      clientIp(req),
    );
    return sendSuccess(res, serialize(result));
  }),
);

/** Re-runs allocation for open backorders once stock has arrived. */
orderRouter.post(
  '/:id/consolidate-backorder',
  requirePermission(Permission.FULFILLMENT_WRITE),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await fulfillmentService.consolidateBackorders(req.params.id, requireAuth(req).userId, clientIp(req)))),
  ),
);

orderRouter.post(
  '/:id/ship',
  requirePermission(Permission.FULFILLMENT_WRITE),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await fulfillmentService.shipAllocations(req.params.id, requireAuth(req).userId, clientIp(req)))),
  ),
);

// --- Billing ----------------------------------------------------------

orderRouter.get(
  '/:id/billing-schedule',
  requirePermission(Permission.BILLING_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await getBillingScheduleForOrder(req.params.id)))),
);
