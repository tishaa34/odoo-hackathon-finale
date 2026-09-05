import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { configurationApi, productApi } from "@/services";
import { useAction } from "@/hooks/data";
import { hasPermission, useAuth } from "@/stores/auth";
import { Badge, Notice, PageHeader, Panel, QueryState } from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { clampDiscount, date, MAX_DISCOUNT_PERCENT } from "@/lib/utils";
import type { PriceList, PriceListRule } from "@/types";

export function PriceLists() {
  const canWrite = hasPermission(useAuth((s) => s.user), "price_list:write");
  const query = useQuery({ queryKey: ["price-lists"], queryFn: configurationApi.priceLists });
  const [selected, setSelected] = useState("");
  const detail = useQuery({
    queryKey: ["price-list", selected],
    queryFn: () => configurationApi.priceList(selected),
    enabled: !!selected,
  });
  return <>
    <PageHeader title="Price lists" description="Set catalogue discounts for all products or individual products."
      actions={canWrite && <PriceListForm />} />
    <Panel>
      <QueryState query={query}>{(items) => <DataTable data={items} columns={[
        { accessorKey: "name", header: "Price list", cell: ({ row }) =>
          <button className="text-link" onClick={() => setSelected(row.original.id)}>{row.original.name}</button> },
        { accessorFn: (p) => p.customerTier?.name ?? "Default", header: "Customer tier" },
        { accessorKey: "currency", header: "Currency" },
        { accessorKey: "allProductsDiscountPercent", header: "All products discount", cell: ({ row }) =>
          row.original.allProductsDiscountPercent == null ? "Individual rules only" : `${Number(row.original.allProductsDiscountPercent)}%` },
        { accessorKey: "validFrom", header: "Valid from", cell: ({ row }) => date(row.original.validFrom) },
        { accessorKey: "isActive", header: "Status", cell: ({ row }) => <Badge value={row.original.isActive ? "ACTIVE" : "INACTIVE"} /> },
        ...(canWrite ? [{ id: "actions", header: "Actions", cell: ({ row }: { row: { original: PriceList } }) => <PriceListForm priceList={row.original} /> }] : []),
      ]} />}</QueryState>
    </Panel>
    {selected && <QueryState query={detail}>{(p) => <Panel title={p.name} actions={canWrite && <PriceItemForm priceList={p} />}>
      <p className="muted">{p.allProductsDiscountPercent == null ? "Individual product discounts apply where a rule matches." : `${Number(p.allProductsDiscountPercent)}% discount applies to all products, including newly added products.`} Individual rules override the all-products discount.</p>
      <DataTable data={p.items ?? []} columns={[
        { accessorFn: (r) => r.product?.name ?? r.productVariant?.name ?? r.productId ?? "Variant", header: "Product" },
        { accessorKey: "minimumQuantity", header: "Minimum quantity" },
        { accessorKey: "maximumQuantity", header: "Maximum quantity", cell: ({ row }) => row.original.maximumQuantity ?? "No limit" },
        { accessorKey: "discountPercent", header: "Product discount", cell: ({ row }) => row.original.discountPercent == null ? "Legacy fixed-price rule" : `${Number(row.original.discountPercent)}%` },
        ...(canWrite ? [{ id: "actions", header: "Actions", cell: ({ row }: { row: { original: PriceListRule } }) => <PriceItemForm priceList={p} rule={row.original} /> }] : []),
      ]} />
    </Panel>}</QueryState>}
  </>;
}

function PriceListForm({ priceList: p }: { priceList?: PriceList }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant={p ? "outline" : "default"} size={p ? "sm" : "default"} onClick={() => setOpen(true)}>{p ? "Edit price list" : "New price list"}</Button>
    <Dialog open={open} onOpenChange={setOpen} title={p ? "Edit price list" : "New price list"}>
      {open && <PriceListFields priceList={p} onSaved={() => setOpen(false)} />}
    </Dialog>
  </>;
}

