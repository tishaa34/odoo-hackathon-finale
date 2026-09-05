import {
  BillingScheduleStatus,
  CancellationPolicy,
  SubscriptionStatus,
  type Prisma,
} from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { dec, money, safeRatio, type Decimal } from '../../common/utils/money';
import { addInterval, daysBetween, periodsPerYear } from '../../common/utils/billing-period';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import type { CancelSubscriptionInput, ChangeSubscriptionInput } from './subscription.schema';

const subscriptionInclude = {
  subscriptionPlan: true,
  product: { select: { id: true, name: true, sku: true, taxRate: true } },
  productVariant: { select: { id: true, name: true, sku: true } },
  customer: { select: { id: true, name: true, companyName: true } },
} as const;

/**
 * BILLING SCHEDULE GENERATION
 * ===========================
 *
 * A subscription is written with its future billing periods laid out in
 * advance, so the customer and finance both see what is coming rather than
 * discovering each charge when it lands.
 *
 * Periods are contiguous and half-open: period N ends exactly where period
 * N+1 begins. A year of periods is generated up front (12 monthly, 4
 * quarterly, 1 yearly); the billing run extends the horizon as time passes.
 */
export async function generateBillingSchedules(
  subscriptionId: string,
  fromDate: Date,
  tx: TxClient,
  periods?: number,
) {
  const subscription = await tx.subscription.findUniqueOrThrow({
    where: { id: subscriptionId },
    include: { subscriptionPlan: true, product: { select: { taxRate: true } } },
  });

  const { billingInterval, billingIntervalCount } = subscription.subscriptionPlan;
  const count = periods ?? periodsPerYear(billingInterval, billingIntervalCount);

  const unitPrice = dec(subscription.unitPrice);
  const taxRate = dec(subscription.product.taxRate);
  const created = [];

  let periodStart = fromDate;

  for (let i = 0; i < count; i += 1) {
    const periodEnd = addInterval(periodStart, billingInterval, billingIntervalCount);

    // Never generate past a scheduled end date.
    if (subscription.endDate && periodStart >= subscription.endDate) break;

    const subtotal = money(unitPrice.times(subscription.quantity));
    const taxAmount = money(subtotal.times(taxRate).dividedBy(100));

    created.push(
      await tx.billingSchedule.create({
        data: {
          subscriptionId,
          billingDate: periodStart,
          periodStart,
          periodEnd,
          quantity: subscription.quantity,
          unitPrice,
          subtotal,
          taxAmount,
          total: money(subtotal.plus(taxAmount)),
          status: BillingScheduleStatus.PENDING,
        },
      }),
    );

    periodStart = periodEnd;
  }

  return created;
}

/** Creates a subscription for a recurring order line and lays out its schedule. */
export async function createSubscriptionForOrderLine(
  params: {
    orderId: string;
    customerId: string;
    subscriptionPlanId: string;
    productId: string;
    productVariantId: string | null;
    quantity: number;
    unitPrice: Decimal;
    startDate: Date;
  },
  actorId: string,
  ip: string | null,
  tx: TxClient,
) {
  const plan = await tx.subscriptionPlan.findUnique({ where: { id: params.subscriptionPlanId } });
  if (!plan) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The subscription plan does not exist.');
  if (!plan.isActive) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The subscription plan is inactive.');

  const nextBillingDate = addInterval(params.startDate, plan.billingInterval, plan.billingIntervalCount);

  const subscription = await tx.subscription.create({
    data: {
      orderId: params.orderId,
      customerId: params.customerId,
      subscriptionPlanId: params.subscriptionPlanId,
      productId: params.productId,
      productVariantId: params.productVariantId,
      quantity: params.quantity,
      unitPrice: params.unitPrice,
      status: SubscriptionStatus.ACTIVE,
      startDate: params.startDate,
      nextBillingDate,
    },
  });

  await generateBillingSchedules(subscription.id, params.startDate, tx);

  await recordAudit(
    {
      userId: actorId,
      entityType: AuditEntity.SUBSCRIPTION,
      entityId: subscription.id,
      action: 'CREATE',
      newValues: subscription,
      ipAddress: ip,
    },
    tx,
  );

  logger.info({ subscriptionId: subscription.id, orderId: params.orderId }, 'subscription created');
  return subscription;
}

// ------------------------------------------------------------------
// Reads
// ------------------------------------------------------------------

export async function listSubscriptions(query: {
  page: number;
  pageSize: number;
  customerId?: string;
  orderId?: string;
  status?: SubscriptionStatus;
}) {
  const where: Prisma.SubscriptionWhereInput = {
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.orderId ? { orderId: query.orderId } : {}),
    ...(query.status ? { status: query.status } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.subscription.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: subscriptionInclude,
      ...paginationArgs(query),
    }),
    prisma.subscription.count({ where }),
  ]);

  return { items, total };
}

