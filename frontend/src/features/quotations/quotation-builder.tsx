import { useEffect, useState } from "react";
import { CurrencySelect } from "@/components/currency-select";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Plus, Save, Send, Trash2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { quotationApi, productApi, authApi } from "@/services";
import { useAction } from "@/hooks/data";
import { useQuoteStore } from "@/stores/quotation";
import { hasPermission, useAuth } from "@/stores/auth";
import {
  calculateQuoteTotals,
  calculateLineTotal,
  calculateDiscountRisk,
} from "@/lib/calculations";
import {
  money,
  date,
  label,
  isValidDiscount,
  clampDiscount,
  MAX_DISCOUNT_PERCENT,
} from "@/lib/utils";
import {
  Badge,
  ConfirmAction,
  DiscountStatus,
  Empty,
  ExportActions,
  NegotiationScope,
  Notice,
  PageHeader,
  Panel,
  QueryState,
  RiskBadge,
} from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Combobox } from "@/components/ui/combobox";
import type { ExportDocument } from "@/lib/export";
import type {
  Negotiation,
  Quotation,
  Decimal,
  UpsellRecommendation,
} from "@/types";
export default function QuotationBuilder() {
  const { id } = useParams();
  return !id || id === "new" ? <NewQuotation /> : <SavedQuotation id={id} />;
}
function NewQuotation() {
  const [customer, setCustomer] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [validUntil, setValidUntil] = useState("");
  const navigate = useNavigate();
  const customers = useQuery({
    queryKey: ["customers"],
    queryFn: quotationApi.customers,
  });
  const create = useAction(quotationApi.create, "Draft created", (q) =>
    navigate(`/quotations/${q.id}`),
  );
  return (
    <>
      <PageHeader
        title="New quotation"
        description="Start with your customer. Then build the right offer."
      />
      <Panel title="Customer & quotation information">
        <QueryState query={customers}>
          {(items) => (
            <form
              className="form-grid padded"
              onSubmit={(e) => {
                e.preventDefault();
                create.mutate({
                  customerId: customer,
                  currency,
                  validUntil: validUntil
                    ? new Date(validUntil).toISOString()
                    : undefined,
                  lines: [],
                });
              }}
            >
              <div className="field">
                <label htmlFor="quotation-customer">Customer</label>
                <Combobox
                  id="quotation-customer"
                  ariaLabel="Customer"
                  items={items}
                  value={customer}
                  onChange={setCustomer}
                  getKey={(c) => c.id}
                  getLabel={(c) => c.companyName || c.name}
                  getHint={(c) => `${c.customerTier.name} · ${c.email}`}
                  // A rep looks a customer up by whichever of these they have
                  // to hand — the company, the person, or the email off a
                  // message they are replying to.
                  getSearchText={(c) =>
                    `${c.companyName ?? ""} ${c.name} ${c.email} ${c.customerTier.name}`
                  }
                  placeholder="Select a customer"
                  searchPlaceholder="Search by company, contact or email…"
                  emptyText="No customer matches that search"
                />
                <small className="muted">
                  Their tier sets the price list and the discount ceiling.
                </small>
              </div>
              <label className="field">
                Currency
                <CurrencySelect
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                />
                <small className="muted">
                  Product prices convert automatically into this currency.
                </small>
              </label>
              <label className="field">
                Valid until
                <input
                  type="date"
                  min={new Date().toISOString().slice(0, 10)}
                  value={validUntil}
                  onChange={(e) => setValidUntil(e.target.value)}
                />
              </label>
              <label className="field">
                Price list
                <input
                  readOnly
                  value="Automatically matched to customer tier"
                />
              </label>
              <div className="form-full actions">
                <Button disabled={!customer || create.isPending}>
                  {create.isPending
                    ? "Creating…"
                    : "Create draft & add products"}
                  <Plus size={16} />
                </Button>
                <Button variant="outline" asChild>
                  <Link to="/quotations">Cancel</Link>
                </Button>
              </div>
            </form>
          )}
        </QueryState>
      </Panel>
    </>
  );
}
function SavedQuotation({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ["quotation", id],
    queryFn: () => quotationApi.get(id),
  });
  return (
    <QueryState query={query}>
      {(q) => <Editor key={q.id} quote={q} />}
    </QueryState>
  );
}
function Editor({ quote: q }: { quote: Quotation }) {
  const navigate = useNavigate();
  const user = useAuth((s) => s.user);
  const store = useQuoteStore();
  const [add, setAdd] = useState(false);
  const [token, setToken] = useState("");
  const [orderDiscount, setOrderDiscount] = useState(0);
  const editable =
    hasPermission(user, "quotation:write") &&
    !["CONFIRMED", "REJECTED", "CANCELLED", "EXPIRED"].includes(q.status);
  useEffect(() => {
    if (useQuoteStore.getState().id !== q.id || !useQuoteStore.getState().dirty)
      useQuoteStore.getState().load(q.id, q.lines);
  }, [q]);
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (useQuoteStore.getState().dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, []);
  const lines = store.id === q.id ? store.lines : q.lines;
  const totals = calculateQuoteTotals(lines);
  const risk = useQuery({
    queryKey: ["quote-risk", q.id, q.updatedAt],
    queryFn: () => quotationApi.risk(q.id),
  });
  const suggestions = useQuery({
    queryKey: ["suggestions", q.id, q.updatedAt],
    queryFn: () => quotationApi.suggestions(q.id),
    enabled: editable,
  });
  const factors = risk.data?.risk.factors as
    | {
        weightedExcessFactor: Decimal;
        peakExcessFactor: Decimal;
        breadthFactor: Decimal;
      }
    | undefined;
  const score = factors
    ? calculateDiscountRisk(lines, factors)
    : Number(q.blendedRiskScore);
  const violations = lines.filter(
    (l) => Number(l.discountPercent) > Number(l.effectiveDiscountCeiling),
  );
  const save = useAction(async () => {
    for (const original of q.lines) {
      const line = lines.find((l) => l.id === original.id);
      if (!line) await quotationApi.deleteLine(original.id);
      else if (
        line.quantity !== original.quantity ||
        Number(line.discountPercent) !== Number(original.discountPercent)
      )
        await quotationApi.updateLine(line.id, {
          quantity: line.quantity,
          discountPercent: Number(line.discountPercent),
        });
    }
    const latest = await quotationApi.get(q.id);
    store.load(q.id, latest.lines);
    return latest;
  }, "Quotation saved");
  const submit = useAction(
    async () => {
      await save.mutateAsync();
      return quotationApi.submit(q.id);
    },
    "Quotation submitted",
    (result) => {
      // Only send the user to the approval queue if that queue is theirs. A
      // rep holds no approval permission and would land on a 403; the status
      // badge on this page already tells them where the quotation went.
      if (
        result.quotation.status === "PENDING_APPROVAL" &&
        hasPermission(user, "approval:read")
      )
        navigate(`/approvals/${q.id}`);
    },
  );
  const confirm = useAction(
    () => quotationApi.confirm(q.id),
    "Quotation confirmed",
    (result) => navigate(`/fulfillment/${result.order.id}`),
  );
  const changeCurrency = useAction(
    (currency: string) => quotationApi.update(q.id, { currency }),
    "Quotation repriced in the selected currency",
    (result) => store.load(q.id, result.quotation.lines),
  );
  const send = useAction(
    () => quotationApi.send(q.id),
    "Quotation is available to the customer",
  );
  const portal = useAction(
    () => authApi.portalToken(q.customerId),
    "Customer access token created",
    (r) => setToken(r.accessToken),
  );
  const suggestion = useAction(
    ({
      productId,
      action,
      productVariantId,
    }: {
      productId: string;
      action: "accept" | "dismiss";
      productVariantId?: string | null;
    }) => quotationApi.suggestion(q.id, productId, action, productVariantId),
    "Recommendation updated",
  );
  /**
   * A variant upgrade re-points an existing line rather than adding one: the
   * customer is buying one laptop, in a better configuration — not two. The
   * quotation is repriced server-side off the new variant, so the line total,
   * margin and risk all move with it.
   */
  const upgrade = useAction(
    ({ lineId, productVariantId }: { lineId: string; productVariantId: string }) =>
      quotationApi.updateLine(lineId, { productVariantId }),
    "Line upgraded to the selected variant",
  );
  /**
   * Variant upgrades are derived from the quotation's own lines rather than
   * stored, so there is no row on which to record a dismissal. Hiding them for
   * the session is the honest amount of memory to claim.
   */
  const [hiddenUpgrades, setHiddenUpgrades] = useState<string[]>([]);
  const busy =
    changeCurrency.isPending ||
    save.isPending ||
    submit.isPending ||
    confirm.isPending ||
    send.isPending ||
    suggestion.isPending ||
    upgrade.isPending;
  const valid = lines.every(
    (l) =>
      Number.isInteger(l.quantity) &&
      l.quantity > 0 &&
      isValidDiscount(l.discountPercent),
  );
  /**
   * The quotation as a document — the thing a customer is actually sent.
   *
   * It shows the tax-inclusive list price alongside the net figure the totals
   * are built from, so the customer can see that the line total returns to the
   * price they were quoted. Internal governance (ceilings, excess, blended
   * risk, cost and margin) is deliberately absent: this leaves the building.
   */
  const exportDocument = (): ExportDocument => ({
    title: `Quotation ${q.quotationNumber}`,
    subtitle: q.customer.companyName || q.customer.name,
    meta: [
      ["Quotation", q.quotationNumber],
      ["Customer", q.customer.companyName || q.customer.name],
      ["Prepared by", q.salesRep?.name ?? "—"],
      ["Status", label(q.status)],
      ["Currency", q.currency],
      ["Valid until", date(q.validUntil)],
    ],
    highlights: [
      {
        label: "Total",
        value: money(totals.total, q.currency),
        note: "Including tax",
      },
      {
        label: "Discount",
        value: money(totals.discount, q.currency),
        note: "Applied across all lines",
      },
      {
        label: "Tax",
        value: money(totals.tax, q.currency),
        note: "Included in the total",
      },
    ],
    sections: [
      {
        title: "Products & services",
        rows: lines,
        note: "Catalogue prices include tax. The unit price is that figure net of tax, so adding the tax back returns exactly the catalogue price.",
        columns: [
          {
            header: "Product",
            value: (l) =>
              l.productVariant
                ? `${l.product.name} — ${l.productVariant.name}`
                : l.product.name,
          },
          { header: "Category", value: (l) => l.product.category.name },
          {
            header: "Qty",
            value: (l) => String(l.quantity),
            numeric: (l) => l.quantity,
          },
          {
            header: `Unit price (${q.currency})`,
            value: (l) => money(l.unitPrice, q.currency),
            numeric: (l) => Number(l.unitPrice),
          },
          {
            header: `Catalogue price (${q.currency})`,
            value: (l) => money(l.grossUnitPrice ?? l.unitPrice, q.currency),
            numeric: (l) => Number(l.grossUnitPrice ?? l.unitPrice),
          },
          {
            header: "Discount %",
            value: (l) => `${Number(l.discountPercent)}%`,
            numeric: (l) => Number(l.discountPercent),
          },
          {
            header: `Tax (${q.currency})`,
            value: (l) => money(calculateLineTotal(l).tax, q.currency),
            numeric: (l) => calculateLineTotal(l).tax,
          },
          {
            header: `Line total (${q.currency})`,
            value: (l) => money(calculateLineTotal(l).total, q.currency),
            numeric: (l) => calculateLineTotal(l).total,
          },
        ],
        total: [
          "Total",
          "",
          "",
          "",
          "",
          "",
          money(totals.tax, q.currency),
          money(totals.total, q.currency),
        ],
      },
    ],
    footer: `Quotation ${q.quotationNumber} · valid until ${date(q.validUntil)}`,
  });

  return (
    <>
      <Link className="back-link" to="/quotations">
        <ArrowLeft size={15} />
        All quotations
      </Link>
      <PageHeader
        title={q.quotationNumber}
        description={`${q.customer.companyName || q.customer.name} · Updated ${date(q.updatedAt)}`}
        actions={
          <>
            <Badge value={q.status} />
            {/* A draft is not a document yet — its prices and lines are still
                being written. Exporting one produces a file that looks like a
                quotation the customer can rely on, so the pair only appears
                once the draft has been submitted. */}
            {q.status !== "DRAFT" && (
              <ExportActions document={exportDocument} size="sm" />
            )}
            {editable && (
              <Button
                variant="outline"
                disabled={!store.dirty || busy || !valid}
                onClick={() => save.mutate()}
              >
                <Save size={16} />
                {save.isPending ? "Saving…" : "Save draft"}
              </Button>
            )}
            {editable &&
              ["DRAFT", "RETURNED_FOR_REVISION"].includes(q.status) && (
                <Button
                  disabled={busy || !lines.length || !valid}
                  onClick={() => submit.mutate()}
                >
                  <Send size={16} />
                  {submit.isPending ? "Submitting…" : "Submit for approval"}
                </Button>
              )}
          </>
        }
      />
      {store.dirty && (
        <Notice>
          Unsaved changes. Save before navigating away. Pricing and workflow are
          revalidated when saved.
        </Notice>
      )}
      <div className="builder-layout">
        <div className="stack">
          <Panel title="Quotation information">
            <div className="detail-grid padded">
              <div>
                <small>Customer</small>
                <strong>{q.customer.companyName || q.customer.name}</strong>
                <span>{q.customer.email}</span>
              </div>
              <div>
                <small>Customer tier</small>
                <Badge value={q.customer.customerTier.name} />
              </div>
              <div>
                <small>Price list</small>
                <strong>Customer tier · {q.currency}</strong>
                <span>Automatically selected per product and quantity</span>
              </div>
              <label className="field">
                Quotation currency
                <CurrencySelect
                  value={q.currency}
                  disabled={!editable || busy || store.dirty}
                  onChange={(e) => changeCurrency.mutate(e.target.value)}
                />
                <small>
                  Prices and costs convert automatically. Catalog prices remain
                  unchanged.
                </small>
              </label>
              <div>
                <small>Valid until</small>
                <strong>{date(q.validUntil)}</strong>
              </div>
            </div>
          </Panel>
          <Panel
            title="Product lines"
            actions={
              editable && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || store.dirty}
                  onClick={() => setAdd(true)}
                >
                  <Plus size={15} />
                  Add product
                </Button>
              )
            }
          >
            <div className="table-scroll">
              <table className="builder-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Quantity</th>
                    <th>Unit price ({q.currency})</th>
                    <th>Discount %</th>
                    <th>Discount</th>
                    <th>Tax %</th>
                    <th>Line total</th>
                    <th>Policy status</th>
                    {editable && (
                      <th>
                        <span className="sr-only">Actions</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => {
                    const t = calculateLineTotal(l);
                    return (
                      <tr key={l.id}>
                        <td>
                          <strong>{l.product.name}</strong>
                          {/* Two lines of the same product differ only by
                              their variant, so it has to be on the row. */}
                          {l.productVariant && (
                            <small className="block">
                              {l.productVariant.name}
                            </small>
                          )}
                          <small className="block muted">
                            {l.product.category.name} · {label(l.billingType)}
                          </small>
                        </td>
                        <td>
                          <input
                            aria-label={`Quantity for ${l.product.name}`}
                            className="number-input"
                            type="number"
                            min={1}
                            step={1}
                            value={l.quantity}
                            disabled={!editable || busy}
                            onChange={(e) =>
                              store.edit(l.id, {
                                quantity: Number(e.target.value),
                              })
                            }
                          />
                        </td>
                        <td>
                          {/* The figure tax is applied TO. The catalogue price
                              it was derived from sits underneath, so the whole
                              sum is visible on one row. */}
                          <strong>{money(l.unitPrice, q.currency)}</strong>
                          <small className="block muted">
                            from{" "}
                            {money(l.grossUnitPrice ?? l.unitPrice, q.currency)}{" "}
                            incl. {Number(l.taxRate)}% tax
                          </small>
                        </td>
                        <td>
                          <input
                            aria-label={`Discount for ${l.product.name}`}
                            className={`number-input ${Number(l.discountPercent) > Number(l.effectiveDiscountCeiling) ? "input-warning" : ""}`}
                            type="number"
                            min={0}
                            max={MAX_DISCOUNT_PERCENT}
                            step="0.01"
                            value={l.discountPercent}
                            disabled={!editable || busy}
                            onChange={(e) =>
                              store.edit(l.id, {
                                discountPercent: clampDiscount(e.target.value),
                              })
                            }
                          />
                        </td>
                        <td>{money(t.discount, q.currency)}</td>
                        <td>{Number(l.taxRate)}%</td>
                        <td>
                          <strong>{money(t.total, q.currency)}</strong>
                        </td>
                        <td>
                          <DiscountStatus
                            applied={Number(l.discountPercent)}
                            allowed={Number(l.effectiveDiscountCeiling)}
                          />
                        </td>
                        {editable && (
                          <td>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Remove ${l.product.name}`}
                              disabled={busy}
                              onClick={() => store.drop(l.id)}
                            >
                              <Trash2 size={16} />
                            </Button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!lines.length && (
              <Empty
                title="Build your offer"
                description="Add a product to see pricing, totals, and discount guidance."
              />
            )}
            {editable && (
              <div className="padded order-discount">
                <label className="inline-label">
                  Apply the same discount to every line
                  <input
                    aria-label="Order-wide discount"
                    type="number"
                    min={0}
                    max={MAX_DISCOUNT_PERCENT}
                    step="0.01"
                    className="number-input"
                    value={orderDiscount}
                    onChange={(e) =>
                      setOrderDiscount(clampDiscount(e.target.value))
                    }
                  />
                  %
                </label>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    busy || !lines.length || !isValidDiscount(orderDiscount)
                  }
                  onClick={() =>
                    lines.forEach((l) =>
                      store.edit(l.id, { discountPercent: orderDiscount }),
                    )
                  }
                >
                  Apply to lines
                </Button>
                <p className="muted">
                  Replaces each line discount; category limits still apply.
                </p>
              </div>
            )}
          </Panel>
          {editable && (
            <Panel
              title="Upsell & cross-sell"
              subtitle="Recommendations tailored to this quotation."
              actions={<Sparkles size={18} className="blue" />}
            >
              <QueryState query={suggestions}>
                {(items) => {
                  const visible = items.filter(
                    (s) => !hiddenUpgrades.includes(suggestionKey(s)),
                  );
                  return visible.length ? (
                    <div className="recommendations">
                      {visible.map((s) => (
                        <Recommendation
                          key={suggestionKey(s)}
                          suggestion={s}
                          currency={q.currency}
                          disabled={busy || store.dirty}
                          onUpgrade={() =>
                            upgrade.mutate({
                              lineId: s.quotationLineId!,
                              productVariantId: s.productVariantId!,
                            })
                          }
                          onDismissUpgrade={() =>
                            setHiddenUpgrades((rows) => [
                              ...rows,
                              suggestionKey(s),
                            ])
                          }
                          onAct={(action, productVariantId) =>
                            suggestion.mutate({
                              productId: s.productId,
                              action,
                              productVariantId,
                            })
                          }
                        />
                      ))}
                    </div>
                  ) : (
                    <Empty
                      title="No recommendations right now"
                      description="Add products and save your quotation to check for relevant recommendations."
                    />
                  );
                }}
              </QueryState>
            </Panel>
          )}
          <Negotiations id={q.id} />
        </div>
        <div className="stack">
          <Panel title="Quotation summary">
            <dl className="totals">
              <div>
                <dt>Subtotal</dt>
                <dd>{money(totals.subtotal, q.currency)}</dd>
              </div>
              <div>
                <dt>Discount</dt>
                <dd>−{money(totals.discount, q.currency)}</dd>
              </div>
              <div>
                <dt>Tax</dt>
                <dd>{money(totals.tax, q.currency)}</dd>
              </div>
              <div className="total">
                <dt>Total</dt>
                <dd>{money(totals.total, q.currency)}</dd>
              </div>
              <div>
                <dt>Estimated margin</dt>
                <dd>{money(totals.margin, q.currency)}</dd>
              </div>
              <div>
                <dt>Margin percentage</dt>
                <dd>{totals.marginPercent}%</dd>
              </div>
            </dl>
          </Panel>
          <DealHealthPanel id={q.id} updatedAt={q.updatedAt} />
          <Panel title="Discount risk">
            <div className="padded">
              <div className="risk-heading">
                <strong>
                  {score.toFixed(2)} <small>/ 100</small>
                </strong>
                <RiskBadge
                  level={
                    store.dirty
                      ? "PREVIEW"
                      : risk.data?.approval.requiredLevel === "FINANCE"
                        ? "HIGH"
                        : risk.data?.approval.requiredLevel === "SALES_MANAGER"
                          ? "MEDIUM"
                          : "LOW"
                  }
                />
              </div>
              <div className="risk-meter">
                <span style={{ width: `${score}%` }} />
              </div>
              <p className="muted">
                {store.dirty
                  ? "Live estimate using the saved risk factors. Submit for the authoritative decision."
                  : (risk.data?.approval.ruleName ??
                    "Checking the approval policy…")}
              </p>
              {violations.map((l) => (
                <p className="risk-reason" key={l.id}>
                  {l.product.name} discount exceeds its limit by{" "}
                  {Number(l.discountPercent) -
                    Number(l.effectiveDiscountCeiling)}{" "}
                  percentage points.
                </p>
              ))}
              {!violations.length && (
                <p className="success-text">
                  All lines are within their discount limits.
                </p>
              )}
            </div>
          </Panel>
          {editable && ["APPROVED", "SENT"].includes(q.status) && (
            <Panel title="Next steps">
              <div className="padded stack">
                {q.status === "APPROVED" && (
                  <Button
                    disabled={busy || store.dirty}
                    onClick={() => send.mutate()}
                  >
                    Mark as sent to customer
                  </Button>
                )}
                <ConfirmAction
                  title="Confirm & create order"
                  description="Confirm the agreed terms to create the order, invoices, subscriptions, and stock allocation. Terms will be locked after confirmation."
                  pending={confirm.isPending}
                  disabled={store.dirty}
                  onConfirm={() => confirm.mutateAsync()}
                />
                <p className="muted">
                  Complete customer negotiation before confirming the order.
                </p>
              </div>
            </Panel>
          )}
          {hasPermission(user, "customer:write") && (
            <Panel title="Customer portal">
              <div className="padded">
                <p className="muted">
                  Create a one-time token for this customer. Share it through
                  your approved channel.
                </p>
                <Button
                  variant="outline"
                  disabled={portal.isPending}
                  onClick={() => portal.mutate()}
                >
                  Create portal access token
                </Button>
              </div>
            </Panel>
          )}
        </div>
      </div>
      <AddProduct open={add} setOpen={setAdd} quote={q} />
      <Dialog
        open={!!token}
        onOpenChange={(open) => {
          if (!open) setToken("");
        }}
        title="One-time customer access"
        description="This token is shown only for this session. The customer signs in using their email and this token."
      >
        <label className="field">
          Access token
          <input readOnly value={token} />
        </label>
        <Button
          onClick={() => {
            void navigator.clipboard
              .writeText(token)
              .then(() => toast.success("Token copied"))
              .catch(() =>
                toast.error("Copy failed. Select and copy the token manually."),
              );
          }}
        >
          Copy token
        </Button>
        <p className="muted">Customer portal: {window.location.origin}/login</p>
      </Dialog>
    </>
  );
}
/**
 * Two suggestions of the same product can appear at once — an upgrade to the
 * 512GB and another to the 1TB — so the product id alone is not a key.
 */
const suggestionKey = (s: UpsellRecommendation) =>
  s.kind === "VARIANT_UPGRADE"
    ? `${s.quotationLineId}:${s.productVariantId}`
    : s.productId;

/**
 * A single upsell or cross-sell card, in one of two shapes.
 *
 * A VARIANT_UPGRADE is a better configuration of something already on the
 * quotation: it names the line it would change and the difference per unit,
 * and accepting it re-points that line rather than adding a second one.
 *
 * Everything else adds a product. Where that product is sold in more than one
 * configuration the choice belongs to the rep — adding "the product" without
 * saying which variant would put an arbitrary one on the quotation, and the
 * price adjustment between them is real money. The selection lives here rather
 * than in the parent so each card keeps its own pending choice.
 */
function Recommendation({
  suggestion: s,
  currency,
  disabled,
  onAct,
  onUpgrade,
  onDismissUpgrade,
}: {
  suggestion: UpsellRecommendation;
  currency: string;
  disabled: boolean;
  onAct: (action: "accept" | "dismiss", productVariantId?: string | null) => void;
  onUpgrade: () => void;
  onDismissUpgrade: () => void;
}) {
  const variants = s.variants ?? [];
  const [variantId, setVariantId] = useState("");
  const isUpgrade = s.kind === "VARIANT_UPGRADE";

  // For a product suggestion the server prices the base, so a chosen variant's
  // adjustment is added here for the preview. An upgrade is already priced as
  // the exact configuration it names, so its figure is used as it stands.
  const chosen = variants.find((v) => v.id === variantId);
  const unitPrice = isUpgrade
    ? Number(s.unitPrice)
    : Number(s.unitPrice) + Number(chosen?.priceAdjustment ?? 0);
  const uplift = Number(s.unitPriceUplift ?? 0);

  return (
    <div className="recommendation">
      <div>
        <h3>
          {s.name}
          {isUpgrade && s.variantName && ` — ${s.variantName}`}
        </h3>
        {isUpgrade && <Badge value="VARIANT UPGRADE" />}
        {s.promotionName && <Badge value={s.promotionName} />}
        <p>{s.reason}</p>
        <strong>{money(unitPrice, currency)}</strong>
        <small>
          {" "}
          · +{money(unitPrice - Number(s.costPrice), currency)} estimated margin
        </small>
        {isUpgrade && uplift !== 0 && (
          <small className="block muted">
            {uplift > 0 ? "+" : "−"}
            {money(Math.abs(uplift), currency)} per unit against{" "}
            {s.currentVariantName ?? "the standard configuration"}
          </small>
        )}
        {!isUpgrade && variants.length > 0 && (
          <label className="field">
            Variant
            <select
              aria-label={`Variant for ${s.name}`}
              value={variantId}
              disabled={disabled}
              onChange={(e) => setVariantId(e.target.value)}
            >
              <option value="">Standard configuration</option>
              {variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} · {v.sku}
                  {Number(v.priceAdjustment) === 0
                    ? ""
                    : ` · ${Number(v.priceAdjustment) > 0 ? "+" : "−"}${money(
                        Math.abs(Number(v.priceAdjustment)),
                        currency,
                      )}`}
                </option>
              ))}
            </select>
            <small className="muted">
              Final pricing is resolved against this customer's price list when
              the line is added.
            </small>
          </label>
        )}
      </div>
      <div className="actions">
        <Button
          size="sm"
          disabled={disabled}
          onClick={() => (isUpgrade ? onUpgrade() : onAct("accept", variantId || null))}
        >
          {isUpgrade ? "Upgrade this line" : "Add to quote"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => (isUpgrade ? onDismissUpgrade() : onAct("dismiss"))}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
function AddProduct({
  open,
  setOpen,
  quote,
}: {
  open: boolean;
  setOpen: (v: boolean) => void;
  quote: Quotation;
}) {
  const [productId, setProductId] = useState("");
  const [variantId, setVariantId] = useState("");
  const [quantity, setQuantity] = useState(1);
  const products = useQuery({
    queryKey: ["products"],
    queryFn: productApi.list,
    enabled: open,
  });

  const product = products.data?.find((p) => p.id === productId);
  const variants = product?.variants ?? [];

  /**
   * The price this line will actually be written at, resolved by the same
   * endpoint the quotation itself uses. A variant can carry a price adjustment
   * and can have its own price-list row, so the only trustworthy way to show
   * what a choice costs is to ask the server what it resolves to.
   */
  const preview = useQuery({
    queryKey: ["resolve-price", productId, variantId, quantity, quote.currency],
    queryFn: () =>
      quotationApi.price({
        productId,
        ...(variantId ? { productVariantId: variantId } : {}),
        customerId: quote.customerId,
        quantity,
        currency: quote.currency,
      }),
    enabled: open && !!productId && quantity > 0,
  });

  const reset = () => {
    setProductId("");
    setVariantId("");
    setQuantity(1);
  };
  const add = useAction(
    async () => {
      await quotationApi.addLine(quote.id, {
        productId,
        // Empty means the standard configuration, which the API stores as null
        // rather than as a variant nobody chose.
        productVariantId: variantId || null,
        quantity,
        discountPercent: 0,
      });
      const q = await quotationApi.get(quote.id);
      useQuoteStore.getState().load(q.id, q.lines);
    },
    "Product added",
    () => {
      setOpen(false);
      reset();
    },
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) reset();
      }}
      title="Add product"
      description="Customer pricing and applicable discount limits are applied automatically."
    >
      <QueryState query={products}>
        {(items) => (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate();
            }}
          >
            <label className="field">
              Product
              <select
                required
                value={productId}
                onChange={(e) => {
                  setProductId(e.target.value);
                  // A variant belongs to one product, so a previous choice
                  // cannot carry across to a different one.
                  setVariantId("");
                }}
              >
                <option value="">Select a product</option>
                {items
                  .filter((p) => p.isActive)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {label(p.productType)}
                    </option>
                  ))}
              </select>
            </label>
            {variants.length > 0 && (
              <label className="field">
                Variant
                <select
                  value={variantId}
                  onChange={(e) => setVariantId(e.target.value)}
                >
                  <option value="">Standard configuration</option>
                  {variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} · {v.sku}
                      {Number(v.priceAdjustment) === 0
                        ? ""
                        : ` · ${Number(v.priceAdjustment) > 0 ? "+" : "−"}${money(
                            Math.abs(Number(v.priceAdjustment)),
                            product?.currency ?? quote.currency,
                          )} list`}
                    </option>
                  ))}
                </select>
                <small className="muted">
                  Each variant is priced and stocked in its own right.
                </small>
              </label>
            )}
            <label className="field">
              Quantity
              <input
                type="number"
                min={1}
                step={1}
                required
                value={quantity}
                onChange={(e) => setQuantity(Number(e.target.value))}
              />
            </label>
            {productId && (
              <div className="price-preview">
                <span>Unit price for this customer</span>
                <strong>
                  {preview.isPending
                    ? "…"
                    : preview.isError
                      ? "Unavailable"
                      : money(preview.data.unitPrice, quote.currency)}
                </strong>
                {preview.data && (
                  <small className="muted">
                    Incl. {Number(preview.data.taxRate)}% tax ·{" "}
                    {label(preview.data.source)}
                  </small>
                )}
              </div>
            )}
            <div className="dialog-actions">
              <Button disabled={add.isPending || !productId}>
                {add.isPending ? "Adding…" : "Add to quote"}
              </Button>
            </div>
          </form>
        )}
      </QueryState>
    </Dialog>
  );
}
/**
 * NEGOTIATION THREAD
 * ==================
 *
 * A customer's ask is not a take-it-or-leave-it decision. Accept applies the
 * terms, decline closes the thread, and counter puts a different number back
 * to the customer while leaving the quotation untouched — so the two sides can
 * converge over as many rounds as the deal needs.
 *
 * Nothing on the quotation moves until somebody accepts, which is why a
 * counter shows no recalculated risk: there is nothing yet to recalculate.
 */
function Negotiations({ id }: { id: string }) {
  const user = useAuth((s) => s.user);
  const query = useQuery({
    queryKey: ["negotiations", id],
    queryFn: () => quotationApi.negotiations(id),
    enabled: hasPermission(user, "negotiation:read"),
  });
  const action = useAction(
    ({
      id,
      ...body
    }: {
      id: string;
      action: "ACCEPT" | "REJECT" | "COUNTER";
      reason?: string;
      counterDiscountPercent?: number | null;
      counterQuantity?: number | null;
      counterMessage?: string;
    }) => quotationApi.resolveNegotiation(id, body),
    "Negotiation updated. Approval requirements have been rechecked.",
  );
  if (!hasPermission(user, "negotiation:read")) return null;
  const canWrite = hasPermission(user, "negotiation:write");
  return (
    <Panel
      title="Customer negotiation"
      subtitle="Accept, decline, or counter. A counter leaves the quotation unchanged until the customer accepts it."
    >
      <QueryState query={query}>
        {(items) =>
          items.length ? (
            <div className="padded stack">
              {items.map((n) => {
                const live = n.status === "OPEN" || n.status === "COUNTERED";
                return (
                  <article key={n.id} className="negotiation">
                    <div className="actions">
                      <Badge value={n.status} />
                      {n.roundCount && n.roundCount > 1 && (
                        <span className="muted">Round {n.roundCount}</span>
                      )}
                      <span className="muted">{date(n.createdAt)}</span>
                    </div>
                    <NegotiationScope
                      productName={n.quotationLine?.product.name}
                    />
                    <p>{n.message || "Customer requested revised terms."}</p>
                    {n.requestedDiscountPercent != null && (
                      <strong>
                        Customer asked for {Number(n.requestedDiscountPercent)}%
                        discount
                      </strong>
                    )}
                    {n.requestedQuantity != null && (
                      <p>Requested quantity: {n.requestedQuantity}</p>
                    )}
                    {n.status === "COUNTERED" && (
                      <Notice>
                        Countered at{" "}
                        {n.counterDiscountPercent != null
                          ? `${Number(n.counterDiscountPercent)}% discount`
                          : "revised terms"}
                        {n.counterQuantity != null &&
                          ` for ${n.counterQuantity} units`}{" "}
                        on {date(n.counteredAt)}
                        {n.counteredBy ? ` by ${n.counteredBy.name}` : ""}.
                        Waiting for the customer to respond.
                        {n.counterMessage && (
                          <span className="block">"{n.counterMessage}"</span>
                        )}
                      </Notice>
                    )}
                    {n.comments?.map((c) => (
                      <p className="muted" key={c.id}>
                        {c.message}
                      </p>
                    ))}
                    {live && canWrite && (
                      <div className="actions">
                        <ConfirmAction
                          title={
                            n.status === "COUNTERED"
                              ? "Accept my counter now"
                              : "Accept requested terms"
                          }
                          description={
                            n.status === "COUNTERED"
                              ? "Apply the countered terms without waiting for the customer, and re-evaluate the approval workflow."
                              : "Apply these terms and re-evaluate the approval workflow."
                          }
                          pending={action.isPending}
                          onConfirm={(reason) =>
                            action.mutateAsync({
                              id: n.id,
                              action: "ACCEPT",
                              reason,
                            })
                          }
                        />
                        <CounterOffer
                          negotiation={n}
                          pending={action.isPending}
                          onCounter={(body) =>
                            action.mutateAsync({ id: n.id, ...body })
                          }
                        />
                        <ConfirmAction
                          title="Decline request"
                          variant="destructive"
                          description="Keep the existing quotation terms and close this thread."
                          reasonRequired
                          pending={action.isPending}
                          onConfirm={(reason) =>
                            action.mutateAsync({
                              id: n.id,
                              action: "REJECT",
                              reason,
                            })
                          }
                        />
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <Empty
              title="No negotiation requests"
              description="Customer requests will appear here for review."
            />
          )
        }
      </QueryState>
    </Panel>
  );
}

/**
 * The counter-offer form. Pre-filled with whatever is currently on the table —
 * the standing counter if there is one, otherwise the customer's ask — so a
 * re-counter starts from the last position rather than from blank.
 */
function CounterOffer({
  negotiation: n,
  pending,
  onCounter,
}: {
  negotiation: Negotiation;
  pending: boolean;
  onCounter: (body: {
    action: "COUNTER";
    counterDiscountPercent: number | null;
    counterQuantity: number | null;
    counterMessage: string;
  }) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [discount, setDiscount] = useState(
    String(
      Number(n.counterDiscountPercent ?? n.requestedDiscountPercent ?? 0) || "",
    ),
  );
  const [quantity, setQuantity] = useState(
    String(n.counterQuantity ?? n.requestedQuantity ?? ""),
  );
  const [message, setMessage] = useState(n.counterMessage ?? "");
  const valid = discount !== "" || quantity !== "";
  return (
    <>
      <Button
        variant="outline"
        disabled={pending}
        onClick={() => setOpen(true)}
      >
        {n.status === "COUNTERED" ? "Revise counter" : "Counter offer"}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!pending) setOpen(v);
        }}
        title={
          n.status === "COUNTERED"
            ? "Revise your counter"
            : "Counter this request"
        }
        description="Offer different terms. The quotation is not changed until the customer accepts, so margin, risk and approval stay exactly as they are."
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await onCounter({
                action: "COUNTER",
                counterDiscountPercent:
                  discount === "" ? null : Number(discount),
                counterQuantity: quantity === "" ? null : Number(quantity),
                counterMessage: message,
              });
              setOpen(false);
            } catch {
              /* Failure feedback comes from the action hook. */
            }
          }}
        >
          <p className="muted">
            The customer asked for{" "}
            {n.requestedDiscountPercent != null
              ? `${Number(n.requestedDiscountPercent)}% discount`
              : "revised terms"}
            {n.requestedQuantity != null && ` on ${n.requestedQuantity} units`}.
          </p>
          <div className="form-grid">
            <label className="field">
              Counter discount %
              <input
                type="number"
                min={0}
                max={MAX_DISCOUNT_PERCENT}
                step="0.01"
                placeholder="Leave blank to keep"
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
              Counter quantity
              <input
                type="number"
                min={1}
                step={1}
                placeholder="Leave blank to keep"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </label>
          </div>
          <label className="field">
            Message to the customer
            <textarea
              maxLength={2000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          {!valid && (
            <p role="alert" className="field-error">
              A counter-offer must state a discount or a quantity.
            </p>
          )}
          <div className="dialog-actions">
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button disabled={pending || !valid}>
              {pending ? "Sending…" : "Send counter-offer"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

/**
 * This quotation's own health, recomputed on read. Shown next to the discount
 * risk it feeds so the score can be read against the components behind it
 * rather than appearing as a number from nowhere.
 */
function DealHealthPanel({ id, updatedAt }: { id: string; updatedAt: string }) {
  const user = useAuth((s) => s.user);
  const query = useQuery({
    queryKey: ["deal-health", id, updatedAt],
    queryFn: () => quotationApi.health(id),
    enabled: hasPermission(user, "deal_health:read"),
  });
  if (!hasPermission(user, "deal_health:read")) return null;
  return (
    <Panel title="Deal health">
      <QueryState query={query}>
        {(h) => (
          <div className="padded">
            <div className="risk-heading">
              <strong>
                {Number(h.healthScore).toFixed(2)} <small>/ 100</small>
              </strong>
              <Badge value={h.healthStatus} />
            </div>
            <div className="risk-meter">
              <span style={{ width: `${Number(h.healthScore)}%` }} />
            </div>
            <dl className="totals">
              {(
                [
                  ["Discount risk", h.discountRisk],
                  ["Approval risk", h.approvalRisk],
                  ["Delivery risk", h.deliveryRisk],
                  ["Inactivity risk", h.stallRisk ?? 0],
                ] as const
              ).map(([title, value]) => (
                <div key={title}>
                  <dt>{title}</dt>
                  <dd>{Number(value).toFixed(0)} / 100</dd>
                </div>
              ))}
              <div>
                <dt>Days stalled</dt>
                <dd>{h.daysStalled}</dd>
              </div>
            </dl>
            <p className="muted">
              A higher score means more risk. Components are weighted into the
              score by workspace configuration.
            </p>
          </div>
        )}
      </QueryState>
    </Panel>
  );
}
