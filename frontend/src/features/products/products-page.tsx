import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Plus } from "lucide-react";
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
import type { Product } from "@/types";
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
        (p.items ?? [])
          .filter((i) => i.productId === productId)
          .map((i) => ({
            ...i,
            priceListName: p.name,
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
                accessorKey: "price",
                header: "Price",
                cell: ({ row }) =>
                  money(row.original.price, row.original.currency),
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
                  { accessorFn: (p) => p.category.name, header: "Category" },
                  {
                    accessorFn: (p) => p.variants?.length ?? 0,
                    header: "Variants",
                  },
                  {
                    accessorFn: (p) => Number(p.basePrice),
                    header: "Price",
                    cell: ({ row }) => money(row.original.basePrice),
                  },
                  { accessorKey: "unit", header: "Unit" },
                  { accessorKey: "taxRate", header: "Tax %" },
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
const schema = z.object({
  name: z.string().trim().min(1).max(160),
  sku: z.string().trim().min(1).max(64),
  categoryId: z.string().min(1, "Select a category"),
  description: z.string().max(1000),
  basePrice: z.number().min(0),
  costPrice: z.number().min(0),
  unit: z.string().min(1),
  taxRate: z.number().min(0).max(100),
  productType: z.enum(["ONE_TIME", "RECURRING", "HYBRID"]),
  isActive: z.boolean(),
  isPromoted: z.boolean(),
});
function ProductForm({ product: p }: { product?: Product }) {
  const user = useAuth((s) => s.user);
  const write = hasPermission(user, "product:write");
  const navigate = useNavigate();
  const categories = useQuery({
    queryKey: ["categories"],
    queryFn: productApi.categories,
  });
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: p
      ? {
          name: p.name,
          sku: p.sku,
          categoryId: p.categoryId,
          description: p.description ?? "",
          basePrice: Number(p.basePrice),
          costPrice: Number(p.costPrice),
          unit: p.unit,
          taxRate: Number(p.taxRate),
          productType: p.productType,
          isActive: p.isActive,
          isPromoted: p.isPromoted,
        }
      : {
          name: "",
          sku: "",
          categoryId: "",
          description: "",
          basePrice: 0,
          costPrice: 0,
          unit: "unit",
          taxRate: 0,
          productType: "ONE_TIME",
          isActive: true,
          isPromoted: false,
        },
  });
  const save = useAction(
    (body: z.infer<typeof schema>) => productApi.save(p?.id, body),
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
                      { key: "basePrice", title: "Price" },
                      { key: "costPrice", title: "Cost price" },
                      { key: "taxRate", title: "Tax %" },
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
                    </label>
                  ))}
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
        <Panel title="Recurring configuration">
          <div className="padded">
            {p?.subscriptionPlans?.map((m) => (
              <p key={m.subscriptionPlan.id}>
                <strong>{m.subscriptionPlan.name}</strong> · Every{" "}
                {m.subscriptionPlan.billingIntervalCount}{" "}
                {label(m.subscriptionPlan.billingInterval)} ·{" "}
                {money(m.subscriptionPlan.price, m.subscriptionPlan.currency)}
              </p>
            ))}
            <Notice>
              Recurring products need a linked plan before they can be quoted.
              Plan assignments are managed by the workspace administrator.
            </Notice>
          </div>
        </Panel>
      )}
      {p && (
        <>
          <Panel
            title="Variants"
            actions={write && <VariantForm productId={p.id} />}
          >
            <DataTable
              data={p.variants ?? []}
              columns={[
                { accessorKey: "name", header: "Variant / attributes" },
                { accessorKey: "sku", header: "SKU" },
                {
                  accessorKey: "priceAdjustment",
                  header: "Extra price",
                  cell: ({ row }) => money(row.original.priceAdjustment),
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
function VariantForm({ productId }: { productId: string }) {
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
            Extra price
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
