import { OrderStatus, QuotationStatus, type Prisma } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { logger } from '../../config/logger';
import { dec, marginPercent, money, percent, safeRatio, sum, ZERO } from '../../common/utils/money';
import { consolidate } from '../currency/exchange-rate.service';

/**
 * REPORTING
 * =========
 *
 * All four reports share one filter shape — date range, sales team, sales rep,
 * approval status, product and category — so the frontend can drive them from
 * a single filter bar.
 *
 * Aggregation happens here rather than in the client: totals, conversion rates
 * and margins are business figures and must be computed once, server-side,
 * from the same values the rest of the platform uses.
 */
export interface ReportFilters {
  dateFrom?: Date;
  dateTo?: Date;
  salesTeamId?: string;
  salesRepId?: string;
  status?: QuotationStatus;
  approvalRequired?: boolean;
  productId?: string;
  categoryId?: string;
  customerId?: string;
}

function quotationWhere(f: ReportFilters): Prisma.QuotationWhereInput {
  return {
    ...(f.dateFrom || f.dateTo
      ? { createdAt: { ...(f.dateFrom ? { gte: f.dateFrom } : {}), ...(f.dateTo ? { lte: f.dateTo } : {}) } }
      : {}),
    ...(f.salesTeamId ? { salesTeamId: f.salesTeamId } : {}),
    ...(f.salesRepId ? { salesRepId: f.salesRepId } : {}),
    ...(f.customerId ? { customerId: f.customerId } : {}),
    ...(f.status ? { status: f.status } : {}),
    ...(f.approvalRequired === undefined ? {} : { approvalRequired: f.approvalRequired }),
    ...(f.productId || f.categoryId
      ? {
          lines: {
            some: {
              ...(f.productId ? { productId: f.productId } : {}),
              ...(f.categoryId ? { product: { categoryId: f.categoryId } } : {}),
            },
          },
        }
      : {}),
  };
}

/** Pipeline and conversion by status, plus won value. */
export async function salesReport(f: ReportFilters) {
  const where = quotationWhere(f);

  const quotations = await prisma.quotation.findMany({
    where,
    select: {
      id: true,
      status: true,
      grandTotal: true,
      marginAmount: true,
      subtotal: true,
      totalDiscount: true,
      blendedRiskScore: true,
      currency: true,
      salesRep: { select: { id: true, name: true } },
      salesTeam: { select: { id: true, name: true } },
    },
  });

  const byStatus = new Map<string, { count: number; value: ReturnType<typeof dec> }>();
  for (const q of quotations) {
    const entry = byStatus.get(q.status) ?? { count: 0, value: ZERO };
    byStatus.set(q.status, { count: entry.count + 1, value: entry.value.plus(dec(q.grandTotal)) });
  }

  const won = quotations.filter((q) => q.status === QuotationStatus.CONFIRMED);
  const lost = quotations.filter((q) => q.status === QuotationStatus.REJECTED || q.status === QuotationStatus.CANCELLED);

  const totalValue = sum(quotations.map((q) => q.grandTotal));
  const wonValue = sum(won.map((q) => q.grandTotal));
  const wonMargin = sum(won.map((q) => q.marginAmount));

  // Per-rep leaderboard, aggregated from the same rows.
  const byRep = new Map<string, { name: string; quotations: number; won: number; value: ReturnType<typeof dec> }>();
  for (const q of quotations) {
    const entry = byRep.get(q.salesRep.id) ?? { name: q.salesRep.name, quotations: 0, won: 0, value: ZERO };
    entry.quotations += 1;
    if (q.status === QuotationStatus.CONFIRMED) {
      entry.won += 1;
      entry.value = entry.value.plus(dec(q.grandTotal));
    }
    byRep.set(q.salesRep.id, entry);
  }

  return {
    filters: f,
    totals: {
      quotationCount: quotations.length,
      totalPipelineValue: money(totalValue),
      wonCount: won.length,
      wonValue: money(wonValue),
      lostCount: lost.length,
      // Conversion is guarded: an empty pipeline reports 0%, not NaN.
      conversionRatePercent: percent(safeRatio(won.length, quotations.length).times(100)),
      wonMarginAmount: money(wonMargin),
      wonMarginPercent: marginPercent(wonMargin, sum(won.map((q) => dec(q.subtotal).minus(dec(q.totalDiscount))))),
      averageRiskScore: quotations.length > 0 ? percent(sum(quotations.map((q) => q.blendedRiskScore)).dividedBy(quotations.length)) : ZERO,
    },
    byStatus: [...byStatus.entries()].map(([status, v]) => ({ status, count: v.count, value: money(v.value) })),
    bySalesRep: [...byRep.entries()]
      .map(([id, v]) => ({
        salesRepId: id,
        name: v.name,
        quotations: v.quotations,
        won: v.won,
        wonValue: money(v.value),
        conversionRatePercent: percent(safeRatio(v.won, v.quotations).times(100)),
      }))
      .sort((a, b) => b.wonValue.comparedTo(a.wonValue)),
  };
}

