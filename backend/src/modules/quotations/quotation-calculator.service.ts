import { prisma, type TxClient } from '../../database/prisma';
import { AppError } from '../../common/errors/app-error';
import {
  dec,
  marginPercent as calcMarginPercent,
  money,
  percent,
  sum,
  HUNDRED,
  type Decimal,
} from '../../common/utils/money';
import { createPriceConversionContext, resolvePrice } from '../price-lists/pricing.service';
import { resolveEffectiveCeilings } from '../discount-governance/discount-governance.service';
import { assessRisk, type RiskAssessment } from './risk.service';
import { resolveApprovalPlan, type ApprovalPlan } from '../approvals/approval-routing.service';

/**
 * QUOTATION CALCULATION
 * =====================
 *
 * The single place where a quotation's commercial values are produced. Every
 * path that can change a quotation — line edits, product or quantity changes,
 * customer or tier changes, upsell acceptance, negotiation outcomes — funnels
 * through here, so the stored values can never drift from the inputs.
 *
 * Nothing is taken from the client except quantity, product/variant, and the
 * requested discount percentage. Prices, taxes, margins, ceilings, excesses,
 * risk and the approval requirement are all derived here:
 *
 *   1. resolve unit price   (price list → variant → product base)
 *   2. resolve cost price   (catalog cost + variant adjustment)
 *   3. remove tax           TAX-INCLUSIVE CATALOGUE PRICING. The catalogue and
 *                           price-list figure is what the customer is quoted,
 *                           tax included, so tax is DIVIDED OUT before anything
 *                           else happens:
 *                             netUnit = gross ÷ (1 + taxRate/100)
 *                           At 900 with 8% tax that is 833.33; adding 8% back
 *                           in step 5 returns exactly 900. Multiplying the
 *                           quoted price by the tax rate instead would bill
 *                           972 for a product advertised at 900.
 *   4. apply discount       gross = netUnit × qty
 *                           discountAmount = gross × discount%
 *                           net = gross − discountAmount
 *   5. apply tax            tax = net × taxRate%
 *   6. margin               margin = net − (unitCost × qty)
 *   7. governance           effective ceiling = MIN(tier, category)
 *                           excess = max(0, discount% − ceiling)
 *   8. blended risk         see risk.service.ts
 *   9. approval requirement see approval-routing.service.ts
 *
 * Rounding happens once per line at 2 decimal places (half-up); quotation
 * totals are sums of already-rounded line values, so the header always equals
 * the sum of what the customer sees on each row.
 */
export interface CalculatedLine {
  id: string;
  productId: string;
  productVariantId: string | null;
  quantity: number;
  /** The tax-inclusive catalogue price, kept for display. */
  grossUnitPrice: Decimal;
  /** grossUnitPrice with tax divided out; every total is built from this. */
  unitPrice: Decimal;
  discountPercent: Decimal;
  discountAmount: Decimal;
  netUnitPrice: Decimal;
  lineSubtotal: Decimal;
  taxRate: Decimal;
  taxAmount: Decimal;
  lineTotal: Decimal;
  costPrice: Decimal;
  marginAmount: Decimal;
  marginPercent: Decimal;
  effectiveDiscountCeiling: Decimal;
  discountExcessPercent: Decimal;
  priceSource: string;
  categoryId: string;
}

export interface QuotationCalculation {
  lines: CalculatedLine[];
  totals: {
    subtotal: Decimal;
    totalDiscount: Decimal;
    netSubtotal: Decimal;
    taxTotal: Decimal;
    grandTotal: Decimal;
    marginAmount: Decimal;
    marginPercent: Decimal;
  };
  risk: RiskAssessment;
  approval: ApprovalPlan;
}

/** Risk inspection must not reprice saved or confirmed commercial terms. */
export async function inspectQuotationRisk(quotationId: string, tx: TxClient = prisma) {
  const quotation = await tx.quotation.findUnique({
    where: { id: quotationId },
    include: { lines: true },
  });
  if (!quotation) throw AppError.notFound('Quotation', quotationId);
  const risk = await assessRisk(
    quotation.lines.map((line) => ({
      lineId: line.id,
      discountPercent: line.discountPercent,
      effectiveDiscountCeiling: line.effectiveDiscountCeiling,
      lineSubtotal: line.lineSubtotal,
    })),
    tx,
  );
  const approval = await resolveApprovalPlan(risk.blendedRiskScore, tx);
  return {
    risk,
    approval,
    totals: {
      subtotal: quotation.subtotal,
      totalDiscount: quotation.totalDiscount,
      taxTotal: quotation.taxTotal,
      grandTotal: quotation.grandTotal,
      marginAmount: quotation.marginAmount,
      marginPercent: quotation.marginPercent,
    },
  };
}

/**
 * Computes every derived value for a quotation and writes the result back to
 * the quotation and its lines. Runs inside the caller's transaction when one
 * is supplied so a recalculation is never half applied.
 */
