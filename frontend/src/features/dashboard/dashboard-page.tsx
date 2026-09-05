import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ArrowLeftRight,
  ArrowRight,
  Clock3,
  FileText,
  Plus,
  RefreshCw,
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
import { currencyApi, dashboardApi, quotationApi, reportApi } from "@/services";
import { useAuth, hasPermission } from "@/stores/auth";
import { useCurrency } from "@/stores/currency";
import { useAction } from "@/hooks/data";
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
import { date, label, money } from "@/lib/utils";
import type { ConversionContext } from "@/types";
export default function DashboardPage() {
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
            {hasPermission(user, "approval:read") &&
              user?.role !== "ADMIN" && (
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
            {s.conversion.converted && s.conversion.unconvertible.length > 0 && (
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
                title="Your sales pipeline"
                subtitle="Quotation volume by current stage"
                actions={
                  <Link className="text-link" to="/quotations">
                    View pipeline <ArrowRight size={14} />
                  </Link>
                }
              >
                <QueryState query={sales}>
                  {(r) =>
                    r.byStatus.length ? (
                      <div className="chart">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            data={r.byStatus.map((v) => ({
                              ...v,
                              name: label(v.status),
                            }))}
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
                        title="Your pipeline starts here"
                        description="Create a quotation to start tracking your sales journey."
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
            <CurrencyPanel conversion={s.conversion} />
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
  const rates = useQuery({ queryKey: ["rates"], queryFn: () => currencyApi.rates() });

  // Until the rate list loads there is exactly one currency that is certainly
  // usable: the base everything is quoted against.
  const options = rates.data?.supported ?? ["USD"];

  return (
    <label className="inline-label">
      <span className="sr-only">Display currency</span>
      <select
        aria-label="Display currency"
        value={display}
        onChange={(e) => setDisplay(e.target.value)}
      >
        {options.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * CURRENCY
 * ========
 *
 * Live reference rates and a converter.
 *
 * Every figure here is a rate published by a central bank and fetched from a
 * provider — there are no illustrative numbers anywhere in this panel. That is
 * why the publication date and the provider are shown next to the rates rather
 * than hidden: a converted total is only as trustworthy as the rate behind it,
 * and the reader is entitled to see both.
 */
function CurrencyPanel({ conversion }: { conversion: ConversionContext }) {
  const display = useCurrency((s) => s.display);
  const rates = useQuery({ queryKey: ["rates"], queryFn: () => currencyApi.rates() });
  const refresh = useAction(() => currencyApi.refresh(), "Exchange rates refreshed");

  const [amount, setAmount] = useState(1);
  const [from, setFrom] = useState("USD");
  const [to, setTo] = useState("INR");

  const converted = useQuery({
    queryKey: ["convert", from, to, amount],
    queryFn: () => currencyApi.convert(from, to, amount),
    enabled: amount >= 0 && !!from && !!to,
  });

  return (
    <div className="two-columns">
      <Panel
        title="Exchange rates"
        subtitle="European Central Bank reference rates, fetched live. Nothing here is an estimate."
        actions={
          <Button
            variant="outline"
            size="sm"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            <RefreshCw size={15} />
            {refresh.isPending ? "Fetching…" : "Refresh"}
          </Button>
        }
      >
        <QueryState query={rates}>
          {(snapshot) => (
            <div className="padded">
              {snapshot.stale && (
                <Notice tone="warning">
                  These rates could not be refreshed and are being served from
                  the last successful fetch. They were published{" "}
                  {date(snapshot.asOf)}.
                  {snapshot.refreshError ? ` ${snapshot.refreshError}` : ""}
                </Notice>
              )}
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Pair</th>
                      <th>Rate</th>
                      <th>1 unit buys</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.rates.map((r) => (
                      <tr key={r.quoteCurrency}>
                        <td>
                          <strong>
                            {snapshot.base} → {r.quoteCurrency}
                          </strong>
                        </td>
                        <td>{Number(r.rate).toLocaleString(undefined, { maximumFractionDigits: 6 })}</td>
                        <td>
                          1 {snapshot.base} ={" "}
                          {money(r.rate, r.quoteCurrency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="muted">
                Published {date(snapshot.asOf)} by {snapshot.provider ?? "the rate provider"} · last
                fetched {date(snapshot.fetchedAt)}. Reference rates are
                published once per working day, so the publication date can be
                older than the fetch.
              </p>
            </div>
          )}
        </QueryState>
      </Panel>

      <Panel
        title="Converter"
        subtitle="Uses the same published rates as every figure on this dashboard."
        actions={<ArrowLeftRight size={17} className="blue" />}
      >
        <div className="padded">
          <div className="form-grid">
            <label className="field">
              Amount
              <input
                type="number"
                min={0}
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(Number(e.target.value))}
              />
            </label>
            <label className="field">
              From
              <select value={from} onChange={(e) => setFrom(e.target.value)}>
                {(rates.data?.supported ?? [from]).map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="field">
              To
              <select value={to} onChange={(e) => setTo(e.target.value)}>
                {(rates.data?.supported ?? [to]).map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          </div>
          <QueryState query={converted}>
            {(c) => (
              <>
                <div className="risk-heading">
                  <strong>{money(c.converted, c.to)}</strong>
                </div>
                <p className="muted">
                  {money(c.amount, c.from)} = {money(c.converted, c.to)} at 1{" "}
                  {c.from} ={" "}
                  {Number(c.rate).toLocaleString(undefined, {
                    maximumFractionDigits: 6,
                  })}{" "}
                  {c.to}, published {date(c.asOf)}.
                </p>
              </>
            )}
          </QueryState>
          <hr />
          <p className="muted">
            Dashboard totals are consolidated into <strong>{display}</strong>
            {conversion.converted
              ? ` using the rate published ${date(conversion.asOf)}.`
              : " — unavailable, so raw sums are shown."}
          </p>
          {conversion.breakdown.length > 1 && (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Priced in</th>
                    <th>Native amount</th>
                    <th>In {display}</th>
                  </tr>
                </thead>
                <tbody>
                  {conversion.breakdown.map((b) => (
                    <tr key={b.currency}>
                      <td>{b.currency}</td>
                      <td>{money(b.amount, b.currency)}</td>
                      <td>
                        {Number(b.rate) > 0 ? (
                          money(b.converted, display)
                        ) : (
                          <span className="muted">No published rate</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
