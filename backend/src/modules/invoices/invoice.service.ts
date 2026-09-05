import {
  BillingScheduleStatus,
  BillingType,
  InvoiceStatus,
  InvoiceType,
  type Prisma,
} from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { dec, money, sum } from '../../common/utils/money';
import { nextDocumentNumber } from '../../common/utils/document-number';
import { ConfigKey, getConfigNumber } from '../../config/system-config.service';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';

/**
 * An invoice is only legible next to the commitment it bills, so the order,
 * the quotation that order came from, and the shipping state of that order all
 * travel with it. Without the order's status the lifecycle on the invoice can
 * never show a shipment as having happened.
 */
const orderContext = {
  select: {
    id: true,
    orderNumber: true,
    status: true,
    confirmedAt: true,
    quotation: { select: { id: true, quotationNumber: true, status: true } },
    fulfillmentOrders: {
      select: {
        id: true,
        status: true,
        allocations: { select: { allocatedQuantity: true, shippedQuantity: true } },
        backorders: { select: { status: true, quantity: true } },
      },
    },
  },
} as const;

const invoiceInclude = {
  lines: true,
  payments: { orderBy: { paidAt: 'desc' as const } },
  creditNotes: true,
  customer: { select: { id: true, name: true, companyName: true, email: true, billingAddress: true } },
  order: orderContext,
} as const;

async function dueDateFrom(issuedAt: Date, tx: TxClient): Promise<Date> {
  const days = await getConfigNumber(ConfigKey.INVOICE_PAYMENT_TERMS_DAYS, tx);
  return new Date(issuedAt.getTime() + Number(days.toFixed(0)) * 86_400_000);
}

/**
 * HYBRID BILLING — ONE-TIME SIDE
 * ==============================
 *
 * An order may mix one-time goods with recurring subscriptions. The two are
 * deliberately handled by separate code paths: one-time lines become invoice
 * lines here and now; recurring lines become subscriptions with their own
 * billing schedules, invoiced later by the billing run.
 *
 * Merging the two would either invoice a year of subscription up front or
 * delay the hardware invoice until the first billing cycle — both wrong.
 */
export async function createOneTimeInvoiceForOrder(orderId: string, actorId: string, ip: string | null, tx: TxClient) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    include: {
      lines: {
        where: { billingType: BillingType.ONE_TIME },
        include: { product: { select: { id: true, name: true, sku: true, taxRate: true } } },
      },
    },
  });
  if (!order) throw AppError.notFound('Order', orderId);

  if (order.lines.length === 0) {
    logger.info({ orderId }, 'order has no one-time lines; no immediate invoice raised');
    return null;
  }

  const issuedAt = new Date();
  const invoiceNumber = await nextDocumentNumber(tx, 'INVOICE');

  const lines = order.lines.map((line) => {
    const subtotal = money(dec(line.lineTotal));
    const taxRate = dec(line.product.taxRate);
    const taxAmount = money(subtotal.times(taxRate).dividedBy(100));
    return {
      productId: line.productId,
      description: line.product.name,
      quantity: line.quantity,
      unitPrice: money(dec(line.unitPrice)),
      taxRate,
      subtotal,
      taxAmount,
      total: money(subtotal.plus(taxAmount)),
    };
  });

  const subtotal = money(sum(lines.map((l) => l.subtotal)));
  const taxTotal = money(sum(lines.map((l) => l.taxAmount)));
  const total = money(subtotal.plus(taxTotal));

  const invoice = await tx.invoice.create({
    data: {
      invoiceNumber,
      orderId,
      customerId: order.customerId,
      invoiceType: InvoiceType.ONE_TIME,
      status: InvoiceStatus.ISSUED,
      subtotal,
      taxTotal,
      total,
      amountPaid: 0,
      amountDue: total,
      currency: order.currency,
      dueDate: await dueDateFrom(issuedAt, tx),
      issuedAt,
      lines: { create: lines },
    },
    include: { lines: true },
  });

  await recordAudit(
    {
      userId: actorId,
      entityType: AuditEntity.INVOICE,
      entityId: invoice.id,
      action: 'CREATE',
      newValues: { invoiceNumber, orderId, type: InvoiceType.ONE_TIME, total },
      ipAddress: ip,
    },
    tx,
  );

  logger.info({ invoiceId: invoice.id, invoiceNumber, orderId }, 'one-time invoice issued');
  return invoice;
}

/**
 * HYBRID BILLING — RECURRING SIDE
 * ===============================
 *
 * Turns due billing schedule rows into a recurring invoice. Each schedule row
 * becomes an invoice line carrying its own billing period, so the customer can
 * see exactly which window each charge covers. Proration rows (which may be
 * negative credits) flow through the same path.
 */
