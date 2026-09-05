import { BillingType, OrderStatus, QuotationStatus, RoleName } from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { dec, money, sum } from '../../common/utils/money';
import { nextDocumentNumber } from '../../common/utils/document-number';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import { createOneTimeInvoiceForOrder } from '../invoices/invoice.service';
import { createSubscriptionForOrderLine } from '../subscriptions/subscription.service';
import { allocateOrder } from '../fulfillment/fulfillment.service';

const orderInclude = {
  customer: { select: { id: true, name: true, companyName: true, email: true } },
  salesRep: { select: { id: true, name: true, email: true } },
  quotation: { select: { id: true, quotationNumber: true, blendedRiskScore: true, marginPercent: true } },
  lines: {
    include: {
      product: { select: { id: true, name: true, sku: true, productType: true } },
      productVariant: { select: { id: true, name: true, sku: true } },
    },
  },
} as const;

/**
 * ORDER CONFIRMATION
 * ==================
 *
 * The point where a quotation becomes a commitment. Everything below happens
 * in a single transaction — an order that existed without its invoice, or a
 * subscription without its schedule, would be a broken commercial record:
 *
 *   1. verify the quotation is approved and not already confirmed
 *   2. create the order and copy the lines at their calculated values
 *   3. split by billing type (hybrid billing):
 *        ONE_TIME  -> invoice lines, invoiced immediately
 *        RECURRING -> subscription + billing schedule, invoiced by the run
 *   4. mark the quotation CONFIRMED
 *
 * Inventory allocation runs immediately afterwards in its own transaction, so
 * a stock shortage produces a backorder rather than voiding a confirmed sale.
 */
export async function confirmQuotation(
  quotationId: string,
  actor: { userId: string; role: RoleName },
  ip: string | null,
) {
  const result = await prisma.$transaction(async (tx) => {
    const quotation = await tx.quotation.findUnique({
      where: { id: quotationId },
      include: {
        lines: { include: { product: { select: { productType: true } } } },
        order: { select: { id: true, orderNumber: true } },
      },
    });
    if (!quotation) throw AppError.notFound('Quotation', quotationId);

    if (quotation.order) {
      throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'This quotation has already been confirmed.', {
        orderId: quotation.order.id,
        orderNumber: quotation.order.orderNumber,
      });
    }

    // Only an approved quotation may be confirmed. A quotation still pending
    // approval cannot be turned into an order by confirming it.
    const confirmable: QuotationStatus[] = [QuotationStatus.APPROVED, QuotationStatus.SENT];
    if (!confirmable.includes(quotation.status)) {
      if (quotation.status === QuotationStatus.PENDING_APPROVAL) {
        throw AppError.conflict(ErrorCode.APPROVAL_REQUIRED, 'This quotation is awaiting approval and cannot be confirmed.', {
          status: quotation.status,
          currentApprovalLevel: quotation.currentApprovalLevel,
        });
      }
      throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'This quotation cannot be confirmed in its current status.', {
        status: quotation.status,
      });
    }

    if (quotation.lines.length === 0) {
      throw AppError.badRequest(ErrorCode.EMPTY_QUOTATION, 'A quotation with no lines cannot be confirmed.');
    }

    const confirmedAt = new Date();
    const orderNumber = await nextDocumentNumber(tx, 'ORDER');

    const order = await tx.order.create({
      data: {
        orderNumber,
        quotationId,
        customerId: quotation.customerId,
        salesRepId: quotation.salesRepId,
        status: OrderStatus.CONFIRMED,
        subtotal: money(sum(quotation.lines.map((l) => l.lineSubtotal))),
        taxTotal: money(sum(quotation.lines.map((l) => l.taxAmount))),
        total: money(sum(quotation.lines.map((l) => l.lineTotal))),
        currency: quotation.currency,
        confirmedAt,
      },
    });

    // Lines are copied at the values the calculator produced, so the order is
    // a snapshot of what was agreed and later catalog changes cannot alter it.
    for (const line of quotation.lines) {
      await tx.orderLine.create({
        data: {
          orderId: order.id,
          quotationLineId: line.id,
          productId: line.productId,
          productVariantId: line.productVariantId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discountPercent: line.discountPercent,
          lineTotal: line.lineSubtotal,
          billingType: line.billingType,
        },
      });
    }

    // --- Hybrid billing split -------------------------------------------
    const subscriptions = [];
    for (const line of quotation.lines) {
      if (line.billingType !== BillingType.RECURRING) continue;
      if (!line.subscriptionPlanId) {
        throw AppError.validation('A recurring line has no subscription plan and cannot be confirmed.', {
          quotationLineId: line.id,
        });
      }

      subscriptions.push(
        await createSubscriptionForOrderLine(
          {
            orderId: order.id,
            customerId: quotation.customerId,
            subscriptionPlanId: line.subscriptionPlanId,
            productId: line.productId,
            productVariantId: line.productVariantId,
            quantity: line.quantity,
            // The recurring charge uses the negotiated net unit price, so a
            // discount agreed on the quotation carries into every cycle.
            unitPrice: dec(line.netUnitPrice),
            startDate: confirmedAt,
          },
          actor.userId,
          ip,
          tx,
        ),
      );
    }

    const invoice = await createOneTimeInvoiceForOrder(order.id, actor.userId, ip, tx);

    await tx.quotation.update({
      where: { id: quotationId },
      data: { status: QuotationStatus.CONFIRMED, confirmedAt },
    });

    await recordAudit(
      {
        userId: actor.userId,
        entityType: AuditEntity.ORDER,
        entityId: order.id,
        action: 'ORDER_CONFIRMED',
        newValues: {
          orderNumber,
          quotationId,
          total: order.total,
          oneTimeInvoiceId: invoice?.id ?? null,
          subscriptionsCreated: subscriptions.length,
        },
        ipAddress: ip,
      },
      tx,
    );

    logger.info(
      { orderId: order.id, orderNumber, subscriptions: subscriptions.length, invoiceId: invoice?.id },
      'quotation confirmed into order',
    );

    return { orderId: order.id, invoiceId: invoice?.id ?? null, subscriptionIds: subscriptions.map((s) => s.id) };
  });

  // Allocation is separate: a stock shortfall must produce a backorder, not
  // roll back a confirmed order and its invoice.
  let fulfillment = null;
  try {
    const allocation = await allocateOrder(result.orderId, actor.userId, ip);
    fulfillment = allocation.fulfillment;
  } catch (err) {
    logger.error({ err, orderId: result.orderId }, 'automatic allocation failed; order confirmed and awaiting manual allocation');
  }

  const order = await prisma.order.findUniqueOrThrow({ where: { id: result.orderId }, include: orderInclude });

  return {
    order,
    invoiceId: result.invoiceId,
    subscriptionIds: result.subscriptionIds,
    fulfillment,
  };
}

