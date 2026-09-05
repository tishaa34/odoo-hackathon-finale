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
import { date, label, money } from "@/lib/utils";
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

  const exportDocument = (): ExportDocument => ({
    title: "Orders awaiting fulfillment",
    subtitle:
      SHIPMENT_FILTERS.find((f) => f.value === shipment)?.title ?? "All orders",
    highlights: [
      { label: "Orders", value: String(rows.length), note: "In this view" },
      {
        label: "Units shipped",
        value: String(rows.reduce((n, o) => n + (o.shipment?.unitsShipped ?? 0), 0)),
        note: `of ${rows.reduce((n, o) => n + (o.shipment?.unitsAllocated ?? 0), 0)} allocated`,
      },
      {
        label: "On backorder",
        value: String(
          rows.reduce((n, o) => n + (o.shipment?.unitsBackordered ?? 0), 0),
        ),
        note: "Units awaiting stock",
      },
    ],
    sections: [
      {
        title: "Orders",
        rows,
        columns: [
          { header: "Order", value: (o: Order) => o.orderNumber },
          {
            header: "Quotation",
            value: (o: Order) => o.quotation?.quotationNumber ?? "—",
          },
          {
            header: "Customer",
            value: (o: Order) => o.customer.companyName || o.customer.name,
          },
          { header: "Order status", value: (o: Order) => label(o.status) },
          {
            header: "Shipment",
            value: (o: Order) =>
              SHIPMENT_LABEL[o.shipment?.state ?? "NOT_SHIPPED"]!,
          },
          {
            header: "Units shipped",
            value: (o: Order) =>
              `${o.shipment?.unitsShipped ?? 0} / ${o.shipment?.unitsAllocated ?? 0}`,
            numeric: (o: Order) => o.shipment?.unitsShipped ?? 0,
          },
          {
            header: "Backordered",
            value: (o: Order) => String(o.shipment?.unitsBackordered ?? 0),
            numeric: (o: Order) => o.shipment?.unitsBackordered ?? 0,
          },
          { header: "Confirmed", value: (o: Order) => date(o.confirmedAt) },
          {
            header: "Order value",
            value: (o: Order) => money(o.total, o.currency),
            numeric: (o: Order) => Number(o.total),
          },
        ],
      },
    ],
  });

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
            <ExportActions document={exportDocument} size="sm" />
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
                        <td>{a.product.name}</td>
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
              <Panel title="Remaining backorder">
                <div className="padded">
                  <Notice tone="warning">
                    {f.summary.unitsBackordered} units remain on backorder.
                    Consolidation checks current stock and reserves any newly
                    available quantity.
                  </Notice>
                  {f.backorders
                    .filter((b) => b.status === "OPEN")
                    .map((b) => (
                      <p key={b.id}>
                        {b.product.name}: {b.quantity} units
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
