import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import {
  configurationApi,
  fulfillmentApi,
  productApi,
  subscriptionPlanApi,
  upsellRuleApi,
} from "@/services";
import { useAction } from "@/hooks/data";
import {
  Badge,
  ConfirmAction,
  Notice,
  PageHeader,
  Panel,
  QueryState,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Inventory } from "@/features/fulfillment/fulfillment-page";
import { date, label, money } from "@/lib/utils";
import type {
  ApprovalRule,
  BillingInterval,
  PriceList,
  SubscriptionPlan,
  UpsellRule,
  Warehouse,
} from "@/types";
export default function ConfigurationPage() {
  const { pathname } = useLocation();
  if (pathname.includes("discounts")) return <Discounts />;
  if (pathname.includes("warehouses")) return <Warehouses />;
  if (pathname === "/price-lists") return <PriceLists />;
  if (pathname.includes("upsell")) return <UpsellRules />;
  return <SubscriptionPlans />;
}

// ==================================================================
// Subscription plans
// ==================================================================

const INTERVALS: { value: BillingInterval; title: string }[] = [
  { value: "MONTH", title: "Monthly" },
  { value: "QUARTER", title: "Quarterly" },
  { value: "YEAR", title: "Yearly" },
];

const intervalTitle = (plan: SubscriptionPlan) =>
  plan.billingIntervalCount === 1
    ? (INTERVALS.find((i) => i.value === plan.billingInterval)?.title ??
      label(plan.billingInterval))
    : `Every ${plan.billingIntervalCount} ${label(plan.billingInterval).toLowerCase()}s`;

function SubscriptionPlans() {
  const plans = useQuery({
    queryKey: ["subscription-plans"],
    queryFn: subscriptionPlanApi.list,
  });
  const [editing, setEditing] = useState<SubscriptionPlan | null>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <PageHeader
        title="Subscription plans"
        description="The shape of every recurring charge: how often it bills, for how much, and what happens mid-cycle."
        actions={
          <Button
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
          >
            New plan
          </Button>
        }
      />
      <Notice>
        Changing a plan's price applies to new subscriptions only. Existing
        subscriptions hold the price agreed on their quotation, so a repricing
        never silently re-rates a customer already on the plan.
      </Notice>
      <Panel title="Plans">
        <QueryState query={plans}>
          {(items) => (
            <DataTable
              data={items}
              columns={[
                {
                  accessorKey: "name",
                  header: "Plan",
                  cell: ({ row }) => (
                    <>
                      <strong>{row.original.name}</strong>
                      <small className="block muted">{row.original.code}</small>
                    </>
                  ),
                },
                {
                  accessorFn: (p) => p.billingInterval,
                  id: "cycle",
                  header: "Billing cycle",
                  cell: ({ row }) => intervalTitle(row.original),
                },
                {
                  accessorFn: (p) => Number(p.price),
                  id: "price",
                  header: "Price",
                  cell: ({ row }) =>
                    money(row.original.price, row.original.currency),
                },
                {
                  accessorFn: (p) => p.products?.length ?? 0,
                  id: "products",
                  header: "Products",
                  cell: ({ row }) => (
                    <>
                      {row.original.products?.length ?? 0}
                      <small className="block muted">
                        {row.original.products
                          ?.slice(0, 2)
                          .map((m) => m.product.sku)
                          .join(", ") || "Not offered on any product"}
                      </small>
                    </>
                  ),
                },
                {
                  accessorFn: (p) => p._count?.subscriptions ?? 0,
                  id: "live",
                  header: "Live subscriptions",
                },
                {
                  accessorFn: (p) => (p.isActive ? "ACTIVE" : "INACTIVE"),
                  id: "status",
                  header: "Status",
                  cell: ({ row }) => (
                    <Badge
                      value={row.original.isActive ? "ACTIVE" : "INACTIVE"}
                    />
                  ),
                },
                {
                  id: "actions",
                  header: "Actions",
                  cell: ({ row }) => (
                    <div className="actions">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setEditing(row.original);
                          setOpen(true);
                        }}
                      >
                        Edit
                      </Button>
                      <RetirePlan plan={row.original} />
                    </div>
                  ),
                },
              ]}
            />
          )}
        </QueryState>
      </Panel>
      <PlanForm
        key={editing?.id ?? "new"}
        plan={editing}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

