import { describe, expect, it } from "vitest";
import { analyticsRows } from "./analytics";
import type { SalesReport } from "@/types";
const report: SalesReport = {
  totals: {
    quotationCount: 10,
    totalPipelineValue: 1000,
    wonValue: 500,
    conversionRatePercent: 50,
  },
  byStatus: [
    { status: "CONFIRMED", count: 5, value: 500 },
    { status: "DRAFT", count: 2, value: 200 },
    { status: "PENDING_APPROVAL", count: 2, value: 200 },
    { status: "REJECTED", count: 1, value: 100 },
  ],
  bySalesRep: [
    { salesRepId: "rep", name: "Priya", quotations: 10, won: 5, wonValue: 500 },
  ],
};
describe("analytics views", () => {
  it("groups won, open, and closed without losing quotations", () =>
    expect(analyticsRows(report, "conversion")).toEqual([
      { name: "Won", count: 5 },
      { name: "Open", count: 4 },
      { name: "Closed", count: 1 },
    ]));
  it("limits approval analytics to review states", () =>
    expect(analyticsRows(report, "approvals")).toEqual([
      { name: "Pending Approval", count: 2 },
      { name: "Rejected", count: 1 },
    ]));
  it("changes grouping to sales representatives", () =>
    expect(analyticsRows(report, "team")).toEqual([
      { name: "Priya", count: 10 },
    ]));
});
