import { FulfillmentStatus, HealthStatus, QuotationStatus } from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { AppError } from '../../common/errors/app-error';
import { ConfigKey, getConfigNumbers } from '../../config/system-config.service';
import { clamp, dec, percent, safeRatio, score, ZERO, HUNDRED, type Decimal } from '../../common/utils/money';
import { paginationArgs } from '../../common/validators/common.schema';

/**
 * DEAL HEALTH
 * ===========
 *
 * A single number answering "is this deal in trouble?", computed from the
 * quotation's actual state rather than from anything a user typed.
 *
 * Four risk components, each normalised to 0..100:
 *
 *   discountRisk — the quotation's own blended discount risk score. Deep
 *                  discounting is the clearest early signal of a deal under
 *                  pressure.
 *   approvalRisk — 0 when nothing is outstanding; rises while a quotation
 *                  sits in approval, and is highest when it was rejected or
 *                  returned for revision.
 *   deliveryRisk — derived from real fulfillment state: backordered stock and
 *                  partial allocation put the promised date at risk.
 *   stallRisk    — days since the last activity on the deal, scaled against
 *                  the configured critical threshold.
 *
 * healthScore = Σ (component × weight), with the four weights in
 * system_config. A HIGHER score means MORE risk; the status bands
 * (at-risk, critical) are configured thresholds, not hardcoded numbers.
 *
 * Note the score measures RISK, so HEALTHY is a low score. That is stated
 * explicitly because the opposite convention is equally common.
 */
export interface HealthComputation {
  healthScore: Decimal;
  healthStatus: HealthStatus;
  discountRisk: Decimal;
  approvalRisk: Decimal;
  deliveryRisk: Decimal;
  stallRisk: Decimal;
  daysStalled: number;
  lastActivityAt: Date;
}

/** Approval-state contribution, expressed on the same 0..100 scale. */
function approvalRiskFor(status: QuotationStatus, approvalRequired: boolean): Decimal {
  switch (status) {
    case QuotationStatus.REJECTED:
      return dec(100);
    case QuotationStatus.RETURNED_FOR_REVISION:
      return dec(75);
    case QuotationStatus.PENDING_APPROVAL:
      return dec(50);
    case QuotationStatus.UNDER_NEGOTIATION:
      return dec(35);
    case QuotationStatus.EXPIRED:
      return dec(60);
    default:
      return approvalRequired ? dec(20) : ZERO;
  }
}

function deliveryRiskFor(
  fulfillments: Array<{ status: FulfillmentStatus; backorders: Array<{ status: string; quantity: number }>; allocations: Array<{ requestedQuantity: number; allocatedQuantity: number }> }>,
): Decimal {
  if (fulfillments.length === 0) return ZERO;

  let requested = 0;
  let allocated = 0;
  let backordered = 0;

  for (const f of fulfillments) {
    for (const a of f.allocations) {
      requested += a.requestedQuantity;
      allocated += a.allocatedQuantity;
    }
    for (const b of f.backorders) {
      if (b.status === 'OPEN') backordered += b.quantity;
    }
  }

  const totalDemand = requested + backordered;
  if (totalDemand === 0) return ZERO;

  // The share of demand that cannot currently be shipped.
  const unmet = safeRatio(totalDemand - allocated, totalDemand).times(HUNDRED);
  return percent(clamp(unmet, ZERO, HUNDRED));
}

