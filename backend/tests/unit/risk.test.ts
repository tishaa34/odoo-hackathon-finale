import { describe, expect, it } from 'vitest';
import { calculateBlendedRisk, type RiskFactors, type RiskLineInput } from '../../src/modules/quotations/risk.service';
import { dec } from '../../src/common/utils/money';

/**
 * The risk engine is pure, so it is tested directly with explicit factors
 * rather than through the database. That keeps the assertions about the
 * ALGORITHM, not about the seeded configuration.
 */
const FACTORS: RiskFactors = {
  weightedExcessFactor: dec('2.5'),
  peakExcessFactor: dec('1.0'),
  breadthFactor: dec('0.2'),
};

function line(discount: number, ceiling: number, subtotal: number): RiskLineInput {
  return { discountPercent: discount, effectiveDiscountCeiling: ceiling, lineSubtotal: subtotal };
}

describe('blended discount risk', () => {
  it('scores exactly zero when every line is within its ceiling', () => {
    const result = calculateBlendedRisk([line(10, 15, 1000), line(5, 10, 500)], FACTORS);

    expect(result.blendedRiskScore.toFixed(2)).toBe('0.00');
    expect(result.violationCount).toBe(0);
    expect(result.components.weightedExcess.toFixed(2)).toBe('0.00');
    expect(result.components.peakExcess.toFixed(2)).toBe('0.00');
    expect(result.components.breadthRatio.toFixed(2)).toBe('0.00');
  });

  it('scores zero for a line sitting exactly on its ceiling', () => {
    // A discount equal to the ceiling is compliant, not a breach.
    const result = calculateBlendedRisk([line(15, 15, 1000)], FACTORS);
    expect(result.blendedRiskScore.toFixed(2)).toBe('0.00');
    expect(result.violationCount).toBe(0);
  });

  it('reproduces the documented worked example', () => {
    // Hardware 12% against a 15% ceiling: compliant.
    // Services 18% against a 10% ceiling: 8 points of excess.
    const result = calculateBlendedRisk([line(12, 15, 2112), line(18, 10, 410)], FACTORS);

    // weightedExcess = 8 * (410 / 2522) = 1.3006...
    expect(result.components.weightedExcess.toFixed(2)).toBe('1.30');
    expect(result.components.peakExcess.toFixed(2)).toBe('8.00');
    expect(result.components.breadthRatio.toFixed(2)).toBe('50.00');

    // 2.5(1.3006) + 1.0(8) + 0.2(50) = 21.25
    expect(result.blendedRiskScore.toFixed(2)).toBe('21.25');
    expect(result.violationCount).toBe(1);
  });

  it('accumulates many small violations into meaningful risk', () => {
    // Four lines each only 2 points over. No single breach is alarming, but
    // the pattern is — this is the "blended" requirement.
    const small = calculateBlendedRisk(
      [line(12, 10, 1000), line(12, 10, 1000), line(12, 10, 1000), line(12, 10, 1000)],
      FACTORS,
    );

    // breadth is 100% because every line is in breach.
    expect(small.components.breadthRatio.toFixed(2)).toBe('100.00');
    expect(small.violationCount).toBe(4);
    // 2.5(2) + 1.0(2) + 0.2(100) = 27
    expect(small.blendedRiskScore.toFixed(2)).toBe('27.00');

    // A single identical breach on one of four lines scores far lower,
    // which is the behaviour the requirement asks for.
    const isolated = calculateBlendedRisk(
      [line(12, 10, 1000), line(0, 10, 1000), line(0, 10, 1000), line(0, 10, 1000)],
      FACTORS,
    );
    expect(isolated.blendedRiskScore.lessThan(small.blendedRiskScore)).toBe(true);
  });

  it('keeps a severe breach on a small line visible on a large quotation', () => {
    // Value weighting alone would bury this: the breaching line is 1% of value.
    const result = calculateBlendedRisk([line(0, 15, 99_000), line(50, 10, 1000)], FACTORS);

    expect(result.components.weightedExcess.lessThan(1)).toBe(true);
    // The peak component keeps it on the radar regardless.
    expect(result.components.peakExcess.toFixed(2)).toBe('40.00');
    expect(result.blendedRiskScore.greaterThan(40)).toBe(true);
  });

  it('clamps the score to the documented 0..100 range', () => {
    const result = calculateBlendedRisk([line(100, 0, 5000), line(100, 0, 5000)], FACTORS);
    expect(result.blendedRiskScore.lessThanOrEqualTo(100)).toBe(true);
    expect(result.blendedRiskScore.toFixed(2)).toBe('100.00');
  });

  it('handles a zero-value quotation without dividing by zero', () => {
    // Every line fully discounted: net value is 0, so weights are undefined.
    const result = calculateBlendedRisk([line(100, 10, 0), line(100, 10, 0)], FACTORS);

    expect(result.blendedRiskScore.isNaN()).toBe(false);
    expect(result.blendedRiskScore.isFinite()).toBe(true);
    // Weighted excess collapses to 0, but peak and breadth still register.
    expect(result.components.weightedExcess.toFixed(2)).toBe('0.00');
    expect(result.components.peakExcess.toFixed(2)).toBe('90.00');
  });

  it('returns a zero score for a quotation with no lines', () => {
    const result = calculateBlendedRisk([], FACTORS);
    expect(result.blendedRiskScore.toFixed(2)).toBe('0.00');
    expect(result.lineCount).toBe(0);
  });

  it('reports the factors it used so a score can be reproduced', () => {
    const result = calculateBlendedRisk([line(20, 10, 100)], FACTORS);
    expect(result.factors.weightedExcessFactor.toFixed(2)).toBe('2.50');
    expect(result.factors.peakExcessFactor.toFixed(2)).toBe('1.00');
    expect(result.factors.breadthFactor.toFixed(2)).toBe('0.20');
  });

  it('rises monotonically as a discount deepens', () => {
    const scores = [12, 15, 20, 30, 40].map((d) =>
      calculateBlendedRisk([line(d, 10, 1000)], FACTORS).blendedRiskScore,
    );

    for (let i = 1; i < scores.length; i += 1) {
      expect(scores[i]!.greaterThan(scores[i - 1]!)).toBe(true);
    }
  });
});
