import { BillingScheduleStatus, SubscriptionStatus } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { logger } from '../../config/logger';
import { addInterval } from '../../common/utils/billing-period';
import { createRecurringInvoiceForSchedules } from '../invoices/invoice.service';
import { generateBillingSchedules } from '../subscriptions/subscription.service';

/**
 * BILLING RUN
 * ===========
 *
 * Invoices every billing schedule that has come due, grouped per customer so
 * a customer with several subscriptions receives one recurring invoice rather
 * than one per subscription.
 *
 * The run is idempotent: only PENDING schedules with a billing date on or
 * before the run date are picked up, and each is marked INVOICED inside the
 * same transaction that creates its invoice. Running twice on the same day
 * therefore bills nothing the second time.
 *
 * The run also extends each active subscription's schedule horizon, so a
 * long-lived subscription never runs out of future periods.
 */
export interface BillingRunOptions {
  asOf?: Date;
  customerId?: string;
  dryRun?: boolean;
}

export async function runBilling(options: BillingRunOptions, actorId: string, ip: string | null) {
  const asOf = options.asOf ?? new Date();

  const due = await prisma.billingSchedule.findMany({
    where: {
      status: BillingScheduleStatus.PENDING,
      billingDate: { lte: asOf },
      subscription: {
        status: SubscriptionStatus.ACTIVE,
        ...(options.customerId ? { customerId: options.customerId } : {}),
      },
    },
    include: { subscription: { select: { customerId: true, id: true } } },
    orderBy: { billingDate: 'asc' },
  });

  // Group per customer so each receives a single consolidated invoice.
  const byCustomer = new Map<string, string[]>();
  for (const schedule of due) {
    const list = byCustomer.get(schedule.subscription.customerId) ?? [];
    list.push(schedule.id);
    byCustomer.set(schedule.subscription.customerId, list);
  }

  if (options.dryRun) {
    return {
      asOf,
      dryRun: true,
      customersAffected: byCustomer.size,
      schedulesDue: due.length,
      invoices: [],
      horizonExtended: 0,
    };
  }

  const invoices = [];
  for (const [customerId, scheduleIds] of byCustomer) {
    const invoice = await prisma.$transaction((tx) =>
      createRecurringInvoiceForSchedules(customerId, scheduleIds, actorId, ip, tx),
    );
    if (invoice) invoices.push(invoice);
  }

  const horizonExtended = await extendSchedulingHorizon(asOf);

  logger.info(
    { asOf, invoices: invoices.length, schedules: due.length, horizonExtended },
    'billing run complete',
  );

  return {
    asOf,
    dryRun: false,
    customersAffected: byCustomer.size,
    schedulesDue: due.length,
    invoices,
    horizonExtended,
  };
}

/**
 * Ensures every active subscription still has future periods scheduled, and
 * advances next_billing_date past what has already been invoiced.
 */
async function extendSchedulingHorizon(asOf: Date): Promise<number> {
  const active = await prisma.subscription.findMany({
    where: { status: SubscriptionStatus.ACTIVE },
    include: { subscriptionPlan: true },
  });

  let extended = 0;

  for (const subscription of active) {
    const last = await prisma.billingSchedule.findFirst({
      where: { subscriptionId: subscription.id, isProration: false },
      orderBy: { periodEnd: 'desc' },
    });

    const nextPending = await prisma.billingSchedule.findFirst({
      where: { subscriptionId: subscription.id, status: BillingScheduleStatus.PENDING, isProration: false },
      orderBy: { periodStart: 'asc' },
    });

    if (nextPending) {
      if (subscription.nextBillingDate.getTime() !== nextPending.billingDate.getTime()) {
        await prisma.subscription.update({
          where: { id: subscription.id },
          data: { nextBillingDate: nextPending.billingDate },
        });
      }
      continue;
    }

    // No pending periods remain: extend from where the schedule left off.
    const from = last?.periodEnd ?? addInterval(asOf, subscription.subscriptionPlan.billingInterval, 0);
    if (subscription.endDate && from >= subscription.endDate) continue;

    await prisma.$transaction(async (tx) => {
      const created = await generateBillingSchedules(subscription.id, from, tx);
      if (created.length > 0) {
        await tx.subscription.update({
          where: { id: subscription.id },
          data: { nextBillingDate: created[0]!.billingDate },
        });
      }
    });

    extended += 1;
  }

  return extended;
}
