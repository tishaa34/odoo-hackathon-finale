import { BillingInterval, type Prisma } from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import type {
  CreatePlanInput,
  ListPlansInput,
  SetProductPlansInput,
  UpdatePlanInput,
} from './subscription-plan.schema';

/**
 * SUBSCRIPTION PLAN CATALOGUE
 * ===========================
 *
 * A plan is the shape of a recurring charge: how often it bills, for how much,
 * and what happens when a customer changes or cancels mid-cycle. Plans were
 * previously only reachable through the seed, which meant a new recurring
 * product could not be sold without a redeploy.
 *
 * Administration is deliberately narrow:
 *
 *   - The billing interval and interval count of a plan that already has live
 *     subscriptions cannot be changed. Subscriptions carry period boundaries
 *     computed from those fields; moving them under an active subscription
 *     would silently reprice or re-date periods that have already been
 *     invoiced.
 *   - A plan in use is deactivated, never deleted, for the same reason a used
 *     product is deactivated: destroying it would break the historical record.
 *   - Price changes DO apply going forward only. Existing subscriptions hold
 *     their own unitPrice, agreed on the quotation, so raising a plan's list
 *     price never silently re-rates a customer already on it.
 */

const planInclude = {
  _count: { select: { subscriptions: true, products: true, quotationLines: true } },
  products: { select: { product: { select: { id: true, name: true, sku: true } } } },
} as const;

export async function listPlans(query: ListPlansInput) {
  const where: Prisma.SubscriptionPlanWhereInput = {
    ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
    ...(query.billingInterval ? { billingInterval: query.billingInterval } : {}),
    ...(query.productId ? { products: { some: { productId: query.productId } } } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' as const } },
            { code: { contains: query.search, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.subscriptionPlan.findMany({
      where,
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
      include: planInclude,
      ...paginationArgs(query),
    }),
    prisma.subscriptionPlan.count({ where }),
  ]);

  return { items, total };
}

export async function getPlan(id: string) {
  const plan = await prisma.subscriptionPlan.findUnique({ where: { id }, include: planInclude });
  if (!plan) throw AppError.notFound('Subscription plan', id);
  return plan;
}

export async function createPlan(input: CreatePlanInput, actorId: string, ip: string | null) {
  const clash = await prisma.subscriptionPlan.findUnique({ where: { code: input.code } });
  if (clash) {
    throw AppError.conflict(ErrorCode.DUPLICATE_RESOURCE, 'A subscription plan with this code already exists.', {
      code: input.code,
    });
  }

  const { productIds, ...plan } = input;

  return prisma.$transaction(async (tx) => {
    const created = await tx.subscriptionPlan.create({
      data: {
        ...plan,
        ...(productIds.length > 0
          ? { products: { create: productIds.map((productId) => ({ productId })) } }
          : {}),
      },
      include: planInclude,
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.SUBSCRIPTION_PLAN,
        entityId: created.id,
        action: 'PLAN_CREATE',
        newValues: { code: created.code, billingInterval: created.billingInterval, price: created.price },
        ipAddress: ip,
      },
      tx,
    );

    logger.info({ planId: created.id, code: created.code }, 'subscription plan created');
    return created;
  });
}

export async function updatePlan(id: string, input: UpdatePlanInput, actorId: string, ip: string | null) {
  const existing = await prisma.subscriptionPlan.findUnique({
    where: { id },
    include: { _count: { select: { subscriptions: true } } },
  });
  if (!existing) throw AppError.notFound('Subscription plan', id);

  // Billing cadence is frozen once a subscription is riding on it.
  const cadenceChanged =
    (input.billingInterval !== undefined && input.billingInterval !== existing.billingInterval) ||
    (input.billingIntervalCount !== undefined && input.billingIntervalCount !== existing.billingIntervalCount);

  if (cadenceChanged && existing._count.subscriptions > 0) {
    throw AppError.conflict(
      ErrorCode.INVALID_STATE_TRANSITION,
      'The billing cadence of a plan with active subscriptions cannot be changed. Create a new plan instead.',
      { activeSubscriptions: existing._count.subscriptions },
    );
  }

  const { productIds, ...plan } = input;

  return prisma.$transaction(async (tx) => {
    if (productIds) await replaceProductLinks(id, productIds, tx);

    const updated = await tx.subscriptionPlan.update({ where: { id }, data: plan, include: planInclude });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.SUBSCRIPTION_PLAN,
        entityId: id,
        action: 'PLAN_UPDATE',
        oldValues: existing,
        newValues: plan,
        ipAddress: ip,
      },
      tx,
    );

    return updated;
  });
}

/**
 * Removes a plan, or deactivates it when it is already carrying commercial
 * history. Same rule as products: a plan referenced by a subscription or a
 * quotation line is part of the record and is retired rather than erased.
 */