export async function createRecurringInvoiceForSchedules(
  customerId: string,
  scheduleIds: string[],
  actorId: string,
  ip: string | null,
  tx: TxClient,
) {
  const schedules = await tx.billingSchedule.findMany({
    where: { id: { in: scheduleIds }, status: BillingScheduleStatus.PENDING },
    include: {
      subscription: {
        include: { product: { select: { id: true, name: true, sku: true } }, order: { select: { id: true, currency: true } } },
      },
    },
    orderBy: { periodStart: 'asc' },
  });

  if (schedules.length === 0) return null;

  const currency = schedules[0]!.subscription.order.currency;
  const issuedAt = new Date();
  const invoiceNumber = await nextDocumentNumber(tx, 'INVOICE');

  const lines = schedules.map((s) => ({
    productId: s.subscription.productId,
    subscriptionId: s.subscriptionId,
    description: s.isProration
      ? `${s.subscription.product.name} — proration ${s.periodStart.toISOString().slice(0, 10)} to ${s.periodEnd.toISOString().slice(0, 10)}`
      : `${s.subscription.product.name} — ${s.periodStart.toISOString().slice(0, 10)} to ${s.periodEnd.toISOString().slice(0, 10)}`,
    quantity: s.quantity,
    unitPrice: dec(s.unitPrice),
    taxRate: dec(0),
    subtotal: dec(s.subtotal),
    taxAmount: dec(s.taxAmount),
    total: dec(s.total),
    billingPeriodStart: s.periodStart,
    billingPeriodEnd: s.periodEnd,
  }));

  const subtotal = money(sum(lines.map((l) => l.subtotal)));
  const taxTotal = money(sum(lines.map((l) => l.taxAmount)));
  const total = money(subtotal.plus(taxTotal));

  // A net credit would make amount_due negative, which the invoice
  // constraints forbid; such a balance is issued as a credit note instead.
  if (total.lessThan(0)) {
    throw AppError.validation('The selected billing schedules net to a credit and must be issued as a credit note.');
  }

  const invoice = await tx.invoice.create({
    data: {
      invoiceNumber,
      orderId: schedules[0]!.subscription.orderId,
      customerId,
      invoiceType: InvoiceType.RECURRING,
      status: InvoiceStatus.ISSUED,
      subtotal,
      taxTotal,
      total,
      amountPaid: 0,
      amountDue: total,
      currency,
      dueDate: await dueDateFrom(issuedAt, tx),
      issuedAt,
      lines: {
        create: lines.map((l) => ({
          productId: l.productId,
          subscriptionId: l.subscriptionId,
          description: l.description,
          // Invoice lines require a positive quantity; a credit is carried in
          // the signed amounts, not by negating the quantity.
          quantity: Math.max(1, l.quantity),
          unitPrice: l.unitPrice,
          taxRate: l.taxRate,
          subtotal: l.subtotal,
          taxAmount: l.taxAmount,
          total: l.total,
          billingPeriodStart: l.billingPeriodStart,
          billingPeriodEnd: l.billingPeriodEnd,
        })),
      },
    },
    include: { lines: true },
  });

  // Historical schedules are marked INVOICED and linked, never overwritten.
  await tx.billingSchedule.updateMany({
    where: { id: { in: schedules.map((s) => s.id) } },
    data: { status: BillingScheduleStatus.INVOICED, invoiceId: invoice.id },
  });

  await recordAudit(
    {
      userId: actorId,
      entityType: AuditEntity.INVOICE,
      entityId: invoice.id,
      action: 'CREATE',
      newValues: { invoiceNumber, type: InvoiceType.RECURRING, total, scheduleIds: schedules.map((s) => s.id) },
      ipAddress: ip,
    },
    tx,
  );

  logger.info({ invoiceId: invoice.id, invoiceNumber, schedules: schedules.length }, 'recurring invoice issued');
  return invoice;
}

// ------------------------------------------------------------------
// Reads
// ------------------------------------------------------------------

export async function listInvoices(query: {
  page: number;
  pageSize: number;
  customerId?: string;
  orderId?: string;
  status?: InvoiceStatus;
  invoiceType?: InvoiceType;
  overdueOnly?: boolean;
}) {
  const where: Prisma.InvoiceWhereInput = {
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.orderId ? { orderId: query.orderId } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.invoiceType ? { invoiceType: query.invoiceType } : {}),
    ...(query.overdueOnly
      ? { dueDate: { lt: new Date() }, status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID, InvoiceStatus.OVERDUE] } }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.invoice.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        customer: { select: { id: true, name: true, companyName: true } },
        order: orderContext,
        _count: { select: { payments: true } },
      },
      ...paginationArgs(query),
    }),
    prisma.invoice.count({ where }),
  ]);

  return { items: items.map((i) => ({ ...i, shipment: shipmentStateOf(i.order) })), total };
}

