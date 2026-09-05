import { useState } from "react";
import { CurrencySelect } from "@/components/currency-select";
import {
  analyticsRows,
  analyticsViews,
  type AnalyticsView,
} from "@/lib/analytics";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  Clock3,
  FileText,
  Plus,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import {
  BarChart,
  Bar,
  ResponsiveContainer,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { dashboardApi, quotationApi, reportApi } from "@/services";
import { useAuth, hasPermission } from "@/stores/auth";
import { useCurrency } from "@/stores/currency";

import {
  Badge,
  Empty,
  Notice,
  PageHeader,
  Panel,
  QueryState,
  Stat,
} from "@/components/shared";
import { Button } from "@/components/ui/button";
import { date, money } from "@/lib/utils";

export default function DashboardPage() {
  const [view, setView] = useState<AnalyticsView>("pipeline");
  const user = useAuth((s) => s.user);
  // Consolidation happens server-side, so the currency is part of the query
  // key: switching it refetches rather than re-formatting a number that is
  // still denominated in the old currency.
  const display = useCurrency((s) => s.display);
  const summary = useQuery({
    queryKey: ["dashboard", display],
    queryFn: () => dashboardApi.summary(display),
  });
  const activity = useQuery({
    queryKey: ["quotations"],
    queryFn: () => quotationApi.list(),
    enabled: hasPermission(user, "quotation:read"),
  });
  const sales = useQuery({
    queryKey: ["sales-report"],
    queryFn: () => reportApi.sales(),
  });
  return (
    <>
      <PageHeader
        title={`Welcome back, ${user?.name.split(" ")[0] ?? "there"}`}
        description="Here's what's happening across your sales operations."
        actions={
          <>
            <CurrencyPicker />
            {/* Same rule as the sidebar: the approval queue belongs to the
                roles that decide on it, not to the rep who submitted or to
                admin, who holds every permission by definition. */}
            {hasPermission(user, "approval:read") && user?.role !== "ADMIN" && (
              <Button variant="outline" asChild>
                <Link to="/approvals">
                  <ShieldCheck size={16} />
                  View approvals
                </Link>
              </Button>
            )}
            {hasPermission(user, "quotation:write") && (
              <Button asChild>
                <Link to="/quotations/new">
                  <Plus size={17} />
                  New quotation
                </Link>
              </Button>
            )}
          </>
        }
      />
      <QueryState query={summary}>
        {(s) => (
          <>
            {!s.conversion.converted && (
              <Notice tone="warning">
                Figures are shown as raw per-currency sums and have NOT been
                converted — no published exchange rate is available.{" "}
                {s.conversion.reason}
              </Notice>
            )}
            {s.conversion.converted &&
              s.conversion.unconvertible.length > 0 && (
                <Notice tone="warning">
                  {s.conversion.unconvertible.join(", ")} could not be converted
                  and {s.conversion.unconvertible.length > 1 ? "are" : "is"}{" "}
                  excluded from the totals below.
                </Notice>
              )}
            <div className="stats four">
              <Stat
                title="Pipeline value"
                value={money(s.pipeline.value, display)}
                note={`${s.pipeline.count} quotations in your pipeline`}
                to="/quotations"
                icon={<TrendingUp size={19} />}
              />
              <Stat
                title="Pending approvals"
                value={s.pendingApprovals}
                note="Ready for the next decision"
                to={
                  hasPermission(user, "approval:read") && user?.role !== "ADMIN"
                    ? "/approvals"
                    : undefined
                }
                icon={<ShieldCheck size={19} />}
              />
              <Stat
                title="Open quotations"
                value={
                  sales.data?.byStatus
                    .filter(
                      (v) =>
                        ![
                          "CONFIRMED",
                          "CANCELLED",
                          "REJECTED",
                          "EXPIRED",
                        ].includes(v.status),
                    )
                    .reduce((n, v) => n + v.count, 0) ?? "—"
                }
                note="Opportunities in progress"
                to="/quotations"
                icon={<FileText size={19} />}
              />
              <Stat
                title="Open deal alerts"
                value={s.openAnomalies}
                note="Review risks and exceptions"
                to={
                  hasPermission(user, "deal_health:read")
                    ? "/deal-health"
                    : undefined
                }
                icon={<Clock3 size={19} />}
              />
            </div>
            <div className="dashboard-grid">
              <Panel
                title={analyticsViews[view]}
                subtitle="Quotation counts across your sales workspace"
                actions={
                  <label className="inline-label">
                    Analytics view
                    <select
                      aria-label="Analytics view"
                      value={view}
                      onChange={(e) => setView(e.target.value as AnalyticsView)}
                    >
                      {Object.entries(analyticsViews).map(([value, title]) => (
                        <option key={value} value={value}>
                          {title}
                        </option>
                      ))}
                    </select>
                  </label>
                }
              >
                <QueryState query={sales}>
                  {(r) =>
                    analyticsRows(r, view).some((row) => row.count > 0) ? (
                      <div className="chart">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            data={analyticsRows(r, view)}
                            margin={{
                              top: 20,
                              right: 20,
                              left: -20,
                              bottom: 10,
                            }}
                          >
                            <CartesianGrid
                              strokeDasharray="3 3"
                              vertical={false}
                              stroke="#e7ecf3"
                            />
                            <XAxis
                              dataKey="name"
                              tick={{ fontSize: 11 }}
                              axisLine={false}
                              tickLine={false}
                            />
                            <YAxis
                              allowDecimals={false}
                              tick={{ fontSize: 11 }}
                              axisLine={false}
                              tickLine={false}
                            />
                            <Tooltip cursor={{ fill: "#f4f7fd" }} />
                            <Bar
                              dataKey="count"
                              name="Quotations"
                              fill="#3973de"
                              radius={[5, 5, 0, 0]}
                              maxBarSize={55}
                            />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    ) : (
                      <Empty
                        title="No data for this analytics view"
                        description="Choose another view or create quotations to start tracking performance."
                      />
                    )
                  }
                </QueryState>
              </Panel>
              <Panel
                title="Operations at a glance"
                subtitle="Keep the next steps moving"
              >
                <div className="overview-row">
                  <span className="overview-icon">
                    <ShieldCheck />
                  </span>
                  <div>
                    <strong>{s.openOrders} open orders</strong>
                    <p>Awaiting fulfillment</p>
                  </div>
                  {hasPermission(user, "fulfillment:read") && (
                    <Link to="/fulfillment" aria-label="View fulfillment">
                      <ArrowRight size={18} />
                    </Link>
                  )}
                </div>
                <div className="overview-row">
                  <span className="overview-icon">
                    <FileText />
                  </span>
                  <div>
                    <strong>{money(s.receivables.outstanding, display)}</strong>
                    <p>Outstanding receivables</p>
                  </div>
                  {hasPermission(user, "invoice:read") && (
                    <Link to="/invoices" aria-label="View invoices">
                      <ArrowRight size={18} />
                    </Link>
                  )}
                </div>
                <div className="insight-box">
                  <span className="eyebrow">WORKSPACE INSIGHT</span>
                  <h3>Good deals start with clear terms.</h3>
                  <p>
                    Review line-level discount limits before submitting your
                    next quotation.
                  </p>
                </div>
              </Panel>
            </div>
          </>
        )}
      </QueryState>
      {hasPermission(user, "quotation:read") && (
        <Panel
          title="Recent activity"
          subtitle="Latest quotation updates from your workspace"
        >
          <QueryState query={activity}>
            {(quotes) =>
              quotes.length ? (
                <div className="activity-list">
                  {[...quotes]
                    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
                    .slice(0, 5)
                    .map((q) => (
                      <Link
                        key={q.id}
                        to={`/quotations/${q.id}`}
                        className="activity-row"
                      >
                        <span className="activity-icon">
                          <FileText size={18} />
                        </span>
                        <div>
                          <strong>{q.quotationNumber}</strong>
                          <p>
                            {q.customer.companyName || q.customer.name} ·{" "}
                            {money(q.grandTotal, q.currency)}
                          </p>
                        </div>
                        <Badge value={q.status} />
                        <time>{date(q.updatedAt)}</time>
                        <ArrowRight size={16} />
                      </Link>
                    ))}
                </div>
              ) : (
                <Empty />
              )
            }
          </QueryState>
        </Panel>
      )}
    </>
  );
}

/**
 * The display-currency picker.
 *
 * It changes how consolidated figures are PRESENTED and nothing else. Every
 * quotation, order and invoice keeps the currency it was agreed in; this only
 * decides the unit the dashboard adds them up in.
 */
function CurrencyPicker() {
  const display = useCurrency((s) => s.display);
  const setDisplay = useCurrency((s) => s.setDisplay);

  return (
    <label className="inline-label">
      <span className="sr-only">Display currency</span>
      <CurrencySelect
        aria-label="Display currency"
        value={display}
        onChange={(e) => setDisplay(e.target.value)}
      />
    </label>
  );
}
