import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { Columns3, List, Plus, ArrowUpRight } from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";
import { quotationApi } from "@/services";
import { hasPermission, useAuth } from "@/stores/auth";
import {
  Badge,
  ExportActions,
  Notice,
  PageHeader,
  Panel,
  QueryState,
  Empty,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import type { ExportDocument } from "@/lib/export";
import { date, label, money } from "@/lib/utils";
import type { Quotation, User } from "@/types";
const columns: ColumnDef<Quotation>[] = [
  {
    accessorKey: "quotationNumber",
    header: "Quotation",
    cell: ({ row }) => (
      <Link className="text-link" to={`/quotations/${row.original.id}`}>
        {row.original.quotationNumber}
      </Link>
    ),
  },
  {
    accessorFn: (q) => q.customer.companyName || q.customer.name,
    id: "customer",
    header: "Customer",
  },
  {
    accessorFn: (q) => Number(q.grandTotal),
    id: "amount",
    header: "Amount",
    cell: ({ row }) => money(row.original.grandTotal, row.original.currency),
  },
  {
    // Who owns the deal. Without it a shared pipeline is a list of numbers
    // with no way to tell whose work is whose.
    accessorFn: (q) => q.salesRep?.name ?? "Unassigned",
    id: "owner",
    header: "Sales rep",
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => <Badge value={row.original.status} />,
  },
  {
    accessorKey: "updatedAt",
    header: "Updated",
    cell: ({ row }) => date(row.original.updatedAt),
  },
];

/**
 * What a role can expect to see here.
 *
 * Visibility has two independent rules and it is worth saying so on the page:
 * a rep sees their own book, and a DRAFT belongs to the rep who is still
 * writing it. Silently returning fewer rows than a manager expects reads as a
 * bug, so the reason is stated instead.
 */
function visibilityNote(user: User | null) {
  if (!user) return null;
  if (user.role === "SALES_REP")
    return "You are seeing the quotations you own, including your own drafts.";
  if (user.role === "ADMIN") return null;
  return "Drafts stay with the sales representative who is writing them. Quotations appear here once they are submitted.";
}
const stages = [
  { name: "Draft", statuses: ["DRAFT", "RETURNED_FOR_REVISION"] },
  { name: "Pending Approval", statuses: ["PENDING_APPROVAL"] },
  { name: "Approved", statuses: ["APPROVED", "SENT"] },
  { name: "Negotiation", statuses: ["UNDER_NEGOTIATION"] },
  { name: "Confirmed", statuses: ["CONFIRMED"] },
];
export default function QuotationList() {
  const [view, setView] = useState("pipeline");
  const [status, setStatus] = useState("");
  const [customer, setCustomer] = useState("");
  const [owner, setOwner] = useState("");
  const [params] = useSearchParams();
  const [search, setSearch] = useState(params.get("search") ?? "");
  const user = useAuth((s) => s.user);
  const note = visibilityNote(user);
  const query = useQuery({
    queryKey: ["quotations"],
    queryFn: () => quotationApi.list(),
  });
  return (
    <>
      <PageHeader
        title="Quotations"
        description="Build better deals. Keep every opportunity moving."
        actions={
          hasPermission(user, "quotation:write") && (
            <Button asChild>
              <Link to="/quotations/new">
                <Plus size={17} />
                New quotation
              </Link>
            </Button>
          )
        }
      />
      <QueryState query={query}>
        {(quotes) => {
          const filtered = quotes.filter(
            (q) =>
              (!status || q.status === status) &&
              (!customer || q.customerId === customer) &&
              (!owner || q.salesRep?.id === owner) &&
              `${q.quotationNumber} ${q.customer.companyName} ${q.customer.name}`
                .toLowerCase()
                .includes(search.toLowerCase()),
          );
          const exportDocument = (): ExportDocument => ({
            title: "Quotation pipeline",
            subtitle: `${filtered.length} of ${quotes.length} quotations`,
            highlights: [
              {
                label: "Pipeline value",
                value: money(
                  filtered.reduce((n, q) => n + Number(q.grandTotal), 0),
                  filtered[0]?.currency,
                ),
                note: "Across this selection",
              },
              {
                label: "Awaiting approval",
                value: String(
                  filtered.filter((q) => q.status === "PENDING_APPROVAL")
                    .length,
                ),
                note: "In the approval chain",
              },
              {
                label: "Confirmed",
                value: String(
                  filtered.filter((q) => q.status === "CONFIRMED").length,
                ),
                note: "Won and ordered",
              },
            ],
            sections: [
              {
                title: "Quotations",
                rows: filtered,
                columns: [
                  { header: "Quotation", value: (q: Quotation) => q.quotationNumber },
                  {
                    header: "Customer",
                    value: (q: Quotation) =>
                      q.customer.companyName || q.customer.name,
                  },
                  {
                    header: "Sales rep",
                    value: (q: Quotation) => q.salesRep?.name ?? "Unassigned",
                  },
                  { header: "Status", value: (q: Quotation) => label(q.status) },
                  {
                    header: "Margin %",
                    value: (q: Quotation) => `${Number(q.marginPercent)}%`,
                    numeric: (q: Quotation) => Number(q.marginPercent),
                  },
                  {
                    header: "Risk score",
                    value: (q: Quotation) =>
                      Number(q.blendedRiskScore).toFixed(2),
                    numeric: (q: Quotation) => Number(q.blendedRiskScore),
                  },
                  { header: "Updated", value: (q: Quotation) => date(q.updatedAt) },
                  {
                    header: "Value",
                    value: (q: Quotation) => money(q.grandTotal, q.currency),
                    numeric: (q: Quotation) => Number(q.grandTotal),
                  },
                ],
                total: [
                  "Total",
                  "",
                  "",
                  "",
                  "",
                  "",
                  "",
                  money(
                    filtered.reduce((n, q) => n + Number(q.grandTotal), 0),
                    filtered[0]?.currency,
                  ),
                ],
              },
            ],
          });
          return (
            <>
              {note && <Notice>{note}</Notice>}
              <div className="filter-bar">
                <div className="actions">
                  <input
                    aria-label="Search quotations"
                    placeholder="Search quotations…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <select
                    aria-label="Filter quotation status"
                    value={status}
                    onChange={(e) => setStatus(e.target.value)}
                  >
                    <option value="">All statuses</option>
                    {[
                      "DRAFT",
                      "PENDING_APPROVAL",
                      "APPROVED",
                      "SENT",
                      "UNDER_NEGOTIATION",
                      "CONFIRMED",
                      "RETURNED_FOR_REVISION",
                      "REJECTED",
                      "CANCELLED",
                      "EXPIRED",
                    ].map((s) => (
                      <option key={s} value={s}>
                        {label(s)}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter customer"
                    value={customer}
                    onChange={(e) => setCustomer(e.target.value)}
                  >
                    <option value="">All customers</option>
                    {[
                      ...new Map(
                        quotes.map((q) => [q.customerId, q.customer]),
                      ).entries(),
                    ].map(([id, c]) => (
                      <option key={id} value={id}>
                        {c.companyName || c.name}
                      </option>
                    ))}
                  </select>
                  {/* Only worth offering when more than one rep's work is
                      actually in view. */}
                  {new Set(quotes.map((q) => q.salesRep?.id)).size > 1 && (
                    <select
                      aria-label="Filter sales representative"
                      value={owner}
                      onChange={(e) => setOwner(e.target.value)}
                    >
                      <option value="">All sales reps</option>
                      {[
                        ...new Map(
                          quotes
                            .filter((q) => q.salesRep)
                            .map((q) => [q.salesRep.id, q.salesRep]),
                        ).entries(),
                      ].map(([id, rep]) => (
                        <option key={id} value={id}>
                          {rep.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <ExportActions document={exportDocument} size="sm" />
                </div>
                <div className="segmented">
                  <button
                    className={view === "pipeline" ? "selected" : ""}
                    onClick={() => setView("pipeline")}
                  >
                    <Columns3 size={15} />
                    Pipeline
                  </button>
                  <button
                    className={view === "table" ? "selected" : ""}
                    onClick={() => setView("table")}
                  >
                    <List size={15} />
                    Table
                  </button>
                </div>
              </div>
              {view === "table" ? (
                <Panel>
                  <DataTable data={filtered} columns={columns} />
                </Panel>
              ) : (
                <>
                  <div className="kanban">
                    {stages.map((s, i) => {
                      const rows = filtered.filter((q) =>
                        s.statuses.includes(q.status),
                      );
                      return (
                        <section
                          className={`kanban-column stage-${i}`}
                          key={s.name}
                        >
                          <h2>
                            <span className="stage-dot" />
                            {s.name}
                            <span className="count">{rows.length}</span>
                          </h2>
                          <p className="column-total">
                            {rows.length} opportunities
                          </p>
                          {rows.map((q) => (
                            <Link
                              className="quote-card"
                              to={`/quotations/${q.id}`}
                              key={q.id}
                            >
                              <div className="quote-card-top">
                                <span>{q.quotationNumber}</span>
                                <ArrowUpRight size={15} />
                              </div>
                              <h3>
                                {q.customer.companyName || q.customer.name}
                              </h3>
                              <strong>{money(q.grandTotal, q.currency)}</strong>
                              <Badge value={q.status} />
                              <div className="quote-card-bottom">
                                <span className="avatar small">
                                  {q.customer.name[0]}
                                </span>
                                <span>Updated {date(q.updatedAt)}</span>
                              </div>
                            </Link>
                          ))}
                          {!rows.length && (
                            <div className="kanban-empty">
                              {s.name === "Draft" && note
                                ? "Drafts are only visible to the rep writing them"
                                : "No quotations in this stage"}
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                  {filtered.some((q) =>
                    ["REJECTED", "CANCELLED", "EXPIRED"].includes(q.status),
                  ) && (
                    <Panel title="Closed quotations">
                      <DataTable
                        columns={columns}
                        data={filtered.filter((q) =>
                          ["REJECTED", "CANCELLED", "EXPIRED"].includes(
                            q.status,
                          ),
                        )}
                      />
                    </Panel>
                  )}
                  {!quotes.length && (
                    <Empty
                      title="Let's create your first quotation"
                      description="Choose a customer, add products, and review your deal terms."
                    />
                  )}
                </>
              )}
            </>
          );
        }}
      </QueryState>
    </>
  );
}
