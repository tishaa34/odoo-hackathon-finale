export type Decimal = string | number;
export type Role =
  | "ADMIN"
  | "SALES_REP"
  | "SALES_MANAGER"
  | "FINANCE"
  | "OPERATIONS"
  | "CUSTOMER";
export interface Named {
  id: string;
  name: string;
}
export interface User extends Named {
  email: string;
  role: Role;
  permissions: string[];
}
export interface Customer extends Named {
  email: string;
  phone?: string | null;
  companyName?: string;
  billingAddress?: string | null;
  shippingAddress?: string | null;
  isActive?: boolean;
  customerTierId: string;
  customerTier: Named & { code: string; defaultDiscountCeiling?: Decimal };
  /** Null until someone owns the account; a rep owns the ones they create. */
  assignedSalesRepId?: string | null;
  assignedSalesRep?: (Named & { email: string }) | null;
  createdAt?: string;
  _count?: {
    quotations: number;
    orders: number;
    invoices: number;
    subscriptions: number;
  };
}
export interface CustomerTier extends Named {
  code: string;
  description?: string;
  defaultDiscountCeiling: Decimal;
  isActive: boolean;
  _count?: { customers: number };
}
export interface ProductVariant extends Named {
  sku: string;
  /** Added to the product's base price for this configuration. */
  priceAdjustment: Decimal;
  /**
   * Added to the product's cost price. Margin on every quotation line for this
   * variant is computed from the sum, so a dearer variant left at zero here
   * reports the base product's cost and overstates the deal.
   */
  costPriceAdjustment?: Decimal;
  isActive?: boolean;
  attributeValues?: { attributeValue: { value: string; attribute: Named } }[];
}
export type BillingInterval = "MONTH" | "QUARTER" | "YEAR";
export interface SubscriptionPlan extends Named {
  code: string;
  price: Decimal;
  currency: string;
  billingInterval: BillingInterval;
  billingIntervalCount: number;
  prorationEnabled: boolean;
  cancellationPolicy?: "IMMEDIATE" | "END_OF_PERIOD";
  partialRefundEnabled?: boolean;
  isActive: boolean;
  products?: { product: Named & { sku: string } }[];
  _count?: { subscriptions: number; products: number; quotationLines: number };
}
export interface UpsellRule {
  id: string;
  sourceProductId: string;
  suggestedProductId: string;
  sourceProduct: Named & { sku: string; isActive: boolean };
  suggestedProduct: Named & { sku: string; isActive: boolean };
  ruleType: "UPSELL" | "CROSS_SELL";
  score: Decimal;
  minimumMarginPercent: Decimal;
  isActive: boolean;
}
export interface Category extends Named {
  description?: string;
  isActive: boolean;
  _count?: { products: number };
}
export interface Product extends Named {
  currency: string;
  updatedAt?: string;
  sku: string;
  categoryId: string;
  category: Named;
  description?: string;
  basePrice: Decimal;
  costPrice: Decimal;
  taxRate: Decimal;
  unit: string;
  productType: "ONE_TIME" | "RECURRING" | "HYBRID";
  isActive: boolean;
  isPromoted: boolean;
  variants?: ProductVariant[];
  subscriptionPlans?: { subscriptionPlan: SubscriptionPlan }[];
  _count?: { variants: number };
}
/** Cadence prices for a recurring product, keyed by billing interval. */
export type RecurringPrices = Partial<Record<BillingInterval, number | null>>;
export interface PriceListRule {
  id: string;
  productId?: string;
  product?: Named;
  productVariantId?: string;
  productVariant?: Named;
  price: Decimal;
  discountPercent?: Decimal | null;
  minimumQuantity: number;
  maximumQuantity?: number;
}
export interface PriceList extends Named {
  code: string;
  currency: string;
  allProductsDiscountPercent?: Decimal | null;
  customerTierId?: string;
  customerTier?: Named;
  validFrom: string;
  validTo?: string;
  isActive: boolean;
  items?: PriceListRule[];
}
export interface QuotationLine {
  id: string;
  productId: string;
  productVariantId?: string | null;
  product: Pick<
    Product,
    "id" | "name" | "sku" | "category" | "unit" | "productType"
  >;
  /** Which configuration of the product this line sells, when it has one. */
  productVariant?: (Named & { sku: string }) | null;
  quantity: number;
  /** The catalogue price as quoted to the customer, tax included. */
  grossUnitPrice: Decimal;
  /** grossUnitPrice with tax divided out; all totals build from this. */
  unitPrice: Decimal;
  costPrice: Decimal;
  discountPercent: Decimal;
  discountAmount: Decimal;
  taxRate: Decimal;
  lineTotal: Decimal;
  effectiveDiscountCeiling: Decimal;
  discountExcessPercent: Decimal;
  billingType: string;
  subscriptionPlanId?: string | null;
  subscriptionPlan?: SubscriptionPlan;
}
export type QuoteStatus =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "APPROVED"
  | "REJECTED"
  | "RETURNED_FOR_REVISION"
  | "SENT"
  | "UNDER_NEGOTIATION"
  | "CONFIRMED"
  | "CANCELLED"
  | "EXPIRED";