/** Quotation-level detail with approval and risk context. */
export async function quotationReport(f: ReportFilters, pagination: { page: number; pageSize: number }) {
  const where = quotationWhere(f);

  const [items, total] = await Promise.all([
    prisma.quotation.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        quotationNumber: true,
        status: true,
        currency: true,
        subtotal: true,
        totalDiscount: true,
        taxTotal: true,
        grandTotal: true,
        marginAmount: true,
        marginPercent: true,
        blendedRiskScore: true,
        approvalRequired: true,
        currentApprovalLevel: true,
        createdAt: true,
        confirmedAt: true,
        customer: { select: { id: true, name: true, companyName: true, customerTier: { select: { code: true } } } },
        salesRep: { select: { id: true, name: true } },
        salesTeam: { select: { id: true, name: true } },
        _count: { select: { lines: true, approvalRequests: true, negotiationRequests: true } },
      },
      skip: (pagination.page - 1) * pagination.pageSize,
      take: pagination.pageSize,
    }),
    prisma.quotation.count({ where }),
  ]);

  return { items, total };
}

/** Product performance: volume, revenue and margin actually sold. */
export async function productReport(f: ReportFilters) {
  const lines = await prisma.quotationLine.findMany({
    where: {
      quotation: quotationWhere(f),
      ...(f.productId ? { productId: f.productId } : {}),
      ...(f.categoryId ? { product: { categoryId: f.categoryId } } : {}),
    },
    select: {
      quantity: true,
      lineSubtotal: true,
      marginAmount: true,
      discountPercent: true,
      product: { select: { id: true, name: true, sku: true, category: { select: { id: true, name: true } } } },
    },
  });

  const byProduct = new Map<
    string,
    {
      sku: string;
      name: string;
      category: string;
      quantity: number;
      revenue: ReturnType<typeof dec>;
      margin: ReturnType<typeof dec>;
      discounts: ReturnType<typeof dec>[];
    }
  >();

  for (const line of lines) {
    const entry = byProduct.get(line.product.id) ?? {
      sku: line.product.sku,
      name: line.product.name,
      category: line.product.category.name,
      quantity: 0,
      revenue: ZERO,
      margin: ZERO,
      discounts: [],
    };
    entry.quantity += line.quantity;
    entry.revenue = entry.revenue.plus(dec(line.lineSubtotal));
    entry.margin = entry.margin.plus(dec(line.marginAmount));
    entry.discounts.push(dec(line.discountPercent));
    byProduct.set(line.product.id, entry);
  }

  return {
    filters: f,
    products: [...byProduct.entries()]
      .map(([id, v]) => ({
        productId: id,
        sku: v.sku,
        name: v.name,
        category: v.category,
        unitsQuoted: v.quantity,
        revenue: money(v.revenue),
        marginAmount: money(v.margin),
        marginPercent: marginPercent(v.margin, v.revenue),
        averageDiscountPercent: v.discounts.length > 0 ? percent(sum(v.discounts).dividedBy(v.discounts.length)) : ZERO,
      }))
      .sort((a, b) => b.revenue.comparedTo(a.revenue)),
  };
}

/**
 * Discount governance report: where discounting is happening, how often it
 * breaches policy, and what it is costing in margin.
 */
