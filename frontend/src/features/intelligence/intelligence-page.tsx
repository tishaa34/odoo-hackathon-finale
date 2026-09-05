import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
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
  Notice,
  PageHeader,
  Panel,
  QueryState,
  Stat,
  Empty,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { date, label, money } from "@/lib/utils";
export default function IntelligencePage() {
  const location = useLocation();
  return location.pathname === "/reports" ? <Reports /> : <Health />;
}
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
  const refresh = useAction(dealHealthApi.refresh, "Deal health refreshed");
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
            Refresh health
          </Button>
        }
      />
      <QueryState query={alerts}>
        {(items) => (
          <>
            <div className="stats">
              <Stat
                title="Stalled deals"
                value={
                  items.filter(
                    (a) => a.type === "STALLED_DEAL" && a.status === "OPEN",
                  ).length
                }
                note="Open inactivity alerts"
              />
              <Stat
                title="Discount anomalies"
                value={
                  items.filter(
                    (a) => a.type === "DISCOUNT_ANOMALY" && a.status === "OPEN",
                  ).length
                }
                note="Discounts flagged by the service"
              />
              <Stat
                title="Delivery slippage"
                value={
                  items.filter(
                    (a) =>
                      a.type === "DELIVERY_SLIPPAGE" && a.status === "OPEN",
                  ).length
                }
                note="Open delivery alerts"
              />
            </div>
            <Panel title="Alerts & exceptions">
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
      <Panel title="Deal health overview">
        <QueryState query={health}>
          {(items) => (
            <DataTable
              data={items}
              columns={[
                {
                  accessorFn: (h) => h.quotation.quotationNumber,
                  header: "Deal",
                  cell: ({ row }) => (
                    <Link
                      className="text-link"
                      to={`/quotations/${row.original.quotationId}`}
                    >
                      {row.original.quotation.quotationNumber}
                    </Link>
                  ),
                },
                {
                  accessorFn: (h) =>
                    h.quotation.customer.companyName ||
                    h.quotation.customer.name,
                  header: "Customer",
                },
                {
                  accessorKey: "healthStatus",
                  header: "Health",
                  cell: ({ row }) => (
                    <Badge value={row.original.healthStatus} />
                  ),
                },
                { accessorKey: "daysStalled", header: "Days stalled" },
                { accessorKey: "healthScore", header: "Risk score" },
                {
                  accessorKey: "updatedAt",
                  header: "Updated",
                  cell: ({ row }) => date(row.original.updatedAt),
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
          <>
            <Button
              variant="outline"
              disabled
              title="PDF export is not available in this workspace"
            >
              Export PDF
            </Button>
            <Button
              variant="outline"
              disabled
              title="XLS export is not available in this workspace"
            >
              Export XLS
            </Button>
          </>
        }
      />
      <Panel>
        <div className="report-filters padded">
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
            </>
          )}
        </QueryState>
      )}
      <Notice>
        PDF/XLS exports, average approval time, and top upsell attribution are
        not available in this workspace yet. Revenue uses the service's
        consolidated reporting currency convention.
      </Notice>
    </>
  );
}
