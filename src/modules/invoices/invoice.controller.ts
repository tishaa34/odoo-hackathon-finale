import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import { idParamSchema, moneySchema, nonEmptyString, paginationSchema, uuidSchema } from '../../common/validators/common.schema';
import { pageMeta, sendCreated, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as invoiceService from './invoice.service';
import * as paymentService from '../payments/payment.service';
import * as billingService from '../billing/billing.service';

export const invoiceRouter = Router();
export const billingRouter = Router();

invoiceRouter.use(authenticate);
billingRouter.use(authenticate);

const listInvoicesSchema = paginationSchema.extend({
  customerId: uuidSchema.optional(),
  orderId: uuidSchema.optional(),
  status: z.enum(['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID', 'OVERDUE']).optional(),
  invoiceType: z.enum(['ONE_TIME', 'RECURRING', 'CREDIT_NOTE']).optional(),
  overdueOnly: z.coerce.boolean().optional(),
});

const recordPaymentSchema = z.object({
  amount: moneySchema.refine((n) => n > 0, 'The payment amount must be greater than 0.'),
  paymentMethod: z.enum(['BANK_TRANSFER', 'CREDIT_CARD', 'ACH', 'CHEQUE', 'CASH', 'OTHER']),
  reference: z.string().trim().max(120).optional(),
  paidAt: z.coerce.date().optional(),
});

const creditNoteSchema = z.object({
  amount: moneySchema,
  reason: nonEmptyString('Reason', 500),
});

const billingRunSchema = z.object({
  asOf: z.coerce.date().optional(),
  customerId: uuidSchema.optional(),
  dryRun: z.boolean().default(false),
});

invoiceRouter.get(
  '/',
  requirePermission(Permission.INVOICE_READ),
  validateQuery(listInvoicesSchema),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as Parameters<typeof invoiceService.listInvoices>[0];
    const { items, total } = await invoiceService.listInvoices(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

invoiceRouter.get(
  '/:id',
  requirePermission(Permission.INVOICE_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await invoiceService.getInvoice(req.params.id)))),
);

/** POST /invoices/:id/payments — atomic payment + balance + status update. */
invoiceRouter.post(
  '/:id/payments',
  requirePermission(Permission.PAYMENT_WRITE),
  validateParams(idParamSchema),
  validateBody(recordPaymentSchema),
  asyncHandler(async (req, res) => {
    const result = await paymentService.recordPayment(
      req.params.id,
      req.body as paymentService.RecordPaymentInput,
      requireAuth(req).userId,
      clientIp(req),
    );
    return sendCreated(res, serialize(result));
  }),
);

invoiceRouter.get(
  '/:id/payments',
  requirePermission(Permission.INVOICE_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await paymentService.listPayments(req.params.id)))),
);

/** Credit notes never modify the original invoice. */
invoiceRouter.post(
  '/:id/credit-notes',
  requirePermission(Permission.CREDIT_NOTE_WRITE),
  validateParams(idParamSchema),
  validateBody(creditNoteSchema),
  asyncHandler(async (req, res) => {
    const body = req.body as { amount: number; reason: string };
    const result = await invoiceService.createCreditNote(req.params.id, body.amount, body.reason, requireAuth(req).userId, clientIp(req));
    return sendCreated(res, serialize(result));
  }),
);

// --- Billing run -------------------------------------------------------

billingRouter.post(
  '/run',
  requirePermission(Permission.BILLING_RUN),
  validateBody(billingRunSchema),
  asyncHandler(async (req, res) => {
    const result = await billingService.runBilling(
      req.body as billingService.BillingRunOptions,
      requireAuth(req).userId,
      clientIp(req),
    );
    return sendSuccess(res, serialize(result));
  }),
);

/** Idempotent maintenance: flag issued invoices that have passed their due date. */
billingRouter.post(
  '/mark-overdue',
  requirePermission(Permission.BILLING_RUN),
  asyncHandler(async (_req, res) => sendSuccess(res, serialize(await invoiceService.markOverdueInvoices()))),
);