export async function getSubscription(id: string) {
  const subscription = await prisma.subscription.findUnique({
    where: { id },
    include: {
      ...subscriptionInclude,
      billingSchedules: { orderBy: { periodStart: 'asc' } },
      order: { select: { id: true, orderNumber: true } },
    },
  });
  if (!subscription) throw AppError.notFound('Subscription', id);
  return subscription;
}

// ------------------------------------------------------------------
// Change with proration
// ------------------------------------------------------------------

/**
 * PRORATION
 * =========
 *
 * A mid-cycle change splits the current period at the effective date:
 *
 *   unusedRatio = remainingDays / totalDaysInPeriod
 *   credit      = old period value  × unusedRatio     (refunded)
 *   charge      = new period value  × unusedRatio     (billed)
 *
 * Both are written as separate billing_schedules rows flagged isProration,
 * covering only [effectiveDate, periodEnd). The historical schedule for the
 * period already invoiced is never edited — financial history is append-only,
 * so the trail always shows what was charged, what was credited, and why.
 *
 * Future PENDING periods are regenerated at the new quantity and plan. Periods
 * already INVOICED or PAID are left untouched.
 *
 * Proration only applies when the plan enables it; otherwise the change takes
 * effect from the next period with no mid-cycle adjustment.
 */
export async function changeSubscription(
  id: string,
  input: ChangeSubscriptionInput,
  actorId: string,
  ip: string | null,
) {
  return prisma.$transaction(async (tx) => {
    const subscription = await tx.subscription.findUnique({
      where: { id },
      include: { subscriptionPlan: true, product: { select: { taxRate: true } } },
    });
    if (!subscription) throw AppError.notFound('Subscription', id);

    if (subscription.status !== SubscriptionStatus.ACTIVE) {
      throw AppError.conflict(ErrorCode.SUBSCRIPTION_NOT_MODIFIABLE, 'Only an active subscription can be changed.', {
        status: subscription.status,
      });
    }

    const newPlan = input.subscriptionPlanId
      ? await tx.subscriptionPlan.findUnique({ where: { id: input.subscriptionPlanId } })
      : subscription.subscriptionPlan;
    if (!newPlan) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The subscription plan does not exist.');

    if (input.subscriptionPlanId) {
      const mapping = await tx.productSubscriptionPlan.findUnique({
        where: {
          productId_subscriptionPlanId: { productId: subscription.productId, subscriptionPlanId: input.subscriptionPlanId },
        },
      });
      if (!mapping) throw AppError.validation('The selected plan is not available for this product.');
    }

    const effectiveDate = input.effectiveDate ?? new Date();
    const newQuantity = input.quantity ?? subscription.quantity;
    const taxRate = dec(subscription.product.taxRate);
    const unitPrice = dec(subscription.unitPrice);

    // The period the change lands in.
    const currentPeriod = await tx.billingSchedule.findFirst({
      where: { subscriptionId: id, periodStart: { lte: effectiveDate }, periodEnd: { gt: effectiveDate } },
      orderBy: { periodStart: 'desc' },
    });

    const prorations = [];

    if (subscription.subscriptionPlan.prorationEnabled && currentPeriod) {
      const totalDays = daysBetween(currentPeriod.periodStart, currentPeriod.periodEnd);
      const remainingDays = daysBetween(effectiveDate, currentPeriod.periodEnd);
      const unusedRatio = safeRatio(Math.min(remainingDays, totalDays), totalDays);

      const oldPeriodValue = unitPrice.times(subscription.quantity);
      const newPeriodValue = unitPrice.times(newQuantity);

      const creditAmount = money(oldPeriodValue.times(unusedRatio));
      const chargeAmount = money(newPeriodValue.times(unusedRatio));

      if (!creditAmount.equals(chargeAmount)) {
        // Credit for the unused remainder of the old arrangement.
        if (creditAmount.greaterThan(0)) {
          prorations.push(
            await tx.billingSchedule.create({
              data: {
                subscriptionId: id,
                billingDate: effectiveDate,
                periodStart: effectiveDate,
                periodEnd: currentPeriod.periodEnd,
                quantity: subscription.quantity,
                unitPrice,
                subtotal: creditAmount.negated(),
                taxAmount: money(creditAmount.times(taxRate).dividedBy(100)).negated(),
                total: money(creditAmount.plus(creditAmount.times(taxRate).dividedBy(100))).negated(),
                status: BillingScheduleStatus.PENDING,
                isProration: true,
                notes: `Credit for the unused portion of the period after a change on ${effectiveDate.toISOString().slice(0, 10)}.`,
              },
            }),
          );
        }

        // Charge for the new arrangement over the same remainder.
        if (chargeAmount.greaterThan(0)) {
          const chargeTax = money(chargeAmount.times(taxRate).dividedBy(100));
          prorations.push(
            await tx.billingSchedule.create({
              data: {
                subscriptionId: id,
                billingDate: effectiveDate,
                periodStart: effectiveDate,
                periodEnd: currentPeriod.periodEnd,
                quantity: newQuantity,
                unitPrice,
                subtotal: chargeAmount,
                taxAmount: chargeTax,
                total: money(chargeAmount.plus(chargeTax)),
                status: BillingScheduleStatus.PENDING,
                isProration: true,
                notes: `Prorated charge for the remainder of the period at the new terms.`,
              },
            }),
          );
        }
      }
    }

    // Future uninvoiced periods are replaced; invoiced history is preserved.
    await tx.billingSchedule.deleteMany({
      where: {
        subscriptionId: id,
        status: BillingScheduleStatus.PENDING,
        isProration: false,
        periodStart: { gte: currentPeriod?.periodEnd ?? effectiveDate },
      },
    });

    const nextPeriodStart = currentPeriod?.periodEnd ?? effectiveDate;

    const updated = await tx.subscription.update({
      where: { id },
      data: {
        quantity: newQuantity,
        subscriptionPlanId: newPlan.id,
        nextBillingDate: nextPeriodStart,
      },
    });

    await generateBillingSchedules(id, nextPeriodStart, tx);

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.SUBSCRIPTION,
        entityId: id,
        action: 'CHANGE',
        oldValues: { quantity: subscription.quantity, subscriptionPlanId: subscription.subscriptionPlanId },
        newValues: { quantity: newQuantity, subscriptionPlanId: newPlan.id, prorationEntries: prorations.length },
        reason: input.reason ?? 'Subscription terms changed.',
        ipAddress: ip,
      },
      tx,
    );

    logger.info({ subscriptionId: id, prorations: prorations.length }, 'subscription changed');

    return {
      subscription: updated,
      prorations,
      billingSchedules: await tx.billingSchedule.findMany({ where: { subscriptionId: id }, orderBy: { periodStart: 'asc' } }),
    };
  });
}