export async function computeDealHealth(quotationId: string, tx: TxClient = prisma): Promise<HealthComputation> {
  const quotation = await tx.quotation.findUnique({
    where: { id: quotationId },
    include: {
      fulfillmentOrders: { include: { allocations: true, backorders: true } },
      approvalRequests: { orderBy: { requestedAt: 'desc' }, take: 1 },
      negotiationRequests: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });
  if (!quotation) throw AppError.notFound('Quotation', quotationId);

  const cfg = await getConfigNumbers(
    [
      ConfigKey.HEALTH_DISCOUNT_WEIGHT,
      ConfigKey.HEALTH_APPROVAL_WEIGHT,
      ConfigKey.HEALTH_DELIVERY_WEIGHT,
      ConfigKey.HEALTH_STALL_WEIGHT,
      ConfigKey.HEALTH_STALLED_DAYS_CRITICAL,
      ConfigKey.HEALTH_AT_RISK_THRESHOLD,
      ConfigKey.HEALTH_CRITICAL_THRESHOLD,
    ],
    tx,
  );

  // Last activity is the most recent real event on the deal, not just the
  // row's updated_at, so a background recalculation does not look like
  // customer engagement.
  const activityCandidates = [
    quotation.updatedAt,
    quotation.sentAt,
    quotation.confirmedAt,
    quotation.approvalRequests[0]?.requestedAt,
    quotation.approvalRequests[0]?.resolvedAt,
    quotation.negotiationRequests[0]?.createdAt,
  ].filter((d): d is Date => d instanceof Date);

  const lastActivityAt = activityCandidates.reduce((a, b) => (a > b ? a : b), quotation.createdAt);
  const daysStalled = Math.max(0, Math.floor((Date.now() - lastActivityAt.getTime()) / 86_400_000));

  const discountRisk = score(quotation.blendedRiskScore);
  const approvalRisk = approvalRiskFor(quotation.status, quotation.approvalRequired);
  const deliveryRisk = deliveryRiskFor(quotation.fulfillmentOrders);

  const criticalDays = cfg[ConfigKey.HEALTH_STALLED_DAYS_CRITICAL]!;
  const stallRisk = percent(clamp(safeRatio(daysStalled, criticalDays).times(HUNDRED), ZERO, HUNDRED));

  const healthScore = score(
    discountRisk
      .times(cfg[ConfigKey.HEALTH_DISCOUNT_WEIGHT]!)
      .plus(approvalRisk.times(cfg[ConfigKey.HEALTH_APPROVAL_WEIGHT]!))
      .plus(deliveryRisk.times(cfg[ConfigKey.HEALTH_DELIVERY_WEIGHT]!))
      .plus(stallRisk.times(cfg[ConfigKey.HEALTH_STALL_WEIGHT]!)),
  );

  const healthStatus = healthScore.greaterThanOrEqualTo(cfg[ConfigKey.HEALTH_CRITICAL_THRESHOLD]!)
    ? HealthStatus.CRITICAL
    : healthScore.greaterThanOrEqualTo(cfg[ConfigKey.HEALTH_AT_RISK_THRESHOLD]!)
      ? HealthStatus.AT_RISK
      : HealthStatus.HEALTHY;

  return { healthScore, healthStatus, discountRisk, approvalRisk, deliveryRisk, stallRisk, daysStalled, lastActivityAt };
}

/** Computes and stores the health record for a quotation. */
export async function refreshDealHealth(quotationId: string, tx: TxClient = prisma) {
  const computed = await computeDealHealth(quotationId, tx);

  const saved = await tx.dealHealthRecord.upsert({
    where: { quotationId },
    update: {
      healthStatus: computed.healthStatus,
      healthScore: computed.healthScore,
      lastActivityAt: computed.lastActivityAt,
      daysStalled: computed.daysStalled,
      deliveryRisk: computed.deliveryRisk,
      discountRisk: computed.discountRisk,
      approvalRisk: computed.approvalRisk,
    },
    create: {
      quotationId,
      healthStatus: computed.healthStatus,
      healthScore: computed.healthScore,
      lastActivityAt: computed.lastActivityAt,
      daysStalled: computed.daysStalled,
      deliveryRisk: computed.deliveryRisk,
      discountRisk: computed.discountRisk,
      approvalRisk: computed.approvalRisk,
    },
  });

  return { ...saved, stallRisk: computed.stallRisk };
}

/** Refreshes every open deal. Intended to run on a schedule. */
export async function refreshAllOpenDeals() {
  const open = await prisma.quotation.findMany({
    where: {
      status: {
        in: [
          QuotationStatus.DRAFT,
          QuotationStatus.PENDING_APPROVAL,
          QuotationStatus.APPROVED,
          QuotationStatus.RETURNED_FOR_REVISION,
          QuotationStatus.SENT,
          QuotationStatus.UNDER_NEGOTIATION,
        ],
      },
    },
    select: { id: true },
  });

  const results = [];
  for (const q of open) results.push(await refreshDealHealth(q.id));
  return { refreshed: results.length, records: results };
}

/**
 * Lists deal health, RECOMPUTED for the page being returned.
 *
 * The stored record is a cache. Two of its four components move without any
 * event on the deal — stall risk grows every day a quotation sits untouched,
 * and delivery risk follows warehouse state that changes elsewhere — so a list
 * read straight from the table shows numbers frozen at whenever the row was
 * last written, which reads as invented data rather than as this quotation's
 * position. Only the current page is recomputed, so the cost is bounded by
 * pageSize rather than by the size of the pipeline.
 */
export async function listDealHealth(query: {
  page: number;
  pageSize: number;
  healthStatus?: HealthStatus;
  salesRepId?: string;
  salesTeamId?: string;
}) {
  const where = {
    ...(query.healthStatus ? { healthStatus: query.healthStatus } : {}),
    ...(query.salesRepId || query.salesTeamId
      ? {
          quotation: {
            ...(query.salesRepId ? { salesRepId: query.salesRepId } : {}),
            ...(query.salesTeamId ? { salesTeamId: query.salesTeamId } : {}),
          },
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.dealHealthRecord.findMany({
      where,
      orderBy: { healthScore: 'desc' },
      include: {
        quotation: {
          select: {
            id: true,
            quotationNumber: true,
            status: true,
            subtotal: true,
            totalDiscount: true,
            taxTotal: true,
            grandTotal: true,
            currency: true,
            marginAmount: true,
            marginPercent: true,
            blendedRiskScore: true,
            validUntil: true,
            createdAt: true,
            customer: { select: { id: true, name: true, companyName: true } },
            salesRep: { select: { id: true, name: true } },
            _count: { select: { lines: true } },
          },
        },
      },
      ...paginationArgs(query),
    }),
    prisma.dealHealthRecord.count({ where }),
  ]);

  // Recompute the page in place. computeDealHealth reads the quotation, so the
  // returned components are this quotation's own discount, approval, delivery
  // and stall position rather than a snapshot of somebody else's.
  const refreshed = await Promise.all(
    items.map(async (record) => {
      const computed = await computeDealHealth(record.quotationId);
      return {
        ...record,
        healthScore: computed.healthScore,
        healthStatus: computed.healthStatus,
        discountRisk: computed.discountRisk,
        approvalRisk: computed.approvalRisk,
        deliveryRisk: computed.deliveryRisk,
        stallRisk: computed.stallRisk,
        daysStalled: computed.daysStalled,
        lastActivityAt: computed.lastActivityAt,
      };
    }),
  );

  return { items: refreshed, total };
}

export async function getDealHealth(quotationId: string) {
  // Always recompute on read so the figure reflects the current state,
  // including days stalled, which changes with time rather than with events.
  return refreshDealHealth(quotationId);
}
