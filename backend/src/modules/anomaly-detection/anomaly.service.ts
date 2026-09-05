import { AnomalySeverity, AnomalyStatus, AnomalyType, QuotationStatus } from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { AppError } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { ConfigKey, getConfigNumbers } from '../../config/system-config.service';
import { dec, percent, safeRatio, sum, ZERO, type Decimal } from '../../common/utils/money';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';

/**
 * ANOMALY DETECTION
 * =================
 *
 * Alerts are derived from measured state and, where a baseline is needed, from
 * the rep's OWN history — never from a hardcoded "looks high" threshold.
 *
 * DISCOUNT_ANOMALY
 *   Baseline: the mean and population standard deviation of the value-weighted
 *   average discount across the rep's previous quotations (excluding the one
 *   being examined, and excluding drafts, which are not commitments).
 *   Flagged when   discount > mean + (k × stddev),  k configurable.
 *   A rep with too little history has no trustworthy baseline, so an absolute
 *   floor is used instead until enough quotations exist. Both the detected
 *   value and the baseline are stored, so an alert can always be justified.
 *
 * STALLED_DEAL      — days since last activity exceeds the configured limit.
 * DELIVERY_SLIPPAGE — open backorders exist against a confirmed order.
 * HIGH_MARGIN_RISK  — quotation margin below the configured floor.
 *
 * Severity scales with how far past the threshold the value sits, so a
 * marginal breach and an egregious one are not treated alike.
 */
export interface RepDiscountBaseline {
  mean: Decimal;
  stddev: Decimal;
  sampleSize: number;
  reliable: boolean;
}

/**
 * Computes a rep's historical discounting behaviour from real quotation data.
 * Weighted by line value so a token discount on a trivial line does not move
 * the baseline as much as a deep discount on the main line.
 */
export async function repDiscountBaseline(
  salesRepId: string,
  excludeQuotationId: string | null,
  minHistory: number,
  tx: TxClient = prisma,
): Promise<RepDiscountBaseline> {
  const quotations = await tx.quotation.findMany({
    where: {
      salesRepId,
      status: { notIn: [QuotationStatus.DRAFT, QuotationStatus.CANCELLED] },
      ...(excludeQuotationId ? { id: { not: excludeQuotationId } } : {}),
    },
    include: { lines: { select: { discountPercent: true, lineSubtotal: true } } },
  });

  const observations = quotations
    .filter((q) => q.lines.length > 0)
    .map((q) => weightedAverageDiscount(q.lines))
    .filter((d) => d !== null) as Decimal[];

  if (observations.length === 0) {
    return { mean: ZERO, stddev: ZERO, sampleSize: 0, reliable: false };
  }

  const mean = sum(observations).dividedBy(observations.length);
  const variance = sum(observations.map((o) => o.minus(mean).pow(2))).dividedBy(observations.length);

  return {
    mean: percent(mean),
    stddev: percent(variance.sqrt()),
    sampleSize: observations.length,
    reliable: observations.length >= minHistory,
  };
}

/** Value-weighted average discount for a set of lines. */
export function weightedAverageDiscount(
  lines: Array<{ discountPercent: Decimal | number | string; lineSubtotal: Decimal | number | string }>,
): Decimal | null {
  if (lines.length === 0) return null;

  // Weight by GROSS value: net value already has the discount removed, which
  // would understate the discount on the most heavily discounted lines.
  const grossValues = lines.map((l) => {
    const net = dec(l.lineSubtotal);
    const remaining = dec(100).minus(dec(l.discountPercent));
    return remaining.isZero() ? net : net.dividedBy(remaining).times(100);
  });

  const totalGross = sum(grossValues);
  if (totalGross.isZero()) {
    // No value to weight by: fall back to a plain average.
    return percent(sum(lines.map((l) => dec(l.discountPercent))).dividedBy(lines.length));
  }

  const weighted = lines.reduce<Decimal>(
    (acc, l, i) => acc.plus(dec(l.discountPercent).times(safeRatio(grossValues[i]!, totalGross))),
    ZERO,
  );

  return percent(weighted);
}

function severityFor(detected: Decimal, threshold: Decimal): AnomalySeverity {
  if (threshold.isZero()) return AnomalySeverity.MEDIUM;
  const ratio = safeRatio(detected, threshold);
  if (ratio.greaterThanOrEqualTo(2)) return AnomalySeverity.CRITICAL;
  if (ratio.greaterThanOrEqualTo(1.5)) return AnomalySeverity.HIGH;
  if (ratio.greaterThanOrEqualTo(1.2)) return AnomalySeverity.MEDIUM;
  return AnomalySeverity.LOW;
}

interface DetectedAnomaly {
  type: AnomalyType;
  severity: AnomalySeverity;
  message: string;
  detectedValue: Decimal;
  baselineValue: Decimal | null;
}