function RetirePlan({ plan }: { plan: SubscriptionPlan }) {
  const inUse =
    (plan._count?.subscriptions ?? 0) > 0 ||
    (plan._count?.quotationLines ?? 0) > 0;
  const remove = useAction(
    () => subscriptionPlanApi.remove(plan.id),
    inUse ? "Plan deactivated" : "Plan deleted",
  );
  return (
    <ConfirmAction
      title={inUse ? "Deactivate" : "Delete"}
      variant="destructive"
      description={
        inUse
          ? `${plan.name} is carrying ${plan._count?.subscriptions ?? 0} subscription(s), so it will be deactivated rather than deleted. Existing subscriptions keep billing; the plan stops being offered on new quotations.`
          : `${plan.name} has never been used and will be removed permanently.`
      }
      pending={remove.isPending}
      onConfirm={() => remove.mutateAsync()}
    />
  );
}

function PlanForm({
  plan,
  open,
  onOpenChange,
}: {
  plan: SubscriptionPlan | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const [name, setName] = useState(plan?.name ?? "");
  const [code, setCode] = useState(plan?.code ?? "");
  const [interval, setInterval] = useState<BillingInterval>(
    plan?.billingInterval ?? "MONTH",
  );
  const [count, setCount] = useState(plan?.billingIntervalCount ?? 1);
  const [price, setPrice] = useState(Number(plan?.price ?? 0));
  const [currency, setCurrency] = useState(plan?.currency ?? "USD");
  const [proration, setProration] = useState(plan?.prorationEnabled ?? true);
  const [policy, setPolicy] = useState(
    plan?.cancellationPolicy ?? "END_OF_PERIOD",
  );
  const [isActive, setIsActive] = useState(plan?.isActive ?? true);
  const [productIds, setProductIds] = useState<string[]>(
    plan?.products?.map((m) => m.product.id) ?? [],
  );
  const products = useQuery({
    queryKey: ["products"],
    queryFn: productApi.list,
    enabled: open,
  });

  // Cadence is frozen once a plan carries live subscriptions: the periods
  // already billed were computed from it.
  const cadenceLocked = (plan?._count?.subscriptions ?? 0) > 0;

  const save = useAction(
    () =>
      subscriptionPlanApi.save(plan?.id, {
        ...(plan ? {} : { code }),
        name,
        billingInterval: interval,
        billingIntervalCount: count,
        price,
        currency,
        prorationEnabled: proration,
        cancellationPolicy: policy,
        isActive,
        productIds,
      }),
    "Subscription plan saved",
    () => onOpenChange(false),
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!save.isPending) onOpenChange(v);
      }}
      title={plan ? `Edit ${plan.name}` : "New subscription plan"}
      description="Recurring products are quoted on the plans defined here."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="form-grid">
          <label className="field">
            Plan name
            <input
              required
              maxLength={160}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            Plan code
            <input
              required
              maxLength={64}
              disabled={!!plan}
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
            <small className="muted">
              {plan
                ? "A plan's code is its stable identity and cannot be changed."
                : "Uppercase, unique across the workspace."}
            </small>
          </label>
          <label className="field">
            Billing cycle
            <select
              value={interval}
              disabled={cadenceLocked}
              onChange={(e) => setInterval(e.target.value as BillingInterval)}
            >
              {INTERVALS.map((i) => (
                <option key={i.value} value={i.value}>
                  {i.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Cycles per billing period
            <input
              type="number"
              min={1}
              max={60}
              step={1}
              required
              disabled={cadenceLocked}
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
            />
            <small className="muted">
              {cadenceLocked
                ? "Locked: this plan has live subscriptions."
                : "1 means every cycle. 3 monthly cycles is a quarter."}
            </small>
          </label>
          <label className="field">
            Price
            <input
              type="number"
              min={0}
              step="0.01"
              required
              value={price}
              onChange={(e) => setPrice(Number(e.target.value))}
            />
          </label>
          <label className="field">
            Currency
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
              {["USD", "EUR", "GBP", "INR"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Cancellation policy
            <select
              value={policy}
              onChange={(e) =>
                setPolicy(e.target.value as "IMMEDIATE" | "END_OF_PERIOD")
              }
            >
              <option value="END_OF_PERIOD">Runs to end of period</option>
              <option value="IMMEDIATE">Ends immediately</option>
            </select>
          </label>
          <label className="field">
            Offered on products
            <select
              multiple
              size={5}
              value={productIds}
              onChange={(e) =>
                setProductIds(
                  [...e.target.selectedOptions].map((o) => o.value),
                )
              }
            >
              {products.data
                ?.filter((p) => p.productType !== "ONE_TIME")
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.sku}
                  </option>
                ))}
            </select>
            <small className="muted">
              Only recurring and hybrid products can carry a plan.
            </small>
          </label>
        </div>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={proration}
            onChange={(e) => setProration(e.target.checked)}
          />
          Prorate mid-cycle changes
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
          />
          Active plan
        </label>
        <div className="dialog-actions">
          <Button disabled={save.isPending || !name.trim() || (!plan && !code.trim())}>
            {save.isPending ? "Saving…" : "Save plan"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ==================================================================
// Upsell / cross-sell rules
// ==================================================================

/**
 * UPSELL vs CROSS-SELL
 * An upsell offers a better version of what is already on the quotation; a
 * cross-sell offers something that goes with it. Both are stored the same way
 * and only the type distinguishes them in the recommendation copy.
 */
function UpsellRules() {
  const rules = useQuery({
    queryKey: ["upsell-rules"],
    queryFn: upsellRuleApi.list,
  });
  const [editing, setEditing] = useState<UpsellRule | null>(null);
  const [open, setOpen] = useState(false);
  const [type, setType] = useState("");

  return (
    <>
      <PageHeader
        title="Upsell & cross-sell rules"
        description="Decide what gets recommended alongside each product, and the margin floor below which it never is."
        actions={
          <Button
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
          >
            New rule
          </Button>
        }
      />
      <Notice>
        A recommendation is suppressed when the margin this customer's pricing
        would actually earn falls below the rule's floor. Suggesting something
        that erodes margin is worse than suggesting nothing.
      </Notice>
      <Panel
        title="Rules"
        actions={
          <select
            aria-label="Filter rule type"
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            <option value="">All rule types</option>
            <option value="UPSELL">Upsell</option>
            <option value="CROSS_SELL">Cross-sell</option>
          </select>
        }
      >
        <QueryState query={rules}>
          {(items) => (
            <DataTable
              data={items.filter((r) => !type || r.ruleType === type)}
              columns={[
                {
                  accessorFn: (r) => r.sourceProduct.name,
                  id: "source",
                  header: "When the quotation contains",
                  cell: ({ row }) => (
                    <>
                      <strong>{row.original.sourceProduct.name}</strong>
                      <small className="block muted">
                        {row.original.sourceProduct.sku}
                      </small>
                    </>
                  ),
                },
                {
                  accessorFn: (r) => r.suggestedProduct.name,
                  id: "suggested",
                  header: "Recommend",
                  cell: ({ row }) => (
                    <>
                      <strong>{row.original.suggestedProduct.name}</strong>
                      <small className="block muted">
                        {row.original.suggestedProduct.sku}
                      </small>
                    </>
                  ),
                },
                {
                  accessorKey: "ruleType",
                  header: "Type",
                  cell: ({ row }) => <Badge value={row.original.ruleType} />,
                },
                {
                  accessorFn: (r) => Number(r.score),
                  id: "score",
                  header: "Affinity",
                  cell: ({ row }) => `${Number(row.original.score)} / 100`,
                },
                {
                  accessorFn: (r) => Number(r.minimumMarginPercent),
                  id: "floor",
                  header: "Margin floor",
                  cell: ({ row }) =>
                    `${Number(row.original.minimumMarginPercent)}%`,
                },
                {
                  accessorFn: (r) => (r.isActive ? "ACTIVE" : "INACTIVE"),
                  id: "status",
                  header: "Status",
                  cell: ({ row }) => (
                    <Badge
                      value={row.original.isActive ? "ACTIVE" : "INACTIVE"}
                    />
                  ),
                },
                {
                  id: "actions",
                  header: "Actions",
                  cell: ({ row }) => (
                    <div className="actions">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setEditing(row.original);
                          setOpen(true);
                        }}
                      >
                        Edit
                      </Button>
                      <DeleteRule rule={row.original} />
                    </div>
                  ),
                },
              ]}
            />
          )}
        </QueryState>
      </Panel>
      <RuleForm
        key={editing?.id ?? "new"}
        rule={editing}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

function DeleteRule({ rule }: { rule: UpsellRule }) {
  const remove = useAction(
    () => upsellRuleApi.remove(rule.id),
    "Rule deleted",
  );
  return (
    <ConfirmAction
      title="Delete"
      variant="destructive"
      description={`Stop recommending ${rule.suggestedProduct.name} alongside ${rule.sourceProduct.name}. Recommendations already accepted on a quotation are unaffected.`}
      pending={remove.isPending}
      onConfirm={() => remove.mutateAsync()}
    />
  );
}

function RuleForm({
  rule,
  open,
  onOpenChange,
}: {
  rule: UpsellRule | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const [source, setSource] = useState(rule?.sourceProductId ?? "");
  const [suggested, setSuggested] = useState(rule?.suggestedProductId ?? "");
  const [ruleType, setRuleType] = useState(rule?.ruleType ?? "CROSS_SELL");
  const [score, setScore] = useState(Number(rule?.score ?? 50));
  const [floor, setFloor] = useState(Number(rule?.minimumMarginPercent ?? 0));
  const [isActive, setIsActive] = useState(rule?.isActive ?? true);
  const products = useQuery({
    queryKey: ["products"],
    queryFn: productApi.list,
    enabled: open,
  });
  const save = useAction(
    () =>
      upsellRuleApi.save(rule?.id, {
        sourceProductId: source,
        suggestedProductId: suggested,
        ruleType,
        score,
        minimumMarginPercent: floor,
        isActive,
      }),
    "Rule saved",
    () => onOpenChange(false),
  );

  const sameProduct = !!source && source === suggested;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!save.isPending) onOpenChange(v);
      }}
      title={rule ? "Edit rule" : "New recommendation rule"}
      description="Recommendations appear inside the quotation builder, ranked by affinity, promotion and this deal's own margin."
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <label className="field">
          When the quotation contains
          <select
            required
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <option value="">Select a product</option>
            {products.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.sku}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Recommend
          <select
            required
            value={suggested}
            onChange={(e) => setSuggested(e.target.value)}
          >
            <option value="">Select a product</option>
            {products.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.sku}
              </option>
            ))}
          </select>
        </label>
        {sameProduct && (
          <p role="alert" className="field-error">
            A product cannot be recommended alongside itself.
          </p>
        )}
        <div className="form-grid">
          <label className="field">
            Rule type
            <select
              value={ruleType}
              onChange={(e) =>
                setRuleType(e.target.value as "UPSELL" | "CROSS_SELL")
              }
            >
              <option value="UPSELL">Upsell · a better version</option>
              <option value="CROSS_SELL">Cross-sell · goes with it</option>
            </select>
          </label>
          <label className="field">
            Affinity score
            <input
              type="number"
              min={0}
              max={100}
              step="0.01"
              required
              value={score}
              onChange={(e) => setScore(Number(e.target.value))}
            />
            <small className="muted">Higher ranks the suggestion higher.</small>
          </label>
          <label className="field">
            Minimum margin %
            <input
              type="number"
              min={0}
              max={100}
              step="0.01"
              required
              value={floor}
              onChange={(e) => setFloor(Number(e.target.value))}
            />
            <small className="muted">
              Below this the recommendation is suppressed.
            </small>
          </label>
        </div>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
          />
          Active rule
        </label>
        <div className="dialog-actions">
          <Button
            disabled={save.isPending || !source || !suggested || sameProduct}
          >
            {save.isPending ? "Saving…" : "Save rule"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
function Discounts() {
  const tiers = useQuery({
    queryKey: ["discount-tiers"],
    queryFn: configurationApi.tiers,
  });
  const categories = useQuery({
    queryKey: ["category-ceilings"],
    queryFn: configurationApi.categories,
  });
  const rules = useQuery({
    queryKey: ["approval-rules"],
    queryFn: configurationApi.rules,
  });
  return (
    <>
      <PageHeader
        title="Discount tiers & approval chain"
        description="Define commercial guardrails that protect every deal."
      />
      <Notice>
        The stricter customer-tier or product-category ceiling applies to each
        line. A category limit can override the tier allowance.
      </Notice>
      <div className="two-columns">
        <Panel title="Tier discount ceilings">
          <QueryState query={tiers}>
            {(items) => (
              <div className="padded stack">
                {items.map((t) => (
                  <Ceiling
                    key={t.id + String(t.maxDiscountPercent)}
                    title={t.customerTier.name}
                    value={Number(t.maxDiscountPercent)}
                    path="/discount-tiers"
                    payload={{ customerTierId: t.customerTierId }}
                  />
                ))}
              </div>
            )}
          </QueryState>
        </Panel>
        <Panel title="Category discount ceilings">
          <QueryState query={categories}>
            {(items) => (
              <div className="padded stack">
                {items.map((c) => (
                  <Ceiling
                    key={c.id + String(c.maxDiscountPercent)}
                    title={c.category.name}
                    value={Number(c.maxDiscountPercent)}
                    path="/discount-tiers/category-ceilings"
                    payload={{ categoryId: c.categoryId }}
                  />
                ))}
              </div>
            )}
          </QueryState>
        </Panel>
      </div>
      <Panel
        title="Approval chain"
        subtitle="Rules are evaluated by priority against the blended risk score."
      >
        <QueryState query={rules}>
          {(items) => (
            <div className="padded stack">
              {items.map((r) => (
                <Rule
                  key={r.id + String(r.minRiskScore) + String(r.maxRiskScore)}
                  rule={r}
                />
              ))}
            </div>
          )}
        </QueryState>
      </Panel>
    </>
  );
}
function Ceiling({
  title,
  value,
  path,
  payload,
}: {
  title: string;
  value: number;
  path: string;
  payload: Record<string, string>;
}) {
  const [percent, setPercent] = useState(value);
  const save = useAction(
    () =>
      configurationApi.save(path, { ...payload, maxDiscountPercent: percent }),
    "Discount ceiling saved",
  );
  return (
    <form
      className="config-row"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <label className="inline-label">
        <strong>{title}</strong>
        <input
          aria-label={`${title} discount ceiling`}
          type="number"
          min={0}
          max={100}
          step="0.01"
          required
          className="number-input"
          value={percent}
          onChange={(e) => setPercent(Number(e.target.value))}
        />
        %
      </label>
      <Button
        variant="outline"
        size="sm"
        disabled={save.isPending || value === percent}
      >
        Save
      </Button>
    </form>
  );
}
function Rule({ rule: r }: { rule: ApprovalRule }) {
  const [min, setMin] = useState(Number(r.minRiskScore));
  const [max, setMax] = useState(
    r.maxRiskScore == null ? "" : String(r.maxRiskScore),
  );
  const save = useAction(
    () =>
      configurationApi.save(
        "/approval-rules",
        { minRiskScore: min, maxRiskScore: max === "" ? null : Number(max) },
        r.id,
      ),
    "Approval rule saved",
  );
  return (
    <form
      className="rule-row"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div>
        <h3>{r.name}</h3>
        <p>
          {r.chainSteps?.map((s) => label(s.role.name)).join(" → ") ||
            label(r.requiredLevel)}{" "}
          · Priority {r.priority}
        </p>
      </div>
      <div className="actions">
        <label className="field">
          Min score
          <input
            type="number"
            min={0}
            max={100}
            step="0.01"
            value={min}
            onChange={(e) => setMin(Number(e.target.value))}
          />
        </label>
        <label className="field">
          Max score
          <input
            type="number"
            min={min}
            max={100}
            step="0.01"
            value={max}
            onChange={(e) => setMax(e.target.value)}
          />
        </label>
        <Button variant="outline" disabled={save.isPending}>
          Save rule
        </Button>
      </div>
    </form>
  );
}
function Warehouses() {
  const query = useQuery({
    queryKey: ["warehouses"],
    queryFn: fulfillmentApi.warehouses,
  });
  return (
    <>
      <PageHeader
        title="Warehouse configuration"
        description="Manage fulfillment locations and inventory."
        actions={<WarehouseForm />}
      />
      <Panel title="Warehouses">
        <QueryState query={query}>
          {(items) => (
            <DataTable
              data={items}
              columns={[
                { accessorKey: "name", header: "Warehouse" },
                { accessorKey: "code", header: "Code" },
                { accessorKey: "address", header: "Address" },
                {
                  accessorKey: "shippingCostWeight",
                  header: "Shipping cost weight",
                },
                {
                  accessorKey: "isActive",
                  header: "Status",
                  cell: ({ row }) => (
                    <Badge
                      value={row.original.isActive ? "ACTIVE" : "INACTIVE"}
                    />
                  ),
                },
                {
                  id: "edit",
                  header: "Actions",
                  cell: ({ row }) => <WarehouseForm warehouse={row.original} />,
                },
              ]}
            />
          )}
        </QueryState>
      </Panel>
      <Inventory />
      <StockForm />
    </>
  );
}
function WarehouseForm({ warehouse: w }: { warehouse?: Warehouse }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(w?.name ?? "");
  const [code, setCode] = useState(w?.code ?? "");
  const [address, setAddress] = useState(w?.address ?? "");
  const [weight, setWeight] = useState(Number(w?.shippingCostWeight ?? 0));
  const save = useAction(
    () =>
      configurationApi.save(
        "/warehouses",
        { name, code, address, shippingCostWeight: weight, isActive: true },
        w?.id,
      ),
    "Warehouse saved",
    () => setOpen(false),
  );
  return (
    <>
      <Button variant={w ? "outline" : "default"} onClick={() => setOpen(true)}>
        {w ? "Edit" : "New warehouse"}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={w ? "Edit warehouse" : "New warehouse"}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <label className="field">
            Name
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            Code
            <input
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <label className="field">
            Address
            <textarea
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </label>
          <label className="field">
            Shipping cost weight
            <input
              type="number"
              min={0}
              step="0.01"
              required
              value={weight}
              onChange={(e) => setWeight(Number(e.target.value))}
            />
          </label>
          <Button disabled={save.isPending}>Save warehouse</Button>
        </form>
      </Dialog>
    </>
  );
}
function StockForm() {
  const warehouses = useQuery({
    queryKey: ["warehouses"],
    queryFn: fulfillmentApi.warehouses,
  });
  const products = useQuery({
    queryKey: ["products"],
    queryFn: productApi.list,
  });
  const [warehouse, setWarehouse] = useState("");
  const [product, setProduct] = useState("");
  const [quantity, setQuantity] = useState(0);
  const save = useAction(
    () =>
      configurationApi.save(`/warehouses/${warehouse}/inventory`, {
        productId: product,
        quantityOnHand: quantity,
        reorderLevel: 0,
        reorderQuantity: 0,
      }),
    "Inventory saved",
  );
  return (
    <Panel title="Set quantity on hand">
      <form
        className="form-grid padded"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <label className="field">
          Warehouse
          <select
            required
            value={warehouse}
            onChange={(e) => setWarehouse(e.target.value)}
          >
            <option value="">Select warehouse</option>
            {warehouses.data?.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Product
          <select
            required
            value={product}
            onChange={(e) => setProduct(e.target.value)}
          >
            <option value="">Select product</option>
            {products.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Quantity on hand
          <input
            type="number"
            min={0}
            step={1}
            required
            value={quantity}
            onChange={(e) => setQuantity(Number(e.target.value))}
          />
        </label>
        <div className="form-full">
          <Button disabled={save.isPending}>Save inventory</Button>
        </div>
      </form>
    </Panel>
  );
}
function PriceLists() {
  const query = useQuery({
    queryKey: ["price-lists"],
    queryFn: configurationApi.priceLists,
  });
  const [selected, setSelected] = useState("");
  const detail = useQuery({
    queryKey: ["price-list", selected],
    queryFn: () => configurationApi.priceList(selected),
    enabled: !!selected,
  });
  return (
    <>
      <PageHeader
        title="Price lists"
        description="Consistent pricing for every customer tier and quantity."
        actions={<PriceListForm />}
      />
      <Panel>
        <QueryState query={query}>
          {(items) => (
            <DataTable
              data={items}
              columns={[
                {
                  accessorKey: "name",
                  header: "Price list",
                  cell: ({ row }) => (
                    <button
                      className="text-link"
                      onClick={() => setSelected(row.original.id)}
                    >
                      {row.original.name}
                    </button>
                  ),
                },
                {
                  accessorFn: (p) => p.customerTier?.name ?? "Default",
                  header: "Customer tier",
                },
                { accessorKey: "currency", header: "Currency" },
                {
                  accessorKey: "validFrom",
                  header: "Valid from",
                  cell: ({ row }) => date(row.original.validFrom),
                },
                {
                  accessorKey: "isActive",
                  header: "Status",
                  cell: ({ row }) => (
                    <Badge
                      value={row.original.isActive ? "ACTIVE" : "INACTIVE"}
                    />
                  ),
                },
              ]}
            />
          )}
        </QueryState>
      </Panel>
      {selected && (
        <QueryState query={detail}>
          {(p) => (
            <Panel title={p.name} actions={<PriceItemForm priceList={p} />}>
              <DataTable
                data={p.items ?? []}
                columns={[
                  {
                    accessorFn: (r) =>
                      r.product?.name ?? r.productId ?? "Variant",
                    header: "Product",
                  },
                  {
                    accessorKey: "minimumQuantity",
                    header: "Minimum quantity",
                  },
                  {
                    accessorKey: "maximumQuantity",
                    header: "Maximum quantity",
                  },
                  {
                    accessorKey: "price",
                    header: "Price",
                    cell: ({ row }) => money(row.original.price, p.currency),
                  },
                ]}
              />
            </Panel>
          )}
        </QueryState>
      )}
    </>
  );
}
function PriceListForm() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [tier, setTier] = useState("");
  const tiers = useQuery({
    queryKey: ["discount-tiers"],
    queryFn: configurationApi.tiers,
  });
  const save = useAction(
    () =>
      configurationApi.save("/price-lists", {
        name,
        code,
        currency,
        customerTierId: tier || null,
        validFrom: new Date().toISOString(),
        isActive: true,
      }),
    "Price list created",
    () => setOpen(false),
  );
  return (
    <>
      <Button onClick={() => setOpen(true)}>New price list</Button>
      <Dialog open={open} onOpenChange={setOpen} title="New price list">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <label className="field">
            Name
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            Code
            <input
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <label className="field">
            Currency
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
              {["USD", "EUR", "GBP", "INR"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Customer tier
            <select value={tier} onChange={(e) => setTier(e.target.value)}>
              <option value="">Default · All tiers</option>
              {tiers.data?.map((t) => (
                <option key={t.id} value={t.customerTierId}>
                  {t.customerTier.name}
                </option>
              ))}
            </select>
          </label>
          <Button disabled={save.isPending}>Create price list</Button>
        </form>
      </Dialog>
    </>
  );
}
function PriceItemForm({ priceList: p }: { priceList: PriceList }) {
  const [open, setOpen] = useState(false);
  const [product, setProduct] = useState("");
  const [price, setPrice] = useState(0);
  const [min, setMin] = useState(1);
  const products = useQuery({
    queryKey: ["products"],
    queryFn: productApi.list,
    enabled: open,
  });
  const save = useAction(
    () =>
      configurationApi.save(`/price-lists/${p.id}/items`, {
        productId: product,
        price,
        minimumQuantity: min,
      }),
    "Price rule created",
    () => setOpen(false),
  );
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Add price rule
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title="Add price rule">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <label className="field">
            Product
            <select
              required
              value={product}
              onChange={(e) => setProduct(e.target.value)}
            >
              <option value="">Select product</option>
              {products.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Price ({p.currency})
            <input
              required
              min={0}
              type="number"
              step="0.01"
              value={price}
              onChange={(e) => setPrice(Number(e.target.value))}
            />
          </label>
          <label className="field">
            Minimum quantity
            <input
              required
              min={1}
              type="number"
              step={1}
              value={min}
              onChange={(e) => setMin(Number(e.target.value))}
            />
          </label>
          <Button disabled={save.isPending}>Save rule</Button>
        </form>
      </Dialog>
    </>
  );
}