export async function recalculateQuotation(
  quotationId: string,
  tx: TxClient = prisma,
): Promise<QuotationCalculation> {
  const quotation = await tx.quotation.findUnique({
    where: { id: quotationId },
    include: {
      customer: { select: { customerTierId: true } },
      lines: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!quotation) throw AppError.notFound('Quotation', quotationId);

  const customerTierId = quotation.customer.customerTierId;
  const conversionContext = createPriceConversionContext();

  // --- 1/2. Resolve price, cost and tax for every line -----------------
  const priced = await Promise.all(
    quotation.lines.map(async (line) => {
      const resolution = await resolvePrice(
        {
          productId: line.productId,
          productVariantId: line.productVariantId,
          customerTierId,
          quantity: line.quantity,
          currency: quotation.currency,
          conversionContext,
        },
        tx,
      );
      return { line, resolution };
    }),
  );

  // --- 6a. Effective ceilings, resolved in bulk ------------------------
  const ceilings = await resolveEffectiveCeilings(
    customerTierId,
    priced.map((p) => p.resolution.categoryId),
    tx,
  );

  // --- 3/4/5/6b. Per line arithmetic -----------------------------------
  const calculated: CalculatedLine[] = priced.map(({ line, resolution }) => {
    const quantity = line.quantity;
    const discountPercent = percent(line.discountPercent);
    const taxRate = percent(resolution.taxRate);

    // Step 3 — take tax out of the quoted price first. The division is left at
    // full precision and only the derived money amounts are rounded, so a
    // rounded base price cannot make the line total miss the quoted figure.
    const grossUnitPrice = money(resolution.unitPrice);
    const taxFactor = HUNDRED.plus(taxRate).dividedBy(100);
    const exclusiveUnitPrice = grossUnitPrice.dividedBy(taxFactor);
    const unitPrice = money(exclusiveUnitPrice);

    const grossSubtotal = money(exclusiveUnitPrice.times(quantity));
    const discountAmount = money(grossSubtotal.times(discountPercent).dividedBy(100));
    const lineSubtotal = money(grossSubtotal.minus(discountAmount));
    const netUnitPrice = money(
      exclusiveUnitPrice.times(dec(100).minus(discountPercent)).dividedBy(100),
    );

    const taxAmount = money(lineSubtotal.times(taxRate).dividedBy(100));
    const lineTotal = money(lineSubtotal.plus(taxAmount));

    const unitCost = money(resolution.costPrice);
    const marginAmount = money(lineSubtotal.minus(unitCost.times(quantity)));

    const ceiling = ceilings.get(resolution.categoryId)!;
    const effectiveDiscountCeiling = percent(ceiling.effectiveCeiling);
    const excess = discountPercent.minus(effectiveDiscountCeiling);
    const discountExcessPercent = percent(excess.greaterThan(0) ? excess : 0);

    return {
      id: line.id,
      productId: line.productId,
      productVariantId: line.productVariantId,
      quantity,
      grossUnitPrice,
      unitPrice,
      discountPercent,
      discountAmount,
      netUnitPrice,
      lineSubtotal,
      taxRate,
      taxAmount,
      lineTotal,
      costPrice: unitCost,
      // Margin percentage is guarded against a zero denominator: a line given
      // away at 100% discount reports 0%, never NaN or Infinity.
      marginAmount,
      marginPercent: calcMarginPercent(marginAmount, lineSubtotal),
      effectiveDiscountCeiling,
      discountExcessPercent,
      priceSource: resolution.source,
      categoryId: resolution.categoryId,
    };
  });

  // --- Quotation totals -------------------------------------------------
  // The header subtotal is tax-exclusive, so subtotal − discount + tax equals
  // the grand total the customer sees.
  const subtotal = money(sum(calculated.map((l) => l.unitPrice.times(l.quantity))));
  const totalDiscount = money(sum(calculated.map((l) => l.discountAmount)));
  const netSubtotal = money(sum(calculated.map((l) => l.lineSubtotal)));
  const taxTotal = money(sum(calculated.map((l) => l.taxAmount)));
  const grandTotal = money(netSubtotal.plus(taxTotal));
  const marginAmount = money(sum(calculated.map((l) => l.marginAmount)));

  const totals = {
    subtotal,
    totalDiscount,
    netSubtotal,
    taxTotal,
    grandTotal,
    marginAmount,
    marginPercent: calcMarginPercent(marginAmount, netSubtotal),
  };

  // --- 7. Blended risk ---------------------------------------------------
  const risk = await assessRisk(
    calculated.map((l) => ({
      lineId: l.id,
      discountPercent: l.discountPercent,
      effectiveDiscountCeiling: l.effectiveDiscountCeiling,
      lineSubtotal: l.lineSubtotal,
    })),
    tx,
  );

  // --- 8. Approval requirement ------------------------------------------
  const approval = await resolveApprovalPlan(risk.blendedRiskScore, tx);

  // --- Persist ------------------------------------------------------------
  for (const line of calculated) {
    await tx.quotationLine.update({
      where: { id: line.id },
      data: {
        grossUnitPrice: line.grossUnitPrice,
        unitPrice: line.unitPrice,
        discountAmount: line.discountAmount,
        netUnitPrice: line.netUnitPrice,
        lineSubtotal: line.lineSubtotal,
        taxRate: line.taxRate,
        taxAmount: line.taxAmount,
        lineTotal: line.lineTotal,
        costPrice: line.costPrice,
        marginAmount: line.marginAmount,
        marginPercent: line.marginPercent,
        effectiveDiscountCeiling: line.effectiveDiscountCeiling,
        discountExcessPercent: line.discountExcessPercent,
      },
    });
  }

  await tx.quotation.update({
    where: { id: quotationId },
    data: {
      subtotal: totals.subtotal,
      totalDiscount: totals.totalDiscount,
      taxTotal: totals.taxTotal,
      grandTotal: totals.grandTotal,
      marginAmount: totals.marginAmount,
      marginPercent: totals.marginPercent,
      blendedRiskScore: risk.blendedRiskScore,
      approvalRequired: approval.approvalRequired,
    },
  });

  return { lines: calculated, totals, risk, approval };
}
