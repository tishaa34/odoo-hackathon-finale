import { describe, it, expect } from "vitest";
import {
  calculateLineTotal,
  calculateQuoteTotals,
  calculateDiscountRisk,
  validateAllocation,
} from "./calculations";
const laptop = {
  quantity: 2,
  unitPrice: 1200,
  costPrice: 800,
  discountPercent: 12,
  taxRate: 10,
  effectiveDiscountCeiling: 15,
};
const service = {
  quantity: 1,
  unitPrice: 450,
  costPrice: 200,
  discountPercent: 18,
  taxRate: 10,
  effectiveDiscountCeiling: 10,
};
describe("quotation preview calculations", () => {
  it("applies line discounts before tax and computes margin excluding tax", () => {
    expect(calculateLineTotal(laptop)).toEqual({
      subtotal: 2400,
      discount: 288,
      net: 2112,
      tax: 211.2,
      total: 2323.2,
      margin: 512,
    });
  });
  it("sums rounded lines without treating the quote as one discount", () => {
    expect(calculateQuoteTotals([laptop, service])).toEqual({
      subtotal: 2850,
      discount: 369,
      net: 2481,
      tax: 248.1,
      total: 2729.1,
      margin: 681,
      marginPercent: 27.45,
    });
  });
  it("handles free and empty quotations without NaN", () => {
    expect(calculateQuoteTotals([]).marginPercent).toBe(0);
    expect(
      calculateQuoteTotals([{ ...service, discountPercent: 100 }])
        .marginPercent,
    ).toBe(0);
  });
  it("rounds fractional cents once per line", () => {
    expect(
      calculateLineTotal({
        ...laptop,
        unitPrice: 0.05,
        quantity: 1,
        discountPercent: 10,
        taxRate: 0,
      }).discount,
    ).toBe(0.01);
  });
  it("uses the supplied factors for weighted, peak, and breadth risk", () => {
    const factors = {
      weightedExcessFactor: 2,
      peakExcessFactor: 1,
      breadthFactor: 0.1,
    };
    expect(calculateDiscountRisk([laptop], factors)).toBe(0);
    expect(calculateDiscountRisk([laptop, service], factors)).toBe(15.38);
  });
  it("caps risk at 100", () =>
    expect(
      calculateDiscountRisk([{ ...service, discountPercent: 99 }], {
        weightedExcessFactor: 10,
        peakExcessFactor: 10,
        breadthFactor: 1,
      }),
    ).toBe(100));
});
describe("warehouse allocation", () => {
  const stock = { warehouseId: "main", productId: "laptop", available: 18 };
  it("rejects aggregate over-allocation across duplicate rows", () =>
    expect(
      validateAllocation([
        { ...stock, quantity: 12 },
        { ...stock, quantity: 7 },
      ]),
    ).toContain("exceeds"));
  it("keeps variant stock separate", () =>
    expect(
      validateAllocation([
        { ...stock, productVariantId: "blue", quantity: 18 },
        { ...stock, productVariantId: "black", quantity: 18 },
      ]),
    ).toBeNull());
  it("rejects fractional and negative units", () => {
    expect(validateAllocation([{ ...stock, quantity: 1.5 }])).toContain(
      "whole",
    );
    expect(validateAllocation([{ ...stock, quantity: -1 }])).toContain(
      "non-negative",
    );
  });
});
