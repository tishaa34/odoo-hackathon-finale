import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../common/middleware/async-handler';
import { validateBody, validateParams, validateQuery } from '../../common/middleware/validate';
import { authenticate, requireAuth, requirePermission } from '../../common/guards/auth.guard';
import { Permission } from '../../common/utils/permissions';
import { clientIp } from '../../common/middleware/request-context';
import {
  currencySchema,
  dateRangeSchema,
  idParamSchema,
  nonEmptyString,
  paginationSchema,
  uuidSchema,
} from '../../common/validators/common.schema';
import { pageMeta, sendSuccess } from '../../common/utils/response';
import { serialize } from '../../common/utils/serialize';
import * as reporting from './reporting.service';
import * as dealHealth from '../deal-health/deal-health.service';
import * as anomaly from '../anomaly-detection/anomaly.service';
import { quotationStatusSchema } from '../quotations/quotation.schema';

export const reportRouter = Router();
export const dealHealthRouter = Router();
export const anomalyRouter = Router();

for (const r of [reportRouter, dealHealthRouter, anomalyRouter]) r.use(authenticate);

/** The shared filter set behind every report. */
const reportFiltersSchema = z
  .object({
    salesTeamId: uuidSchema.optional(),
    salesRepId: uuidSchema.optional(),
    customerId: uuidSchema.optional(),
    productId: uuidSchema.optional(),
    categoryId: uuidSchema.optional(),
    status: quotationStatusSchema.optional(),
    approvalRequired: z.coerce.boolean().optional(),
  })
  .and(dateRangeSchema);

// --- Reports ----------------------------------------------------------

reportRouter.get(
  '/sales',
  requirePermission(Permission.REPORT_READ),
  validateQuery(reportFiltersSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await reporting.salesReport(req.query as unknown as reporting.ReportFilters))),
  ),
);

reportRouter.get(
  '/quotations',
  requirePermission(Permission.REPORT_READ),
  validateQuery(reportFiltersSchema.and(paginationSchema)),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as reporting.ReportFilters & { page: number; pageSize: number };
    const { items, total } = await reporting.quotationReport(q, q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

reportRouter.get(
  '/products',
  requirePermission(Permission.REPORT_READ),
  validateQuery(reportFiltersSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await reporting.productReport(req.query as unknown as reporting.ReportFilters))),
  ),
);

reportRouter.get(
  '/discounts',
  requirePermission(Permission.REPORT_READ),
  validateQuery(reportFiltersSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await reporting.discountReport(req.query as unknown as reporting.ReportFilters))),
  ),
);

/**
 * The dashboard consolidates money from every currency the workspace sells in,
 * so it needs to be told which one to present. The figures come back converted
 * at a published rate, with that rate's date attached.
 */
reportRouter.get(
  '/dashboard',
  requirePermission(Permission.REPORT_READ),
  validateQuery(reportFiltersSchema.and(z.object({ displayCurrency: currencySchema.default('USD') }))),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as reporting.ReportFilters & { displayCurrency: string };
    return sendSuccess(res, serialize(await reporting.dashboardSummary(q, q.displayCurrency)));
  }),
);

// --- Deal health ------------------------------------------------------

dealHealthRouter.get(
  '/',
  requirePermission(Permission.DEAL_HEALTH_READ),
  validateQuery(
    paginationSchema.extend({
      healthStatus: z.enum(['HEALTHY', 'AT_RISK', 'CRITICAL']).optional(),
      salesRepId: uuidSchema.optional(),
      salesTeamId: uuidSchema.optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as Parameters<typeof dealHealth.listDealHealth>[0];
    const { items, total } = await dealHealth.listDealHealth(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

/** Recomputes on read: days stalled changes with time, not with events. */
dealHealthRouter.get(
  '/:id',
  requirePermission(Permission.DEAL_HEALTH_READ),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) => sendSuccess(res, serialize(await dealHealth.getDealHealth(req.params.id)))),
);

dealHealthRouter.post(
  '/refresh',
  requirePermission(Permission.DEAL_HEALTH_READ),
  asyncHandler(async (_req, res) => sendSuccess(res, serialize(await dealHealth.refreshAllOpenDeals()))),
);

// --- Anomalies --------------------------------------------------------

anomalyRouter.get(
  '/',
  requirePermission(Permission.ANOMALY_READ),
  validateQuery(
    paginationSchema.extend({
      status: z.enum(['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'DISMISSED']).optional(),
      type: z.enum(['DISCOUNT_ANOMALY', 'STALLED_DEAL', 'DELIVERY_SLIPPAGE', 'HIGH_MARGIN_RISK', 'MARGIN_EROSION']).optional(),
      severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
      quotationId: uuidSchema.optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as Parameters<typeof anomaly.listAnomalies>[0];
    const { items, total } = await anomaly.listAnomalies(q);
    return sendSuccess(res, serialize(items), 200, pageMeta(q.page, q.pageSize, total));
  }),
);

/** Runs every detector against one quotation. */
anomalyRouter.post(
  '/scan/:id',
  requirePermission(Permission.ANOMALY_WRITE),
  validateParams(idParamSchema),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await anomaly.detectForQuotation(req.params.id, requireAuth(req).userId, clientIp(req)))),
  ),
);

anomalyRouter.post(
  '/scan',
  requirePermission(Permission.ANOMALY_WRITE),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await anomaly.scanAllOpenQuotations(requireAuth(req).userId, clientIp(req)))),
  ),
);

anomalyRouter.post(
  '/:id/resolve',
  requirePermission(Permission.ANOMALY_WRITE),
  validateParams(idParamSchema),
  validateBody(z.object({ reason: nonEmptyString('Reason', 500) })),
  asyncHandler(async (req, res) =>
    sendSuccess(res, serialize(await anomaly.resolveAnomaly(req.params.id, (req.body as { reason: string }).reason, requireAuth(req).userId, clientIp(req)))),
  ),
);
