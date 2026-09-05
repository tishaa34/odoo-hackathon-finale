import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { configurationApi, fulfillmentApi, productApi } from "@/services";
import { useAction } from "@/hooks/data";
import {
  Badge,
  Notice,
  PageHeader,
  Panel,
  QueryState,
  Empty,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Inventory } from "@/features/fulfillment/fulfillment-page";
import { date, label, money } from "@/lib/utils";
import type { ApprovalRule, PriceList, Warehouse } from "@/types";
export default function ConfigurationPage() {
  const { pathname } = useLocation();
  if (pathname.includes("discounts")) return <Discounts />;
  if (pathname.includes("warehouses")) return <Warehouses />;
  if (pathname === "/price-lists") return <PriceLists />;
  return (
    <>
      <PageHeader
        title={
          pathname.includes("upsell")
            ? "Upsell / cross-sell rules"
            : "Subscription plans"
        }
        description="Workspace configuration"
      />
      <Panel>
        <Empty
          title="Managed by your workspace administrator"
          description={
            pathname.includes("upsell")
              ? "Recommendation rules are configured in the service. Product recommendations are available inside each quotation."
              : "Plans are configured in the service and assigned to recurring products. Open a product to review its linked plans."
          }
        />
        <div className="padded">
          <Notice>
            Management actions are not available in this workspace yet.
          </Notice>
        </div>
      </Panel>
    </>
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
