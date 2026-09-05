import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './customer.service';
import {
  createCustomerSchema,
  listCustomersSchema,
  updateCustomerSchema,
  type CreateCustomerInput,
  type ListCustomersInput,
  type UpdateCustomerInput,
} from './customer.schema';
import {
  createCustomerTierSchema,
  listCustomerTiersSchema,
  updateCustomerTierSchema,
  type CreateCustomerTierInput,
  type UpdateCustomerTierInput,
} from './customer-tier.schema';
import { recalculateQuotationsForCustomer } from '../quotations/quotation-recalc.service';

export const customerRouter = Router();
export const customerTierRouter = Router();

customerRouter.use(authenticate);
customerTierRouter.use(authenticate);

// ------------------------------------------------------------------
// Customer tiers — configuration, restricted to governance writers
// ------------------------------------------------------------------

customerTierRouter.get(
  '/',
  requirePermission(Permission.CUSTOMER_READ),
  validateQuery(listCustomerTiersSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as { page: number; pageSize: number; isActive?: boolean; search?: string };
    const { items, total } = await service.listCustomerTiers(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

customerTierRouter.post(
  '/',
  requirePermission(Permission.DISCOUNT_GOVERNANCE_WRITE),
  validateBody(createCustomerTierSchema),
  asyncHandler(async (req, res) => {
    const created = await service.createCustomerTier(
      req.body as CreateCustomerTierInput,
      requireAuth(req).userId,
      clientIp(req),
    );
    return sendCreated(res, serialize(created));
  }),
);

customerTierRouter.patch(
  '/:id',
  requirePermission(Permission.DISCOUNT_GOVERNANCE_WRITE),
  validateParams(idParamSchema),
  validateBody(updateCustomerTierSchema),
  asyncHandler(async (req, res) => {
    const updated = await service.updateCustomerTier(
      req.params.id,
      req.body as UpdateCustomerTierInput,
      requireAuth(req).userId,
      clientIp(req),
    );
    return sendSuccess(res, serialize(updated));
  }),
);

// ------------------------------------------------------------------
// Customers
// ------------------------------------------------------------------

customerRouter.get(
  '/',
  requirePermission(Permission.CUSTOMER_READ),
  validateQuery(listCustomersSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as ListCustomersInput;
    const { items, total } = await service.listCustomers(q, requireAuth(req));
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

customerRouter.post(
  '/',
  requirePermission(Permission.CUSTOMER_WRITE),
  validateBody(createCustomerSchema),
  asyncHandler(async (req, res) => {
    const created = await service.createCustomer(req.body as CreateCustomerInput, requireAuth(req), clientIp(req));
    return sendCreated(res, serialize(created));
  }),
);

customerRouter.get(
  '/:id',
  requirePermission(Permission.CUSTOMER_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => {
    return sendSuccess(res, serialize(await service.getCustomer(req.params.id, requireAuth(req))));
  }),
);

customerRouter.patch(
  '/:id',
  requirePermission(Permission.CUSTOMER_WRITE),
  validateParams(idParamSchema),
  validateBody(updateCustomerSchema),
  asyncHandler(async (req, res) => {
    const auth = requireAuth(req);
    const body = req.body as UpdateCustomerInput;
    const updated = await service.updateCustomer(req.params.id, body, auth, clientIp(req));

    // Changing the tier changes the discount ceilings that govern this
    // customer's open quotations, so those are recalculated immediately
    // rather than left stale until the next edit.
    if (body.customerTierId) {
      await recalculateQuotationsForCustomer(req.params.id, auth.userId, clientIp(req));
    }

    return sendSuccess(res, serialize(updated));
  }),
);
