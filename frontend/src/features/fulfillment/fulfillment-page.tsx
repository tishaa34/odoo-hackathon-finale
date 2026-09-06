import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import type { ColumnDef } from "@tanstack/react-table";
import { fulfillmentApi } from "@/services";
import { useAction } from "@/hooks/data";
import { hasPermission, useAuth } from "@/stores/auth";
import { validateAllocation } from "@/lib/calculations";
import {
  Badge,
  ConfirmAction,
  ExportActions,
  Notice,
  PageHeader,
  Panel,
  QueryState,
  SHIPMENT_LABEL,
  ShipmentBadge,
  Stat,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { ExportDocument } from "@/lib/export";
import { date, label, money, productLabel } from "@/lib/utils";
import type { Order, Fulfillment, StockItem } from "@/types";
const orderColumns: ColumnDef<Order>[] = [
  {
    accessorKey: "orderNumber",
    header: "Order",
    cell: ({ row }) => (
      <Link className="text-link" to={`/fulfillment/${row.original.id}`}>
        {row.original.orderNumber}
      </Link>
    ),
  },
  {
    // Which quotation this order was won on. The fulfillment queue previously
    // showed an order number with nothing tying it back to the deal.
    accessorFn: (o) => o.quotation?.quotationNumber ?? "—",
    id: "quotation",
    header: "From quotation",
    cell: ({ row }) =>
      row.original.quotation ? (
        <Link
          className="text-link"
          to={`/quotations/${row.original.quotation.id}`}
        >
          {row.original.quotation.quotationNumber}
        </Link>
      ) : (
        <span className="muted">—</span>
      ),
  },
  {
    accessorFn: (o) => o.customer.companyName || o.customer.name,
    id: "customer",
    header: "Customer",
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => <Badge value={row.original.status} />,
  },
  {
    accessorFn: (o) =>
      o.shipment ? SHIPMENT_LABEL[o.shipment.state] : "Not shipped",
    id: "shipment",
    header: "Shipment progress",
    cell: ({ row }) => <ShipmentBadge shipment={row.original.shipment} />,
  },
  {
    accessorFn: (o) => Number(o.total),
    id: "value",
    header: "Order value",
    cell: ({ row }) => money(row.original.total, row.original.currency),
  },
];
export default function FulfillmentPage() {
  const { id } = useParams();
  return id ? <Detail id={id} /> : <List />;
}
const SHIPMENT_FILTERS = [
  { value: "", title: "All orders" },
  { value: "NOT_SHIPPED", title: "Not shipped" },
  { value: "PARTIALLY_SHIPPED", title: "Partially shipped" },
  { value: "FULLY_SHIPPED", title: "Fully shipped" },
];

function List() {
  const [shipment, setShipment] = useState("");
  const orders = useQuery({
    queryKey: ["orders"],
    queryFn: fulfillmentApi.list,
  });
  const rows = (orders.data ?? []).filter(
    (o) => !shipment || (o.shipment?.state ?? "NOT_SHIPPED") === shipment,
  );

  return (
    <>
      <PageHeader
        title="Fulfillment"
        description="The right products, from the right warehouse, at the right time."
      />
      <Inventory />
      <Panel
        title="Orders awaiting fulfillment"
        subtitle="Shipment progress is counted from the allocations that have actually left a warehouse."
        actions={
          <div className="actions">
            <select
              aria-label="Filter by shipment progress"
              value={shipment}
              onChange={(e) => setShipment(e.target.value)}
            >
              {SHIPMENT_FILTERS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.title}
                </option>
              ))}
            </select>
          </div>
        }
      >
        <QueryState query={orders}>
          {() => <DataTable data={rows} columns={orderColumns} />}
        </QueryState>
      </Panel>
    </>
  );
}
export function Inventory() {
  const [warehouseId, setWarehouseId] = useState("");
  const warehouses = useQuery({
    queryKey: ["warehouses"],
    queryFn: fulfillmentApi.warehouses,
  });
  const active = warehouseId || warehouses.data?.[0]?.id;
  const inventory = useQuery({
    queryKey: ["inventory", active],
    queryFn: () => fulfillmentApi.inventory(active!),
    enabled: !!active,
  });
  return (
    <Panel
      title="Stock by warehouse"
      actions={
        <select
          aria-label="Warehouse"
          value={active ?? ""}
          onChange={(e) => setWarehouseId(e.target.value)}
        >
          {warehouses.data?.map((w) => (
            <option value={w.id} key={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      }
    >
      <QueryState query={warehouses}>
        {(rows) =>
          rows.length ? (
            <QueryState query={inventory}>
              {(items) => (
                <DataTable
                  data={items}
                  columns={[
                    { accessorFn: (s) => s.product.name, header: "Product" },
                    {
                      // Without this, the 256GB and 512GB rows are two
                      // identical lines with different numbers on them.
                      accessorFn: (s) => s.productVariant?.name ?? "Standard",
                      id: "variant",
                      header: "Variant",
                      cell: ({ row }) =>
                        row.original.productVariant ? (
                          <>
                            {row.original.productVariant.name}
                            <small className="block muted">
                              {row.original.productVariant.sku}
                            </small>
                          </>
                        ) : (
                          <span className="muted">Standard</span>
                        ),
                    },
                    { accessorKey: "quantityOnHand", header: "In stock" },
                    { accessorKey: "quantityReserved", header: "Reserved" },
                    {
                      accessorFn: (s) => s.quantityOnHand - s.quantityReserved,
                      header: "Available",
                    },
                  ]}
                />
              )}
            </QueryState>
          ) : (
            <Notice>No warehouses have been configured.</Notice>
          )
        }
      </QueryState>
    </Panel>
  );
}
function Detail({ id }: { id: string }) {
  const user = useAuth((s) => s.user);
  const order = useQuery({
    queryKey: ["order", id],
    queryFn: () => fulfillmentApi.order(id),
  });
  const split = useQuery({
    queryKey: ["fulfillment", id],
    queryFn: () => fulfillmentApi.get(id),
  });
  const action = useAction(
    (operation: string) => fulfillmentApi.act(id, operation),
    "Fulfillment updated",
  );

  /**
   * The picking document for THIS order: what was ordered, where each unit is
   * being picked from, and what is still owed. This is the sheet a warehouse
   * actually works from, which is why the export lives here rather than on the
   * queue that lists every order.
   */
  const exportDocument = (o: Order, f?: Fulfillment): ExportDocument => ({
    title: `Fulfillment ${o.orderNumber}`,
    subtitle: o.customer.companyName || o.customer.name,
    meta: [
      ["Order", o.orderNumber],
      ["Quotation", o.quotation?.quotationNumber ?? "—"],
      ["Order status", label(o.status)],
      ["Shipment", SHIPMENT_LABEL[o.shipment?.state ?? "NOT_SHIPPED"]!],
      ["Confirmed", date(o.confirmedAt)],
      ["Order value", money(o.total, o.currency)],
    ],
    highlights: [
      {
        label: "Units shipped",
        value: `${f?.summary.unitsShipped ?? 0} / ${f?.summary.unitsAllocated ?? 0}`,
        note: "Shipped of allocated",
      },
      {
        label: "Shipments",
        value: String(f?.summary.warehousesUsed ?? 0),
        note: "Distinct warehouses",
      },
      {
        label: "On backorder",
        value: String(f?.summary.unitsBackordered ?? 0),
        note: "Units awaiting stock",
      },
    ],
    sections: [
      {
        title: "Order lines",
        rows: o.lines,
        columns: [
          { header: "Product", value: (l) => l.product.name },
          {
            header: "Quantity",
            value: (l) => String(l.quantity),
            numeric: (l) => l.quantity,
          },
          { header: "Billing", value: (l) => label(l.billingType) },
          {
            header: `Line total (${o.currency})`,
            value: (l) => money(l.lineTotal, o.currency),
            numeric: (l) => Number(l.lineTotal),
          },
        ],
      },
      {
        title: "Warehouse allocation",
        rows: f?.allocations ?? [],
        note: "Where each unit is picked from. Shipping cost is charged per warehouse, not per line.",
        columns: [
          { header: "Warehouse", value: (a) => a.warehouse.name },
          { header: "Product", value: (a) => productLabel(a) },
          {
            header: "Allocated",
            value: (a) => String(a.allocatedQuantity),
            numeric: (a) => a.allocatedQuantity,
          },
          {
            header: "Shipped",
            value: (a) => String(a.shippedQuantity),
            numeric: (a) => a.shippedQuantity,
          },
          {
            header: "Outstanding",
            value: (a) => String(a.allocatedQuantity - a.shippedQuantity),
            numeric: (a) => a.allocatedQuantity - a.shippedQuantity,
          },
        ],
      },
      {
        title: "Backorders",
        rows: (f?.backorders ?? []).filter((b) => b.status === "OPEN"),
        note: "Ordered, sold, and owed to the customer — but not in stock anywhere yet. These ship automatically once stock arrives and the backorder is consolidated.",
        columns: [
          { header: "Product", value: (b) => productLabel(b) },
          {
            header: "Units owed",
            value: (b) => String(b.quantity),
            numeric: (b) => b.quantity,
          },
          { header: "Status", value: (b) => label(b.status) },
        ],
      },
    ],
    footer: `Fulfillment sheet for ${o.orderNumber} · DealFlow360`,
  });

  return (
    <>
      <QueryState query={order}>
        {(o) => (
          <PageHeader
            title={o.orderNumber}
            description={`${o.customer.companyName || o.customer.name} · Fulfillment workspace`}
            actions={
              <>
                <Badge value={o.status} />
                <ExportActions
                  document={() => exportDocument(o, split.data)}
                  size="sm"
                />
                {hasPermission(user, "invoice:read") && (
                  <Button variant="outline" asChild>
                    <Link to="/invoices">View invoices</Link>
                  </Button>
                )}
                {hasPermission(user, "subscription:read") && (
                  <Button variant="outline" asChild>
                    <Link to="/subscriptions">View subscriptions</Link>
                  </Button>
                )}
              </>
            }
          />
        )}
      </QueryState>
      {split.isError && hasPermission(user, "fulfillment:write") && (
        <div className="padded">
          <Notice>
            The order may be awaiting its first allocation. Request a warehouse
            split to continue.
          </Notice>
          <Button
            disabled={action.isPending}
            onClick={() => action.mutate("allocate")}
          >
            Request allocation
          </Button>
        </div>
      )}
      <QueryState query={split}>
        {(f) => (
          <>
            <div className="stats">
              <Stat
                title="Units allocated"
                value={f.summary.unitsAllocated}
                note={`${f.summary.unitsShipped} units shipped`}
              />
              <Stat
                title="Estimated shipments"
                value={f.summary.warehousesUsed}
                note="Distinct warehouses"
              />
              <Stat
                title="Shipping cost"
                value={money(f.summary.distinctWarehouseShippingCost)}
                note="Warehouse shipping cost estimate"
              />
            </div>
            <Panel
              title="Recommended warehouse split"
              subtitle="Allocation is calculated and reserved by the fulfillment service."
            >
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Warehouse</th>
                      <th>Product</th>
                      <th>Quantity allocated</th>
                      <th>Shipped</th>
                      <th>Shipping weight</th>
                    </tr>
                  </thead>
                  <tbody>
                    {f.allocations.map((a) => (
                      <tr key={a.id}>
                        <td>{a.warehouse.name}</td>
                        <td>{productLabel(a)}</td>
                        <td>{a.allocatedQuantity}</td>
                        <td>{a.shippedQuantity}</td>
                        <td>{Number(a.warehouse.shippingCostWeight)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {hasPermission(user, "fulfillment:write") && (
                <div className="padded actions">
                  <ConfirmAction
                    title="Accept suggested split"
                    description="Ask the service to apply the recommended allocation using current stock."
                    pending={action.isPending}
                    onConfirm={() => action.mutateAsync("allocate")}
                  />
                  <ManualOverride id={id} fulfillment={f} />
                  <ConfirmAction
                    title="Ship allocated items"
                    variant="default"
                    description="Record shipment and consume the reserved inventory."
                    pending={action.isPending}
                    disabled={
                      f.summary.unitsAllocated === f.summary.unitsShipped
                    }
                    onConfirm={() => action.mutateAsync("ship")}
                  />
                </div>
              )}
            </Panel>
            {f.summary.unitsBackordered > 0 && (
              <Panel
                title="Remaining backorder"
                subtitle="Units the customer has bought and paid for that no warehouse currently has in stock. They stay owed until stock arrives."
              >
                <div className="padded">
                  <Notice tone="warning">
                    {f.summary.unitsBackordered} units remain on backorder — sold
                    but not yet available to pick. Consolidation rechecks every
                    warehouse and reserves anything that has come in since,
                    which is what lets the rest of the order ship.
                  </Notice>
                  {f.backorders
                    .filter((b) => b.status === "OPEN")
                    .map((b) => (
                      <p key={b.id}>
                        {productLabel(b)}: {b.quantity} units
                      </p>
                    ))}
                  {hasPermission(user, "fulfillment:write") && (
                    <ConfirmAction
                      title="Consolidate remaining backorder"
                      description="Recheck warehouse availability for the remaining order."
                      pending={action.isPending}
                      onConfirm={() =>
                        action.mutateAsync("consolidate-backorder")
                      }
                    />
                  )}
                </div>
              </Panel>
            )}
          </>
        )}
      </QueryState>
    </>
  );
}
function ManualOverride({
  id,
  fulfillment,
}: {
  id: string;
  fulfillment: Fulfillment;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [values, setValues] = useState<Record<string, number>>({});
  const stock = useQuery({
    queryKey: ["allocation-stock", id],
    queryFn: async () => {
      const warehouses = await fulfillmentApi.warehouses();
      return (
        await Promise.all(
          warehouses.map(async (w) =>
            (await fulfillmentApi.inventory(w.id)).map((s) => ({
              ...s,
              warehouseName: w.name,
            })),
          ),
        )
      ).flat();
    },
    enabled: open,
  });
  const productIds = new Set([
    ...fulfillment.allocations.map((a) => a.productId),
    ...fulfillment.backorders.map((b) => b.productId),
  ]);
  const rows = (stock.data ?? []).filter((s) => productIds.has(s.productId));
  const available = (s: StockItem) =>
    s.quantityOnHand -
    s.quantityReserved +
    fulfillment.allocations
      .filter(
        (a) =>
          a.warehouseId === s.warehouseId &&
          a.productId === s.productId &&
          (a.productVariantId ?? null) === (s.productVariantId ?? null),
      )
      .reduce((n, a) => n + a.allocatedQuantity - a.shippedQuantity, 0);
  const allocations = rows.map((s) => ({
    ...s,
    quantity: values[s.id] ?? 0,
    available: available(s),
  }));
  const invalid = validateAllocation(allocations);
  const save = useAction(
    () =>
      fulfillmentApi.act(id, "override-allocation", {
        reason,
        allocations: allocations
          .filter((a) => a.quantity > 0)
          .map((a) => ({
            warehouseId: a.warehouseId,
            productId: a.productId,
            productVariantId: a.productVariantId,
            quantity: a.quantity,
          })),
      }),
    "Manual allocation saved",
    () => setOpen(false),
  );
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Manual override
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Manual warehouse allocation"
        description="Enter the total replacement allocation. The service also validates outstanding order quantities."
      >
        <QueryState query={stock}>
          {() => (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate();
              }}
            >
              {rows.map((s) => (
                <label className="field" key={s.id}>
                  {s.warehouseName} · {s.product.name} ({available(s)}{" "}
                  available)
                  <input
                    type="number"
                    min={0}
                    max={available(s)}
                    step={1}
                    value={values[s.id] ?? 0}
                    onChange={(e) =>
                      setValues({ ...values, [s.id]: Number(e.target.value) })
                    }
                  />
                </label>
              ))}
              <label className="field">
                Reason
                <textarea
                  required
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              {invalid && (
                <p role="alert" className="field-error">
                  {invalid}
                </p>
              )}
              <Button
                disabled={
                  save.isPending ||
                  !!invalid ||
                  !reason.trim() ||
                  !allocations.some((a) => a.quantity > 0)
                }
              >
                Save allocation
              </Button>
            </form>
          )}
        </QueryState>
      </Dialog>
    </>
  );
}
