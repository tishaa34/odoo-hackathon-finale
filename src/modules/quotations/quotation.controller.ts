import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as service from './quotation.service';
import { recalculateQuotation } from './quotation-calculator.service';
import { prisma } from '../../database/prisma';
import { confirmQuotation } from '../orders/order.service';
import { suggestionRouter } from '../upsell-crosssell/upsell.controller';
import {
  createQuotationSchema,
  listQuotationsSchema,
  quotationLineInputSchema,
  submitQuotationSchema,
  updateQuotationLineSchema,
  updateQuotationSchema,
  type CreateQuotationInput,
  type ListQuotationsInput,
  type QuotationLineInput,
  type UpdateQuotationInput,
  type UpdateQuotationLineInput,
} from './quotation.schema';

export const quotationRouter = Router();
export const quotationLineRouter = Router();

quotationRouter.use(authenticate);
quotationLineRouter.use(authenticate);

quotationRouter.get(
  '/',
  requirePermission(Permission.QUOTATION_READ),
  validateQuery(listQuotationsSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as ListQuotationsInput;
    const { items, total } = await service.listQuotations(q, requireAuth(req));
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

quotationRouter.post(
  '/',
  requirePermission(Permission.QUOTATION_WRITE),
  validateBody(createQuotationSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.createQuotation(req.body as CreateQuotationInput, requireAuth(req), clientIp(req)))),
  ),
);

quotationRouter.get(
  '/:id',
  requirePermission(Permission.QUOTATION_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await service.getQuotation(req.params.id, requireAuth(req))))),
);

/**
 * GET /quotations/:id/risk — the full risk breakdown behind the stored score:
 * per-line excess, weights, the three components and the configured factors.
 * Internal only; none of this is visible to a customer.
 */
quotationRouter.get(
  '/:id/risk',
  requirePermission(Permission.QUOTATION_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => {
    await service.getQuotation(req.params.id, requireAuth(req));
    const calculation = await prisma.$transaction((tx) => recalculateQuotation(req.params.id, tx));
    return sendSuccess(res, serialize({ risk: calculation.risk, approval: calculation.approval, totals: calculation.totals }));
  }),
);

quotationRouter.patch(
  '/:id',
  requirePermission(Permission.QUOTATION_WRITE),
  validateParams(idParamSchema),
  validateBody(updateQuotationSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.updateQuotation(req.params.id, req.body as UpdateQuotationInput, requireAuth(req), clientIp(req)))),
  ),
);

quotationRouter.post(
  '/:id/lines',
  requirePermission(Permission.QUOTATION_WRITE),
  validateParams(idParamSchema),
  validateBody(quotationLineInputSchema),
  asyncHandler(async (req, res) =>
    sendCreated(res, serialize(await service.addQuotationLine(req.params.id, req.body as QuotationLineInput, requireAuth(req), clientIp(req)))),
  ),
);

quotationRouter.post(
  '/:id/submit',
  requirePermission(Permission.QUOTATION_WRITE),
  validateParams(idParamSchema),
  validateBody(submitQuotationSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.submitQuotation(req.params.id, requireAuth(req), (req.body as { reason?: string }).reason, clientIp(req)))),
  ),
);

/**
 * POST /quotations/:id/confirm — turns an approved quotation into an order,
 * splitting one-time and recurring lines into invoice and subscription
 * records, then allocating stock.
 */
quotationRouter.post(
  '/:id/confirm',
  requirePermission(Permission.QUOTATION_WRITE),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => {
    const auth = requireAuth(req);
    const result = await confirmQuotation(req.params.id, { userId: auth.userId, role: auth.role }, clientIp(req));
    return sendCreated(res, serialize(result));
  }),
);

quotationRouter.post(
  '/:id/send',
  requirePermission(Permission.QUOTATION_WRITE),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.sendQuotation(req.params.id, requireAuth(req), clientIp(req)))),
  ),
);

quotationLineRouter.patch(
  '/:id',
  requirePermission(Permission.QUOTATION_WRITE),
  validateParams(idParamSchema),
  validateBody(updateQuotationLineSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.updateQuotationLine(req.params.id, req.body as UpdateQuotationLineInput, requireAuth(req), clientIp(req)))),
  ),
);

quotationLineRouter.delete(
  '/:id',
  requirePermission(Permission.QUOTATION_WRITE),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await service.deleteQuotationLine(req.params.id, requireAuth(req), clientIp(req)))),
  ),
);

// Upsell and cross-sell suggestions for a quotation.
quotationRouter.use('/:id/suggestions', suggestionRouter);
