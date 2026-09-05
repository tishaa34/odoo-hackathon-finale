import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Download } from "lucide-react";
import { invoiceApi } from "@/services";
import { useAction } from "@/hooks/data";
import { hasPermission, useAuth } from "@/stores/auth";
import {
  Badge,
  PageHeader,
  Panel,
  QueryState,
  Stat,
  Timeline,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { date, label, money } from "@/lib/utils";
import type { Invoice } from "@/types";
export default function InvoicesPage() {
  const { id } = useParams();
  return id ? <Detail id={id} /> : <List />;
}
function List() {
  const [status, setStatus] = useState("");
  const query = useQuery({ queryKey: ["invoices"], queryFn: invoiceApi.list });
  return (
    <>
      <PageHeader
        title="Invoices"
        description="Stay on top of receivables and close the loop on every deal."
      />
      <QueryState query={query}>
        {(items) => (
          <>
            <div className="stats">
              <Stat
                title="Unpaid invoices"
                value={
                  items.filter(
                    (i) =>
                      Number(i.amountDue) > 0 &&
                      !["VOID", "DRAFT"].includes(i.status),
                  ).length
                }
                note="Outstanding balances"
              />
              <Stat
                title="Paid invoices"
                value={items.filter((i) => i.status === "PAID").length}
                note="Payment received"
              />
              <Stat
                title="Overdue invoices"
                value={items.filter((i) => i.status === "OVERDUE").length}
                note="Require follow-up"
              />
            </div>
            <div className="filter-bar">
              <select
                aria-label="Invoice status"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                <option value="">All invoices</option>
                {[
                  "ISSUED",
                  "PARTIALLY_PAID",
                  "PAID",
                  "OVERDUE",
                  "DRAFT",
                  "VOID",
                ].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </div>
            <Panel>
              <DataTable
                data={items.filter((i) => !status || i.status === status)}
                columns={[
                  {
                    accessorKey: "invoiceNumber",
                    header: "Invoice #",
                    cell: ({ row }) => (
                      <Link
                        className="text-link"
                        to={`/invoices/${row.original.id}`}
                      >
                        {row.original.invoiceNumber}
                      </Link>
                    ),
                  },
                  {
                    accessorFn: (i) =>
                      i.customer.companyName || i.customer.name,
                    header: "Customer",
                  },
                  {
                    accessorFn: (i) => Number(i.total),
                    header: "Amount",
                    cell: ({ row }) =>
                      money(row.original.total, row.original.currency),
                  },
                  {
                    accessorKey: "status",
                    header: "Status",
                    cell: ({ row }) => <Badge value={row.original.status} />,
                  },
                  {
                    accessorKey: "dueDate",
                    header: "Due date",
                    cell: ({ row }) => date(row.original.dueDate),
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
    queryKey: ["invoice", id],
    queryFn: () => invoiceApi.get(id),
  });
  return (
    <QueryState query={query}>
      {(i) => <InvoiceDetail invoice={i} />}
    </QueryState>
  );
}
function InvoiceDetail({ invoice: i }: { invoice: Invoice }) {
  const user = useAuth((s) => s.user);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(Number(i.amountDue));
  const [method, setMethod] = useState("BANK_TRANSFER");
  const [reference, setReference] = useState("");
  const pay = useAction(
    () => invoiceApi.pay(i.id, { amount, paymentMethod: method, reference }),
    "Payment recorded",
    () => setOpen(false),
  );
  const download = () => {
    const rows = [
      ["Invoice", i.invoiceNumber],
      ["Customer", i.customer.companyName || i.customer.name],
      ["Status", i.status],
      ["Currency", i.currency],
      ["Total", String(i.total)],
      ["Paid", String(i.amountPaid)],
      ["Due", String(i.amountDue)],
      ["Due date", i.dueDate],
      [],
      ["Description", "Quantity", "Unit price", "Line total"],
      ...i.lines.map((l) => [
        l.description,
        String(l.quantity),
        String(l.unitPrice),
        String(l.total),
      ]),
    ];
    const safe = (s: string) =>
      `"${(/^[=+@\-\t\r]/.test(s) ? "'" : "") + s.replaceAll('"', '""')}"`;
    const blob = new Blob(
      ["\uFEFF" + rows.map((r) => r.map(safe).join(",")).join("\r\n")],
      { type: "text/csv;charset=utf-8" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${i.invoiceNumber}-summary.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <PageHeader
        title={i.invoiceNumber}
        description={`${i.customer.companyName || i.customer.name} · ${label(i.invoiceType)} invoice`}
        actions={
          <>
            <Button variant="outline" onClick={download}>
              <Download size={16} />
              Download summary
            </Button>
            {hasPermission(user, "payment:write") &&
              Number(i.amountDue) > 0 &&
              !["VOID", "DRAFT"].includes(i.status) && (
                <Button
                  onClick={() => {
                    setAmount(Number(i.amountDue));
                    setOpen(true);
                  }}
                >
                  Record payment
                </Button>
              )}
          </>
        }
      />
      <Panel title="Invoice lifecycle">
        <Timeline
          steps={[
            { title: "Order confirmed", complete: !!i.orderId },
            { title: "Shipped", complete: i.order?.status === "FULFILLED" },
            { title: "Invoiced", complete: !!i.issuedAt },
            {
              title: "Paid",
              complete: i.status === "PAID",
              current: i.status === "PARTIALLY_PAID",
            },
          ]}
        />
      </Panel>
      <div className="stats">
        <Stat
          title="Invoice amount"
          value={money(i.total, i.currency)}
          note={label(i.status)}
        />
        <Stat
          title="Outstanding"
          value={money(i.amountDue, i.currency)}
          note={`${money(i.amountPaid, i.currency)} received`}
        />
        <Stat
          title="Due date"
          value={date(i.dueDate)}
          note={`Issued ${date(i.issuedAt)}`}
        />
      </div>
      <Panel title="Invoice lines" actions={<Badge value={i.status} />}>
        <DataTable
          data={i.lines}
          columns={[
            { accessorKey: "description", header: "Product / description" },
            { accessorKey: "quantity", header: "Quantity" },
            {
              accessorKey: "unitPrice",
              header: "Unit price",
              cell: ({ row }) => money(row.original.unitPrice, i.currency),
            },
            {
              accessorKey: "total",
              header: "Amount",
              cell: ({ row }) => money(row.original.total, i.currency),
            },
          ]}
        />
      </Panel>
      <Panel title="Payment history">
        <DataTable
          data={i.payments ?? []}
          columns={[
            {
              accessorKey: "paidAt",
              header: "Paid at",
              cell: ({ row }) => date(row.original.paidAt),
            },
            {
              accessorKey: "paymentMethod",
              header: "Method",
              cell: ({ row }) => label(row.original.paymentMethod),
            },
            { accessorKey: "reference", header: "Reference" },
            {
              accessorKey: "amount",
              header: "Amount",
              cell: ({ row }) => money(row.original.amount, i.currency),
            },
          ]}
        />
      </Panel>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!pay.isPending) setOpen(v);
        }}
        title="Record payment"
        description={`Confirm a payment against ${i.invoiceNumber}. Outstanding: ${money(i.amountDue, i.currency)}.`}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            pay.mutate();
          }}
        >
          <label className="field">
            Amount ({i.currency})
            <input
              type="number"
              min="0.01"
              max={Number(i.amountDue)}
              step="0.01"
              required
              value={amount}
              onChange={(e) => setAmount(Number(e.target.value))}
            />
          </label>
          <label className="field">
            Payment method
            <select value={method} onChange={(e) => setMethod(e.target.value)}>
              {[
                "BANK_TRANSFER",
                "CREDIT_CARD",
                "ACH",
                "CHEQUE",
                "CASH",
                "OTHER",
              ].map((m) => (
                <option key={m} value={m}>
                  {label(m)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Reference
            <input
              maxLength={120}
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </label>
          <div className="dialog-actions">
            <Button
              disabled={
                pay.isPending || amount <= 0 || amount > Number(i.amountDue)
              }
            >
              {pay.isPending ? "Recording…" : "Confirm payment"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
