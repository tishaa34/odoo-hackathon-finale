import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { ShieldCheck, LogOut } from "lucide-react";
import { customerPortalApi } from "@/services";
import { useAction } from "@/hooks/data";
import { useAuth } from "@/stores/auth";
import { queryClient } from "@/lib/api";
import { Brand } from "@/components/layout";
import {
  Badge,
  ConfirmAction,
  Notice,
  PageHeader,
  Panel,
  QueryState,
  Empty,
} from "@/components/shared";
import { Button } from "@/components/ui/button";
import { date, money } from "@/lib/utils";
import type { PortalQuotation } from "@/types";
export default function PortalPage() {
  const { id } = useParams();
  const user = useAuth((s) => s.user);
  return (
    <div className="portal-shell">
      <header className="portal-header">
        <Brand />
        <div className="actions">
          <Link to="/portal">My quotations</Link>
          <span className="muted">{user?.name}</span>
          <Button
            variant="ghost"
            onClick={() => {
              useAuth.getState().clear();
              queryClient.clear();
            }}
          >
            <LogOut size={16} />
            Sign out
          </Button>
        </div>
      </header>
      <main className="portal-content">
        {id ? <Detail id={id} /> : <List />}
      </main>
      <footer className="portal-footer">
        <ShieldCheck size={16} /> Your secure DealFlow360 customer workspace
      </footer>
    </div>
  );
}
function List() {
  const query = useQuery({
    queryKey: ["portal", "quotations"],
    queryFn: customerPortalApi.list,
  });
  return (
    <>
      <PageHeader
        title="Your quotations"
        description="Review your offers, request changes, and confirm when you're ready."
      />
      <QueryState query={query}>
        {(items) =>
          items.length ? (
            <div className="portal-quotes">
              {items.map((q) => (
                <Link
                  className="panel padded"
                  to={`/portal/quotations/${q.id}`}
                  key={q.id}
                >
                  <Badge value={q.status} />
                  <h2>{q.quotationNumber}</h2>
                  <h3>{money(q.grandTotal, q.currency)}</h3>
                  <p className="muted">Valid until {date(q.validUntil)}</p>
                  <span className="text-link">Review quotation →</span>
                </Link>
              ))}
            </div>
          ) : (
            <Panel>
              <Empty
                title="No quotations to review yet"
                description="Your account representative will share your next offer here."
              />
            </Panel>
          )
        }
      </QueryState>
    </>
  );
}
function Detail({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ["portal", "quotation", id],
    queryFn: () => customerPortalApi.get(id),
    refetchInterval: 15000,
  });
  return <QueryState query={query}>{(q) => <Quote quote={q} />}</QueryState>;
}
function Quote({ quote: q }: { quote: PortalQuotation }) {
  const [line, setLine] = useState("");
  const [discount, setDiscount] = useState("");
  const [delivery, setDelivery] = useState("");
  const [comment, setComment] = useState("");
  const request = useAction(
    () =>
      customerPortalApi.negotiate(q.id, {
        quotationLineId: line || undefined,
        requestedDiscountPercent:
          discount !== "" ? Number(discount) : undefined,
        message: [
          comment,
          delivery ? `Requested delivery date: ${delivery}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      }),
    "Your request has been sent for review",
    () => {
      setComment("");
      setDelivery("");
      setDiscount("");
    },
  );
  const confirm = useAction(
    () => customerPortalApi.confirm(q.id),
    "Quotation confirmed",
  );
  const canNegotiate = ["OPEN", "UNDER_NEGOTIATION"].includes(q.status);
  return (
    <>
      <PageHeader
        title={q.quotationNumber}
        description={`${q.customer.companyName || q.customer.name} · Valid until ${date(q.validUntil)}`}
        actions={<Badge value={q.status} />}
      />
      {q.status === "UNDER_REVIEW" && (
        <Notice>
          Your requested changes are under internal review. You will see the
          updated quotation here when the review is complete.
        </Notice>
      )}
      <Panel title="Your offer">
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Quantity</th>
                <th>Unit price</th>
                <th>Discount</th>
                <th>Amount</th>
                {canNegotiate && <th>Request a change</th>}
              </tr>
            </thead>
            <tbody>
              {q.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.product.name}</td>
                  <td>{l.quantity}</td>
                  <td>{money(l.unitPrice, q.currency)}</td>
                  <td>{Number(l.discountPercent)}%</td>
                  <td>{money(l.lineTotal, q.currency)}</td>
                  {canNegotiate && (
                    <td>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setLine(l.id);
                          document.getElementById("customer-comment")?.focus();
                        }}
                      >
                        Comment / change
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="portal-total">
          <span>Quotation total</span>
          <strong>{money(q.grandTotal, q.currency)}</strong>
        </div>
      </Panel>
      {canNegotiate && (
        <div className="two-columns">
          <Panel
            title="Request a change"
            subtitle="Tell your account team what would make this offer work for you."
          >
            <form
              className="padded"
              onSubmit={(e) => {
                e.preventDefault();
                request.mutate();
              }}
            >
              <label className="field">
                Applies to
                <select value={line} onChange={(e) => setLine(e.target.value)}>
                  <option value="">Whole quotation</option>
                  {q.lines.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.product.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="form-grid">
                <label className="field">
                  Counter discount %
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    value={discount}
                    onChange={(e) => setDiscount(e.target.value)}
                  />
                </label>
                <label className="field">
                  Requested delivery date
                  <input
                    type="date"
                    min={new Date().toISOString().slice(0, 10)}
                    value={delivery}
                    onChange={(e) => setDelivery(e.target.value)}
                  />
                </label>
              </div>
              <label className="field">
                Customer comment
                <textarea
                  id="customer-comment"
                  maxLength={1800}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                />
              </label>
              <p className="muted">
                Delivery requests are shared with your account team as part of
                your comment.
              </p>
              <Button
                disabled={
                  request.isPending ||
                  (!discount && !delivery && !comment.trim())
                }
              >
                {request.isPending ? "Submitting…" : "Submit request"}
              </Button>
            </form>
          </Panel>
          <Panel title="Ready to move forward?">
            <div className="padded">
              <p>
                Confirm this quotation to accept the current prices, products,
                and quantities.
              </p>
              <ConfirmAction
                title="Confirm quotation"
                variant="default"
                description="Accept these terms and create your order. The quotation will be locked once confirmed."
                pending={confirm.isPending}
                disabled={q.negotiations?.some((n) => n.status === "OPEN")}
                onConfirm={() => confirm.mutateAsync()}
              />
              {q.negotiations?.some((n) => n.status === "OPEN") && (
                <p className="muted">
                  Your open change requests must be reviewed first.
                </p>
              )}
            </div>
          </Panel>
        </div>
      )}
      <Panel title="Your requests & comments">
        {q.negotiations?.length ? (
          <div className="padded stack">
            {q.negotiations.map((n) => (
              <article className="negotiation" key={n.id}>
                <Badge value={n.status} />
                <p>{n.message || "Requested revised terms"}</p>
                {n.requestedDiscountPercent != null && (
                  <p>
                    Requested discount: {Number(n.requestedDiscountPercent)}%
                  </p>
                )}
                <small>{date(n.createdAt)}</small>
                {n.comments?.map((c) => (
                  <p key={c.id}>{c.message}</p>
                ))}
              </article>
            ))}
          </div>
        ) : (
          <Empty
            title="No change requests"
            description="Any requests you submit will appear here."
          />
        )}
      </Panel>
    </>
  );
}