export interface Quotation {
  id: string;
  quotationNumber: string;
  customerId: string;
  customer: Customer;
  currency: string;
  status: QuoteStatus;
  lines: QuotationLine[];
  subtotal: Decimal;
  totalDiscount: Decimal;
  taxTotal: Decimal;
  grandTotal: Decimal;
  marginAmount: Decimal;
  marginPercent: Decimal;
  blendedRiskScore: Decimal;
  approvalRequired: boolean;
  currentApprovalLevel: string;
  createdAt: string;
  updatedAt: string;
  validUntil?: string;
  salesRep: Named;
  order?: { id: string; orderNumber: string; status: string };
  dealHealth?: DealHealth | null;
}
export interface LineInput {
  productId: string;
  productVariantId?: string | null;
  quantity: number;
  discountPercent: number;
  subscriptionPlanId?: string | null;
}
export interface QuoteInput {
  customerId: string;
  currency: string;
  validUntil?: string;
  lines: LineInput[];
}
export interface ApprovalStep {
  stepOrder: number;
  level: string;
  role?: Role;
}
export interface RiskResult {
  risk: { blendedRiskScore: Decimal; [key: string]: unknown };
  approval: {
    requiredLevel: string;
    approvalRequired: boolean;
    chain: ApprovalStep[];
    ruleName: string;
  };
  totals: { grandTotal: Decimal; marginPercent: Decimal };
}
export interface AuditLog {
  id: string;
  action: string;
  createdAt: string;
  reason?: string;
  user?: Named;
  actor?: Named;
}
export interface Approval {
  id: string;
  quotationId: string;
  quotation: Quotation;
  status: string;
  approvalLevel: string;
  stepOrder: number;
  requestedAt: string;
  updatedAt: string;
  reason?: string;
  requestedBy?: Named;
  resolvedBy?: Named;
  actions?: AuditLog[];
}
export interface Warehouse extends Named {
  code: string;
  address?: string;
  shippingCostWeight: Decimal;
  isActive: boolean;
}
export interface StockItem {
  id: string;
  warehouseId: string;
  productId: string;
  productVariantId?: string | null;
  product: Named & { sku?: string };
  /**
   * Stock is held per configuration, not per product: allocation matches a
   * quotation line's variant exactly, so 512GB laptops cannot fill an order
   * for 256GB ones.
   */
  productVariant?: (Named & { sku: string }) | null;
  quantityOnHand: number;
  quantityReserved: number;
}
export interface FulfillmentSplit {
  id: string;
  warehouseId: string;
  productId: string;
  productVariantId?: string | null;
  warehouse: Warehouse;
  product: Named;
  productVariant?: (Named & { sku: string }) | null;
  allocatedQuantity: number;
  shippedQuantity: number;
  requestedQuantity: number;
}
export interface Fulfillment {
  id: string;
  status: string;
  allocations: FulfillmentSplit[];
  backorders: {
    id: string;
    productId: string;
    product: Named;
    productVariant?: (Named & { sku: string }) | null;
    quantity: number;
    status: string;
  }[];
  summary: {
    warehousesUsed: number;
    unitsAllocated: number;
    unitsShipped: number;
    unitsBackordered: number;
    distinctWarehouseShippingCost: Decimal;
  };
}
export type ShipmentState = "NOT_SHIPPED" | "PARTIALLY_SHIPPED" | "FULLY_SHIPPED";
export interface Shipment {
  state: ShipmentState;
  unitsAllocated: number;
  unitsShipped: number;
  unitsBackordered: number;
}
export interface Order {
  id: string;
  orderNumber: string;
  quotationId: string;
  quotation?: Named & { quotationNumber: string };
  customer: Customer;
  status: string;
  shipment?: Shipment;
  total: Decimal;
  currency: string;
  confirmedAt?: string;
  lines: {
    id: string;
    product: Named;
    quantity: number;
    lineTotal: Decimal;
    billingType: string;
  }[];
  subscriptions?: Subscription[];
  invoices?: Invoice[];
  fulfillmentOrders?: Fulfillment[];
}
export interface BillingSchedule {
  id: string;
  billingDate: string;
  periodStart: string;
  periodEnd: string;
  total: Decimal;
  status: string;
}
export interface Subscription {
  billingSchedules?: BillingSchedule[];
  id: string;
  customer: Customer;
  orderId: string;
  product: Named;
  subscriptionPlan: SubscriptionPlan;
  quantity: number;
  status: string;
  unitPrice: Decimal;
  currency: string;
  nextBillingDate: string;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  changes?: {
    id: string;
    prorationAmount: Decimal;
    createdAt: string;
    reason?: string;
  }[];
}
export interface InvoiceOrder {
  id: string;
  orderNumber: string;
  status: string;
  confirmedAt?: string;
  quotation?: { id: string; quotationNumber: string; status: string };
}
export interface Invoice {
  id: string;
  invoiceNumber: string;
  customer: Customer;
  orderId: string | null;
  order?: InvoiceOrder | null;
  /** Derived shipping progress of the order this invoice bills. */
  shipment?: Shipment;
  status: string;
  invoiceType: string;
  total: Decimal;
  amountPaid: Decimal;
  amountDue: Decimal;
  currency: string;
  dueDate: string;
  issuedAt?: string;
  paidAt?: string;
  subtotal?: Decimal;
  taxTotal?: Decimal;
  lines: {
    id: string;
    description: string;
    quantity: number;
    unitPrice: Decimal;
    taxRate?: Decimal;
    subtotal?: Decimal;
    taxAmount?: Decimal;
    total: Decimal;
  }[];
  payments?: Payment[];
}
export interface Payment {
  id: string;
  amount: Decimal;
  paymentMethod: string;
  paidAt: string;
  reference?: string;
}
export interface DealHealthAlert {
  id: string;
  quotationId: string;
  quotation?: Quotation;
  type: string;
  severity: string;
  status: string;
  message: string;
  createdAt: string;
}
export interface DealHealth {
  id: string;
  quotationId: string;
  quotation: Quotation & {
    _count?: { lines: number };
  };
  healthStatus: string;
  healthScore: Decimal;
  daysStalled: number;
  /** The four weighted components, all derived from this quotation. */
  deliveryRisk: Decimal;
  discountRisk: Decimal;
  approvalRisk: Decimal;
  stallRisk?: Decimal;
  lastActivityAt?: string;
  updatedAt: string;
}
export interface UpsellRecommendation {
  /**
   * PRODUCT adds a different product to the quotation; VARIANT_UPGRADE moves
   * an existing line onto a better configuration of what it already sells.
   * They are accepted through different calls, so the card has to know which
   * it is looking at.
   */
  kind?: "PRODUCT" | "VARIANT_UPGRADE";
  productId: string;
  name: string;
  reason: string;
  unitPrice: Decimal;
  costPrice: Decimal;
  marginPercent: Decimal;
  promotionName?: string;
  rankScore: Decimal;
  /**
   * The active variants of the suggested product. Empty for a product sold in
   * one configuration; where it is not, the rep picks which one goes on the
   * quotation rather than the API choosing for them.
   */
  variants?: { id: string; sku: string; name: string; priceAdjustment: Decimal }[];
  /** VARIANT_UPGRADE only: the line to re-point, and what to re-point it to. */
  quotationLineId?: string;
  productVariantId?: string;
  variantName?: string;
  currentVariantName?: string | null;
  /** Per-unit difference against what that line is priced at today. */
  unitPriceUplift?: Decimal;
}
export interface DiscountTier {
  id: string;
  customerTierId: string;
  customerTier: Named;
  maxDiscountPercent: Decimal;
}
export interface CategoryDiscountRule {
  id: string;
  categoryId: string;
  category: Named;
  maxDiscountPercent: Decimal;
}
export interface ApprovalRule extends Named {
  minRiskScore: Decimal;
  maxRiskScore?: Decimal;
  requiredLevel: string;
  priority: number;
  isActive: boolean;
  chainSteps?: { stepOrder: number; role: Named }[];
}
/** One published rate: units of `quoteCurrency` per 1 unit of the base. */
export interface ExchangeRate {
  quoteCurrency: string;
  rate: Decimal;
  asOf: string;
  fetchedAt: string;
  provider: string;
}
export interface RateSnapshot {
  base: string;
  rates: ExchangeRate[];
  /** The provider's own publication date for this set of rates. */
  asOf: string | null;
  fetchedAt: string | null;
  provider: string | null;
  /** The cache aged out and the provider could not be reached. */
  stale: boolean;
  refreshError?: string;
  supported: string[];
}
export interface Conversion {
  from: string;
  to: string;
  amount: Decimal;
  rate: Decimal;
  converted: Decimal;
  asOf: string | null;
  provider: string | null;
  stale: boolean;
}
/**
 * How a consolidated figure was arrived at. Carried alongside the money so a
 * total can state the rate date behind it, and say plainly when it could not
 * be converted at all.
 */
