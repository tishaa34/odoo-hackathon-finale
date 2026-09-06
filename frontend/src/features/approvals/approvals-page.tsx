import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { approvalApi, quotationApi } from "@/services";
import { useAction } from "@/hooks/data";
import { useAuth, hasPermission } from "@/stores/auth";
import {
  Badge,
  ConfirmAction,
  DiscountStatus,
  Empty,
  Notice,
  PageHeader,
  Panel,
  QueryState,
  RiskBadge,
  Timeline,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { date, label, money, productLabel } from "@/lib/utils";
import type { Approval } from "@/types";
const columns: ColumnDef<Approval>[] = [
  {
    accessorFn: (a) => a.quotation.quotationNumber,
    header: "Quotation",
    cell: ({ row }) => (
      <Link className="text-link" to={`/approvals/${row.original.quotationId}`}>
        {row.original.quotation.quotationNumber}
      </Link>
    ),
  },
  {
    accessorFn: (a) =>
      a.quotation.customer.companyName || a.quotation.customer.name,
    header: "Customer",
  },
  {
    accessorFn: (a) => Number(a.quotation.blendedRiskScore),
    header: "Blended risk score",
  },
  {
    accessorKey: "approvalLevel",
    header: "Stage",
    cell: ({ row }) => label(row.original.approvalLevel),
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => <Badge value={row.original.status} />,
  },
  {
    accessorFn: (a) => a.resolvedBy?.name || label(a.approvalLevel),
    header: "Assigned to / resolved by",
  },
  {
    accessorKey: "updatedAt",
    header: "Updated",
    cell: ({ row }) => date(row.original.updatedAt),
  },
];
export default function ApprovalsPage() {
  const { id } = useParams();
  return id ? <ApprovalDetail id={id} /> : <ApprovalList />;
}
function ApprovalList() {
  const [status, setStatus] = useState("PENDING");
  const [level, setLevel] = useState("");
  const query = useQuery({
    queryKey: ["approvals"],
    queryFn: () => approvalApi.list(),
  });
  return (
    <>
      <PageHeader
        title="Approvals"
        description="Make confident decisions with the full deal context."
      />
      <div className="filter-bar">
        <div className="segmented">
          {["PENDING", "RETURNED", "APPROVED", "REJECTED", ""].map((s) => (
            <button
              key={s}
              onClick={() => setStatus(s)}
              className={status === s ? "selected" : ""}
            >
              {s ? label(s) : "All"}
            </button>
          ))}
        </div>
        <select
          aria-label="Filter approval risk stage"
          value={level}
          onChange={(e) => setLevel(e.target.value)}
        >
          <option value="">All risk stages</option>
          <option value="SALES_MANAGER">Manager review</option>
          <option value="FINANCE">Finance review</option>
        </select>
      </div>
      <Panel>
        <QueryState query={query}>
          {(items) => (
            <DataTable
              columns={columns}
              data={items.filter(
                (a) =>
                  (!status || a.status === status) &&
                  (!level || a.approvalLevel === level),
              )}
            />
          )}
        </QueryState>
      </Panel>
    </>
  );
}
function ApprovalDetail({ id }: { id: string }) {
  const user = useAuth((s) => s.user);
  const quote = useQuery({
    queryKey: ["quotation", id],
    queryFn: () => quotationApi.get(id),
  });
  const approvals = useQuery({
    queryKey: ["approvals", id],
    queryFn: () => approvalApi.list({ quotationId: id }),
  });
  const risk = useQuery({
    queryKey: ["quote-risk", id, quote.data?.updatedAt],
    queryFn: () => quotationApi.risk(id),
  });
  const audit = useQuery({
    queryKey: ["audit", id],
    queryFn: () => approvalApi.audit(id),
    enabled: hasPermission(user, "audit:read"),
  });
  const act = useAction(
    ({
      requestId,
      action,
      reason,
    }: {
      requestId: string;
      action: "approve" | "reject" | "return";
      reason: string;
    }) => approvalApi.act(requestId, action, reason),
    "Approval decision recorded",
  );
  return (
    <QueryState query={quote}>
      {(q) => (
        <>
          <PageHeader
            title={`Review ${q.quotationNumber}`}
            description={`${q.customer.companyName || q.customer.name} · ${q.customer.customerTier.name} customer`}
            actions={
              <Button asChild variant="outline">
                <Link to={`/quotations/${q.id}`}>Open quotation</Link>
              </Button>
            }
          />
          <div className="stats">
            <div className="stat">
              <span>Quotation value</span>
              <strong>{money(q.grandTotal, q.currency)}</strong>
              <Badge value={q.status} />
            </div>
            <div className="stat">
              <span>Blended risk score</span>
              <strong>{Number(q.blendedRiskScore).toFixed(2)}</strong>
              <RiskBadge
                level={
                  risk.data?.approval.requiredLevel === "FINANCE"
                    ? "HIGH"
                    : risk.data?.approval.requiredLevel === "SALES_MANAGER"
                      ? "MEDIUM"
                      : "LOW"
                }
              />
            </div>
            <div className="stat">
              <span>Estimated margin</span>
              <strong>{Number(q.marginPercent)}%</strong>
              <span>{money(q.marginAmount, q.currency)}</span>
            </div>
          </div>
          <Panel title="Why this quote was flagged">
            <div className="padded">
              {q.lines
                .filter((l) => Number(l.discountExcessPercent) > 0)
                .map((l) => (
                  <Notice tone="warning" key={l.id}>
                    {productLabel(l)}: {Number(l.discountPercent)}% discount
                    exceeds the {Number(l.effectiveDiscountCeiling)}% limit by{" "}
                    {Number(l.discountExcessPercent)} percentage points.
                  </Notice>
                ))}
              {q.lines.every((l) => Number(l.discountExcessPercent) === 0) && (
                <Notice>
                  All current lines are within their discount limits.
                </Notice>
              )}
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Category</th>
                    <th>Discount given</th>
                    <th>Allowed limit</th>
                    <th>Variance / status</th>
                  </tr>
                </thead>
                <tbody>
                  {q.lines.map((l) => (
                    <tr key={l.id}>
                      <td>{productLabel(l)}</td>
                      <td>{l.product.category.name}</td>
                      <td>{Number(l.discountPercent)}%</td>
                      <td>{Number(l.effectiveDiscountCeiling)}%</td>
                      <td>
                        <DiscountStatus
                          applied={Number(l.discountPercent)}
                          allowed={Number(l.effectiveDiscountCeiling)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel
            title="Approval workflow"
            subtitle="Every decision is recorded. Changed terms can open a new approval cycle."
          >
            <QueryState query={approvals}>
              {(requests) => {
                const pending = requests.find((r) => r.status === "PENDING");
                const canAct =
                  pending &&
                  (user?.role === "ADMIN" ||
                    user?.role === pending.approvalLevel) &&
                  hasPermission(
                    user,
                    pending.approvalLevel === "FINANCE"
                      ? "approval:act_finance"
                      : "approval:act_manager",
                  );
                const chain = risk.data?.approval.chain ?? [];
                return (
                  <>
                    <Timeline
                      steps={[
                        { title: "Submitted", complete: requests.length > 0 },
                        ...chain.map((step) => ({
                          title: label(step.level),
                          complete:
                            requests.some(
                              (a) =>
                                a.approvalLevel === step.level &&
                                a.status === "APPROVED",
                            ) && !pending?.approvalLevel.includes(step.level),
                          current: pending?.approvalLevel === step.level,
                        })),
                        {
                          title: "Approved",
                          complete: ["APPROVED", "SENT", "CONFIRMED"].includes(
                            q.status,
                          ),
                        },
                        {
                          title: "Confirmed",
                          complete: q.status === "CONFIRMED",
                        },
                      ]}
                    />
                    {canAct && pending && (
                      <div className="padded actions">
                        <ConfirmAction
                          title="Approve"
                          variant="default"
                          description="Approve the current quotation terms. Any remaining approval stages will stay pending."
                          pending={act.isPending}
                          onConfirm={(reason) =>
                            act.mutateAsync({
                              requestId: pending.id,
                              action: "approve",
                              reason,
                            })
                          }
                        />
                        <ConfirmAction
                          title="Return for revision"
                          description="Send this quotation back to the sales representative with a reason."
                          reasonRequired
                          pending={act.isPending}
                          onConfirm={(reason) =>
                            act.mutateAsync({
                              requestId: pending.id,
                              action: "return",
                              reason,
                            })
                          }
                        />
                        <ConfirmAction
                          title="Reject"
                          variant="destructive"
                          description="Reject the quotation and record your reason."
                          reasonRequired
                          pending={act.isPending}
                          onConfirm={(reason) =>
                            act.mutateAsync({
                              requestId: pending.id,
                              action: "reject",
                              reason,
                            })
                          }
                        />
                      </div>
                    )}
                    {pending && !canAct && (
                      <div className="padded">
                        <Notice>
                          Waiting for {label(pending.approvalLevel)}. Your role
                          cannot act on this stage.
                        </Notice>
                      </div>
                    )}
                    {["APPROVED", "SENT"].includes(q.status) && (
                      <div className="padded">
                        <Notice>
                          Approval is complete. Open the quotation to send
                          agreed terms or confirm and create the fulfillment
                          order.
                        </Notice>
                      </div>
                    )}
                    <div className="activity-list">
                      {requests.map((r) => (
                        <div key={r.id} className="activity-row">
                          <div>
                            <strong>{label(r.approvalLevel)}</strong>
                            <p>
                              {r.reason ||
                                `Requested by ${r.requestedBy?.name ?? "sales team"}`}
                            </p>
                          </div>
                          <Badge value={r.status} />
                          <time>{date(r.updatedAt)}</time>
                        </div>
                      ))}
                    </div>
                  </>
                );
              }}
            </QueryState>
          </Panel>
          {hasPermission(user, "audit:read") && (
            <Panel title="Audit trail">
              <QueryState query={audit}>
                {(items) =>
                  items.length ? (
                    <div className="activity-list">
                      {items.map((a) => (
                        <div key={a.id} className="activity-row">
                          <div>
                            <strong>{label(a.action)}</strong>
                            <p>
                              {a.user?.name ?? "System"} ·{" "}
                              {a.reason || "State updated"}
                            </p>
                          </div>
                          <time>{date(a.createdAt)}</time>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <Empty title="No audit entries yet" />
                  )
                }
              </QueryState>
            </Panel>
          )}
        </>
      )}
    </QueryState>
  );
}
