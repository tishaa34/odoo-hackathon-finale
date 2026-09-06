import { all, get, post, patch, put, remove, type Params } from "@/lib/api";
import type * as T from "@/types";
export const authApi = {
  login: (body: { email: string; password: string }) =>
    post<{ user: T.User; token: { accessToken: string } }>("/auth/login", body),
  signup: (body: { name: string; email: string; password: string }) =>
    post<{ user: T.User; token: { accessToken: string } }>(
      "/auth/signup",
      body,
    ),
  me: () => get<T.User>("/auth/me"),
  logout: () => post("/auth/logout"),
  portalToken: (customerId: string) =>
    post<{ accessToken: string; expiresAt: string }>("/auth/portal-tokens", {
      customerId,
    }),
};
/**
 * The customer book. Scoping is the API's job, not this module's: a rep is
 * returned only the customers assigned to them, everyone else the whole book,
 * so the same call serves every role that can reach the screen.
 */
export const customerApi = {
  list: (params?: Params) => all<T.Customer>("/customers", params),
  get: (id: string) => get<T.Customer>(`/customers/${id}`),
  save: (id: string | undefined, body: unknown) =>
    id
      ? patch<T.Customer>(`/customers/${id}`, body)
      : post<T.Customer>("/customers", body),
  tiers: () => all<T.CustomerTier>("/customer-tiers", { isActive: true }),
  /** Requires user:read, so callers gate on the permission before asking. */
  salesReps: () => all<T.User>("/users", { role: "SALES_REP", isActive: true }),
};
export const dashboardApi = {
  /** Figures are consolidated server-side into `displayCurrency`. */
  summary: (displayCurrency: string) =>
    get<T.Dashboard>("/reports/dashboard", { displayCurrency }),
  activity: () => all<T.Quotation>("/quotations"),
};
export const currencyApi = {
  currencies: () => get<string[]>("/exchange-rates/currencies"),
};
export const quotationApi = {
  list: (params?: Params) => all<T.Quotation>("/quotations", params),
  get: (id: string) => get<T.Quotation>(`/quotations/${id}`),
  create: (body: T.QuoteInput) => post<T.Quotation>("/quotations", body),
  update: (id: string, body: unknown) =>
    patch<{ quotation: T.Quotation; approvalInvalidated: boolean }>(
      `/quotations/${id}`,
      body,
    ),
  addLine: (id: string, body: T.LineInput) =>
    post(`/quotations/${id}/lines`, body),
  updateLine: (id: string, body: unknown) =>
    patch(`/quotation-lines/${id}`, body),
  deleteLine: (id: string) => remove(`/quotation-lines/${id}`),
  submit: (id: string) =>
    post<{ quotation: T.Quotation }>(`/quotations/${id}/submit`),
  confirm: (id: string) =>
    post<{
      order: T.Order;
      invoiceId: string | null;
      subscriptionIds: string[];
    }>(`/quotations/${id}/confirm`),
  send: (id: string) => post(`/quotations/${id}/send`),
  risk: (id: string) => get<T.RiskResult>(`/quotations/${id}/risk`),
  suggestions: (id: string) =>
    get<T.UpsellRecommendation[]>(`/quotations/${id}/suggestions`),
  suggestion: (
    id: string,
    productId: string,
    action: "accept" | "dismiss",
    productVariantId?: string | null,
  ) =>
    post(`/quotations/${id}/suggestions/${productId}/${action}`, {
      quantity: 1,
      // Dismissal takes no body beyond this; the variant only means anything
      // when the suggestion is actually being added to the quotation.
      ...(action === "accept" && productVariantId ? { productVariantId } : {}),
    }),
  customers: () => all<T.Customer>("/customers"),
  price: (params: Params) =>
    get<{
      unitPrice: T.Decimal;
      costPrice: T.Decimal;
      taxRate: T.Decimal;
      source: string;
      priceListId?: string;
    }>("/price-lists/resolve", params),
  ceiling: (customerId: string, categoryId: string) =>
    get<{
      effectiveCeiling: T.Decimal;
      tierCeiling: T.Decimal;
      categoryCeiling: T.Decimal;
    }>("/discount-tiers/effective", { customerId, categoryId }),
  negotiations: (id: string) =>
    all<T.Negotiation>("/negotiations", { quotationId: id }),
  resolveNegotiation: (
    id: string,
    body: {
      action: "ACCEPT" | "REJECT" | "COUNTER";
      reason?: string;
      counterDiscountPercent?: number | null;
      counterQuantity?: number | null;
      counterMessage?: string;
    },
  ) => post(`/negotiations/${id}/resolve`, body),
  comment: (id: string, message: string) =>
    post(`/negotiations/${id}/comments`, { message }),
  health: (id: string) => get<T.DealHealth>(`/deal-health/${id}`),
};
export const approvalApi = {
  list: (params?: Params) => all<T.Approval>("/approvals", params),
  get: (id: string) => get<T.Approval>(`/approvals/${id}`),
  act: (id: string, action: "approve" | "reject" | "return", reason: string) =>
    post(`/approvals/${id}/${action}`, { reason }),
  audit: (id: string) => all<T.AuditLog>("/audit-logs", { entityId: id }),
};
export const fulfillmentApi = {
  list: () => all<T.Order>("/orders"),
  order: (id: string) => get<T.Order>(`/orders/${id}`),
  get: (id: string) => get<T.Fulfillment>(`/orders/${id}/fulfillment`),
  act: (id: string, action: string, body?: unknown) =>
    post(`/orders/${id}/${action}`, body),
  warehouses: () => all<T.Warehouse>("/warehouses"),
  inventory: async (id: string) => {
    let current = 1;
    const rows: T.StockItem[] = [];
    for (;;) {
      const { api } = await import("@/lib/api");
      const { data } = await api.get<
        T.Envelope<{ warehouse: T.Warehouse; items: T.StockItem[] }>
      >(`/warehouses/${id}/inventory`, {
        params: { page: current, pageSize: 100 },
      });
      rows.push(...data.data.items);
      if (!data.meta || current >= data.meta.totalPages) return rows;
      current++;
    }
  },
};
export const subscriptionApi = {
  list: () => all<T.Subscription>("/subscriptions"),
  get: (id: string) => get<T.Subscription>(`/subscriptions/${id}`),
  change: (id: string, body: unknown) =>
    post<{ prorationAmount?: T.Decimal }>(`/subscriptions/${id}/change`, body),
  cancel: (id: string, reason: string) =>
    post(`/subscriptions/${id}/cancel`, { reason, immediate: false }),
  schedule: (orderId: string) =>
    get<unknown>(`/orders/${orderId}/billing-schedule`),
};
export const invoiceApi = {
  list: () => all<T.Invoice>("/invoices"),
  get: (id: string) => get<T.Invoice>(`/invoices/${id}`),
  pay: (
    id: string,
    body: { amount: number; paymentMethod: string; reference: string },
  ) => post(`/invoices/${id}/payments`, body),
};
export const dealHealthApi = {
  list: () => all<T.DealHealth>("/deal-health"),
  alerts: () => all<T.DealHealthAlert>("/anomalies"),
  /** Recomputes the four risk components for every open deal. */
  refresh: () => post<{ refreshed: number }>("/deal-health/refresh"),
  /**
   * Runs every detector across the open pipeline. Separate from the health
   * refresh because raising an alert is an authored act: it needs
   * anomaly:write and is recorded in the audit trail with its actor.
   */
  scan: () =>
    post<{ quotationsScanned: number; alertsRaised: number }>(
      "/anomalies/scan",
    ),
  resolve: (id: string, reason: string) =>
    post(`/anomalies/${id}/resolve`, { reason }),
};
export const reportApi = {
  sales: (params?: Params) => get<T.SalesReport>("/reports/sales", params),
  teams: () => all<T.Named>("/sales-teams"),
};
export const productApi = {
  list: () => all<T.Product>("/products"),
  get: (id: string) => get<T.Product>(`/products/${id}`),
  categories: () => all<T.Category>("/categories"),
  saveCategory: (id: string | undefined, body: unknown) =>
    id
      ? patch<T.Category>(`/categories/${id}`, body)
      : post<T.Category>("/categories", body),
  save: (id: string | undefined, body: unknown) =>
    id
      ? patch<T.Product>(`/products/${id}`, body)
      : post<T.Product>("/products", body),
  variant: (id: string, body: unknown) =>
    post(`/products/${id}/variants`, body),
  /**
   * Editing an existing variant, which is how a wrong cost adjustment gets
   * corrected — margin on every future quotation for it depends on the figure.
   */
  updateVariant: (variantId: string, body: unknown) =>
    patch(`/variants/${variantId}`, body),
};
export const subscriptionPlanApi = {
  list: () => all<T.SubscriptionPlan>("/subscription-plans"),
  get: (id: string) => get<T.SubscriptionPlan>(`/subscription-plans/${id}`),
  save: (id: string | undefined, body: unknown) =>
    id
      ? patch<T.SubscriptionPlan>(`/subscription-plans/${id}`, body)
      : post<T.SubscriptionPlan>("/subscription-plans", body),
  setProducts: (id: string, productIds: string[]) =>
    put<T.SubscriptionPlan>(`/subscription-plans/${id}/products`, {
      productIds,
    }),
  remove: (id: string) => remove(`/subscription-plans/${id}`),
};
export const upsellRuleApi = {
  list: () => all<T.UpsellRule>("/upsell-rules"),
  save: (id: string | undefined, body: unknown) =>
    id
      ? patch<T.UpsellRule>(`/upsell-rules/${id}`, body)
      : post<T.UpsellRule>("/upsell-rules", body),
  remove: (id: string) => remove(`/upsell-rules/${id}`),
};
export const configurationApi = {
  tiers: () => get<T.DiscountTier[]>("/discount-tiers"),
  categories: () =>
    get<T.CategoryDiscountRule[]>("/discount-tiers/category-ceilings"),
  rules: () => get<T.ApprovalRule[]>("/approval-rules"),
  priceLists: () => all<T.PriceList>("/price-lists"),
  priceList: (id: string) => get<T.PriceList>(`/price-lists/${id}`),
  save: (path: string, body: unknown, id?: string) =>
    id ? patch(`${path}/${id}`, body) : post(path, body),
};
export const customerPortalApi = {
  login: (body: { email: string; token: string }) =>
    post<{
      customer: T.Named & { email: string };
      token: { accessToken: string };
    }>("/portal/auth", body),
  list: () => all<T.PortalQuotation>("/portal/quotations"),
  get: (id: string) => get<T.PortalQuotation>(`/portal/quotations/${id}`),
  negotiate: (
    id: string,
    body: {
      quotationLineId?: string;
      requestedDiscountPercent?: number;
      message: string;
    },
  ) =>
    post<{ quotation?: T.PortalQuotation }>(
      `/portal/quotations/${id}/negotiations`,
      body,
    ),
  respond: (
    id: string,
    body: {
      action: "ACCEPT" | "REJECT" | "COUNTER";
      message?: string;
      requestedDiscountPercent?: number | null;
      requestedQuantity?: number | null;
    },
  ) =>
    post<{ status: string; applied: boolean }>(
      `/portal/negotiations/${id}/respond`,
      body,
    ),
  comment: (id: string, message: string) =>
    post(`/portal/negotiations/${id}/comments`, { message }),
  confirm: (id: string) => post(`/portal/quotations/${id}/confirm`),
};
