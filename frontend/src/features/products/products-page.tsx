import { useState } from "react";
import { CurrencySelect } from "@/components/currency-select";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Plus, Tag } from "lucide-react";
import { productApi, configurationApi } from "@/services";
import { useAction } from "@/hooks/data";
import { hasPermission, useAuth } from "@/stores/auth";
import {
  Badge,
  Notice,
  PageHeader,
  Panel,
  QueryState,
  Stat,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { money, label } from "@/lib/utils";
import type { BillingInterval, Category, Product } from "@/types";
function ProductPriceLists({ productId }: { productId: string }) {
  const user = useAuth((s) => s.user);
  const query = useQuery({
    queryKey: ["product-prices", productId],
    queryFn: async () => {
      const lists = await configurationApi.priceLists();
      const detailed = await Promise.all(
        lists.map((p) => configurationApi.priceList(p.id)),
      );
      return detailed.flatMap((p) =>
        [...(p.items ?? []), ...(p.allProductsDiscountPercent == null ? [] : [{
          id: `${p.id}-all`, productId, minimumQuantity: 1, price: 0,
          discountPercent: p.allProductsDiscountPercent,
        }])]
          .filter((i) => i.productId === productId)
          .map((i) => ({
            ...i,
            priceListName: i.id === `${p.id}-all` ? `${p.name} (all products)` : p.name,
            currency: p.currency,
            tier: p.customerTier?.name ?? "Default",
          })),
      );
    },
    enabled: hasPermission(user, "price_list:read"),
  });
  if (!hasPermission(user, "price_list:read")) return null;
  return (
    <Panel title="Price lists">
      <QueryState query={query}>
        {(items) => (
          <DataTable
            data={items}
            columns={[
              { accessorKey: "priceListName", header: "Price list" },
              { accessorKey: "tier", header: "Tier" },
              { accessorKey: "currency", header: "Currency" },
              { accessorKey: "minimumQuantity", header: "Minimum quantity" },
              {
                accessorKey: "discountPercent",
                header: "Product discount",
                cell: ({ row }) =>
                  row.original.discountPercent == null ? "Legacy fixed-price rule" : `${Number(row.original.discountPercent)}%`,
              },
            ]}
          />
        )}
      </QueryState>
    </Panel>
  );
}
export default function ProductsPage() {
  const { id } = useParams();
  // /products/new is its own route and carries no :id, so the creation form is
  // identified by the path rather than by the parameter.
  const creating = useLocation().pathname.endsWith("/products/new");
  if (creating) return <ProductForm />;
  return id ? <Detail id={id} /> : <List />;
}
function List() {
  const user = useAuth((s) => s.user);
  const query = useQuery({ queryKey: ["products"], queryFn: productApi.list });
  const prices = useQuery({
    queryKey: ["price-lists"],
    queryFn: configurationApi.priceLists,
    enabled: hasPermission(user, "price_list:read"),
  });
  return (
    <>
      <PageHeader
        title="Products"
        description="One catalog for your products, services, and recurring plans."
        actions={
          <>
            <CategoryManager />
            {hasPermission(user, "price_list:write") && (
              <Button asChild variant="outline">
                <Link to="/price-lists">Manage price fields</Link>
              </Button>
            )}
            {hasPermission(user, "product:write") && (
              <Button asChild>
                <Link to="/products/new">
                  <Plus size={16} />
                  New product
                </Link>
              </Button>
            )}
          </>
        }
      />
      <QueryState query={query}>
        {(items) => (
          <>
            <div className="stats">
              <Stat
                title="Total products"
                value={items.length}
                note="Products and services"
              />
              <Stat
                title="Price lists"
                value={prices.data?.length ?? "—"}
                note="Customer-specific pricing"
              />
              <Stat
                title="Variants"
                value={items.reduce((n, p) => n + (p.variants?.length ?? 0), 0)}
                note="Active product variations"
              />
            </div>
            <Panel>
              <DataTable
                data={items}
                columns={[
                  {
                    accessorKey: "name",
                    header: "Product name",
                    cell: ({ row }) => (
                      <Link
                        className="text-link"
                        to={`/products/${row.original.id}`}
                      >
                        {row.original.name}
                        <small className="block muted">
                          {row.original.sku}
                        </small>
                      </Link>
                    ),
                  },
                  {
                    accessorFn: (p) => p.category.name,
                    id: "category",
                    header: "Category",
                  },
                  {
                    accessorFn: (p) => p.variants?.length ?? 0,
                    header: "Variants",
                  },
                  {
                    accessorFn: (p) => Number(p.basePrice),
                    id: "price",
                    header: "Catalogue price",
                    cell: ({ row }) => (
                      <>
                        {money(row.original.basePrice, row.original.currency)}{" "}
                        {row.original.currency}
                        <small className="block muted">
                          {/* price x 100 / (100 + tax) — the figure a
                              quotation applies tax to. */}
                          {money(
                            (Number(row.original.basePrice) * 100) /
                              (100 + Number(row.original.taxRate)),
                            row.original.currency,
                          )}{" "}
                          + {Number(row.original.taxRate)}% tax
                        </small>
                      </>
                    ),
                  },
                  { accessorKey: "unit", header: "Unit" },
                  {
                    accessorFn: (p) => p.productType,
                    id: "billing",
                    header: "Billing",
                    cell: ({ row }) => (
                      <Badge value={row.original.productType} />
                    ),
                  },
                  {
                    accessorFn: (p) => (p.isActive ? "ACTIVE" : "INACTIVE"),
                    header: "Status",
                    cell: ({ row }) => (
                      <Badge
                        value={row.original.isActive ? "ACTIVE" : "INACTIVE"}
                      />
                    ),
                  },
                ]}
              />
            </Panel>
          </>
        )}
      </QueryState>
    </>
  );
}
function Detail({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ["product", id],
    queryFn: () => productApi.get(id),
  });
  return (
    <QueryState query={query}>
      {(p) => <ProductForm key={p.id + p.updatedAt} product={p} />}
    </QueryState>
  );
}
/**
 * A cadence price is optional and empty means "not sold on this cycle", so it
 * is held as a string and only converted on submit; a number field with 0 in
 * it cannot express "not offered".
 */
