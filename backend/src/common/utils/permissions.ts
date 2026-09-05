/**
 * Permission catalogue. Permissions are stored in the database and attached to
 * roles; this module is the single source of truth for their names so routes
 * and seeds cannot drift apart.
 */
export const Permission = {
  // Configuration / governance — administrative surface
  CONFIG_READ: 'config:read',
  CONFIG_WRITE: 'config:write',
  DISCOUNT_GOVERNANCE_READ: 'discount_governance:read',
  DISCOUNT_GOVERNANCE_WRITE: 'discount_governance:write',
  APPROVAL_RULE_WRITE: 'approval_rule:write',

  // Catalog
  PRODUCT_READ: 'product:read',
  PRODUCT_WRITE: 'product:write',
  PRICE_LIST_READ: 'price_list:read',
  PRICE_LIST_WRITE: 'price_list:write',

  // Users and customers
  USER_READ: 'user:read',
  USER_WRITE: 'user:write',
  CUSTOMER_READ: 'customer:read',
  CUSTOMER_WRITE: 'customer:write',

  // Quotations
  QUOTATION_READ: 'quotation:read',
  QUOTATION_WRITE: 'quotation:write',
  QUOTATION_READ_ALL: 'quotation:read_all',

  // Approvals
  APPROVAL_READ: 'approval:read',
  APPROVAL_ACT_MANAGER: 'approval:act_manager',
  APPROVAL_ACT_FINANCE: 'approval:act_finance',

  // Operations
  WAREHOUSE_READ: 'warehouse:read',
  WAREHOUSE_WRITE: 'warehouse:write',
  INVENTORY_READ: 'inventory:read',
  INVENTORY_WRITE: 'inventory:write',
  FULFILLMENT_READ: 'fulfillment:read',
  FULFILLMENT_WRITE: 'fulfillment:write',

  // Commercial lifecycle
  ORDER_READ: 'order:read',
  SUBSCRIPTION_READ: 'subscription:read',
  SUBSCRIPTION_WRITE: 'subscription:write',
  BILLING_READ: 'billing:read',
  BILLING_RUN: 'billing:run',
  INVOICE_READ: 'invoice:read',
  INVOICE_WRITE: 'invoice:write',
  PAYMENT_WRITE: 'payment:write',
  CREDIT_NOTE_WRITE: 'credit_note:write',

  // Insight
  NEGOTIATION_READ: 'negotiation:read',
  NEGOTIATION_WRITE: 'negotiation:write',
  DEAL_HEALTH_READ: 'deal_health:read',
  ANOMALY_READ: 'anomaly:read',
  ANOMALY_WRITE: 'anomaly:write',
  REPORT_READ: 'report:read',
  AUDIT_READ: 'audit:read',
} as const;

export type PermissionValue = (typeof Permission)[keyof typeof Permission];

export const ALL_PERMISSIONS = Object.values(Permission) as PermissionValue[];

/**
 * Role → permission mapping, seeded into role_permissions.
 *
 * Deliberate restrictions:
 * - SALES_REP cannot write discount governance or approval rules; a rep must
 *   not be able to raise the ceiling that governs their own discounts.
 * - SALES_REP holds no approval permission. A rep raises quotations and is
 *   told the outcome on the quotation itself; the approval queue belongs to
 *   the people who decide, not to the person who asked.
 * - SALES_MANAGER is READ-ONLY on quotations. A manager who could edit the
 *   terms they are about to approve would be approving their own work, which
 *   defeats the separation the approval chain exists to create. The manager
 *   keeps APPROVAL_ACT_MANAGER, so they decide — they do not rewrite.
 * - SALES_MANAGER holds no fulfillment or subscription permission either:
 *   warehouse execution belongs to OPERATIONS and the billing book to
 *   FINANCE.
 * - CUSTOMER holds NO internal permissions at all. Customers authenticate
 *   through a separate portal token and reach a separate router; this empty
 *   list is the second line of defence.
 */
