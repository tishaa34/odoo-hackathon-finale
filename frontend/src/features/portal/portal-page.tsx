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
  NegotiationScope,
  Notice,
  PageHeader,
  Panel,
  QueryState,
  Empty,
} from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import {
  clampDiscount,
  date,
  money,
  productLabel,
  MAX_DISCOUNT_PERCENT,
} from "@/lib/utils";
import type { Negotiation, PortalQuotation } from "@/types";

/** A thread is still live while either side can move on it. */
const isLive = (n: Negotiation) =>
  n.status === "OPEN" || n.status === "COUNTERED";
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
  const awaitingYou = (q.negotiations ?? []).filter(
    (n) => n.status === "COUNTERED",
  );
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
      {awaitingYou.length > 0 && (
        <Notice tone="warning">
          You have {awaitingYou.length} counter-offer
          {awaitingYou.length > 1 ? "s" : ""} waiting for your response. Scroll
          down to accept, decline, or make another offer.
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
                  <td>{productLabel(l)}</td>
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
                      {productLabel(l)}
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
                    max={MAX_DISCOUNT_PERCENT}
                    step="0.01"
                    value={discount}
                    onChange={(e) =>
                      setDiscount(
                        e.target.value === ""
                          ? ""
                          : String(clampDiscount(e.target.value)),
                      )
                    }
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
                disabled={q.negotiations?.some(isLive)}
                onConfirm={() => confirm.mutateAsync()}
              />
              {q.negotiations?.some(isLive) && (
                <p className="muted">
                  Your open change requests must be settled first — accept or
                  decline any counter-offer below.
                </p>
              )}
            </div>
          </Panel>
        </div>
      )}
      <Panel
        title="Your requests & comments"
        subtitle="Where each conversation stands, and what is waiting on you."
      >
        {q.negotiations?.length ? (
          <div className="padded stack">
            {q.negotiations.map((n) => (
              <article className="negotiation" key={n.id}>
                <div className="actions">
                  <Badge value={n.status} />
                  {n.roundCount && n.roundCount > 1 && (
                    <span className="muted">Round {n.roundCount}</span>
                  )}
                  <span className="muted">{date(n.createdAt)}</span>
                </div>
                <NegotiationScope
                  productName={
                    q.lines.find((l) => l.id === n.quotationLineId)?.product
                      .name
                  }
                />
                <p>{n.message || "Requested revised terms"}</p>
                {n.requestedDiscountPercent != null && (
                  <p>
                    You asked for {Number(n.requestedDiscountPercent)}% discount
                  </p>
                )}
                {n.status === "COUNTERED" && (
                  <Notice tone="warning">
                    <strong>
                      Counter-offer:{" "}
                      {n.counterDiscountPercent != null
                        ? `${Number(n.counterDiscountPercent)}% discount`
                        : "revised terms"}
                      {n.counterQuantity != null &&
                        ` for ${n.counterQuantity} units`}
                    </strong>
                    {n.counterMessage && (
                      <span className="block">{n.counterMessage}</span>
                    )}
                  </Notice>
                )}
                {n.comments?.map((c) => (
                  <p className="muted" key={c.id}>
                    {c.message}
                  </p>
                ))}
                {n.status === "COUNTERED" && <RespondToCounter negotiation={n} />}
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

/**
 * The customer's side of a counter-offer.
 *
 * Three genuine choices, not two. Accepting applies the countered terms to the
 * quotation through the same governed path an internal acceptance uses;
 * countering back records a fresh ask and returns the thread to the account
 * team, so the exchange can run for as many rounds as the deal needs rather
 * than ending on the first reply.
 */
function RespondToCounter({ negotiation: n }: { negotiation: Negotiation }) {
  const [open, setOpen] = useState(false);
  const [discount, setDiscount] = useState(
    String(Number(n.counterDiscountPercent ?? 0) || ""),
  );
  const [quantity, setQuantity] = useState(String(n.counterQuantity ?? ""));
  const [message, setMessage] = useState("");

  const respond = useAction(
    (action: "ACCEPT" | "REJECT" | "COUNTER") =>
      customerPortalApi.respond(n.id, {
        action,
        message: message || undefined,
        ...(action === "COUNTER"
          ? {
              requestedDiscountPercent:
                discount === "" ? null : Number(discount),
              requestedQuantity: quantity === "" ? null : Number(quantity),
            }
          : {}),
      }),
    "Your response has been sent",
    () => setOpen(false),
  );

  const canCounter = discount !== "" || quantity !== "";

  return (
    <>
      <div className="actions">
        <ConfirmAction
          title="Accept counter-offer"
          variant="default"
          description={`Accept ${
            n.counterDiscountPercent != null
              ? `${Number(n.counterDiscountPercent)}% discount`
              : "the revised terms"
          } and apply it to your quotation.`}
          pending={respond.isPending}
          onConfirm={() => respond.mutateAsync("ACCEPT")}
        />
        <Button
          variant="outline"
          disabled={respond.isPending}
          onClick={() => setOpen(true)}
        >
          Make another offer
        </Button>
        <ConfirmAction
          title="Decline"
          description="Close this request and keep the quotation as it stands."
          pending={respond.isPending}
          onConfirm={() => respond.mutateAsync("REJECT")}
        />
      </div>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!respond.isPending) setOpen(v);
        }}
        title="Make another offer"
        description="Tell your account team what would work instead. Nothing on the quotation changes until both sides agree."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            respond.mutate("COUNTER");
          }}
        >
          <p className="muted">
            You were offered{" "}
            {n.counterDiscountPercent != null
              ? `${Number(n.counterDiscountPercent)}% discount`
              : "revised terms"}
            {n.counterQuantity != null && ` on ${n.counterQuantity} units`}.
          </p>
          <div className="form-grid">
            <label className="field">
              Discount you are asking for %
              <input
                type="number"
                min={0}
                max={MAX_DISCOUNT_PERCENT}
                step="0.01"
                value={discount}
                onChange={(e) =>
                  setDiscount(
                    e.target.value === ""
                      ? ""
                      : String(clampDiscount(e.target.value)),
                  )
                }
              />
            </label>
            <label className="field">
              Quantity
              <input
                type="number"
                min={1}
                step={1}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </label>
          </div>
          <label className="field">
            Message
            <textarea
              maxLength={1800}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          {!canCounter && (
            <p role="alert" className="field-error">
              Enter a discount or a quantity so your account team knows what to
              consider.
            </p>
          )}
          <div className="dialog-actions">
            <Button
              type="button"
              variant="outline"
              disabled={respond.isPending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button disabled={respond.isPending || !canCounter}>
              {respond.isPending ? "Sending…" : "Send offer"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