export interface ConversionContext {
  converted: boolean;
  currency: string;
  asOf: string | null;
  provider: string | null;
  stale: boolean;
  breakdown: {
    currency: string;
    amount: Decimal;
    converted: Decimal;
    rate: Decimal;
  }[];
  /** Currencies present in the data that had no published rate. */
  unconvertible: string[];
  reason?: string;
}
export interface Dashboard {
  pipeline: {
    count: number;
    value: Decimal;
    averageMarginPercent: Decimal;
    averageRiskScore: Decimal;
  };
  openOrders: number;
  receivables: { outstanding: Decimal; invoicedTotal?: Decimal };
  pendingApprovals: number;
  openAnomalies: number;
  conversion: ConversionContext;
}
export interface SalesReport {
  totals: {
    quotationCount: number;
    totalPipelineValue: Decimal;
    wonValue: Decimal;
    conversionRatePercent: Decimal;
  };
  byStatus: { status: string; count: number; value: Decimal }[];
  bySalesRep: {
    salesRepId: string;
    name: string;
    quotations: number;
    won: number;
    wonValue: Decimal;
  }[];
}
export type NegotiationStatus =
  | "OPEN"
  | "COUNTERED"
  | "ACCEPTED"
  | "REJECTED"
  | "SUPERSEDED";
