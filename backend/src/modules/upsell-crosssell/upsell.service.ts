import { SuggestionStatus, UpsellRuleType } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { ConfigKey, getConfigNumbers } from '../../config/system-config.service';
import { dec, marginPercent, type Decimal } from '../../common/utils/money';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import { resolvePrice } from '../price-lists/pricing.service';
import { applyRecalculation } from '../quotations/quotation-recalc.service';

/**
 * UPSELL / CROSS-SELL SUGGESTIONS
 * ===============================
 *
 * Candidates come from upsell_cross_sell_rules keyed on the products already
 * on the quotation. Each candidate is then priced for THIS customer (their
 * tier price list applies), so the margin used for ranking and filtering is
 * the margin this deal would actually earn — not a catalog average.
 *
 * Filtering: a suggestion is discarded when its margin percentage is below the
 * rule's minimum_margin_percent. Suggesting something that erodes margin is
 * worse than suggesting nothing.
 *
 * Ranking:
 *     score = (affinity   × ruleScoreWeight)
 *           + (promotion  × promotionWeight)
 *           + (margin%    × marginWeight)
 *
 * where affinity is the rule's co-purchase score and promotion is the priority
 * of any currently valid promotion on the product. The three weights live in
 * system_config, so merchandising can be retuned without a redeploy.
 *
 * Products already on the quotation are never suggested again.
 */

/**
 * A choosable option on a suggested product. Only active variants are
 * offered, and the price adjustment is carried through so the rep can see
 * what picking one does to the line before they add it.
 */
export interface SuggestionVariant {
  id: string;
  sku: string;
  name: string;
  priceAdjustment: Decimal;
}

export interface Suggestion {
  productId: string;
  sku: string;
  name: string;
  variants: SuggestionVariant[];
  ruleType: UpsellRuleType;
  affinityScore: Decimal;
  promotionPriority: number;
  promotionName: string | null;
  unitPrice: Decimal;
  costPrice: Decimal;
  marginPercent: Decimal;
  minimumMarginPercent: Decimal;
  rankScore: Decimal;
  reason: string;
}

export async function getSuggestions(quotationId: string, auth: Express.AuthContext): Promise<Suggestion[]> {
  const quotation = await prisma.quotation.findUnique({
    where: { id: quotationId },
    include: { lines: true, customer: { select: { customerTierId: true } } },
  });
  if (!quotation) throw AppError.notFound('Quotation', quotationId);

  // A rep may only see suggestions for their own quotations.
  if (auth.role === 'SALES_REP' && quotation.salesRepId !== auth.userId) {
    throw AppError.forbidden('This quotation belongs to another sales representative.');
  }

  if (quotation.lines.length === 0) return [];

  const onQuotation = new Set(quotation.lines.map((l) => l.productId));

  const rules = await prisma.upsellCrossSellRule.findMany({
    where: {
      isActive: true,
      sourceProductId: { in: [...onQuotation] },
      suggestedProduct: { isActive: true },
    },
    include: {
      suggestedProduct: {
        include: {
          promotions: { where: { isActive: true } },
          category: { select: { id: true, name: true } },
          variants: {
            where: { isActive: true },
            orderBy: { name: 'asc' },
            select: { id: true, sku: true, name: true, priceAdjustment: true },
          },
        },
      },
    },
  });

  const weights = await getConfigNumbers([
    ConfigKey.UPSELL_RULE_SCORE_WEIGHT,
    ConfigKey.UPSELL_PROMOTION_WEIGHT,
    ConfigKey.UPSELL_MARGIN_WEIGHT,
  ]);

  const now = new Date();
  const suggestions: Suggestion[] = [];
  const seen = new Set<string>();

  for (const rule of rules) {
    const product = rule.suggestedProduct;
    if (onQuotation.has(product.id)) continue;
    // Several source products may point at the same suggestion; keep the best.
    if (seen.has(product.id)) continue;

    // Price it for this customer so the margin is the real one.
    const price = await resolvePrice({
      productId: product.id,
      customerTierId: quotation.customer.customerTierId,
      quantity: 1,
      currency: quotation.currency,
    });

    const margin = marginPercent(dec(price.unitPrice).minus(price.costPrice), price.unitPrice);
    const minimumMargin = dec(rule.minimumMarginPercent);

    if (margin.lessThan(minimumMargin)) {
      logger.debug(
        { productId: product.id, margin: margin.toFixed(2), minimumMargin: minimumMargin.toFixed(2) },
        'suggestion filtered out below its minimum margin',
      );
      continue;
    }

    const promotion = product.promotions
      .filter((p) => p.validFrom <= now && (p.validTo === null || p.validTo >= now))
      .sort((a, b) => b.priority - a.priority)[0];

    const affinity = dec(rule.score);
    const promotionPriority = promotion?.priority ?? 0;

    const rankScore = affinity
      .times(weights[ConfigKey.UPSELL_RULE_SCORE_WEIGHT]!)
      .plus(dec(promotionPriority).times(weights[ConfigKey.UPSELL_PROMOTION_WEIGHT]!))
      .plus(margin.times(weights[ConfigKey.UPSELL_MARGIN_WEIGHT]!));

    seen.add(product.id);
    suggestions.push({
      productId: product.id,
      sku: product.sku,
      name: product.name,
      variants: product.variants,
      ruleType: rule.ruleType,
      affinityScore: affinity,
      promotionPriority,
      promotionName: promotion?.name ?? null,
      unitPrice: price.unitPrice,
      costPrice: price.costPrice,
      marginPercent: margin,
      minimumMarginPercent: minimumMargin,
      rankScore: rankScore.toDecimalPlaces(4),
      reason:
        rule.ruleType === UpsellRuleType.UPSELL
          ? 'Higher-value alternative to an item already on this quotation.'
          : 'Frequently purchased alongside an item already on this quotation.',
    });
  }

  suggestions.sort((a, b) => b.rankScore.comparedTo(a.rankScore) || a.sku.localeCompare(b.sku));

  // Persist so acceptance and dismissal are measurable rather than ephemeral.
  for (const s of suggestions) {
    await prisma.quotationSuggestion.upsert({
      where: { quotationId_productId: { quotationId, productId: s.productId } },
      update: { score: s.rankScore, ruleType: s.ruleType },
      create: { quotationId, productId: s.productId, ruleType: s.ruleType, score: s.rankScore },
    });
  }

  return suggestions;
}

