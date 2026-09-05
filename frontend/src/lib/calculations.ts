import type { Decimal } from "@/types";
export interface CalculationLine {
  quantity: number;
  unitPrice: Decimal;
  costPrice: Decimal;
  discountPercent: Decimal;
  taxRate: Decimal;
  effectiveDiscountCeiling: Decimal;
}
export const roundMoney = (v: number) =>
  (Math.sign(v) * Math.round((Math.abs(v) + Number.EPSILON) * 100)) / 100;
export function calculateLineTotal(line: CalculationLine) {
  const subtotal = roundMoney(Number(line.unitPrice) * line.quantity);
  const discount = roundMoney((subtotal * Number(line.discountPercent)) / 100);
  const net = roundMoney(subtotal - discount);
  const tax = roundMoney((net * Number(line.taxRate)) / 100);
  return {
    subtotal,
    discount,
    net,
    tax,
    total: roundMoney(net + tax),
    margin: roundMoney(net - Number(line.costPrice) * line.quantity),
  };
}
export function calculateMargin(margin: number, net: number) {
  return net === 0 ? 0 : roundMoney((margin / net) * 100);
}
export function calculateQuoteTotals(lines: CalculationLine[]) {
  const totals = lines.reduce(
    (s, l) => {
      const v = calculateLineTotal(l);
      return {
        subtotal: s.subtotal + v.subtotal,
        discount: s.discount + v.discount,
        net: s.net + v.net,
        tax: s.tax + v.tax,
        total: s.total + v.total,
        margin: s.margin + v.margin,
      };
    },
    { subtotal: 0, discount: 0, net: 0, tax: 0, total: 0, margin: 0 },
  );
  return {
    ...(Object.fromEntries(
      Object.entries(totals).map(([k, v]) => [k, roundMoney(v)]),
    ) as typeof totals),
    marginPercent: calculateMargin(totals.margin, totals.net),
  };
}
export function calculateDiscountRisk(
  lines: CalculationLine[],
  factors: {
    weightedExcessFactor: Decimal;
    peakExcessFactor: Decimal;
    breadthFactor: Decimal;
  },
) {
  const net = lines.reduce((s, l) => s + calculateLineTotal(l).net, 0);
  const excesses = lines.map((l) =>
    Math.max(0, Number(l.discountPercent) - Number(l.effectiveDiscountCeiling)),
  );
  const weighted = lines.reduce(
    (s, l, i) =>
      s + excesses[i] * (net > 0 ? calculateLineTotal(l).net / net : 0),
    0,
  );
  const peak = Math.max(0, ...excesses);
  const count = excesses.filter((v) => v > 0).length;
  return roundMoney(
    Math.min(
      100,
      weighted * Number(factors.weightedExcessFactor) +
        peak * Number(factors.peakExcessFactor) +
        (lines.length ? (count / lines.length) * 100 : 0) *
          Number(factors.breadthFactor),
    ),
  );
}
export function validateAllocation(
  rows: {
    warehouseId: string;
    productId: string;
    productVariantId?: string | null;
    quantity: number;
    available: number;
  }[],
) {
  const allocated = new Map<string, number>();
  for (const row of rows) {
    if (!Number.isInteger(row.quantity) || row.quantity < 0)
      return "Allocation must be a non-negative whole number.";
    const key = `${row.warehouseId}:${row.productId}:${row.productVariantId ?? ""}`;
    const sum = (allocated.get(key) ?? 0) + row.quantity;
    allocated.set(key, sum);
    if (sum > row.available)
      return "Total allocated quantity exceeds available stock.";
  }
  return null;
}