export async function discountReport(f: ReportFilters) {
  const lines = await prisma.quotationLine.findMany({
    where: {
      quotation: quotationWhere(f),
      ...(f.productId ? { productId: f.productId } : {}),
      ...(f.categoryId ? { product: { categoryId: f.categoryId } } : {}),
    },
    select: {
      discountPercent: true,
      discountAmount: true,
      effectiveDiscountCeiling: true,
      discountExcessPercent: true,
      lineSubtotal: true,
      marginAmount: true,
      quotation: {
        select: {
          id: true,
          quotationNumber: true,
          blendedRiskScore: true,
          approvalRequired: true,
          salesRep: { select: { id: true, name: true } },
          customer: { select: { customerTier: { select: { code: true, name: true } } } },
        },
      },
      product: { select: { category: { select: { id: true, name: true } } } },
    },
  });

  const breaches = lines.filter((l) => dec(l.discountExcessPercent).greaterThan(0));

  // By category: which categories are being discounted past their ceiling.
  const byCategory = new Map<string, { name: string; lines: number; breaches: number; discountValue: ReturnType<typeof dec>; excess: ReturnType<typeof dec>[] }>();
  for (const line of lines) {
    const entry = byCategory.get(line.product.category.id) ?? {
      name: line.product.category.name,
      lines: 0,
      breaches: 0,
      discountValue: ZERO,
      excess: [],
    };
    entry.lines += 1;
    if (dec(line.discountExcessPercent).greaterThan(0)) {
      entry.breaches += 1;
      entry.excess.push(dec(line.discountExcessPercent));
    }
    entry.discountValue = entry.discountValue.plus(dec(line.discountAmount));
    byCategory.set(line.product.category.id, entry);
  }

  // By tier: are richer tiers being discounted beyond even their higher cap.
  const byTier = new Map<string, { name: string; lines: number; breaches: number; discountValue: ReturnType<typeof dec> }>();
  for (const line of lines) {
    const tier = line.quotation.customer.customerTier;
    const entry = byTier.get(tier.code) ?? { name: tier.name, lines: 0, breaches: 0, discountValue: ZERO };
    entry.lines += 1;
    if (dec(line.discountExcessPercent).greaterThan(0)) entry.breaches += 1;
    entry.discountValue = entry.discountValue.plus(dec(line.discountAmount));
    byTier.set(tier.code, entry);
  }

  // By rep: who is discounting hardest.
  const byRep = new Map<string, { name: string; lines: number; breaches: number; discountValue: ReturnType<typeof dec>; discounts: ReturnType<typeof dec>[] }>();
  for (const line of lines) {
    const rep = line.quotation.salesRep;
    const entry = byRep.get(rep.id) ?? { name: rep.name, lines: 0, breaches: 0, discountValue: ZERO, discounts: [] };
    entry.lines += 1;
    if (dec(line.discountExcessPercent).greaterThan(0)) entry.breaches += 1;
    entry.discountValue = entry.discountValue.plus(dec(line.discountAmount));
    entry.discounts.push(dec(line.discountPercent));
    byRep.set(rep.id, entry);
  }

  return {
    filters: f,
    totals: {
      linesAnalysed: lines.length,
      linesInBreach: breaches.length,
      breachRatePercent: percent(safeRatio(breaches.length, lines.length).times(100)),
      totalDiscountValue: money(sum(lines.map((l) => l.discountAmount))),
      averageDiscountPercent: lines.length > 0 ? percent(sum(lines.map((l) => l.discountPercent)).dividedBy(lines.length)) : ZERO,
      averageExcessPercent: breaches.length > 0 ? percent(sum(breaches.map((l) => l.discountExcessPercent)).dividedBy(breaches.length)) : ZERO,
      quotationsRequiringApproval: new Set(lines.filter((l) => l.quotation.approvalRequired).map((l) => l.quotation.id)).size,
    },
    byCategory: [...byCategory.entries()].map(([id, v]) => ({
      categoryId: id,
      name: v.name,
      lines: v.lines,
      linesInBreach: v.breaches,
      breachRatePercent: percent(safeRatio(v.breaches, v.lines).times(100)),
      discountValue: money(v.discountValue),
      averageExcessPercent: v.excess.length > 0 ? percent(sum(v.excess).dividedBy(v.excess.length)) : ZERO,
    })),
    byCustomerTier: [...byTier.entries()].map(([code, v]) => ({
      tierCode: code,
      name: v.name,
      lines: v.lines,
      linesInBreach: v.breaches,
      discountValue: money(v.discountValue),
    })),
    bySalesRep: [...byRep.entries()]
      .map(([id, v]) => ({
        salesRepId: id,
        name: v.name,
        lines: v.lines,
        linesInBreach: v.breaches,
        discountValue: money(v.discountValue),
        averageDiscountPercent: v.discounts.length > 0 ? percent(sum(v.discounts).dividedBy(v.discounts.length)) : ZERO,
      }))
      .sort((a, b) => b.discountValue.comparedTo(a.discountValue)),
  };
}