const cadencePrice = z
  .string()
  .refine((v) => v === "" || (Number.isFinite(Number(v)) && Number(v) >= 0), {
    message: "Enter a price of 0 or more, or leave it blank",
  });

const CADENCES: { key: BillingInterval; title: string; hint: string }[] = [
  { key: "MONTH", title: "Monthly price", hint: "Billed every month" },
  { key: "QUARTER", title: "Quarterly price", hint: "Billed every 3 months" },
  { key: "YEAR", title: "Yearly price", hint: "Billed once a year" },
];

const schema = z
  .object({
    name: z.string().trim().min(1).max(160),
    sku: z.string().trim().min(1).max(64),
    categoryId: z.string().min(1, "Select a category"),
    description: z.string().max(1000),
    basePrice: z.number().min(0),
    currency: z.string().regex(/^[A-Z]{3}$/),
    costPrice: z.number().min(0),
    unit: z.string().min(1),
    taxRate: z.number().min(0).max(100),
    productType: z.enum(["ONE_TIME", "RECURRING", "HYBRID"]),
    isActive: z.boolean(),
    isPromoted: z.boolean(),
    recurringCurrency: z.string().min(3),
    MONTH: cadencePrice,
    QUARTER: cadencePrice,
    YEAR: cadencePrice,
  })
  .refine(
    (v) =>
      v.productType === "ONE_TIME" ||
      v.MONTH !== "" ||
      v.QUARTER !== "" ||
      v.YEAR !== "",
    {
      message:
        "A recurring product needs at least one of a monthly, quarterly or yearly price before it can be quoted",
      path: ["MONTH"],
    },
  );