function PriceListFields({ priceList: p, onSaved }: { priceList?: PriceList; onSaved: () => void }) {
  const [name, setName] = useState(p?.name ?? "");
  const [code, setCode] = useState(p?.code ?? "");
  const [currency, setCurrency] = useState(p?.currency ?? "USD");
  const [tier, setTier] = useState(p?.customerTierId ?? "");
  const [scope, setScope] = useState(p?.allProductsDiscountPercent != null ? "all" : "individual");
  const [discount, setDiscount] = useState(String(p?.allProductsDiscountPercent ?? 0));
  const [from, setFrom] = useState(p?.validFrom.slice(0, 10) ?? new Date().toISOString().slice(0, 10));
  const [to, setTo] = useState(p?.validTo?.slice(0, 10) ?? "");
  const [active, setActive] = useState(p?.isActive ?? true);
  const tiers = useQuery({ queryKey: ["discount-tiers"], queryFn: configurationApi.tiers });
  const save = useAction(() => configurationApi.save("/price-lists", {
    name, code, currency, customerTierId: tier || null,
    allProductsDiscountPercent: scope === "all" ? Number(discount) : null,
    validFrom: from === p?.validFrom.slice(0, 10) ? p.validFrom : new Date(`${from}T00:00:00Z`).toISOString(),
    validTo: to ? (to === p?.validTo?.slice(0, 10) ? p.validTo : new Date(`${to}T23:59:59.999Z`).toISOString()) : null,
    isActive: active,
  }, p?.id), p ? "Price list updated" : "Price list created", onSaved);
  return <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
    <label className="field">Name<input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></label>
    <label className="field">Code<input required maxLength={32} value={code} onChange={(e) => setCode(e.target.value)} /></label>
    <label className="field">Currency<select value={currency} onChange={(e) => setCurrency(e.target.value)}>
      {Array.from(new Set([currency, "USD", "EUR", "GBP", "INR"])).map((c) => <option key={c}>{c}</option>)}
    </select></label>
    <label className="field">Customer tier<select value={tier} onChange={(e) => setTier(e.target.value)}>
      <option value="">Default · All tiers</option>
      {tier && !tiers.data?.some((t) => t.customerTierId === tier) && <option value={tier}>{p?.customerTier?.name ?? "Current tier"}</option>}
      {tiers.data?.map((t) => <option key={t.id} value={t.customerTierId}>{t.customerTier.name}</option>)}
    </select></label>
    <label className="field">Discount applies to<select value={scope} onChange={(e) => setScope(e.target.value)}>
      <option value="individual">Individual products</option><option value="all">All products</option>
    </select></label>
    {scope === "all" ? <label className="field">All products discount (%)<input required type="number" min={0} max={MAX_DISCOUNT_PERCENT} step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value === "" ? "" : String(clampDiscount(e.target.value)))} /></label>
      : <p className="muted">Save the price list, then add individual product discount rules.</p>}
    <label className="field">Valid from<input required type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></label>
    <label className="field">Valid to<input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
    <label className="field">Status<select value={active ? "active" : "inactive"} onChange={(e) => setActive(e.target.value === "active")}><option value="active">Active</option><option value="inactive">Inactive</option></select></label>
    <Button disabled={save.isPending}>{p ? "Save changes" : "Create price list"}</Button>
  </form>;
}

function PriceItemForm({ priceList, rule }: { priceList: PriceList; rule?: PriceListRule }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="outline" size="sm" onClick={() => setOpen(true)}>{rule ? "Edit discount" : "Add product discount"}</Button>
    <Dialog open={open} onOpenChange={setOpen} title={rule ? "Edit product discount" : "Add product discount"}>
      {open && <PriceItemFields priceList={priceList} rule={rule} onSaved={() => setOpen(false)} />}
    </Dialog>
  </>;
}

function PriceItemFields({ priceList: p, rule, onSaved }: { priceList: PriceList; rule?: PriceListRule; onSaved: () => void }) {
  const [product, setProduct] = useState("");
  const [discount, setDiscount] = useState(rule?.discountPercent == null ? "" : String(rule.discountPercent));
  const [min, setMin] = useState(String(rule?.minimumQuantity ?? 1));
  const [max, setMax] = useState(rule?.maximumQuantity == null ? "" : String(rule.maximumQuantity));
  const products = useQuery({ queryKey: ["products"], queryFn: productApi.list, enabled: !rule });
  const save = useAction(() => configurationApi.save(rule ? "/price-list-items" : `/price-lists/${p.id}/items`, {
    ...(!rule ? { productId: product } : {}), discountPercent: Number(discount),
    minimumQuantity: Number(min), maximumQuantity: max === "" ? null : Number(max),
  }, rule?.id), rule ? "Product discount updated" : "Product discount created", onSaved);
  return <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
    {rule ? <p>{rule.product?.name ?? rule.productVariant?.name ?? "Selected product"}</p> :
      <label className="field">Product<select required value={product} onChange={(e) => setProduct(e.target.value)}>
        <option value="">Select product</option>{products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>}
    {rule && rule.discountPercent == null && <Notice>This is an existing fixed-price rule. Saving replaces it with a percentage discount from the catalogue price.</Notice>}
    <label className="field">Product discount (%)<input required type="number" min={0} max={MAX_DISCOUNT_PERCENT} step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value === "" ? "" : String(clampDiscount(e.target.value)))} /></label>
    <p className="muted">Enter 0–{MAX_DISCOUNT_PERCENT}%. This overrides the all-products discount for this product and quantity range.</p>
    <label className="field">Minimum quantity<input required type="number" min={1} max={1000000} step={1} value={min} onChange={(e) => setMin(e.target.value)} /></label>
    <label className="field">Maximum quantity<input type="number" min={Number(min) || 1} max={1000000} step={1} value={max} onChange={(e) => setMax(e.target.value)} placeholder="No limit" /></label>
    <Button disabled={save.isPending || (!rule && products.isPending)}>Save discount</Button>
  </form>;
}