export interface Negotiation {
  id: string;
  quotationId: string;
  status: NegotiationStatus;
  message?: string;
  requestedDiscountPercent?: Decimal | null;
  requestedQuantity?: number | null;
  quotationLineId?: string | null;
  quotationLine?: { id: string; product: Named & { sku: string } } | null;
  /** The standing counter-offer, when one is awaiting the customer. */
  counterDiscountPercent?: Decimal | null;
  counterQuantity?: number | null;
  counterMessage?: string | null;
  counteredAt?: string | null;
  counteredBy?: Named | null;
  /** Whose move it is: the side that last acted on the thread. */
  lastActor?: "CUSTOMER" | "INTERNAL";
  roundCount?: number;
  createdAt: string;
  comments?: { id: string; message: string; createdAt: string }[];
}
export interface PortalQuotation {
  id: string;
  quotationNumber: string;
  customer: { id: string; name: string; companyName?: string };
  status: string;
  currency: string;
  grandTotal: Decimal;
  validUntil?: string;
  lines: {
    id: string;
    product: { name: string; sku: string };
    /** The customer is buying a specific configuration; they should see it. */
    productVariant?: { id: string; name: string; sku: string } | null;
    description?: string;
    quantity: number;
    unitPrice: Decimal;
    discountPercent: Decimal;
    lineTotal: Decimal;
  }[];
  negotiations?: Negotiation[];
}
export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
export interface Envelope<T> {
  success: boolean;
  data: T;
  meta?: PageMeta;
}