function ProductForm({ product: p }: { product?: Product }) {
  const user = useAuth((s) => s.user);
  const write = hasPermission(user, "product:write");
  const navigate = useNavigate();
  const categories = useQuery({
    queryKey: ["categories"],
    queryFn: productApi.categories,
  });
  // The product's existing plans are read back as cadence prices, so the form
  // shows what the product is actually sold on rather than an empty grid.
  const planPrice = (interval: BillingInterval) => {
    const plan = p?.subscriptionPlans?.find(
      (m) =>
        m.subscriptionPlan.billingInterval === interval &&
        m.subscriptionPlan.isActive,
    )?.subscriptionPlan;
    return plan ? String(Number(plan.price)) : "";
  };
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: p
      ? {
          name: p.name,
          sku: p.sku,
          categoryId: p.categoryId,
          description: p.description ?? "",
          basePrice: Number(p.basePrice),
          currency: p.currency,
          costPrice: Number(p.costPrice),
          unit: p.unit,
          taxRate: Number(p.taxRate),
          productType: p.productType,
          isActive: p.isActive,
          isPromoted: p.isPromoted,
          recurringCurrency:
            p.subscriptionPlans?.[0]?.subscriptionPlan.currency ?? "USD",
          MONTH: planPrice("MONTH"),
          QUARTER: planPrice("QUARTER"),
          YEAR: planPrice("YEAR"),
        }
      : {
          name: "",
          sku: "",
          categoryId: "",
          description: "",
          basePrice: 0,
          currency: "USD",
          costPrice: 0,
          unit: "unit",
          taxRate: 0,
          productType: "ONE_TIME",
          isActive: true,
          isPromoted: false,
          recurringCurrency: "USD",
          MONTH: "",
          QUARTER: "",
          YEAR: "",
        },
  });
  const save = useAction(
    (values: z.infer<typeof schema>) => {
      const { MONTH, QUARTER, YEAR, recurringCurrency, ...product } = values;
      // A blank cadence is sent as null, which withdraws that plan. Sending
      // undefined instead would leave a withdrawn cadence silently in place.
      const cadence = { MONTH, QUARTER, YEAR };
      const recurringPrices = Object.fromEntries(
        CADENCES.map(({ key }) => [
          key,
          cadence[key] === "" ? null : Number(cadence[key]),
        ]),
      );
      return productApi.save(p?.id, {
        ...product,
        ...(product.productType === "ONE_TIME"
          ? {}
          : { recurringPrices, recurringCurrency }),
      });
    },
    "Product saved",
    (r) => navigate(`/products/${r.id}`),
  );
  return (
    <>
      <PageHeader
        title={p?.name ?? "New product"}
        description="Manage commercial information and product options."
      />
      <Panel title="General information">
        <QueryState query={categories}>
          {(items) => (
            <form
              className="padded"
              onSubmit={form.handleSubmit((v) => save.mutate(v))}
            >
              <fieldset disabled={!write || save.isPending}>
                <div className="form-grid">
                  {(
                    [
                      { key: "name", title: "Product name" },
                      { key: "sku", title: "SKU" },
                      { key: "unit", title: "Unit" },
                    ] as const
                  ).map((f) => (
                    <label className="field" key={f.key}>
                      {f.title}
                      <input {...form.register(f.key)} />
                    </label>
                  ))}
                  <label className="field">
                    Category
                    <select {...form.register("categoryId")}>
                      <option value="">Select category</option>
                      {items.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {(
                    [
                      {
                        key: "basePrice",
                        title: `Price (incl. tax) · ${form.watch("currency")}`,
                        hint: "What the customer pays. Tax is divided out of this on the quotation.",
                      },
                      {
                        key: "costPrice",
                        title: `Cost price · ${form.watch("currency")}`,
                        hint: "Excluding tax; same currency as the product price",
                      },
                      {
                        key: "taxRate",
                        title: "Tax %",
                        hint: "Applied within the price above",
                      },
                    ] as const
                  ).map((f) => (
                    <label className="field" key={f.key}>
                      {f.title}
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        max={f.key === "taxRate" ? 100 : undefined}
                        {...form.register(f.key, { valueAsNumber: true })}
                      />
                      <small className="muted">{f.hint}</small>
                    </label>
                  ))}
                  <label className="field">
                    Price unit / currency
                    <CurrencySelect
                      {...form.register("currency")}
                      value={form.watch("currency")}
                    />
                    <small className="muted">
                      Base price, cost, and variant adjustments use this
                      currency. Quotations convert automatically.
                    </small>
                  </label>
                  <label className="field">
                    Subscription / billing type
                    <select {...form.register("productType")}>
                      <option value="ONE_TIME">No · One-time</option>
                      <option value="RECURRING">Yes · Recurring</option>
                      <option value="HYBRID">Hybrid</option>
                    </select>
                  </label>
                  <label className="field form-full">
                    Description
                    <textarea {...form.register("description")} />
                  </label>
                  <label className="checkbox-label">
                    <input type="checkbox" {...form.register("isActive")} />
                    Active product
                  </label>
                  <label className="checkbox-label">
                    <input type="checkbox" {...form.register("isPromoted")} />
                    Promoted product
                  </label>
                </div>
              </fieldset>
              {Object.entries(form.formState.errors).map(([key, value]) => (
                <p key={key} role="alert" className="field-error">
                  {label(key)}: {value.message}
                </p>
              ))}
              {write && (
                <Button disabled={save.isPending}>
                  {save.isPending ? "Saving…" : "Save product"}
                </Button>
              )}
            </form>
          )}
        </QueryState>
      </Panel>
      {form.watch("productType") !== "ONE_TIME" && (
        <Panel
          title="Recurring pricing"
          subtitle="Set a price for each cycle you sell this product on. These are saved as subscription plans and offered when the product is quoted."
        >
          <div className="padded">
            <div className="form-grid">
              <label className="field">
                Plan currency
                <select
                  disabled={!write}
                  {...form.register("recurringCurrency")}
                >
                  {["USD", "EUR", "GBP", "INR"].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              {CADENCES.map((c) => (
                <label className="field" key={c.key}>
                  {c.title}
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    placeholder="Not offered"
                    disabled={!write}
                    {...form.register(c.key)}
                  />
                  <small className="muted">
                    {c.hint} · leave blank to withdraw this cycle
                  </small>
                </label>
              ))}
            </div>
            {p?.subscriptionPlans?.length ? (
              <p className="muted">
                Currently sold as{" "}
                {p.subscriptionPlans
                  .filter((m) => m.subscriptionPlan.isActive)
                  .map(
                    (m) =>
                      `${label(m.subscriptionPlan.billingInterval)} at ${money(
                        m.subscriptionPlan.price,
                        m.subscriptionPlan.currency,
                      )}`,
                  )
                  .join(" · ") || "no active plan"}
                .
              </p>
            ) : (
              <Notice>
                A recurring product cannot be added to a quotation until at
                least one cycle has a price.
              </Notice>
            )}
          </div>
        </Panel>
      )}
      {p && (
        <>
          <Panel
            title="Variants"
            actions={
              write && <VariantForm productId={p.id} currency={p.currency} />
            }
          >
            <DataTable
              data={p.variants ?? []}
              columns={[
                { accessorKey: "name", header: "Variant / attributes" },
                { accessorKey: "sku", header: "SKU" },
                {
                  accessorKey: "priceAdjustment",
                  header: "Extra price",
                  cell: ({ row }) =>
                    `${money(row.original.priceAdjustment, p.currency)} ${p.currency}`,
                },
              ]}
            />
          </Panel>
          <ProductPriceLists productId={p.id} />
          <Notice>
            Quantity on hand is managed per warehouse.{" "}
            {hasPermission(user, "inventory:write") ? (
              <Link className="text-link" to="/configuration/warehouses">
                Manage inventory →
              </Link>
            ) : (
              "Contact your operations team for stock changes."
            )}
          </Notice>
        </>
      )}
    </>
  );
}
function VariantForm({
  productId,
  currency,
}: {
  productId: string;
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [sku, setSku] = useState("");
  const [price, setPrice] = useState(0);
  const save = useAction(
    () =>
      productApi.variant(productId, {
        name,
        sku,
        priceAdjustment: price,
        costPriceAdjustment: 0,
        attributeValueIds: [],
        isActive: true,
      }),
    "Variant created",
    () => setOpen(false),
  );
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Add variant
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title="New variant">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <label className="field">
            Variant name
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            SKU
            <input
              required
              value={sku}
              onChange={(e) => setSku(e.target.value)}
            />
          </label>
          <label className="field">
            Extra price ({currency})
            <input
              type="number"
              step="0.01"
              required
              value={price}
              onChange={(e) => setPrice(Number(e.target.value))}
            />
          </label>
          <Button disabled={save.isPending}>Create variant</Button>
        </form>
      </Dialog>
    </>
  );
}

/**
 * Category administration.
 *
 * Gated on config:write, which only ADMIN holds — categories carry the
 * discount ceilings that govern every line in their category, so adding one is
 * a governance act, not catalogue housekeeping.
 */
function CategoryManager() {
  const user = useAuth((s) => s.user);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Category | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isActive, setIsActive] = useState(true);
  const categories = useQuery({
    queryKey: ["categories"],
    queryFn: productApi.categories,
    enabled: open,
  });
  const save = useAction(
    () =>
      productApi.saveCategory(editing?.id, {
        name,
        description: description || undefined,
        isActive,
      }),
    "Category saved",
    () => reset(),
  );

  const reset = () => {
    setEditing(null);
    setName("");
    setDescription("");
    setIsActive(true);
  };

  if (!hasPermission(user, "config:write")) return null;

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Tag size={16} />
        Categories
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!save.isPending) {
            setOpen(v);
            if (!v) reset();
          }
        }}
        title="Product categories"
        description="Categories group the catalogue and carry their own discount ceiling."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <label className="field">
            {editing ? `Rename ${editing.name}` : "New category name"}
            <input
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="field">
            Description
            <textarea
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            Active category
          </label>
          <div className="dialog-actions">
            {editing && (
              <Button type="button" variant="outline" onClick={reset}>
                Cancel edit
              </Button>
            )}
            <Button disabled={save.isPending || !name.trim()}>
              {save.isPending
                ? "Saving…"
                : editing
                  ? "Save category"
                  : "Add category"}
            </Button>
          </div>
        </form>
        <QueryState query={categories}>
          {(items) => (
            <div className="stack padded">
              {items.map((c) => (
                <div className="config-row" key={c.id}>
                  <div>
                    <strong>{c.name}</strong>
                    <small className="block muted">
                      {c._count?.products ?? 0} products
                      {c.isActive ? "" : " · inactive"}
                    </small>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditing(c);
                      setName(c.name);
                      setDescription(c.description ?? "");
                      setIsActive(c.isActive);
                    }}
                  >
                    Edit
                  </Button>
                </div>
              ))}
            </div>
          )}
        </QueryState>
      </Dialog>
    </>
  );
}
