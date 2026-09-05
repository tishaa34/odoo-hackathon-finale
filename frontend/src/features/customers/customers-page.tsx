import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { ArrowLeft, Plus, Users, UserCheck, UserPlus } from "lucide-react";
import { customerApi } from "@/services";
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
import { date } from "@/lib/utils";
import type { Customer } from "@/types";

/**
 * THE CUSTOMER BOOK
 * =================
 *
 * Everything commercial hangs off a customer: their tier decides the price
 * list a quotation resolves against and the discount ceiling that governs it,
 * and the rep assigned to them decides who can see the deal at all. Until now
 * a customer could only arrive through a seed, which left the two roles who
 * actually sign customers up — the admin and the rep who won them — unable to
 * put one into the system.
 *
 * Scope is the API's: a rep is returned the accounts assigned to them and is
 * refused the rest, so this screen shows whatever the caller is entitled to
 * without deciding anything itself.
 */
export default function CustomersPage() {
  const { id } = useParams();
  // /customers/new is its own route behind customer:write, so it carries no
  // :id param — the path is what distinguishes it from a customer lookup.
  const creating = useLocation().pathname.endsWith("/customers/new");
  if (creating) return <CustomerForm />;
  return id ? <Detail id={id} /> : <List />;
}

function List() {
  const user = useAuth((s) => s.user);
  const write = hasPermission(user, "customer:write");
  const query = useQuery({
    queryKey: ["customers"],
    queryFn: () => customerApi.list(),
  });
  return (
    <>
      <PageHeader
        title="Customers"
        description="The accounts your quotations, orders and invoices are written against."
        actions={
          write && (
            <Button asChild>
              <Link to="/customers/new">
                <Plus size={17} />
                New customer
              </Link>
            </Button>
          )
        }
      />
      <QueryState query={query}>
        {(items) => (
          <>
            <div className="stats">
              <Stat
                title="Customers"
                value={items.length}
                note="In your book"
                icon={<Users size={18} />}
              />
              <Stat
                title="Active"
                value={items.filter((c) => c.isActive !== false).length}
                note="Available to quote"
                icon={<UserCheck size={18} />}
              />
              <Stat
                title="Unassigned"
                value={items.filter((c) => !c.assignedSalesRepId).length}
                note="No sales rep owns these yet"
                icon={<UserPlus size={18} />}
              />
            </div>
            {user?.role === "SALES_REP" && (
              <Notice>
                You are seeing the customers assigned to you. A customer you
                create here is assigned to you automatically.
              </Notice>
            )}
            <Panel title="Customer book">
              <DataTable
                data={items}
                searchPlaceholder="Search customers…"
                columns={[
                  {
                    accessorFn: (c) => c.companyName || c.name,
                    id: "customer",
                    header: "Customer",
                    cell: ({ row }) => (
                      <Link
                        className="text-link"
                        to={`/customers/${row.original.id}`}
                      >
                        {row.original.companyName || row.original.name}
                        <small className="block muted">
                          {row.original.name} · {row.original.email}
                        </small>
                      </Link>
                    ),
                  },
                  {
                    accessorFn: (c) => c.customerTier?.name ?? "—",
                    id: "tier",
                    header: "Tier",
                    cell: ({ row }) =>
                      row.original.customerTier ? (
                        <Badge value={row.original.customerTier.name} />
                      ) : (
                        <span className="muted">—</span>
                      ),
                  },
                  {
                    accessorFn: (c) => c.assignedSalesRep?.name ?? "Unassigned",
                    id: "owner",
                    header: "Sales rep",
                  },
                  {
                    accessorFn: (c) => c.phone ?? "—",
                    id: "phone",
                    header: "Phone",
                  },
                  {
                    accessorFn: (c) =>
                      c.isActive === false ? "INACTIVE" : "ACTIVE",
                    id: "status",
                    header: "Status",
                    cell: ({ row }) => (
                      <Badge
                        value={
                          row.original.isActive === false
                            ? "INACTIVE"
                            : "ACTIVE"
                        }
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
    queryKey: ["customer", id],
    queryFn: () => customerApi.get(id),
  });
  return (
    <QueryState query={query}>
      {(c) => <CustomerForm key={c.id} customer={c} />}
    </QueryState>
  );
}

const schema = z.object({
  name: z.string().trim().min(1, "Enter a contact name").max(160),
  email: z.string().trim().email("Enter a valid email address"),
  phone: z.string().trim().max(32),
  companyName: z.string().trim().max(160),
  customerTierId: z.string().min(1, "Select a customer tier"),
  assignedSalesRepId: z.string(),
  billingAddress: z.string().trim().max(500),
  shippingAddress: z.string().trim().max(500),
  isActive: z.boolean(),
});

function CustomerForm({ customer: c }: { customer?: Customer }) {
  const navigate = useNavigate();
  const user = useAuth((s) => s.user);
  const write = hasPermission(user, "customer:write");
  // Only a user:read holder may list users at all, so the assignment field is
  // offered to them alone. A rep does not need it: the API assigns a customer
  // they create to them.
  const canAssign = hasPermission(user, "user:read");
  const tiers = useQuery({ queryKey: ["customer-tiers"], queryFn: customerApi.tiers });
  const reps = useQuery({
    queryKey: ["sales-reps"],
    queryFn: customerApi.salesReps,
    enabled: canAssign,
  });
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: c?.name ?? "",
      email: c?.email ?? "",
      phone: c?.phone ?? "",
      companyName: c?.companyName ?? "",
      customerTierId: c?.customerTierId ?? "",
      assignedSalesRepId: c?.assignedSalesRepId ?? "",
      billingAddress: c?.billingAddress ?? "",
      shippingAddress: c?.shippingAddress ?? "",
      isActive: c?.isActive ?? true,
    },
  });
  const save = useAction(
    (values: z.infer<typeof schema>) =>
      customerApi.save(c?.id, {
        name: values.name,
        email: values.email,
        customerTierId: values.customerTierId,
        isActive: values.isActive,
        // The API rejects an empty string where it wants an optional value, so
        // blank optional fields are dropped rather than sent as "".
        ...(values.phone ? { phone: values.phone } : {}),
        ...(values.companyName ? { companyName: values.companyName } : {}),
        ...(values.billingAddress
          ? { billingAddress: values.billingAddress }
          : {}),
        ...(values.shippingAddress
          ? { shippingAddress: values.shippingAddress }
          : {}),
        ...(canAssign && values.assignedSalesRepId
          ? { assignedSalesRepId: values.assignedSalesRepId }
          : {}),
      }),
    "Customer saved",
    (saved) => navigate(`/customers/${saved.id}`),
  );
  const errors = form.formState.errors;
  return (
    <>
      <Link className="back-link" to="/customers">
        <ArrowLeft size={15} />
        All customers
      </Link>
      <PageHeader
        title={c ? c.companyName || c.name : "New customer"}
        description={
          c
            ? `Customer since ${date(c.createdAt)}`
            : "Add an account your team can quote against."
        }
        actions={c && <Badge value={c.isActive === false ? "INACTIVE" : "ACTIVE"} />}
      />
      {c?._count && (
        <div className="stats">
          <Stat
            title="Quotations"
            value={c._count.quotations}
            note="Raised for this customer"
          />
          <Stat title="Orders" value={c._count.orders} note="Confirmed deals" />
          <Stat title="Invoices" value={c._count.invoices} note="Issued" />
          <Stat
            title="Subscriptions"
            value={c._count.subscriptions}
            note="Recurring lines"
          />
        </div>
      )}
      <Panel
        title="Customer information"
        subtitle="The tier decides which price list applies and how far a discount may go, so it governs every quotation written for this account."
      >
        <QueryState query={tiers}>
          {(tierItems) => (
            <form
              className="padded"
              onSubmit={form.handleSubmit((v) => save.mutate(v))}
            >
              <fieldset disabled={!write || save.isPending}>
                <div className="form-grid">
                  <label className="field">
                    Contact name
                    <input {...form.register("name")} />
                    {errors.name && (
                      <small className="field-error">
                        {errors.name.message}
                      </small>
                    )}
                  </label>
                  <label className="field">
                    Company name
                    <input {...form.register("companyName")} />
                    <small className="muted">
                      Shown on quotations and invoices when present.
                    </small>
                  </label>
                  <label className="field">
                    Email
                    <input type="email" {...form.register("email")} />
                    {errors.email ? (
                      <small className="field-error">
                        {errors.email.message}
                      </small>
                    ) : (
                      <small className="muted">
                        Also how the customer signs in to the portal.
                      </small>
                    )}
                  </label>
                  <label className="field">
                    Phone
                    <input type="tel" {...form.register("phone")} />
                  </label>
                  <label className="field">
                    Customer tier
                    <select {...form.register("customerTierId")}>
                      <option value="">Select a tier</option>
                      {tierItems.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} · up to {Number(t.defaultDiscountCeiling)}%
                          discount
                        </option>
                      ))}
                    </select>
                    {errors.customerTierId && (
                      <small className="field-error">
                        {errors.customerTierId.message}
                      </small>
                    )}
                  </label>
                  {canAssign && (
                    <label className="field">
                      Assigned sales rep
                      <select {...form.register("assignedSalesRepId")}>
                        <option value="">Unassigned</option>
                        {reps.data?.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name} · {r.email}
                          </option>
                        ))}
                      </select>
                      <small className="muted">
                        Only the assigned rep sees this account in their book.
                      </small>
                    </label>
                  )}
                </div>
                <div className="form-grid">
                  <label className="field">
                    Billing address
                    <textarea {...form.register("billingAddress")} />
                  </label>
                  <label className="field">
                    Shipping address
                    <textarea {...form.register("shippingAddress")} />
                  </label>
                </div>
                <label className="checkbox-label">
                  <input type="checkbox" {...form.register("isActive")} />
                  Active — available to quote against
                </label>
                {write && (
                  <div className="dialog-actions">
                    <Button disabled={save.isPending}>
                      {save.isPending
                        ? "Saving…"
                        : c
                          ? "Save changes"
                          : "Create customer"}
                    </Button>
                  </div>
                )}
              </fieldset>
            </form>
          )}
        </QueryState>
      </Panel>
      {c && (
        <Panel title="Quotations">
          <div className="padded">
            <p className="muted">
              Every quotation raised for this account, with its current stage.
            </p>
            <Button variant="outline" asChild>
              <Link to={`/quotations?search=${encodeURIComponent(c.name)}`}>
                Open in quotations
              </Link>
            </Button>
          </div>
        </Panel>
      )}
    </>
  );
}
