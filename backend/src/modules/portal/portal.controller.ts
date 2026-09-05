import { Router } from 'express';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticatePortal, requirePortal } from '../../common/guards/portal.guard';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema, paginationSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import { portalAuthHandler } from '../auth/auth.controller';
import * as service from '../negotiations/negotiation.service';
import {
  createNegotiationSchema,
  negotiationCommentSchema,
  respondToCounterSchema,
  type CreateNegotiationInput,
  type RespondToCounterInput,
} from '../negotiations/negotiation.schema';
import { prisma } from '../../database/prisma';
import { AppError } from '../../common/errors/app-error';

/**
 * CUSTOMER PORTAL
 * ===============
 *
 * A separate router with a separate guard. Portal requests carry a token with
 * a different audience, are authenticated by authenticatePortal (which clears
 * any internal auth context), and hold no permissions at all — the CUSTOMER
 * role is seeded with an empty permission set.
 *
 * Every handler scopes its query to req.portal.customerId, so isolation does
 * not depend on the caller passing the right id. Internal governance data
 * (discount ceilings, excess, blended risk, approval state, cost and margin)
 * is stripped by the customer projection in negotiation.service.ts and is
 * never reachable through any route mounted here.
 */
export const portalRouter = Router();

/** POST /portal/auth — exchanges a one-time access token for a portal session. */
portalRouter.post('/auth', ...portalAuthHandler);

// Everything below requires a portal session.
portalRouter.use(authenticatePortal);

portalRouter.get(
  '/me',
  asyncHandler(async (req, res) => {
    const portal = requirePortal(req);
    const customer = await prisma.customer.findUniqueOrThrow({
      where: { id: portal.customerId },
      select: { id: true, name: true, email: true, companyName: true, billingAddress: true, shippingAddress: true },
    });
    return sendSuccess(res, serialize(customer));
  }),
);

portalRouter.get(
  '/quotations',
  validateQuery(paginationSchema),
  asyncHandler(async (req, res) => {
    const portal = requirePortal(req);
    const q = req.query as unknown as { page: number; pageSize: number };
    const { items, total } = await service.listQuotationsForCustomer(portal.customerId, q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

portalRouter.get(
  '/quotations/:id',
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => {
    const portal = requirePortal(req);
    return sendSuccess(res, serialize(await service.getQuotationForCustomer(req.params.id, portal.customerId)));
  }),
);

/** The customer asks for different terms; the backend decides what happens. */
portalRouter.post(
  '/quotations/:id/negotiations',
  validateParams(idParamSchema),
  validateBody(createNegotiationSchema),
  asyncHandler(async (req, res) => {
    const portal = requirePortal(req);
    const result = await service.createNegotiation(
      req.params.id,
      portal.customerId,
      req.body as CreateNegotiationInput,
      clientIp(req),
    );
    return sendCreated(res, serialize(result));
  }),
);

portalRouter.post(
  '/negotiations/:id/comments',
  validateParams(idParamSchema),
  validateBody(negotiationCommentSchema),
  asyncHandler(async (req, res) => {
    const portal = requirePortal(req);
    const comment = await service.addComment(
      req.params.id,
      (req.body as { message: string }).message,
      { customerId: portal.customerId },
      clientIp(req),
    );
    return sendCreated(res, serialize(comment));
  }),
);

/**
 * The customer answers a counter-offer: accept it, decline it, or put another
 * ask back. Without this the exchange was one-shot — the customer could only
 * watch the internal side accept or reject.
 */
portalRouter.post(
  '/negotiations/:id/respond',
  validateParams(idParamSchema),
  validateBody(respondToCounterSchema),
  asyncHandler(async (req, res) => {
    const portal = requirePortal(req);
    const result = await service.respondToCounter(
      req.params.id,
      portal.customerId,
      req.body as RespondToCounterInput,
      clientIp(req),
    );
    // Recalculation detail is internal; the customer is told the outcome only.
    return sendSuccess(res, serialize({ id: result.negotiation.id, status: result.negotiation.status, applied: result.applied }));
  }),
);

portalRouter.post(
  '/quotations/:id/confirm',
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => {
    const portal = requirePortal(req);
    return sendSuccess(res, serialize(await service.confirmByCustomer(req.params.id, portal.customerId, clientIp(req))));
  }),
);

/** A customer may see their own invoices and what is outstanding on them. */
portalRouter.get(
  '/invoices',
  validateQuery(paginationSchema),
  asyncHandler(async (req, res) => {
    const portal = requirePortal(req);
    const q = req.query as unknown as { page: number; pageSize: number };
    const where = { customerId: portal.customerId, status: { not: 'DRAFT' as const } };

    const [items, total] = await Promise.all([
      prisma.invoice.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          invoiceNumber: true,
          invoiceType: true,
          status: true,
          subtotal: true,
          taxTotal: true,
          total: true,
          amountPaid: true,
          amountDue: true,
          currency: true,
          dueDate: true,
          issuedAt: true,
          paidAt: true,
        },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      prisma.invoice.count({ where }),
    ]);

    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

portalRouter.get(
  '/invoices/:id',
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => {
    const portal = requirePortal(req);
    const invoice = await prisma.invoice.findFirst({
      where: { id: req.params.id, customerId: portal.customerId },
      include: { lines: true, payments: { select: { id: true, amount: true, paymentMethod: true, paidAt: true, reference: true } } },
    });
    if (!invoice) throw AppError.notFound('Invoice', req.params.id);
    return sendSuccess(res, serialize(invoice));
  }),
);
