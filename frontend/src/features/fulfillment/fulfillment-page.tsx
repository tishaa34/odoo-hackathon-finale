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
  Notice,
  PageHeader,
  Panel,
  QueryState,
  Stat,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { money } from "@/lib/utils";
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
    accessorFn: (o) => o.customer.companyName || o.customer.name,
    header: "Customer",
  },
  {
    accessorKey: "status",
    header: "Status",
    cell: ({ row }) => <Badge value={row.original.status} />,
  },
  {
    accessorFn: (o) => Number(o.total),
    header: "Order value",
    cell: ({ row }) => money(row.original.total, row.original.currency),
  },
];
export default function FulfillmentPage() {
  const { id } = useParams();
  return id ? <Detail id={id} /> : <List />;
}
function List() {
  const orders = useQuery({
    queryKey: ["orders"],
    queryFn: fulfillmentApi.list,
  });
  return (
    <>
      <PageHeader
        title="Fulfillment"
        description="The right products, from the right warehouse, at the right time."
      />
      <Inventory />
      <Panel title="Orders awaiting fulfillment">
        <QueryState query={orders}>
          {(data) => <DataTable data={data} columns={orderColumns} />}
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
