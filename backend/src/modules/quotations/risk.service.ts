import { ConfigKey, getConfigNumbers } from '../../config/system-config.service';
import { dec, max as decMax, percent, safeRatio, score, sum, ZERO, type Decimal } from '../../common/utils/money';
import type { TxClient } from '../../database/prisma';

/**
 * BLENDED DISCOUNT RISK
 * =====================
 *
 * The problem statement asks for a "blended" score: many small violations
 * spread across a quotation must be able to add up to real risk, while one
 * severe breach on a small line must not be diluted into nothing by a large
 * quotation total. A single weighted average does one of those but not both,
 * so the score is the sum of three explicitly named components.
 *
 * Per line i:
 *     excess_i = max(0, discount_percent_i - effective_ceiling_i)   [pct points]
 *     weight_i = line_net_value_i / quotation_net_value             [0..1]
 *
 * Components:
 *     A. weightedExcess = Σ (excess_i × weight_i)
 *        Value-weighted average breach. Expresses how much of the money on
 *        this quotation is being discounted beyond policy.
 *
 *     B. peakExcess = max(excess_i)
 *        The worst single line. Ensures a 40-point breach on a small line is
 *        still visible on a large quotation.
 *
 *     C. breadthRatio = (violating lines / total lines) × 100
 *        How widespread the breaching is. This is the component that makes
 *        several individually minor violations accumulate.
 *
 * Score:
 *     raw   = (A × weightedExcessFactor)
 *           + (B × peakExcessFactor)
 *           + (C × breadthFactor)
 *     score = clamp(raw, 0, 100)
 *
 * The three factors are stored in system_config
 * (risk.weighted_excess_factor, risk.peak_excess_factor, risk.breadth_factor)
 * and are returned in the breakdown, so a score can always be explained and
 * reproduced. With no violations every component is zero and the score is
 * exactly 0, which is the value the approval rules treat as "no approval
 * required".
 *
 * The function is pure: it takes already-calculated line values and returns a
 * score plus its breakdown. It performs no database writes and no I/O beyond
 * reading configuration, which makes it directly unit testable.
 */
export interface RiskLineInput {
  /** Identifier echoed back in the breakdown; useful for the UI. */
  lineId?: string;
  discountPercent: Decimal | number | string;
  effectiveDiscountCeiling: Decimal | number | string;
  /** Net line value excluding tax, used for value weighting. */
  lineSubtotal: Decimal | number | string;
}

export interface RiskLineBreakdown {
  lineId: string | null;
  discountPercent: Decimal;
  effectiveDiscountCeiling: Decimal;
  excessPercent: Decimal;
  weight: Decimal;
  weightedExcess: Decimal;
  inBreach: boolean;
}

export interface RiskFactors {
  weightedExcessFactor: Decimal;
  peakExcessFactor: Decimal;
  breadthFactor: Decimal;
}

export interface RiskAssessment {
  blendedRiskScore: Decimal;
  components: {
    weightedExcess: Decimal;
    peakExcess: Decimal;
    breadthRatio: Decimal;
  };
  factors: RiskFactors;
  violationCount: number;
  lineCount: number;
  quotationNetValue: Decimal;
  lines: RiskLineBreakdown[];
}

export async function loadRiskFactors(tx?: TxClient): Promise<RiskFactors> {
  const cfg = await getConfigNumbers(
    [ConfigKey.RISK_WEIGHTED_EXCESS_FACTOR, ConfigKey.RISK_PEAK_EXCESS_FACTOR, ConfigKey.RISK_BREADTH_FACTOR],
    tx,
  );
  return {
    weightedExcessFactor: cfg[ConfigKey.RISK_WEIGHTED_EXCESS_FACTOR]!,
    peakExcessFactor: cfg[ConfigKey.RISK_PEAK_EXCESS_FACTOR]!,
    breadthFactor: cfg[ConfigKey.RISK_BREADTH_FACTOR]!,
  };
}

/** Pure calculation. Exported separately so tests can supply explicit factors. */
export function calculateBlendedRisk(lines: RiskLineInput[], factors: RiskFactors): RiskAssessment {
  const quotationNetValue = sum(lines.map((l) => l.lineSubtotal));

  const breakdown: RiskLineBreakdown[] = lines.map((line) => {
    const discountPercent = dec(line.discountPercent);
    const ceiling = dec(line.effectiveDiscountCeiling);
    const excess = decMax(ZERO, discountPercent.minus(ceiling));
    // safeRatio returns 0 when the quotation has no net value, so a fully
    // discounted quotation cannot produce NaN.
    const weight = safeRatio(line.lineSubtotal, quotationNetValue);

    return {
      lineId: line.lineId ?? null,
      discountPercent,
      effectiveDiscountCeiling: ceiling,
      excessPercent: percent(excess),
      weight,
      weightedExcess: excess.times(weight),
      inBreach: excess.greaterThan(0),
    };
  });

  const violations = breakdown.filter((l) => l.inBreach);

  const weightedExcess = sum(breakdown.map((l) => l.weightedExcess));
  const peakExcess = breakdown.reduce<Decimal>((acc, l) => decMax(acc, l.excessPercent), ZERO);
  const breadthRatio =
    breakdown.length === 0 ? ZERO : safeRatio(violations.length, breakdown.length).times(100);

  const raw = weightedExcess
    .times(factors.weightedExcessFactor)
    .plus(peakExcess.times(factors.peakExcessFactor))
    .plus(breadthRatio.times(factors.breadthFactor));

  return {
    blendedRiskScore: score(raw),
    components: {
      weightedExcess: percent(weightedExcess),
      peakExcess: percent(peakExcess),
      breadthRatio: percent(breadthRatio),
    },
    factors,
    violationCount: violations.length,
    lineCount: breakdown.length,
    quotationNetValue,
    lines: breakdown,
  };
}

/** Convenience wrapper that loads the configured factors first. */
export async function assessRisk(lines: RiskLineInput[], tx?: TxClient): Promise<RiskAssessment> {
  return calculateBlendedRisk(lines, await loadRiskFactors(tx));
}