export const ROLE_PERMISSIONS: Record<string, PermissionValue[]> = {
  ADMIN: ALL_PERMISSIONS,

  SALES_MANAGER: [
    Permission.CONFIG_READ,
    Permission.DISCOUNT_GOVERNANCE_READ,
    Permission.DISCOUNT_GOVERNANCE_WRITE,
    Permission.APPROVAL_RULE_WRITE,
    Permission.PRODUCT_READ,
    Permission.PRODUCT_WRITE,
    Permission.PRICE_LIST_READ,
    Permission.PRICE_LIST_WRITE,
    Permission.USER_READ,
    Permission.CUSTOMER_READ,
    Permission.CUSTOMER_WRITE,
    Permission.QUOTATION_READ,
    Permission.QUOTATION_READ_ALL,
    Permission.APPROVAL_READ,
    Permission.APPROVAL_ACT_MANAGER,
    Permission.WAREHOUSE_READ,
    Permission.INVENTORY_READ,
    Permission.ORDER_READ,
    Permission.BILLING_READ,
    Permission.INVOICE_READ,
    Permission.NEGOTIATION_READ,
    Permission.NEGOTIATION_WRITE,
    Permission.DEAL_HEALTH_READ,
    Permission.ANOMALY_READ,
    Permission.ANOMALY_WRITE,
    Permission.REPORT_READ,
    Permission.AUDIT_READ,
  ],

  SALES_REP: [
    Permission.CONFIG_READ,
    Permission.DISCOUNT_GOVERNANCE_READ,
    Permission.PRODUCT_READ,
    Permission.PRICE_LIST_READ,
    Permission.CUSTOMER_READ,
    Permission.CUSTOMER_WRITE,
    Permission.QUOTATION_READ,
    Permission.QUOTATION_WRITE,
    Permission.WAREHOUSE_READ,
    Permission.INVENTORY_READ,
    Permission.FULFILLMENT_READ,
    Permission.ORDER_READ,
    Permission.SUBSCRIPTION_READ,
    Permission.INVOICE_READ,
    Permission.NEGOTIATION_READ,
    Permission.NEGOTIATION_WRITE,
    Permission.DEAL_HEALTH_READ,
    Permission.ANOMALY_READ,
    Permission.REPORT_READ,
  ],

  FINANCE: [
    Permission.CONFIG_READ,
    Permission.DISCOUNT_GOVERNANCE_READ,
    Permission.PRODUCT_READ,
    Permission.PRICE_LIST_READ,
    Permission.CUSTOMER_READ,
    Permission.QUOTATION_READ,
    Permission.QUOTATION_READ_ALL,
    Permission.APPROVAL_READ,
    Permission.APPROVAL_ACT_FINANCE,
    Permission.ORDER_READ,
    Permission.SUBSCRIPTION_READ,
    Permission.SUBSCRIPTION_WRITE,
    Permission.BILLING_READ,
    Permission.BILLING_RUN,
    Permission.INVOICE_READ,
    Permission.INVOICE_WRITE,
    Permission.PAYMENT_WRITE,
    Permission.CREDIT_NOTE_WRITE,
    Permission.DEAL_HEALTH_READ,
    Permission.ANOMALY_READ,
    Permission.REPORT_READ,
    Permission.AUDIT_READ,
  ],

  OPERATIONS: [
    Permission.CONFIG_READ,
    Permission.PRODUCT_READ,
    Permission.CUSTOMER_READ,
    Permission.QUOTATION_READ,
    Permission.QUOTATION_READ_ALL,
    Permission.WAREHOUSE_READ,
    Permission.WAREHOUSE_WRITE,
    Permission.INVENTORY_READ,
    Permission.INVENTORY_WRITE,
    Permission.FULFILLMENT_READ,
    Permission.FULFILLMENT_WRITE,
    Permission.ORDER_READ,
    Permission.REPORT_READ,
  ],

  // Customers never receive internal permissions.
  CUSTOMER: [],
};