// ------------------------------------------------------------------
// Reads
// ------------------------------------------------------------------

function scopeForRole(auth: Express.AuthContext) {
  if (auth.permissions.includes('quotation:read_all')) return {};
  if (auth.role === RoleName.SALES_REP) return { salesRepId: auth.userId };
  return {};
}

export async function listOrders(
  query: { page: number; pageSize: number; customerId?: string; status?: OrderStatus },
  auth: Express.AuthContext,
) {
  const where = {
    ...scopeForRole(auth),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.status ? { status: query.status } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.order.findMany({
      where,
      orderBy: { confirmedAt: 'desc' },
      include: {
        customer: { select: { id: true, name: true, companyName: true } },
        salesRep: { select: { id: true, name: true } },
        _count: { select: { lines: true, invoices: true, subscriptions: true } },
      },
      ...paginationArgs(query),
    }),
    prisma.order.count({ where }),
  ]);

  return { items, total };
}

export async function getOrder(id: string, auth: Express.AuthContext) {
  const order = await prisma.order.findUnique({
    where: { id },
    include: {
      ...orderInclude,
      invoices: { select: { id: true, invoiceNumber: true, invoiceType: true, status: true, total: true, amountDue: true } },
      subscriptions: {
        include: { subscriptionPlan: { select: { name: true, billingInterval: true } }, product: { select: { name: true, sku: true } } },
      },
      fulfillmentOrders: { include: { allocations: true, backorders: true } },
    },
  });
  if (!order) throw AppError.notFound('Order', id);

  if (auth.role === RoleName.SALES_REP && order.salesRepId !== auth.userId && !auth.permissions.includes('quotation:read_all')) {
    throw AppError.forbidden('This order belongs to another sales representative.');
  }

  return order;
}

/** Keeps order status in step with what has actually shipped. */
export async function refreshOrderStatus(orderId: string, tx: TxClient) {
  const fulfillments = await tx.fulfillmentOrder.findMany({
    where: { orderId },
    include: { allocations: true, backorders: true },
  });

  if (fulfillments.length === 0) return;

  const allShipped = fulfillments.every(
    (f) => f.allocations.length > 0 && f.allocations.every((a) => a.shippedQuantity >= a.allocatedQuantity),
  );
  const anyShipped = fulfillments.some((f) => f.allocations.some((a) => a.shippedQuantity > 0));
  const openBackorders = fulfillments.some((f) => f.backorders.some((b) => b.status === 'OPEN'));

  const status = allShipped && !openBackorders
    ? OrderStatus.FULFILLED
    : anyShipped || openBackorders
      ? OrderStatus.PARTIALLY_FULFILLED
      : OrderStatus.CONFIRMED;

  await tx.order.update({ where: { id: orderId }, data: { status } });
}
