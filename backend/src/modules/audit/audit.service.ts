import type { Request } from 'express';
import { prisma, type TxClient } from '../../database/prisma';
import { logger } from '../../config/logger';
import { clientIp } from '../../common/middleware/request-context';
import { serialize } from '../../common/utils/serialize';

/** Entity types that appear in the audit trail. */
export const AuditEntity = {
  USER: 'USER',
  CUSTOMER: 'CUSTOMER',
  CUSTOMER_TIER: 'CUSTOMER_TIER',
  PRODUCT: 'PRODUCT',
  PRODUCT_VARIANT: 'PRODUCT_VARIANT',
  PRICE_LIST: 'PRICE_LIST',
  PRICE_LIST_ITEM: 'PRICE_LIST_ITEM',
  TIER_DISCOUNT_CEILING: 'TIER_DISCOUNT_CEILING',
  CATEGORY_DISCOUNT_CEILING: 'CATEGORY_DISCOUNT_CEILING',
  APPROVAL_RULE: 'APPROVAL_RULE',
  QUOTATION: 'QUOTATION',
  QUOTATION_LINE: 'QUOTATION_LINE',
  APPROVAL_REQUEST: 'APPROVAL_REQUEST',
  WAREHOUSE: 'WAREHOUSE',
  INVENTORY_STOCK: 'INVENTORY_STOCK',
  FULFILLMENT_ORDER: 'FULFILLMENT_ORDER',
  BACKORDER: 'BACKORDER',
  ORDER: 'ORDER',
  SUBSCRIPTION: 'SUBSCRIPTION',
  SUBSCRIPTION_PLAN: 'SUBSCRIPTION_PLAN',
  BILLING_SCHEDULE: 'BILLING_SCHEDULE',
  INVOICE: 'INVOICE',
  PAYMENT: 'PAYMENT',
  CREDIT_NOTE: 'CREDIT_NOTE',
  NEGOTIATION_REQUEST: 'NEGOTIATION_REQUEST',
  ANOMALY_ALERT: 'ANOMALY_ALERT',
  UPSELL_RULE: 'UPSELL_RULE',
  AUTH: 'AUTH',
} as const;

export type AuditEntityValue = (typeof AuditEntity)[keyof typeof AuditEntity];

export interface AuditInput {
  userId?: string | null;
  entityType: AuditEntityValue;
  entityId: string;
  action: string;
  oldValues?: unknown;
  newValues?: unknown;
  reason?: string | null;
  ipAddress?: string | null;
}

function toJson(value: unknown) {
  if (value === undefined || value === null) return undefined;
  return serialize(value) as object;
}

/**
 * Records an audit entry.
 *
 * Always pass the transaction client when auditing something that happens
 * inside a transaction, so the audit record commits or rolls back with the
 * change it describes. Audit rows are append-only (enforced by a database
 * trigger) and can never be edited or removed afterwards.
 */
export async function recordAudit(input: AuditInput, tx: TxClient = prisma): Promise<void> {
  await tx.auditLog.create({
    data: {
      userId: input.userId ?? null,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      oldValues: toJson(input.oldValues),
      newValues: toJson(input.newValues),
      reason: input.reason ?? null,
      ipAddress: input.ipAddress ?? null,
    },
  });

  logger.info(
    {
      audit: {
        entityType: input.entityType,
        entityId: input.entityId,
        action: input.action,
        userId: input.userId ?? null,
      },
    },
    'audit event recorded',
  );
}

/** Convenience helper that pulls actor and IP off the request. */
export function auditContext(req: Request) {
  return { userId: req.auth?.userId ?? null, ipAddress: clientIp(req) };
}