/** Runs every detector against one quotation and persists the results. */
export async function detectForQuotation(quotationId: string, actorId: string | null, ip: string | null) {
  const quotation = await prisma.quotation.findUnique({
    where: { id: quotationId },
    include: {
      lines: { select: { discountPercent: true, lineSubtotal: true } },
      salesRep: { select: { id: true, name: true } },
      fulfillmentOrders: { include: { backorders: true } },
      dealHealth: true,
    },
  });
  if (!quotation) throw AppError.notFound('Quotation', quotationId);

  const cfg = await getConfigNumbers([
    ConfigKey.ANOMALY_DISCOUNT_STDDEV_MULTIPLIER,
    ConfigKey.ANOMALY_DISCOUNT_MIN_HISTORY,
    ConfigKey.ANOMALY_DISCOUNT_ABSOLUTE_FLOOR,
    ConfigKey.ANOMALY_STALLED_DAYS,
    ConfigKey.ANOMALY_LOW_MARGIN_PERCENT,
  ]);

  const found: DetectedAnomaly[] = [];

  // --- Discount anomaly, benchmarked against the rep's own history --------
  const observed = weightedAverageDiscount(quotation.lines);
  if (observed !== null && observed.greaterThan(0)) {
    const minHistory = Number(cfg[ConfigKey.ANOMALY_DISCOUNT_MIN_HISTORY]!.toFixed(0));
    const baseline = await repDiscountBaseline(quotation.salesRepId, quotationId, minHistory);

    const threshold = baseline.reliable
      ? baseline.mean.plus(baseline.stddev.times(cfg[ConfigKey.ANOMALY_DISCOUNT_STDDEV_MULTIPLIER]!))
      : cfg[ConfigKey.ANOMALY_DISCOUNT_ABSOLUTE_FLOOR]!;

    if (observed.greaterThan(threshold)) {
      found.push({
        type: AnomalyType.DISCOUNT_ANOMALY,
        severity: severityFor(observed, threshold),
        message: baseline.reliable
          ? `Average discount of ${observed.toFixed(2)}% is above ${quotation.salesRep.name}'s historical norm of ${baseline.mean.toFixed(2)}% (± ${baseline.stddev.toFixed(2)}, n=${baseline.sampleSize}).`
          : `Average discount of ${observed.toFixed(2)}% exceeds the ${threshold.toFixed(2)}% review threshold. This rep has only ${baseline.sampleSize} prior quotation(s), too few for a reliable baseline.`,
        detectedValue: observed,
        baselineValue: baseline.reliable ? baseline.mean : threshold,
      });
    }
  }

  // --- Stalled deal --------------------------------------------------------
  const lastActivity = quotation.dealHealth?.lastActivityAt ?? quotation.updatedAt;
  const daysStalled = Math.floor((Date.now() - lastActivity.getTime()) / 86_400_000);
  const stalledLimit = Number(cfg[ConfigKey.ANOMALY_STALLED_DAYS]!.toFixed(0));

  const openStatuses: QuotationStatus[] = [
    QuotationStatus.DRAFT,
    QuotationStatus.PENDING_APPROVAL,
    QuotationStatus.APPROVED,
    QuotationStatus.SENT,
    QuotationStatus.UNDER_NEGOTIATION,
    QuotationStatus.RETURNED_FOR_REVISION,
  ];

  if (openStatuses.includes(quotation.status) && daysStalled > stalledLimit) {
    found.push({
      type: AnomalyType.STALLED_DEAL,
      severity: severityFor(dec(daysStalled), dec(stalledLimit)),
      message: `No activity on this quotation for ${daysStalled} days, past the ${stalledLimit}-day threshold.`,
      detectedValue: dec(daysStalled),
      baselineValue: dec(stalledLimit),
    });
  }

  // --- Delivery slippage ---------------------------------------------------
  const backorderedUnits = quotation.fulfillmentOrders
    .flatMap((f) => f.backorders)
    .filter((b) => b.status === 'OPEN')
    .reduce((acc, b) => acc + b.quantity, 0);

  if (backorderedUnits > 0) {
    found.push({
      type: AnomalyType.DELIVERY_SLIPPAGE,
      severity: backorderedUnits > 10 ? AnomalySeverity.HIGH : AnomalySeverity.MEDIUM,
      message: `${backorderedUnits} unit(s) are on backorder and cannot currently be shipped.`,
      detectedValue: dec(backorderedUnits),
      baselineValue: ZERO,
    });
  }

  // --- Margin erosion ------------------------------------------------------
  const marginFloor = cfg[ConfigKey.ANOMALY_LOW_MARGIN_PERCENT]!;
  const margin = dec(quotation.marginPercent);
  if (quotation.lines.length > 0 && margin.lessThan(marginFloor)) {
    found.push({
      type: margin.lessThan(0) ? AnomalyType.MARGIN_EROSION : AnomalyType.HIGH_MARGIN_RISK,
      severity: margin.lessThan(0) ? AnomalySeverity.CRITICAL : severityFor(marginFloor.minus(margin), marginFloor),
      message: margin.lessThan(0)
        ? `This quotation is loss-making at ${margin.toFixed(2)}% margin.`
        : `Margin of ${margin.toFixed(2)}% is below the ${marginFloor.toFixed(2)}% floor.`,
      detectedValue: margin,
      baselineValue: marginFloor,
    });
  }

  // --- Persist -------------------------------------------------------------
  const created = [];
  for (const anomaly of found) {
    // An identical open alert is refreshed rather than duplicated, so the
    // list stays actionable instead of filling with repeats.
    const existing = await prisma.anomalyAlert.findFirst({
      where: { quotationId, type: anomaly.type, status: { in: [AnomalyStatus.OPEN, AnomalyStatus.ACKNOWLEDGED] } },
    });

    if (existing) {
      created.push(
        await prisma.anomalyAlert.update({
          where: { id: existing.id },
          data: {
            severity: anomaly.severity,
            message: anomaly.message,
            detectedValue: anomaly.detectedValue,
            baselineValue: anomaly.baselineValue,
          },
        }),
      );
      continue;
    }

    const alert = await prisma.anomalyAlert.create({
      data: {
        quotationId,
        type: anomaly.type,
        severity: anomaly.severity,
        message: anomaly.message,
        detectedValue: anomaly.detectedValue,
        baselineValue: anomaly.baselineValue,
      },
    });

    await recordAudit({
      userId: actorId,
      entityType: AuditEntity.ANOMALY_ALERT,
      entityId: alert.id,
      action: 'ANOMALY_DETECTED',
      newValues: { quotationId, type: anomaly.type, severity: anomaly.severity, detectedValue: anomaly.detectedValue },
      ipAddress: ip,
    });

    created.push(alert);
  }

  // Anything previously flagged that no longer holds is auto-resolved.
  const stillPresent = found.map((f) => f.type);
  const resolved = await prisma.anomalyAlert.updateMany({
    where: { quotationId, status: AnomalyStatus.OPEN, type: { notIn: stillPresent.length > 0 ? stillPresent : ['DISCOUNT_ANOMALY'] } },
    data: { status: AnomalyStatus.RESOLVED, resolvedAt: new Date() },
  });

  logger.info({ quotationId, detected: created.length, autoResolved: resolved.count }, 'anomaly scan complete');

  return { alerts: created, autoResolved: resolved.count };
}

