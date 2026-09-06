import { useState } from "react";
import { CurrencySelect } from "@/components/currency-select";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Plus, Tag, Trash2 } from "lucide-react";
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
import type {
  BillingInterval,
  Category,
  Product,
  ProductVariant,
} from "@/types";
/** A variant being typed on the create form, before the product exists. */
interface DraftVariant {
  key: string;
  name: string;
  sku: string;
  priceAdjustment: string;
  costPriceAdjustment: string;
}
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
  // Variants entered while the product is still being created. They cannot be
  // written until the product has an id, so they are held here and created
  // immediately after it is saved.
  const [draftVariants, setDraftVariants] = useState<DraftVariant[]>([]);
  const editDraft = (key: string, patch: Partial<DraftVariant>) =>
    setDraftVariants((rows) =>
      rows.map((r) => (r.key === key ? { ...r, ...patch } : r)),
    );
  const usableDrafts = draftVariants.filter(
    (v) => v.name.trim() !== "" && v.sku.trim() !== "",
  );

  const save = useAction(
    async (values: z.infer<typeof schema>) => {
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
      const saved = await productApi.save(p?.id, {
        ...product,
        ...(product.productType === "ONE_TIME"
          ? {}
          : { recurringPrices, recurringCurrency }),
      });

      for (const v of usableDrafts) {
        await productApi.variant(saved.id, {
          name: v.name.trim(),
          sku: v.sku.trim(),
          priceAdjustment: Number(v.priceAdjustment) || 0,
          costPriceAdjustment: Number(v.costPriceAdjustment) || 0,
          attributeValueIds: [],
          isActive: true,
        });
      }
      return saved;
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
      {!p && write && (
        <Panel
          title="Variants"
          subtitle="The configurations this product is sold in. Each is priced, costed and stocked in its own right — leave this empty for a product sold one way only."
          actions={
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setDraftVariants((rows) => [
                  ...rows,
                  {
                    key: crypto.randomUUID(),
                    name: "",
                    sku: "",
                    priceAdjustment: "0",
                    costPriceAdjustment: "0",
                  },
                ])
              }
            >
              <Plus size={15} />
              Add variant
            </Button>
          }
        >
          {draftVariants.length === 0 ? (
            <div className="padded">
              <p className="muted">
                No variants. Add one for each configuration you sell — a storage
                size, a pack size — with what it adds to the price and to the
                cost.
              </p>
            </div>
          ) : (
            <div className="table-scroll">
              <table className="builder-table">
                <thead>
                  <tr>
                    <th>Variant name</th>
                    <th>SKU</th>
                    <th>Extra price ({form.watch("currency")})</th>
                    <th>Extra cost ({form.watch("currency")})</th>
                    <th>Margin at list</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {draftVariants.map((v) => {
                    const price =
                      Number(form.watch("basePrice")) +
                      (Number(v.priceAdjustment) || 0);
                    const cost =
                      Number(form.watch("costPrice")) +
                      (Number(v.costPriceAdjustment) || 0);
                    const net = price / (1 + Number(form.watch("taxRate")) / 100);
                    const margin = net > 0 ? ((net - cost) / net) * 100 : 0;
                    return (
                      <tr key={v.key}>
                        <td>
                          <input
                            aria-label="Variant name"
                            value={v.name}
                            placeholder="e.g. 512GB"
                            onChange={(e) =>
                              editDraft(v.key, { name: e.target.value })
                            }
                          />
                        </td>
                        <td>
                          <input
                            aria-label="Variant SKU"
                            value={v.sku}
                            placeholder="e.g. HW-LAPTOP-001-512"
                            onChange={(e) =>
                              editDraft(v.key, { sku: e.target.value })
                            }
                          />
                        </td>
                        <td>
                          <input
                            aria-label="Extra price"
                            className="number-input"
                            type="number"
                            step="0.01"
                            value={v.priceAdjustment}
                            onChange={(e) =>
                              editDraft(v.key, {
                                priceAdjustment: e.target.value,
                              })
                            }
                          />
                          <small className="block muted">
                            sells for {money(price, form.watch("currency"))}
                          </small>
                        </td>
                        <td>
                          {/* The column that decides whether margin on every
                              future quotation for this variant is truthful. */}
                          <input
                            aria-label="Extra cost"
                            className={`number-input ${
                              Number(v.priceAdjustment) > 0 &&
                              Number(v.costPriceAdjustment) === 0
                                ? "input-warning"
                                : ""
                            }`}
                            type="number"
                            step="0.01"
                            value={v.costPriceAdjustment}
                            onChange={(e) =>
                              editDraft(v.key, {
                                costPriceAdjustment: e.target.value,
                              })
                            }
                          />
                          <small className="block muted">
                            costs {money(cost, form.watch("currency"))}
                          </small>
                        </td>
                        <td>
                          <strong>{margin.toFixed(1)}%</strong>
                        </td>
                        <td>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Remove ${v.name || "variant"}`}
                            onClick={() =>
                              setDraftVariants((rows) =>
                                rows.filter((r) => r.key !== v.key),
                              )
                            }
                          >
                            <Trash2 size={16} />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {draftVariants.length > 0 && (
            <div className="padded">
              {usableDrafts.length < draftVariants.length && (
                <Notice>
                  A variant needs both a name and a SKU. Rows missing either are
                  ignored when the product is saved.
                </Notice>
              )}
              {usableDrafts.some(
                (v) =>
                  Number(v.priceAdjustment) > 0 &&
                  Number(v.costPriceAdjustment) === 0,
              ) && (
                <Notice tone="warning">
                  A variant that sells for more but is recorded as costing the
                  same will overstate its margin on every quotation. Enter what
                  it actually costs to supply.
                </Notice>
              )}
              <p className="muted">
                These are created with the product when you save it, and can be
                edited afterwards.
              </p>
            </div>
          )}
        </Panel>
      )}
      {p && (
        <>
          <Panel
            title="Variants"
            subtitle="Each variant is priced, costed and stocked in its own right. Margin on a quotation uses the product's cost plus the variant's cost adjustment."
            actions={
              write && (
                <VariantForm
                  productId={p.id}
                  currency={p.currency}
                  product={p}
                />
              )
            }
          >
            <DataTable
              data={p.variants ?? []}
              columns={[
                { accessorKey: "name", header: "Variant / attributes" },
                { accessorKey: "sku", header: "SKU" },
                {
                  accessorKey: "priceAdjustment",
                  header: "Sells for",
                  cell: ({ row }) => (
                    <>
                      {money(
                        Number(p.basePrice) + Number(row.original.priceAdjustment),
                        p.currency,
                      )}
                      <small className="block muted">
                        {Number(row.original.priceAdjustment) >= 0 ? "+" : "−"}
                        {money(
                          Math.abs(Number(row.original.priceAdjustment)),
                          p.currency,
                        )}{" "}
                        on the base price
                      </small>
                    </>
                  ),
                },
                {
                  // The column that was missing. A variant costing the same as
                  // the base product while selling for more is nearly always a
                  // figure nobody entered, not a real bargain.
                  accessorFn: (v) =>
                    Number(p.costPrice) + Number(v.costPriceAdjustment ?? 0),
                  id: "cost",
                  header: "Costs",
                  cell: ({ row }) => {
                    const extra = Number(row.original.costPriceAdjustment ?? 0);
                    return (
                      <>
                        {money(Number(p.costPrice) + extra, p.currency)}
                        <small className="block muted">
                          {extra >= 0 ? "+" : "−"}
                          {money(Math.abs(extra), p.currency)} on the base cost
                        </small>
                      </>
                    );
                  },
                },
                {
                  accessorFn: (v) => {
                    const net =
                      (Number(p.basePrice) + Number(v.priceAdjustment)) /
                      (1 + Number(p.taxRate) / 100);
                    const cost =
                      Number(p.costPrice) + Number(v.costPriceAdjustment ?? 0);
                    return net > 0 ? ((net - cost) / net) * 100 : 0;
                  },
                  id: "margin",
                  header: "Margin at list",
                  cell: ({ getValue }) => `${(getValue() as number).toFixed(1)}%`,
                },
                ...(write
                  ? [
                      {
                        id: "edit",
                        header: "Actions",
                        cell: ({ row }: { row: { original: ProductVariant } }) => (
                          <VariantForm
                            productId={p.id}
                            currency={p.currency}
                            product={p}
                            variant={row.original}
                          />
                        ),
                      },
                    ]
                  : []),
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
/**
 * Creating or editing one configuration of a product.
 *
 * BOTH adjustments matter, and the cost one is the easy thing to forget. A
 * variant that sells for more almost always costs more to supply, and margin
 * is computed from the product's cost plus this figure. Leave it at zero on a
 * dearer variant and every quotation for it reports the base product's cost —
 * the margin reads high, the deal looks better than it is, and nothing on
 * screen contradicts it.
 */
function VariantForm({
  productId,
  currency,
  product,
  variant,
}: {
  productId: string;
  currency: string;
  product: Product;
  variant?: ProductVariant;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(variant?.name ?? "");
  const [sku, setSku] = useState(variant?.sku ?? "");
  const [price, setPrice] = useState(Number(variant?.priceAdjustment ?? 0));
  const [cost, setCost] = useState(Number(variant?.costPriceAdjustment ?? 0));

  const effectivePrice = Number(product.basePrice) + price;
  const effectiveCost = Number(product.costPrice) + cost;
  // Shown against the same figure the calculator divides by: revenue net of
  // tax, before any line discount.
  const netRevenue = effectivePrice / (1 + Number(product.taxRate) / 100);
  const marginPercent =
    netRevenue > 0 ? ((netRevenue - effectiveCost) / netRevenue) * 100 : 0;

  const save = useAction(
    () => {
      const body = {
        name,
        sku,
        priceAdjustment: price,
        costPriceAdjustment: cost,
        isActive: true,
      };
      return variant
        ? productApi.updateVariant(variant.id, body)
        : productApi.variant(productId, { ...body, attributeValueIds: [] });
    },
    variant ? "Variant updated" : "Variant created",
    () => setOpen(false),
  );
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {variant ? "Edit" : "Add variant"}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={variant ? `Edit ${variant.name}` : "New variant"}
        description="Both adjustments are against the product's own figures, and both are needed for margin to be right."
      >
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
          <div className="form-grid">
            <label className="field">
              Extra price ({currency})
              <input
                type="number"
                step="0.01"
                required
                value={price}
                onChange={(e) => setPrice(Number(e.target.value))}
              />
              <small className="muted">
                On top of {money(product.basePrice, currency)} — sells for{" "}
                {money(effectivePrice, currency)}
              </small>
            </label>
            <label className="field">
              Extra cost ({currency})
              <input
                type="number"
                step="0.01"
                required
                value={cost}
                onChange={(e) => setCost(Number(e.target.value))}
              />
              <small className="muted">
                On top of {money(product.costPrice, currency)} — costs{" "}
                {money(effectiveCost, currency)}
              </small>
            </label>
          </div>
          {/* The consequence of the two numbers above, before the variant is
              saved and starts appearing on quotations. */}
          <div className="price-preview">
            <span>Margin at list price, before any discount</span>
            <strong>{marginPercent.toFixed(2)}%</strong>
            <small className="muted">
              {money(netRevenue, currency)} net of {Number(product.taxRate)}%
              tax, less {money(effectiveCost, currency)} cost
            </small>
          </div>
          {price > 0 && cost === 0 && (
            <Notice tone="warning">
              This variant sells for more but is recorded as costing the same as
              the standard one. If it costs more to supply, enter that here —
              otherwise every quotation for it will overstate its margin.
            </Notice>
          )}
          <div className="dialog-actions">
            <Button disabled={save.isPending}>
              {save.isPending
                ? "Saving…"
                : variant
                  ? "Save variant"
                  : "Create variant"}
            </Button>
          </div>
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
