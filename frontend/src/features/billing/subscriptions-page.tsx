import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { subscriptionApi, fulfillmentApi } from "@/services";
import { useAction } from "@/hooks/data";
import { hasPermission, useAuth } from "@/stores/auth";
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
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { date, label, money } from "@/lib/utils";
import type { Subscription } from "@/types";
export default function SubscriptionsPage() {
  const { id } = useParams();
  return id ? <Detail id={id} /> : <List />;
}
function List() {
  const [status, setStatus] = useState("");
  const user = useAuth((s) => s.user);
  const query = useQuery({
    queryKey: ["subscriptions"],
    queryFn: subscriptionApi.list,
  });
  return (
    <>
      <PageHeader
        title="Subscriptions"
        description="Recurring relationships. Predictable billing."
        actions={
          hasPermission(user, "config:write") && (
            <Button asChild variant="outline">
              <Link to="/configuration/subscription-plans">Manage plans</Link>
            </Button>
          )
        }
      />
      <div className="filter-bar">
        <div className="segmented">
          {["", "ACTIVE", "PAUSED", "CANCELLED"].map((s) => (
            <button
              key={s}
              onClick={() => setStatus(s)}
              className={status === s ? "selected" : ""}
            >
              {s ? label(s) : "All subscriptions"}
            </button>
          ))}
        </div>
      </div>
      <Panel>
        <QueryState query={query}>
          {(items) => (
            <DataTable
              data={items.filter((s) => !status || s.status === status)}
              columns={[
                {
                  accessorFn: (s) => s.customer.companyName || s.customer.name,
                  header: "Customer",
                  cell: ({ row }) => (
                    <Link
                      className="text-link"
                      to={`/subscriptions/${row.original.id}`}
                    >
                      {row.original.customer.companyName ||
                        row.original.customer.name}
                    </Link>
                  ),
                },
                { accessorFn: (s) => s.subscriptionPlan.name, header: "Plan" },
                {
                  accessorFn: (s) =>
                    `${s.subscriptionPlan.billingIntervalCount} ${label(s.subscriptionPlan.billingInterval)}`,
                  header: "Cycle",
                },
                {
                  accessorKey: "nextBillingDate",
                  header: "Next bill",
                  cell: ({ row }) => date(row.original.nextBillingDate),
                },
                {
                  accessorKey: "status",
                  header: "Status",
                  cell: ({ row }) => <Badge value={row.original.status} />,
                },
              ]}
            />
          )}
        </QueryState>
      </Panel>
    </>
  );
}
function Detail({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ["subscription", id],
    queryFn: () => subscriptionApi.get(id),
  });
  return (
    <QueryState query={query}>
      {(s) => <SubscriptionDetail subscription={s} />}
    </QueryState>
  );
}
export function SubscriptionDetail({
  subscription: s,
}: {
  subscription: Subscription;
}) {
  const user = useAuth((v) => v.user);
  const [open, setOpen] = useState(false);
  const [quantity, setQuantity] = useState(s.quantity);
  const [reason, setReason] = useState("");
  const order = useQuery({
    queryKey: ["order", s.orderId],
    queryFn: () => fulfillmentApi.order(s.orderId),
  });
  const change = useAction(
    () => subscriptionApi.change(s.id, { quantity, reason }),
    "Subscription updated. Proration has been calculated.",
    () => setOpen(false),
  );
  const cancel = useAction(
    (reason: string) => subscriptionApi.cancel(s.id, reason),
    "Subscription cancellation recorded",
  );
  const currency = s.subscriptionPlan.currency;
  const next = s.billingSchedules?.find((b) => b.status === "PENDING");
  return (
    <>
      <PageHeader
        title={s.subscriptionPlan.name}
        description={`${s.customer.companyName || s.customer.name} · ${s.product.name}`}
        actions={<Badge value={s.status} />}
      />
      <div className="stats">
        <Stat
          title="Next recurring bill"
          value={next ? money(next.total, currency) : "Not scheduled"}
          note="Amount from the billing schedule"
        />
        <Stat
          title="Next billing date"
          value={date(s.nextBillingDate)}
          note={`${s.subscriptionPlan.billingIntervalCount} ${label(s.subscriptionPlan.billingInterval)} cycle`}
        />
        <Stat
          title="Subscribed quantity"
          value={s.quantity}
          note={
            s.subscriptionPlan.prorationEnabled
              ? "Proration enabled"
              : "Proration disabled"
          }
        />
      </div>
      <Panel title="One-time lines">
        <QueryState query={order}>
          {(o) => (
            <DataTable
              data={o.lines.filter((l) => l.billingType === "ONE_TIME")}
              columns={[
                { accessorFn: (l) => l.product.name, header: "Product" },
                { accessorKey: "quantity", header: "Quantity" },
                {
                  accessorFn: (l) => Number(l.lineTotal),
                  header: "Amount",
                  cell: ({ row }) => money(row.original.lineTotal, o.currency),
                },
              ]}
            />
          )}
        </QueryState>
      </Panel>
      <Panel
        title="Recurring lines & billing schedule"
        subtitle="Amounts, credits, and proration are supplied by the billing service."
      >
        <DataTable
          data={s.billingSchedules ?? []}
          columns={[
            {
              accessorKey: "billingDate",
              header: "Bill date",
              cell: ({ row }) => date(row.original.billingDate),
            },
            {
              accessorKey: "periodStart",
              header: "Period start",
              cell: ({ row }) => date(row.original.periodStart),
            },
            {
              accessorKey: "periodEnd",
              header: "Period end",
              cell: ({ row }) => date(row.original.periodEnd),
            },
            {
              accessorKey: "total",
              header: "Amount / credit",
              cell: ({ row }) => money(row.original.total, currency),
            },
            {
              accessorKey: "status",
              header: "Status",
              cell: ({ row }) => <Badge value={row.original.status} />,
            },
          ]}
        />
      </Panel>
      {hasPermission(user, "subscription:write") && s.status === "ACTIVE" && (
        <div className="actions">
          <Button onClick={() => setOpen(true)}>Modify subscription</Button>
          <ConfirmAction
            title="Cancel subscription"
            description="Cancel according to the plan's cancellation policy. The billing service determines the effective end date."
            reasonRequired
            pending={cancel.isPending}
            onConfirm={(reason) => cancel.mutateAsync(reason)}
          />
        </div>
      )}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Modify subscription"
        description="The service will calculate mid-cycle proration and update the billing schedule."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate();
          }}
        >
          <label className="field">
            Quantity
            <input
              type="number"
              required
              min={1}
              step={1}
              value={quantity}
              onChange={(e) => setQuantity(Number(e.target.value))}
            />
          </label>
          <label className="field">
            Reason
            <textarea
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <Notice>
            Review the updated billing schedule after saving to see any
            proration charges or credits.
          </Notice>
          <Button disabled={change.isPending}>Save subscription changes</Button>
        </form>
      </Dialog>
    </>
  );
}