/** Dashboard summary for the sales home screen. */
/**
 * Dashboard headline figures, consolidated into one display currency.
 *
 * The money here spans every currency the workspace sells in, so it is
 * converted per currency at a published rate rather than added together as if
 * a euro and a rupee were the same unit. The conversion metadata travels with
 * the numbers so the dashboard can state the rate date it used, and say so
 * when a rate is stale or a currency could not be converted at all.
 *
 * If no rate has ever been fetched, the figures fall back to their raw
 * per-currency sums and `converted` is false — the dashboard then shows the
 * native currency rather than a fabricated consolidated number.
 */
export async function dashboardSummary(f: ReportFilters, displayCurrency = 'USD') {
  const where = quotationWhere(f);

  const [quotations, orders, invoices, openApprovals, openAnomalies] = await Promise.all([
    prisma.quotation.findMany({
      where,
      select: { status: true, grandTotal: true, currency: true, blendedRiskScore: true, marginPercent: true },
    }),
    prisma.order.count({ where: { status: { in: [OrderStatus.CONFIRMED, OrderStatus.PARTIALLY_FULFILLED] } } }),
    prisma.invoice.findMany({
      where: { status: { notIn: ['VOID', 'PAID'] } },
      select: { amountDue: true, total: true, currency: true },
    }),
    prisma.approvalRequest.count({ where: { status: 'PENDING' } }),
    prisma.anomalyAlert.count({ where: { status: 'OPEN' } }),
  ]);

  const pipelineAmounts = quotations.map((q) => ({ currency: q.currency, amount: q.grandTotal }));
  const outstandingAmounts = invoices.map((i) => ({ currency: i.currency, amount: i.amountDue }));
  const invoicedAmounts = invoices.map((i) => ({ currency: i.currency, amount: i.total }));

  let pipelineValue = money(sum(quotations.map((q) => q.grandTotal)));
  let outstanding = money(sum(invoices.map((i) => i.amountDue)));
  let invoicedTotal = money(sum(invoices.map((i) => i.total)));
  let conversion: {
    converted: boolean;
    currency: string;
    asOf: Date | null;
    provider: string | null;
    stale: boolean;
    breakdown: Array<{ currency: string; amount: unknown; converted: unknown; rate: unknown }>;
    unconvertible: string[];
    reason?: string;
  } = {
    converted: false,
    currency: displayCurrency,
    asOf: null,
    provider: null,
    stale: true,
    breakdown: [],
    unconvertible: [],
  };

  try {
    const [pipeline, due, billed] = await Promise.all([
      consolidate(pipelineAmounts, displayCurrency),
      consolidate(outstandingAmounts, displayCurrency),
      consolidate(invoicedAmounts, displayCurrency),
    ]);

    pipelineValue = pipeline.total;
    outstanding = due.total;
    invoicedTotal = billed.total;
    conversion = {
      converted: true,
      currency: displayCurrency,
      asOf: pipeline.asOf,
      provider: pipeline.provider,
      stale: pipeline.stale,
      breakdown: pipeline.breakdown,
      unconvertible: pipeline.unconvertible,
    };
  } catch (err) {
    // No rate has ever been published for this workspace. Report the raw sums
    // and say plainly that they are unconverted, rather than presenting an
    // invented consolidated figure.
    conversion.reason = err instanceof Error ? err.message : 'Exchange rates are unavailable.';
    logger.warn({ err }, 'dashboard could not consolidate currencies; reporting unconverted sums');
  }

  return {
    pipeline: {
      count: quotations.length,
      value: pipelineValue,
      averageMarginPercent:
        quotations.length > 0 ? percent(sum(quotations.map((q) => q.marginPercent)).dividedBy(quotations.length)) : ZERO,
      averageRiskScore:
        quotations.length > 0 ? percent(sum(quotations.map((q) => q.blendedRiskScore)).dividedBy(quotations.length)) : ZERO,
    },
    openOrders: orders,
    receivables: {
      outstanding,
      invoicedTotal,
    },
    pendingApprovals: openApprovals,
    openAnomalies: openAnomalies,
    conversion,
  };
}