/**
 * Cancels a subscription.
 *
 * The plan's cancellation policy decides whether service stops immediately or
 * at the end of the paid period. Uninvoiced future periods are voided rather
 * than deleted, so the record of what had been scheduled survives.
 */
export async function cancelSubscription(
  id: string,
  input: CancelSubscriptionInput,
  actorId: string,
  ip: string | null,
) {
  return prisma.$transaction(async (tx) => {
    const subscription = await tx.subscription.findUnique({ where: { id }, include: { subscriptionPlan: true } });
    if (!subscription) throw AppError.notFound('Subscription', id);

    if (subscription.status === SubscriptionStatus.CANCELLED) {
      throw AppError.conflict(ErrorCode.SUBSCRIPTION_NOT_MODIFIABLE, 'This subscription is already cancelled.');
    }

    const now = new Date();
    const immediate = input.immediate || subscription.subscriptionPlan.cancellationPolicy === CancellationPolicy.IMMEDIATE;

    const currentPeriod = await tx.billingSchedule.findFirst({
      where: { subscriptionId: id, periodStart: { lte: now }, periodEnd: { gt: now } },
      orderBy: { periodStart: 'desc' },
    });

    const endDate = immediate ? now : currentPeriod?.periodEnd ?? now;

    // Void everything scheduled beyond the effective end date.
    const voided = await tx.billingSchedule.updateMany({
      where: { subscriptionId: id, status: BillingScheduleStatus.PENDING, periodStart: { gte: endDate } },
      data: { status: BillingScheduleStatus.VOID, notes: 'Voided by subscription cancellation.' },
    });

    const updated = await tx.subscription.update({
      where: { id },
      data: { status: SubscriptionStatus.CANCELLED, cancelledAt: now, endDate },
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.SUBSCRIPTION,
        entityId: id,
        action: 'CANCEL',
        oldValues: subscription,
        newValues: { status: SubscriptionStatus.CANCELLED, endDate, voidedSchedules: voided.count },
        reason: input.reason,
        ipAddress: ip,
      },
      tx,
    );

    logger.info({ subscriptionId: id, immediate, voided: voided.count }, 'subscription cancelled');

    return { subscription: updated, voidedSchedules: voided.count, effectiveEndDate: endDate };
  });
}

export async function getBillingScheduleForOrder(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw AppError.notFound('Order', orderId);

  const subscriptions = await prisma.subscription.findMany({
    where: { orderId },
    include: {
      subscriptionPlan: { select: { id: true, name: true, code: true, billingInterval: true, billingIntervalCount: true } },
      product: { select: { id: true, name: true, sku: true } },
      billingSchedules: { orderBy: { periodStart: 'asc' } },
    },
  });

  return { orderId, subscriptions };
}
