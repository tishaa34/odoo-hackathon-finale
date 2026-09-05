import { Router } from 'express';
import { prisma } from '../../database/prisma';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import { AppError } from '../../common/errors/app-error';
import * as service from './discount-governance.service';
import {
  effectiveCeilingQuerySchema,
  updateCeilingSchema,
  upsertCategoryCeilingSchema,
  upsertTierCeilingSchema,
  type UpsertCategoryCeilingInput,
  type UpsertTierCeilingInput,
} from './discount-governance.schema';

/**
 * Discount governance configuration.
 *
 * READ requires discount_governance:read, which SALES_REP holds so a rep can
 * see the limit they are working within. WRITE requires
 * discount_governance:write, which SALES_REP deliberately does NOT hold: a rep
 * must not be able to raise the ceiling that governs their own discounts.
 *
 * None of these routes are reachable from the customer portal.
 */
export const discountGovernanceRouter = Router();

discountGovernanceRouter.use(authenticate);

// --- Tier ceilings ---------------------------------------------------

discountGovernanceRouter.get(
  '/',
  requirePermission(Permission.DISCOUNT_GOVERNANCE_READ),
  asyncHandler(async (_req, res) => sendSuccess(res, serialize(await service.listTierCeilings()))),
);

discountGovernanceRouter.post(
  '/',
  requirePermission(Permission.DISCOUNT_GOVERNANCE_WRITE),
  validateBody(upsertTierCeilingSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as UpsertTierCeilingInput;
    const saved = await service.upsertTierCeiling(
      body.customerTierId,
      body.maxDiscountPercent,
      requireAuth(req).userId,
      clientIp(req),
    );
    return sendCreated(res, serialize(saved));
  }),
);

// --- Category ceilings ----------------------------------------------
// Registered before the /:id route so "category-ceilings" is not read as an id.

discountGovernanceRouter.get(
  '/category-ceilings',
  requirePermission(Permission.DISCOUNT_GOVERNANCE_READ),
  asyncHandler(async (_req, res) => sendSuccess(res, serialize(await service.listCategoryCeilings()))),
);

discountGovernanceRouter.post(
  '/category-ceilings',
  requirePermission(Permission.DISCOUNT_GOVERNANCE_WRITE),
  validateBody(upsertCategoryCeilingSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as UpsertCategoryCeilingInput;
    const saved = await service.upsertCategoryCeiling(
      body.categoryId,
      body.maxDiscountPercent,
      requireAuth(req).userId,
      clientIp(req),
    );
    return sendCreated(res, serialize(saved));
  }),
);

/**
 * GET /discount-tiers/effective — shows which ceiling governs a given
 * customer/category pair and why. Internal only.
 */
discountGovernanceRouter.get(
  '/effective',
  requirePermission(Permission.DISCOUNT_GOVERNANCE_READ),
  validateQuery(effectiveCeilingQuerySchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as { customerId: string; categoryId: string };
    const customer = await prisma.customer.findUnique({ where: { id: q.customerId } });
    if (!customer) throw AppError.notFound('Customer', q.customerId);

    const result = await service.resolveEffectiveCeiling(customer.customerTierId, q.categoryId);
    return sendSuccess(res, serialize(result));
  }),
);

discountGovernanceRouter.patch(
  '/:id',
  requirePermission(Permission.DISCOUNT_GOVERNANCE_WRITE),
  validateParams(idParamSchema),
  validateBody(updateCeilingSchema),
  asyncHandler(async (req, res) => {
    const existing = await prisma.tierDiscountCeiling.findUnique({ where: { id: req.params.id } });
    if (!existing) throw AppError.notFound('Tier discount ceiling', req.params.id);

    const saved = await service.upsertTierCeiling(
      existing.customerTierId,
      (req.body as { maxDiscountPercent: number }).maxDiscountPercent,
      requireAuth(req).userId,
      clientIp(req),
    );
    return sendSuccess(res, serialize(saved));
  }),
);