/** Scans every open quotation. Intended to run on a schedule. */
export async function scanAllOpenQuotations(actorId: string | null, ip: string | null) {
  const open = await prisma.quotation.findMany({
    where: {
      status: {
        in: [
          QuotationStatus.DRAFT,
          QuotationStatus.PENDING_APPROVAL,
          QuotationStatus.APPROVED,
          QuotationStatus.SENT,
          QuotationStatus.UNDER_NEGOTIATION,
          QuotationStatus.RETURNED_FOR_REVISION,
          QuotationStatus.CONFIRMED,
        ],
      },
    },
    select: { id: true },
  });

  let detected = 0;
  for (const q of open) {
    const result = await detectForQuotation(q.id, actorId, ip);
    detected += result.alerts.length;
  }

  return { quotationsScanned: open.length, alertsRaised: detected };
}

export async function listAnomalies(query: {
  page: number;
  pageSize: number;
  status?: AnomalyStatus;
  type?: AnomalyType;
  severity?: AnomalySeverity;
  quotationId?: string;
}) {
  const where = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.type ? { type: query.type } : {}),
    ...(query.severity ? { severity: query.severity } : {}),
    ...(query.quotationId ? { quotationId: query.quotationId } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.anomalyAlert.findMany({
      where,
      orderBy: [{ severity: 'desc' }, { createdAt: 'desc' }],
      include: {
        quotation: {
          select: {
            id: true,
            quotationNumber: true,
            status: true,
            grandTotal: true,
            currency: true,
            customer: { select: { id: true, name: true } },
            salesRep: { select: { id: true, name: true } },
          },
        },
      },
      ...paginationArgs(query),
    }),
    prisma.anomalyAlert.count({ where }),
  ]);

  return { items, total };
}

export async function resolveAnomaly(id: string, reason: string, actorId: string, ip: string | null) {
  const alert = await prisma.anomalyAlert.findUnique({ where: { id } });
  if (!alert) throw AppError.notFound('Anomaly alert', id);

  const updated = await prisma.anomalyAlert.update({
    where: { id },
    data: { status: AnomalyStatus.RESOLVED, resolvedAt: new Date() },
  });

  await recordAudit({
    userId: actorId,
    entityType: AuditEntity.ANOMALY_ALERT,
    entityId: id,
    action: 'ANOMALY_RESOLVED',
    oldValues: alert,
    newValues: updated,
    reason,
    ipAddress: ip,
  });

  return updated;
}
