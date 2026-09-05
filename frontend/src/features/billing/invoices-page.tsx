import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { invoiceApi } from "@/services";
import { useAction } from "@/hooks/data";
import { hasPermission, useAuth } from "@/stores/auth";
import {
  Badge,
  ExportActions,
  PageHeader,
  Panel,
  QueryState,
  SHIPMENT_LABEL,
  ShipmentBadge,
  Stat,
  Timeline,
} from "@/components/shared";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { ExportDocument } from "@/lib/export";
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
        {(items) => {
          const visible = items.filter((i) => !status || i.status === status);
          const exportDocument = (): ExportDocument => ({
            title: "Invoice register",
            subtitle: status ? `Filtered to ${label(status)}` : "All invoices",
            highlights: [
              {
                label: "Invoices",
                value: String(visible.length),
                note: status ? label(status) : "All statuses",
              },
              {
                label: "Billed",
                value: money(
                  visible.reduce((n, i) => n + Number(i.total), 0),
                  visible[0]?.currency,
                ),
                note: "Total invoiced value",
              },
              {
                label: "Outstanding",
                value: money(
                  visible.reduce((n, i) => n + Number(i.amountDue), 0),
                  visible[0]?.currency,
                ),
                note: "Still to collect",
              },
            ],
            sections: [
              {
                title: "Invoices",
                rows: visible,
                columns: [
                  { header: "Invoice", value: (i: Invoice) => i.invoiceNumber },
                  {
                    header: "Quotation",
                    value: (i: Invoice) =>
                      i.order?.quotation?.quotationNumber ?? "—",
                  },
                  {
                    header: "Order",
                    value: (i: Invoice) => i.order?.orderNumber ?? "—",
                  },
                  {
                    header: "Customer",
                    value: (i: Invoice) =>
                      i.customer.companyName || i.customer.name,
                  },
                  { header: "Status", value: (i: Invoice) => label(i.status) },
                  {
                    header: "Shipment",
                    value: (i: Invoice) =>
                      i.shipment ? SHIPMENT_LABEL[i.shipment.state]! : "—",
                  },
                  {
                    header: "Due date",
                    value: (i: Invoice) => date(i.dueDate),
                  },
                  {
                    header: `Total`,
                    value: (i: Invoice) => money(i.total, i.currency),
                    numeric: (i: Invoice) => Number(i.total),
                  },
                  {
                    header: "Outstanding",
                    value: (i: Invoice) => money(i.amountDue, i.currency),
                    numeric: (i: Invoice) => Number(i.amountDue),
                  },
                ],
              },
            ],
          });

          return (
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
                <ExportActions document={exportDocument} />
              </div>
              <Panel>
                <DataTable
                  data={visible}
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
                      // Which quotation this invoice traces back to. Without it
                      // an invoice is an amount with no story behind it.
                      accessorFn: (i) =>
                        i.order?.quotation?.quotationNumber ?? "—",
                      id: "quotation",
                      header: "From quotation",
                      cell: ({ row }) =>
                        row.original.order?.quotation ? (
                          <Link
                            className="text-link"
                            to={`/quotations/${row.original.order.quotation.id}`}
                          >
                            {row.original.order.quotation.quotationNumber}
                          </Link>
                        ) : (
                          <span className="muted">—</span>
                        ),
                    },
                    {
                      accessorFn: (i) =>
                        i.customer.companyName || i.customer.name,
                      id: "customer",
                      header: "Customer",
                    },
                    {
                      accessorFn: (i) => Number(i.total),
                      id: "amount",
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
                      accessorFn: (i) =>
                        i.shipment ? SHIPMENT_LABEL[i.shipment.state] : "—",
                      id: "shipment",
                      header: "Shipment",
                      cell: ({ row }) => (
                        <ShipmentBadge shipment={row.original.shipment} />
                      ),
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
          );
        }}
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
    <QueryState query={query}>{(i) => <InvoiceDetail invoice={i} />}</QueryState>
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

  const quotation = i.order?.quotation;
  const shipment = i.shipment;

  const exportDocument = (): ExportDocument => ({
    title: `Invoice ${i.invoiceNumber}`,
    subtitle: i.customer.companyName || i.customer.name,
    meta: [
      ["Invoice number", i.invoiceNumber],
      ["Invoice type", label(i.invoiceType)],
      ["Status", label(i.status)],
      ["Issued", date(i.issuedAt)],
      ["Due date", date(i.dueDate)],
      ["Order", i.order?.orderNumber ?? "—"],
      ["Quotation", quotation?.quotationNumber ?? "—"],
      ["Shipment", shipment ? SHIPMENT_LABEL[shipment.state]! : "—"],
    ],
    highlights: [
      {
        label: "Invoice amount",
        value: money(i.total, i.currency),
        note: label(i.invoiceType),
      },
      {
        label: "Received",
        value: money(i.amountPaid, i.currency),
        note: `${i.payments?.length ?? 0} payment(s)`,
      },
      {
        label: "Outstanding",
        value: money(i.amountDue, i.currency),
        note: `Due ${date(i.dueDate)}`,
      },
    ],
    sections: [
      {
        title: "Invoice lines",
        rows: i.lines,
        columns: [
          { header: "Description", value: (l) => l.description },
          {
            header: "Qty",
            value: (l) => String(l.quantity),
            numeric: (l) => l.quantity,
          },
          {
            header: `Unit price (${i.currency})`,
            value: (l) => money(l.unitPrice, i.currency),
            numeric: (l) => Number(l.unitPrice),
          },
          {
            header: `Tax (${i.currency})`,
            value: (l) => money(l.taxAmount ?? 0, i.currency),
            numeric: (l) => Number(l.taxAmount ?? 0),
          },
          {
            header: `Amount (${i.currency})`,
            value: (l) => money(l.total, i.currency),
            numeric: (l) => Number(l.total),
          },
        ],
        total: [
          "Invoice total",
          "",
          "",
          money(i.taxTotal ?? 0, i.currency),
          money(i.total, i.currency),
        ],
      },
      {
        title: "Payment history",
        rows: i.payments ?? [],
        note: "Every payment recorded against this invoice.",
        columns: [
          { header: "Paid at", value: (p) => date(p.paidAt) },
          { header: "Method", value: (p) => label(p.paymentMethod) },
          { header: "Reference", value: (p) => p.reference ?? "—" },
          {
            header: `Amount (${i.currency})`,
            value: (p) => money(p.amount, i.currency),
            numeric: (p) => Number(p.amount),
          },
        ],
      },
    ],
    footer: `Invoice ${i.invoiceNumber} · DealFlow360`,
  });

  return (
    <>
      <PageHeader
        title={i.invoiceNumber}
        description={`${i.customer.companyName || i.customer.name} · ${label(i.invoiceType)} invoice`}
        actions={
          <>
            <ExportActions document={exportDocument} />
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
      <Panel
        title="Invoice lifecycle"
        subtitle="Each step reflects the real state of the order this invoice bills."
      >
        <Timeline
          steps={[
            {
              title: "Order confirmed",
              complete: !!i.order,
            },
            {
              // Driven by units actually shipped, not by an order status the
              // query used not to load.
              title:
                shipment?.state === "PARTIALLY_SHIPPED"
                  ? `Shipped (${shipment.unitsShipped}/${shipment.unitsAllocated} units)`
                  : "Shipped",
              complete: shipment?.state === "FULLY_SHIPPED",
              current: shipment?.state === "PARTIALLY_SHIPPED",
            },
            { title: "Invoiced", complete: !!i.issuedAt },
            {
              title: "Paid",
              complete: i.status === "PAID",
              current: i.status === "PARTIALLY_PAID",
            },
          ]}
        />
      </Panel>
      <Panel
        title="Where this invoice came from"
        subtitle="The quotation and order this invoice bills."
      >
        <div className="detail-grid padded">
          <div>
            <small>Quotation</small>
            {quotation ? (
              <>
                <Link className="text-link" to={`/quotations/${quotation.id}`}>
                  {quotation.quotationNumber}
                </Link>
                <Badge value={quotation.status} />
              </>
            ) : (
              <strong className="muted">Not linked to a quotation</strong>
            )}
          </div>
          <div>
            <small>Order</small>
            {i.order ? (
              <>
                {hasPermission(user, "fulfillment:read") ? (
                  <Link className="text-link" to={`/fulfillment/${i.order.id}`}>
                    {i.order.orderNumber}
                  </Link>
                ) : (
                  <strong>{i.order.orderNumber}</strong>
                )}
                <Badge value={i.order.status} />
              </>
            ) : (
              <strong className="muted">No order</strong>
            )}
          </div>
          <div>
            <small>Shipment</small>
            <ShipmentBadge shipment={shipment} />
          </div>
          <div>
            <small>Confirmed</small>
            <strong>{date(i.order?.confirmedAt)}</strong>
            <span>Order confirmation date</span>
          </div>
        </div>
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
              accessorFn: (l) => Number(l.taxAmount ?? 0),
              id: "tax",
              header: "Tax",
              cell: ({ row }) => money(row.original.taxAmount ?? 0, i.currency),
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
