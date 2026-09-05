import type { SalesReport } from "@/types";
import { label } from "./utils";
export const analyticsViews = {
  pipeline: "Pipeline by stage",
  approvals: "Approval status",
  team: "Quotations by sales representative",
  conversion: "Won vs. open vs. closed",
} as const;
export type AnalyticsView = keyof typeof analyticsViews;
export function analyticsRows(
  report: SalesReport,
  view: AnalyticsView,
): { name: string; count: number }[] {
  if (view === "team")
    return report.bySalesRep.map((rep) => ({
      name: rep.name,
      count: rep.quotations,
    }));
  if (view === "approvals")
    return report.byStatus
      .filter((row) =>
        [
          "PENDING_APPROVAL",
          "APPROVED",
          "RETURNED_FOR_REVISION",
          "REJECTED",
        ].includes(row.status),
      )
      .map((row) => ({ name: label(row.status), count: row.count }));
  if (view === "conversion") {
    const groups = { Won: 0, Open: 0, Closed: 0 };
    for (const row of report.byStatus) {
      const group =
        row.status === "CONFIRMED"
          ? "Won"
          : ["REJECTED", "CANCELLED", "EXPIRED"].includes(row.status)
            ? "Closed"
            : "Open";
      groups[group] += row.count;
    }
    return Object.entries(groups).map(([name, count]) => ({ name, count }));
  }
  return report.byStatus.map((row) => ({
    name: label(row.status),
    count: row.count,
  }));
}