export async function getInvoice(id: string) {
  const invoice = await prisma.invoice.findUnique({ where: { id }, include: invoiceInclude });
  if (!invoice) throw AppError.notFound('Invoice', id);
  return { ...invoice, shipment: shipmentStateOf(invoice.order) };
}

/** The shipping state of an order, expressed in units rather than adjectives. */
export type ShipmentState = 'NOT_SHIPPED' | 'PARTIALLY_SHIPPED' | 'FULLY_SHIPPED';

export interface ShipmentSummary {
  state: ShipmentState;
  unitsAllocated: number;
  unitsShipped: number;
  unitsBackordered: number;
}

/**
 * Derives shipment progress from the allocations themselves rather than from
 * the order's status column, so a partially shipped order reads as partially
 * shipped everywhere it appears — including on an invoice, where the previous
 * code compared against a status the query never loaded and therefore always
 * reported "not shipped".
 */
export function shipmentStateOf(
  order: {
    fulfillmentOrders: Array<{
      allocations: Array<{ allocatedQuantity: number; shippedQuantity: number }>;
      backorders: Array<{ status: string; quantity: number }>;
    }>;
  } | null,
): ShipmentSummary {
  const allocations = (order?.fulfillmentOrders ?? []).flatMap((f) => f.allocations);
  const unitsAllocated = allocations.reduce((n, a) => n + a.allocatedQuantity, 0);
  const unitsShipped = allocations.reduce((n, a) => n + a.shippedQuantity, 0);
  const unitsBackordered = (order?.fulfillmentOrders ?? [])
    .flatMap((f) => f.backorders)
    .filter((b) => b.status === 'OPEN')
    .reduce((n, b) => n + b.quantity, 0);

  const state: ShipmentState =
    unitsShipped === 0
      ? 'NOT_SHIPPED'
      : unitsShipped >= unitsAllocated && unitsBackordered === 0
        ? 'FULLY_SHIPPED'
        : 'PARTIALLY_SHIPPED';

  return { state, unitsAllocated, unitsShipped, unitsBackordered };
}

/**
 * Marks issued invoices past their due date as OVERDUE. Idempotent, so it can
 * be run on a schedule without side effects.
 */
export async function markOverdueInvoices() {
  const result = await prisma.invoice.updateMany({
    where: {
      dueDate: { lt: new Date() },
      status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID] },
      amountDue: { gt: 0 },
    },
    data: { status: InvoiceStatus.OVERDUE },
  });
  return { updated: result.count };
}

/**
 * Issues a credit note against an invoice.
 *
 * A credit note never edits or deletes the original invoice: the invoice
 * remains the record of what was billed, and the credit note is the record of
 * what was given back.
 */
export async function createCreditNote(
  invoiceId: string,
  amount: number,
  reason: string,
  actorId: string,
  ip: string | null,
) {
  return prisma.$transaction(async (tx) => {
    const invoice = await tx.invoice.findUnique({ where: { id: invoiceId }, include: { creditNotes: true } });
    if (!invoice) throw AppError.notFound('Invoice', invoiceId);

    if (invoice.status === InvoiceStatus.VOID) {
      throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'A void invoice cannot be credited.');
    }

    const alreadyCredited = sum(invoice.creditNotes.map((c) => c.amount));
    const remaining = dec(invoice.total).minus(alreadyCredited);
    if (dec(amount).greaterThan(remaining)) {
      throw AppError.validation('The credit note exceeds the uncredited balance of this invoice.', {
        invoiceTotal: dec(invoice.total).toFixed(2),
        alreadyCredited: alreadyCredited.toFixed(2),
        maximumCredit: remaining.toFixed(2),
      });
    }

    const creditNote = await tx.creditNote.create({
      data: {
        creditNoteNumber: await nextDocumentNumber(tx, 'CREDIT_NOTE'),
        invoiceId,
        customerId: invoice.customerId,
        amount,
        reason,
      },
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.CREDIT_NOTE,
        entityId: creditNote.id,
        action: 'CREATE',
        newValues: creditNote,
        reason,
        ipAddress: ip,
      },
      tx,
    );

    logger.info({ creditNoteId: creditNote.id, invoiceId }, 'credit note issued');
    return creditNote;
  });
}
