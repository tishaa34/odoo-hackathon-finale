import { Router } from 'express';
import { prisma } from '../../database/prisma';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requirePermission, requireAuth } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import { AppError } from '../../common/errors/app-error';
import * as service from './price-list.service';
import { resolvePrice } from './pricing.service';
import {
  createPriceListItemSchema,
  createPriceListSchema,
  listPriceListsSchema,
  resolvePriceQuerySchema,
  updatePriceListItemSchema,
  updatePriceListSchema,
  type CreatePriceListInput,
  type CreatePriceListItemInput,
  type UpdatePriceListInput,
  type UpdatePriceListItemInput,
} from './price-list.schema';

export const priceListRouter = Router();
export const priceListItemRouter = Router();

priceListRouter.use(authenticate);
priceListItemRouter.use(authenticate);

priceListRouter.get(
  '/',
  requirePermission(Permission.PRICE_LIST_READ),
  validateQuery(listPriceListsSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as { page: number; pageSize: number; customerTierId?: string; currency?: string; isActive?: boolean };
    const { items, total } = await service.listPriceLists(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

/**
 * GET /price-lists/resolve — returns the price the engine would apply, with
 * the rule that produced it. Used by the quotation screen to preview pricing
 * without the frontend implementing any resolution logic of its own.
 */
priceListRouter.get(
  '/resolve',
  requirePermission(Permission.PRICE_LIST_READ),
  validateQuery(resolvePriceQuerySchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as {
      productId: string;
      productVariantId?: string;
      customerId?: string;
      quantity: number;
      currency: string;
    };

    let customerTierId: string | null = null;
    if (q.customerId) {
      const customer = await prisma.customer.findUnique({ where: { id: q.customerId } });
      if (!customer) throw AppError.notFound('Customer', q.customerId);
      customerTierId = customer.customerTierId;
    }

    const resolution = await resolvePrice({
      productId: q.productId,
      productVariantId: q.productVariantId ?? null,
      customerTierId,
      quantity: q.quantity,
      currency: q.currency,
    });

    return sendSuccess(res, serialize(resolution));
  }),
);

priceListRouter.post(
  '/',
  requirePermission(Permission.PRICE_LIST_WRITE),
  validateBody(createPriceListSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createPriceList(req.body as CreatePriceListInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

priceListRouter.get(
  '/:id',
  requirePermission(Permission.PRICE_LIST_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await service.getPriceList(req.params.id)))),
);

priceListRouter.patch(
  '/:id',
  requirePermission(Permission.PRICE_LIST_WRITE),
  validateParams(idParamSchema),
  validateBody(updatePriceListSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.updatePriceList(req.params.id, req.body as UpdatePriceListInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

priceListRouter.post(
  '/:id/items',
  requirePermission(Permission.PRICE_LIST_WRITE),
  validateParams(idParamSchema),
  validateBody(createPriceListItemSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.addPriceListItem(req.params.id, req.body as CreatePriceListItemInput, requireAuth(req).userId, clientIp(req)))),
  ),
);

priceListItemRouter.patch(
  '/:id',
  requirePermission(Permission.PRICE_LIST_WRITE),
  validateParams(idParamSchema),
  validateBody(updatePriceListItemSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.updatePriceListItem(req.params.id, req.body as UpdatePriceListItemInput, requireAuth(req).userId, clientIp(req)))),
  ),
);
