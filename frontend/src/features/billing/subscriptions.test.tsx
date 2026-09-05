import { render, screen, within } from "@testing-library/react";
import { describe, it, expect, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { SubscriptionDetail } from "./subscriptions-page";
import { useAuth } from "@/stores/auth";
import type { Order, Subscription } from "@/types";
const order: Order = {
  id: "order-1",
  orderNumber: "SO-1001",
  quotationId: "quote-1",
  customer: {
    id: "cus-1",
    name: "Acme Corp",
    email: "ops@acme.test",
    companyName: "Acme Corp",
    customerTierId: "tier-gold",
    customerTier: { id: "tier-gold", name: "Gold", code: "GOLD" },
  },
  status: "CONFIRMED",
  total: "15840.00",
  currency: "USD",
  lines: [
    {
      id: "line-1",
      product: { id: "p-laptop", name: "Laptop Pro 14" },
      quantity: 12,
      lineTotal: "12672.00",
      billingType: "ONE_TIME",
    },
    {
      id: "line-2",
      product: { id: "p-care", name: "Care Plan 2yr" },
      quantity: 12,
      lineTotal: "2880.00",
      billingType: "RECURRING",
    },
  ],
};
const subscription: Subscription = {
  id: "sub-1",
  customer: order.customer,
  orderId: order.id,
  product: { id: "p-care", name: "Care Plan 2yr" },
  subscriptionPlan: {
    id: "plan-care",
    name: "Care Plan 2yr",
    code: "CARE_2YR",
    price: "240.00",
    currency: "USD",
    billingInterval: "MONTH",
    billingIntervalCount: 1,
    prorationEnabled: true,
    isActive: true,
  },
  quantity: 12,
  status: "ACTIVE",
  unitPrice: "240.00",
  currency: "USD",
  nextBillingDate: "2026-04-01T00:00:00.000Z",
  currentPeriodStart: "2026-03-01T00:00:00.000Z",
  currentPeriodEnd: "2026-03-31T00:00:00.000Z",
  billingSchedules: [
    {
      id: "bs-1",
      billingDate: "2026-03-01T00:00:00.000Z",
      periodStart: "2026-03-01T00:00:00.000Z",
      periodEnd: "2026-03-31T00:00:00.000Z",
      total: "2880.00",
      status: "BILLED",
    },
    {
      id: "bs-2",
      billingDate: "2026-04-01T00:00:00.000Z",
      periodStart: "2026-04-01T00:00:00.000Z",
      periodEnd: "2026-04-30T00:00:00.000Z",
      total: "2880.00",
      status: "PENDING",
    },
  ],
};
function renderDetail() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(["order", order.id], order);
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SubscriptionDetail subscription={subscription} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const panel = (title: string) =>
  screen
    .getByRole("heading", { name: title })
    .closest("section") as HTMLElement;
describe("subscription billing detail", () => {
  beforeEach(() =>
    useAuth.setState({
      token: "token",
      restored: true,
      user: {
        id: "fin-1",
        name: "Finance",
        email: "finance@dealflow.test",
        role: "FINANCE",
        permissions: ["subscription:read", "subscription:write"],
      },
    }),
  );
  it("separates one-time lines from recurring billing", () => {
    renderDetail();
    const oneTime = within(panel("One-time lines"));
    expect(oneTime.getByText("Laptop Pro 14")).toBeVisible();
    expect(oneTime.queryByText("Care Plan 2yr")).not.toBeInTheDocument();
    const recurring = within(panel("Recurring lines & billing schedule"));
    expect(recurring.getAllByText("$2,880.00")).toHaveLength(2);
    expect(recurring.getByText("Pending")).toBeVisible();
  });
  it("reports the next bill from the schedule rather than recomputing it", () => {
    renderDetail();
    const next = screen.getByText("Next recurring bill").closest(".stat");
    expect(within(next as HTMLElement).getByText("$2,880.00")).toBeVisible();
    expect(screen.getByText("Proration enabled")).toBeVisible();
  });
  it("offers modify and cancel only to a writer on an active subscription", () => {
    const { unmount } = renderDetail();
    expect(
      screen.getByRole("button", { name: "Modify subscription" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Cancel subscription" }),
    ).toBeVisible();
    unmount();
    useAuth.setState((s) => ({
      user: s.user && { ...s.user, permissions: ["subscription:read"] },
    }));
    renderDetail();
    expect(
      screen.queryByRole("button", { name: "Modify subscription" }),
    ).not.toBeInTheDocument();
  });
});
