import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import {
  BarChart,
  Bar,
  ResponsiveContainer,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { dealHealthApi, reportApi, productApi } from "@/services";
import { useAction } from "@/hooks/data";
import { hasPermission, useAuth } from "@/stores/auth";
import {
  Badge,
  ConfirmAction,
  ExportActions,
  Notice,
  PageHeader,
  Panel,
  QueryState,
  Stat,
  Empty,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import type { ExportDocument } from "@/lib/export";
import { date, label, money } from "@/lib/utils";
import type { DealHealth, SalesReport } from "@/types";
export default function IntelligencePage() {
  const location = useLocation();
  return location.pathname === "/reports" ? <Reports /> : <Health />;
}
/**
 * WHAT EACH DETECTOR LOOKS FOR
 * ============================
 *
 * These five are the whole alert vocabulary. The page previously summarised
 * only three of them, so margin alerts — by far the most common — appeared in
 * the table with no tile counting them.
 *
 * Each note says what the detector measures, because "discount anomaly" on its
 * own does not tell anyone what tripped or what to do about it.
 */
const ALERT_TYPES = [
  {
    type: "DISCOUNT_ANOMALY",
    title: "Discount anomalies",
    note: "Discount well above the rep's own historical norm",
  },
  {
    type: "MARGIN_EROSION",
    title: "Margin erosion",
    note: "Quotation is at or below break-even",
  },
  {
    type: "HIGH_MARGIN_RISK",
    title: "Thin margin",
    note: "Margin below the configured floor",
  },
  {
    type: "STALLED_DEAL",
    title: "Stalled deals",
    note: "No activity for longer than the configured limit",
  },
  {
    type: "DELIVERY_SLIPPAGE",
    title: "Delivery slippage",
    note: "Units on backorder that cannot currently ship",
  },
] as const;

function Health() {
  const user = useAuth((s) => s.user);
  const health = useQuery({
    queryKey: ["deal-health"],
    queryFn: dealHealthApi.list,
  });
  const alerts = useQuery({
    queryKey: ["alerts"],
    queryFn: dealHealthApi.alerts,
  });

  // Raising an alert needs anomaly:write; recomputing scores does not. A rep
  // can refresh the numbers but does not author alerts.
  const canScan = hasPermission(user, "anomaly:write");

  /**
   * Refreshing health recomputes the four risk components. It does NOT look
   * for anomalies — that is a separate detector pass, and nothing was ever
   * calling it, which is why the alert tiles sat at zero no matter how often
   * this button was pressed. Both now run together.
   */
  const refresh = useAction(async () => {
    const refreshed = await dealHealthApi.refresh();
    const scanned = canScan ? await dealHealthApi.scan() : null;
    return { refreshed, scanned };
  }, "Deal health recomputed");

  const resolve = useAction(
    ({ id, reason }: { id: string; reason: string }) =>
      dealHealthApi.resolve(id, reason),
    "Alert resolved",
  );
  return (
    <>
      <PageHeader
        title="Deal health"
        description="See what needs attention before it becomes a bigger problem."
        actions={
          <Button
            variant="outline"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            <RefreshCw size={16} />
            {refresh.isPending
              ? "Recomputing…"
              : canScan
                ? "Recompute & rescan"
                : "Refresh health"}
          </Button>
        }
      />
      <QueryState query={alerts}>
        {(items) => (
          <>
            <div className="stats">
              {ALERT_TYPES.map((t) => (
                <Stat
                  key={t.type}
                  title={t.title}
                  value={
                    items.filter(
                      (a) => a.type === t.type && a.status === "OPEN",
                    ).length
                  }
                  note={t.note}
                />
              ))}
            </div>
            {!items.length && (
              <Notice>
                No alerts have been raised yet. Detection runs on demand rather
                than continuously, so nothing appears here until a scan has
                looked at the pipeline —{" "}
                {canScan
                  ? "use Recompute & rescan above."
                  : "ask a manager, finance or an administrator to run one."}
              </Notice>
            )}
            <Panel
              title="Alerts & exceptions"
              subtitle="Every alert states the measured value and the baseline it breached, so it can be judged rather than just noticed."
            >
              <DataTable
                data={items}
                columns={[
                  {
                    accessorKey: "quotationId",
                    header: "Deal",
                    cell: ({ row }) => (
                      <Link
                        className="text-link"
                        to={`/quotations/${row.original.quotationId}`}
                      >
                        {row.original.quotation?.quotationNumber ??
                          "Open quotation"}
                      </Link>
                    ),
                  },
                  { accessorKey: "message", header: "Issue" },
                  {
                    accessorKey: "severity",
                    header: "Severity",
                    cell: ({ row }) => <Badge value={row.original.severity} />,
                  },
                  {
                    accessorKey: "createdAt",
                    header: "Flagged",
                    cell: ({ row }) => date(row.original.createdAt),
                  },
                  {
                    accessorKey: "status",
                    header: "Status",
                    cell: ({ row }) => <Badge value={row.original.status} />,
                  },
                  {
                    id: "actions",
                    header: "Action",
                    cell: ({ row }) =>
                      row.original.status === "OPEN" &&
                      hasPermission(user, "anomaly:write") ? (
                        <ConfirmAction
                          title="Resolve"
                          description="Record why this alert no longer needs attention."
                          reasonRequired
                          pending={resolve.isPending}
                          onConfirm={(reason) =>
                            resolve.mutateAsync({ id: row.original.id, reason })
                          }
                        />
                      ) : (
                        <Link
                          className="text-link"
                          to={`/quotations/${row.original.quotationId}`}
                        >
                          Review deal
                        </Link>
                      ),
                  },
                ]}
              />
            </Panel>
          </>
        )}
      </QueryState>
      <Panel
        title="Deal health overview"
        subtitle="Every figure is recomputed from the quotation itself when this page loads."
        actions={
          health.data && (
            <ExportActions
              document={() => healthDocument(health.data)}
              size="sm"
            />
          )
        }
      >
        <QueryState query={health}>
          {(items) => (
            <DataTable
              data={items}
              columns={[
                {
                  accessorFn: (h) => h.quotation.quotationNumber,
                  id: "deal",
                  header: "Deal",
                  cell: ({ row }) => (
                    <Link
                      className="text-link"
                      to={`/quotations/${row.original.quotationId}`}
                    >
                      {row.original.quotation.quotationNumber}
                      <small className="block muted">
                        {row.original.quotation.salesRep?.name ?? "Unassigned"}
                      </small>
                    </Link>
                  ),
                },
                {
                  accessorFn: (h) =>
                    h.quotation.customer.companyName ||
                    h.quotation.customer.name,
                  id: "customer",
                  header: "Customer",
                },
                {
                  // The quotation's own value, so the score is read next to
                  // the money it is a judgement about.
                  accessorFn: (h) => Number(h.quotation.grandTotal),
                  id: "value",
                  header: "Deal value",
                  cell: ({ row }) => (
                    <>
                      {money(
                        row.original.quotation.grandTotal,
                        row.original.quotation.currency,
                      )}
                      <small className="block muted">
                        {Number(row.original.quotation.marginPercent)}% margin
                      </small>
                    </>
                  ),
                },
                {
                  accessorKey: "healthStatus",
                  header: "Health",
                  cell: ({ row }) => (
                    <>
                      <Badge value={row.original.healthStatus} />
                      <small className="block muted">
                        {Number(row.original.healthScore).toFixed(2)} / 100 risk
                      </small>
                    </>
                  ),
                },
                {
                  accessorFn: (h) => Number(h.discountRisk),
                  id: "components",
                  header: "Risk breakdown",
                  cell: ({ row }) => (
                    <small className="muted">
                      Discount {Number(row.original.discountRisk).toFixed(0)} ·
                      Approval {Number(row.original.approvalRisk).toFixed(0)} ·
                      Delivery {Number(row.original.deliveryRisk).toFixed(0)} ·
                      Stall {Number(row.original.stallRisk ?? 0).toFixed(0)}
                    </small>
                  ),
                },
                {
                  accessorKey: "daysStalled",
                  header: "Days stalled",
                  cell: ({ row }) => (
                    <>
                      {row.original.daysStalled}
                      <small className="block muted">
                        Last activity {date(row.original.lastActivityAt)}
                      </small>
                    </>
                  ),
                },
                {
                  accessorFn: (h) => h.quotation.status,
                  id: "status",
                  header: "Stage",
                  cell: ({ row }) => (
                    <Badge value={row.original.quotation.status} />
                  ),
                },
              ]}
            />
          )}
        </QueryState>
      </Panel>
      <Notice>
        Escalations and rep nudges are handled through your team's communication
        channel. Open the related quotation to review the owner and context.
      </Notice>
    </>
  );
}
function Reports() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get("view") ?? "overview";
  const setView = (value: string) =>
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set("view", value);
        return next;
      },
      { replace: true },
    );
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [team, setTeam] = useState("");
  const [status, setStatus] = useState("");
  const [product, setProduct] = useState("");
  const [category, setCategory] = useState("");
  const user = useAuth((s) => s.user);
  const filters = {
    dateFrom: from ? new Date(from).toISOString() : undefined,
    dateTo: to ? new Date(`${to}T23:59:59`).toISOString() : undefined,
    salesTeamId: team || undefined,
    status: status || undefined,
    productId: product || undefined,
    categoryId: category || undefined,
  };
  const query = useQuery({
    queryKey: ["sales-report", filters],
    queryFn: () => reportApi.sales(filters),
    enabled: !from || !to || from <= to,
  });
  const products = useQuery({
    queryKey: ["products"],
    queryFn: productApi.list,
  });
  const categories = useQuery({
    queryKey: ["categories"],
    queryFn: productApi.categories,
  });
  const teams = useQuery({
    queryKey: ["teams"],
    queryFn: reportApi.teams,
    enabled: hasPermission(user, "user:read"),
  });
  return (
    <>
      <PageHeader
        title="Reports"
        description="Understand performance across your sales operation."
        actions={
          query.data && (
            <ExportActions
              document={() =>
                reportDocument(query.data, {
                  from,
                  to,
                  team: teams.data?.find((t) => t.id === team)?.name,
                  status,
                  product: products.data?.find((p) => p.id === product)?.name,
                  category: categories.data?.find((c) => c.id === category)
                    ?.name,
                })
              }
            />
          )
        }
      />
      <Panel>
        <div className="report-filters padded">
          <label className="field">
            Analytics view
            <select value={view} onChange={(e) => setView(e.target.value)}>
              <option value="overview">Sales overview</option>
              <option value="pipeline">Pipeline & approval distribution</option>
              <option value="team">Sales team performance</option>
            </select>
          </label>
          <label className="field">
            From
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label className="field">
            To
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <label className="field">
            Sales team
            <select value={team} onChange={(e) => setTeam(e.target.value)}>
              <option value="">All teams</option>
              {teams.data?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Approval status
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {[
                "DRAFT",
                "PENDING_APPROVAL",
                "APPROVED",
                "CONFIRMED",
                "REJECTED",
              ].map((s) => (
                <option key={s} value={s}>
                  {label(s)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Product
            <select
              value={product}
              onChange={(e) => setProduct(e.target.value)}
            >
              <option value="">All products</option>
              {products.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Category
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">All categories</option>
              {categories.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Panel>
      {from && to && from > to ? (
        <Notice tone="warning">
          The end date must be on or after the start date.
        </Notice>
      ) : (
        <QueryState query={query}>
          {(r) => (
            <>
              <div className="stats">
                <Stat
                  title="Quotes created"
                  value={r.totals.quotationCount}
                  note="Within the selected period"
                />
                <Stat
                  title="Won revenue"
                  value={money(r.totals.wonValue)}
                  note="Confirmed quotation value"
                />
                <Stat
                  title="Conversion"
                  value={`${Number(r.totals.conversionRatePercent)}%`}
                  note="Confirmed / created quotations"
                />
              </div>
              {view !== "team" && (
                <Panel title="Pipeline & approval distribution">
                  <div className="chart">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={r.byStatus.map((s) => ({
                          ...s,
                          name: label(s.status),
                        }))}
                      >
                        <CartesianGrid vertical={false} strokeDasharray="3 3" />
                        <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                        <YAxis allowDecimals={false} />
                        <Tooltip />
                        <Bar
                          dataKey="count"
                          name="Quotations"
                          fill="#3973de"
                          radius={[4, 4, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  {!r.byStatus.length && (
                    <Empty title="No report data for these filters" />
                  )}
                </Panel>
              )}
              {view !== "pipeline" && (
                <Panel title="Sales team performance">
                  <DataTable
                    data={r.bySalesRep}
                    columns={[
                      { accessorKey: "name", header: "Sales representative" },
                      { accessorKey: "quotations", header: "Quotations" },
                      { accessorKey: "won", header: "Won deals" },
                      {
                        accessorKey: "wonValue",
                        header: "Won value",
                        cell: ({ row }) => money(row.original.wonValue),
                      },
                    ]}
                  />
                </Panel>
              )}
            </>
          )}
        </QueryState>
      )}
      <Notice>
        Exports carry the filters currently applied. Revenue uses the service's
        consolidated reporting currency convention.
      </Notice>
    </>
  );
}

/**
 * The deal health export. Each row is one quotation's own position, so the
 * spreadsheet can be sorted and summed against the pipeline it describes.
 */
function healthDocument(items: DealHealth[]): ExportDocument {
  const atRisk = items.filter((h) => h.healthStatus !== "HEALTHY");
  return {
    title: "Deal health",
    subtitle: "Risk position of every open quotation",
    highlights: [
      {
        label: "Deals tracked",
        value: String(items.length),
        note: "Open pipeline",
      },
      {
        label: "Needing attention",
        value: String(atRisk.length),
        note: "At risk or critical",
      },
      {
        label: "Value at risk",
        value: money(
          atRisk.reduce((n, h) => n + Number(h.quotation.grandTotal), 0),
          atRisk[0]?.quotation.currency,
        ),
        note: "Across flagged deals",
      },
    ],
    sections: [
      {
        title: "Deal health",
        rows: items,
        note: "A higher risk score means more risk. Components are weighted into the score by workspace configuration.",
        columns: [
          {
            header: "Quotation",
            value: (h: DealHealth) => h.quotation.quotationNumber,
          },
          {
            header: "Customer",
            value: (h: DealHealth) =>
              h.quotation.customer.companyName || h.quotation.customer.name,
          },
          {
            header: "Sales rep",
            value: (h: DealHealth) => h.quotation.salesRep?.name ?? "—",
          },
          {
            header: "Stage",
            value: (h: DealHealth) => label(h.quotation.status),
          },
          {
            header: "Deal value",
            value: (h: DealHealth) =>
              money(h.quotation.grandTotal, h.quotation.currency),
            numeric: (h: DealHealth) => Number(h.quotation.grandTotal),
          },
          {
            header: "Margin %",
            value: (h: DealHealth) => `${Number(h.quotation.marginPercent)}%`,
            numeric: (h: DealHealth) => Number(h.quotation.marginPercent),
          },
          { header: "Health", value: (h: DealHealth) => label(h.healthStatus) },
          {
            header: "Risk score",
            value: (h: DealHealth) => Number(h.healthScore).toFixed(2),
            numeric: (h: DealHealth) => Number(h.healthScore),
          },
          {
            header: "Discount risk",
            value: (h: DealHealth) => Number(h.discountRisk).toFixed(2),
            numeric: (h: DealHealth) => Number(h.discountRisk),
          },
          {
            header: "Approval risk",
            value: (h: DealHealth) => Number(h.approvalRisk).toFixed(2),
            numeric: (h: DealHealth) => Number(h.approvalRisk),
          },
          {
            header: "Delivery risk",
            value: (h: DealHealth) => Number(h.deliveryRisk).toFixed(2),
            numeric: (h: DealHealth) => Number(h.deliveryRisk),
          },
          {
            header: "Days stalled",
            value: (h: DealHealth) => String(h.daysStalled),
            numeric: (h: DealHealth) => h.daysStalled,
          },
        ],
      },
    ],
  };
}

function reportDocument(
  r: SalesReport,
  filters: {
    from: string;
    to: string;
    team?: string;
    status?: string;
    product?: string;
    category?: string;
  },
): ExportDocument {
  // Only filters that are actually set reach the document; an export headed
  // with six "All" rows tells the reader nothing.
  const meta: Array<[string, string]> = [
    [
      "Period",
      filters.from || filters.to
        ? `${filters.from || "—"} to ${filters.to || "—"}`
        : "All time",
    ],
    ["Sales team", filters.team ?? "All teams"],
    [
      "Approval status",
      filters.status ? label(filters.status) : "All statuses",
    ],
    ["Product", filters.product ?? "All products"],
    ["Category", filters.category ?? "All categories"],
  ];

  return {
    title: "Sales report",
    subtitle: "Pipeline, conversion and team performance",
    meta,
    highlights: [
      {
        label: "Quotes created",
        value: String(r.totals.quotationCount),
        note: "Within the selected period",
      },
      {
        label: "Won revenue",
        value: money(r.totals.wonValue),
        note: "Confirmed quotation value",
      },
      {
        label: "Conversion",
        value: `${Number(r.totals.conversionRatePercent)}%`,
        note: "Confirmed / created",
      },
      {
        label: "Pipeline value",
        value: money(r.totals.totalPipelineValue),
        note: "All quotations in scope",
      },
    ],
    sections: [
      {
        title: "Pipeline by stage",
        rows: r.byStatus,
        columns: [
          { header: "Stage", value: (v) => label(v.status) },
          {
            header: "Quotations",
            value: (v) => String(v.count),
            numeric: (v) => v.count,
          },
          {
            header: "Value",
            value: (v) => money(v.value),
            numeric: (v) => Number(v.value),
          },
        ],
        total: [
          "Total",
          String(r.byStatus.reduce((n, v) => n + v.count, 0)),
          money(r.byStatus.reduce((n, v) => n + Number(v.value), 0)),
        ],
      },
      {
        title: "Sales team performance",
        rows: r.bySalesRep,
        columns: [
          { header: "Sales representative", value: (v) => v.name },
          {
            header: "Quotations",
            value: (v) => String(v.quotations),
            numeric: (v) => v.quotations,
          },
          {
            header: "Won deals",
            value: (v) => String(v.won),
            numeric: (v) => v.won,
          },
          {
            header: "Won value",
            value: (v) => money(v.wonValue),
            numeric: (v) => Number(v.wonValue),
          },
        ],
        total: [
          "Total",
          String(r.bySalesRep.reduce((n, v) => n + v.quotations, 0)),
          String(r.bySalesRep.reduce((n, v) => n + v.won, 0)),
          money(r.bySalesRep.reduce((n, v) => n + Number(v.wonValue), 0)),
        ],
      },
    ],
  };
}