export async function deletePlan(id: string, actorId: string, ip: string | null) {
  const existing = await prisma.subscriptionPlan.findUnique({
    where: { id },
    include: { _count: { select: { subscriptions: true, quotationLines: true } } },
  });
  if (!existing) throw AppError.notFound('Subscription plan', id);

  const referenced = existing._count.subscriptions > 0 || existing._count.quotationLines > 0;

  return prisma.$transaction(async (tx) => {
    if (referenced) {
      const updated = await tx.subscriptionPlan.update({ where: { id }, data: { isActive: false } });
      await recordAudit(
        {
          userId: actorId,
          entityType: AuditEntity.SUBSCRIPTION_PLAN,
          entityId: id,
          action: 'PLAN_DEACTIVATE',
          oldValues: existing,
          reason: 'Plan is referenced by existing subscriptions or quotations.',
          ipAddress: ip,
        },
        tx,
      );
      return { deleted: false, deactivated: true, plan: updated };
    }

    await tx.productSubscriptionPlan.deleteMany({ where: { subscriptionPlanId: id } });
    await tx.subscriptionPlan.delete({ where: { id } });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.SUBSCRIPTION_PLAN, entityId: id, action: 'PLAN_DELETE', oldValues: existing, ipAddress: ip },
      tx,
    );
    return { deleted: true, deactivated: false, plan: null };
  });
}

/** Replaces the set of products a plan is offered on. */
export async function setPlanProducts(id: string, input: SetProductPlansInput, actorId: string, ip: string | null) {
  const plan = await prisma.subscriptionPlan.findUnique({ where: { id } });
  if (!plan) throw AppError.notFound('Subscription plan', id);

  return prisma.$transaction(async (tx) => {
    await replaceProductLinks(id, input.productIds, tx);
    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.SUBSCRIPTION_PLAN,
        entityId: id,
        action: 'PLAN_PRODUCTS_SET',
        newValues: { productIds: input.productIds },
        ipAddress: ip,
      },
      tx,
    );
    return tx.subscriptionPlan.findUniqueOrThrow({ where: { id }, include: planInclude });
  });
}

async function replaceProductLinks(planId: string, productIds: string[], tx: TxClient) {
  if (productIds.length > 0) {
    const found = await tx.product.count({ where: { id: { in: productIds } } });
    if (found !== productIds.length) {
      throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'One or more products do not exist.');
    }
  }

  await tx.productSubscriptionPlan.deleteMany({ where: { subscriptionPlanId: planId } });
  if (productIds.length > 0) {
    await tx.productSubscriptionPlan.createMany({
      data: productIds.map((productId) => ({ productId, subscriptionPlanId: planId })),
      skipDuplicates: true,
    });
  }
}

// ------------------------------------------------------------------
// Per-product recurring pricing
// ------------------------------------------------------------------

/** The cadences a product can be sold on, in the order a buyer reads them. */
export const RECURRING_CADENCES = [
  { interval: BillingInterval.MONTH, suffix: 'MONTHLY', label: 'Monthly' },
  { interval: BillingInterval.QUARTER, suffix: 'QUARTERLY', label: 'Quarterly' },
  { interval: BillingInterval.YEAR, suffix: 'YEARLY', label: 'Yearly' },
] as const;

export type RecurringPrices = Partial<Record<BillingInterval, number | null>>;

/**
 * Applies a product's monthly / quarterly / yearly prices.
 *
 * A recurring product is useless without a plan — resolveLineMetadata refuses
 * to put it on a quotation — so the product form now captures the three prices
 * directly and this reconciles them into plans:
 *
 *   a price is given      → the product's plan for that cadence is created or
 *                           repriced and linked
 *   a price is omitted    → nothing changes for that cadence
 *   a price is cleared    → the link is removed, and the plan itself is
 *                           deactivated rather than deleted if it is already
 *                           carrying subscriptions
 *
 * Plans generated this way are named after the product and coded <SKU>-<CADENCE>
 * so they are recognisable in the plan catalogue rather than appearing as
 * anonymous rows.
 */
export async function applyRecurringPrices(
  product: { id: string; name: string; sku: string },
  prices: RecurringPrices,
  currency: string,
  tx: TxClient,
) {
  for (const cadence of RECURRING_CADENCES) {
    const price = prices[cadence.interval];
    if (price === undefined) continue;

    const code = `${product.sku}-${cadence.suffix}`;
    const existing = await tx.subscriptionPlan.findUnique({
      where: { code },
      include: { _count: { select: { subscriptions: true, quotationLines: true } } },
    });

    if (price === null) {
      if (!existing) continue;
      await tx.productSubscriptionPlan.deleteMany({
        where: { productId: product.id, subscriptionPlanId: existing.id },
      });
      // Retire rather than remove when the plan is already in the record.
      if (existing._count.subscriptions > 0 || existing._count.quotationLines > 0) {
        await tx.subscriptionPlan.update({ where: { id: existing.id }, data: { isActive: false } });
      } else {
        await tx.subscriptionPlan.delete({ where: { id: existing.id } });
      }
      continue;
    }

    const plan = existing
      ? await tx.subscriptionPlan.update({
          where: { id: existing.id },
          data: { price, currency, name: `${product.name} · ${cadence.label}`, isActive: true },
        })
      : await tx.subscriptionPlan.create({
          data: {
            name: `${product.name} · ${cadence.label}`,
            code,
            billingInterval: cadence.interval,
            billingIntervalCount: 1,
            price,
            currency,
            isActive: true,
          },
        });

    await tx.productSubscriptionPlan.upsert({
      where: { productId_subscriptionPlanId: { productId: product.id, subscriptionPlanId: plan.id } },
      update: {},
      create: { productId: product.id, subscriptionPlanId: plan.id },
    });
  }
}