/**
 * Accepts a suggestion by adding it to the quotation.
 *
 * The line is added and the quotation immediately recalculated, so margin,
 * risk and the approval requirement all move in the same request — which is
 * exactly what the sales screen needs to show after an upsell.
 */
export async function acceptSuggestion(
  quotationId: string,
  productId: string,
  quantity: number,
  productVariantId: string | null,
  auth: Express.AuthContext,
  ip: string | null,
) {
  const quotation = await prisma.quotation.findUnique({ where: { id: quotationId }, include: { lines: true } });
  if (!quotation) throw AppError.notFound('Quotation', quotationId);

  if (quotation.lines.some((l) => l.productId === productId)) {
    throw AppError.conflict(ErrorCode.DUPLICATE_RESOURCE, 'This product is already on the quotation.');
  }

  const product = await prisma.product.findUnique({ where: { id: productId } });
  if (!product) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The suggested product does not exist.');

  // A variant belongs to exactly one product. Accepting one that belongs to a
  // different product would price the line off a variant the customer is not
  // buying, so the pairing is checked here rather than trusted from the body.
  if (productVariantId) {
    const variant = await prisma.productVariant.findUnique({ where: { id: productVariantId } });
    if (!variant || variant.productId !== productId) {
      throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The selected variant does not belong to this product.');
    }
    if (!variant.isActive) {
      throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The selected variant is inactive.');
    }
  }

  return prisma.$transaction(async (tx) => {
    let subscriptionPlanId: string | null = null;
    if (product.productType !== 'ONE_TIME') {
      const mapping = await tx.productSubscriptionPlan.findFirst({
        where: { productId, subscriptionPlan: { isActive: true } },
        include: { subscriptionPlan: true },
        orderBy: { subscriptionPlan: { billingIntervalCount: 'asc' } },
      });
      if (!mapping) throw AppError.validation('The suggested recurring product has no active subscription plan.');
      subscriptionPlanId = mapping.subscriptionPlanId;
    }

    const line = await tx.quotationLine.create({
      data: {
        quotationId,
        productId,
        productVariantId,
        description: product.name,
        quantity,
        discountPercent: 0,
        billingType: product.productType === 'ONE_TIME' ? 'ONE_TIME' : 'RECURRING',
        subscriptionPlanId,
        unitPrice: 0,
      },
    });

    const outcome = await applyRecalculation(quotationId, auth.userId, ip, 'Upsell or cross-sell suggestion accepted.', tx);

    await tx.quotationSuggestion.upsert({
      where: { quotationId_productId: { quotationId, productId } },
      update: { status: SuggestionStatus.ACCEPTED, resolvedAt: new Date() },
      create: { quotationId, productId, ruleType: UpsellRuleType.CROSS_SELL, status: SuggestionStatus.ACCEPTED, resolvedAt: new Date() },
    });

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.QUOTATION_LINE,
        entityId: line.id,
        action: 'SUGGESTION_ACCEPTED',
        newValues: { quotationId, productId, productVariantId, quantity },
        ipAddress: ip,
      },
      tx,
    );

    const updated = await tx.quotation.findUniqueOrThrow({
      where: { id: quotationId },
      include: { lines: { include: { product: { select: { sku: true, name: true } } } } },
    });

    return {
      quotation: updated,
      margin: { amount: outcome.calculation.totals.marginAmount, percent: outcome.calculation.totals.marginPercent },
      risk: outcome.calculation.risk,
      approvalInvalidated: outcome.approvalInvalidated,
    };
  });
}

export async function dismissSuggestion(
  quotationId: string,
  productId: string,
  auth: Express.AuthContext,
  ip: string | null,
) {
  const quotation = await prisma.quotation.findUnique({ where: { id: quotationId } });
  if (!quotation) throw AppError.notFound('Quotation', quotationId);

  const saved = await prisma.quotationSuggestion.upsert({
    where: { quotationId_productId: { quotationId, productId } },
    update: { status: SuggestionStatus.DISMISSED, resolvedAt: new Date() },
    create: { quotationId, productId, ruleType: UpsellRuleType.CROSS_SELL, status: SuggestionStatus.DISMISSED, resolvedAt: new Date() },
  });

  await recordAudit({
    userId: auth.userId,
    entityType: AuditEntity.QUOTATION,
    entityId: quotationId,
    action: 'SUGGESTION_DISMISSED',
    newValues: { productId },
    ipAddress: ip,
  });

  return saved;
}
