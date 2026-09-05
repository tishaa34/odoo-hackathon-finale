import { BackorderStatus, BillingType, FulfillmentStatus, OrderStatus } from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { dec } from '../../common/utils/money';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import { consumeReservedStock, releaseStock, reserveStock } from '../inventory/inventory.service';
import {
  planAllocation,
  summariseAllocations,
  type DemandItem,
  type StockSnapshotRow,
} from './allocation.service';

const fulfillmentInclude = {
  allocations: {
    include: {
      warehouse: { select: { id: true, name: true, code: true, shippingCostWeight: true } },
      product: { select: { id: true, name: true, sku: true } },
      productVariant: { select: { id: true, name: true, sku: true } },
    },
  },
  backorders: {
    include: {
      product: { select: { id: true, name: true, sku: true } },
      productVariant: { select: { id: true, name: true, sku: true } },
    },
  },
} as const;

/**
 * Only physical, one-time lines are fulfilled from stock. Recurring
 * subscription lines are billed, not shipped, so they are excluded from
 * demand — mixing them in would create phantom backorders for services.
 */
async function buildDemand(orderId: string, tx: TxClient): Promise<DemandItem[]> {
  const lines = await tx.orderLine.findMany({
    where: { orderId, billingType: BillingType.ONE_TIME },
    include: { product: { select: { productType: true } } },
  });

  const demand = new Map<string, DemandItem>();
  for (const line of lines) {
    const key = `${line.productId}::${line.productVariantId ?? 'BASE'}`;
    const existing = demand.get(key);
    if (existing) existing.quantity += line.quantity;
    else
      demand.set(key, {
        key,
        productId: line.productId,
        productVariantId: line.productVariantId,
        quantity: line.quantity,
      });
  }

  return [...demand.values()];
}

async function stockSnapshot(demand: DemandItem[], tx: TxClient): Promise<StockSnapshotRow[]> {
  if (demand.length === 0) return [];

  const rows = await tx.inventoryStock.findMany({
    where: {
      warehouse: { isActive: true },
      OR: demand.map((d) => ({ productId: d.productId, productVariantId: d.productVariantId })),
    },
    include: { warehouse: { select: { id: true, code: true, shippingCostWeight: true, isActive: true } } },
  });

  return rows.map((r) => ({
    warehouseId: r.warehouseId,
    warehouseCode: r.warehouse.code,
    shippingCostWeight: r.warehouse.shippingCostWeight,
    productId: r.productId,
    productVariantId: r.productVariantId,
    availableStock: r.quantityOnHand - r.quantityReserved,
  }));
}

function statusFor(fullyAllocated: boolean, hasAllocations: boolean): FulfillmentStatus {
  if (fullyAllocated) return FulfillmentStatus.ALLOCATED;
  if (hasAllocations) return FulfillmentStatus.PARTIALLY_FULFILLED;
  return FulfillmentStatus.BACKORDERED;
}

/**
 * Plans and reserves an allocation for an order.
 *
 * The entire operation — planning, reserving, writing allocations and raising
 * backorders — happens in one transaction. If any reservation loses a race
 * with a concurrent order, everything rolls back and no partial reservation is
 * left behind.
 */
export async function allocateOrder(orderId: string, actorId: string, ip: string | null) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order) throw AppError.notFound('Order', orderId);

    const existing = await tx.fulfillmentOrder.findFirst({ where: { orderId } });
    if (existing && existing.status !== FulfillmentStatus.PENDING) {
      throw AppError.conflict(
        ErrorCode.INVALID_STATE_TRANSITION,
        'This order has already been allocated. Use the override or backorder consolidation endpoints instead.',
        { fulfillmentOrderId: existing.id, status: existing.status },
      );
    }

    const demand = await buildDemand(orderId, tx);
    const snapshot = await stockSnapshot(demand, tx);
    const plan = planAllocation(demand, snapshot);

    const fulfillment =
      existing ??
      (await tx.fulfillmentOrder.create({
        data: { quotationId: order.quotationId, orderId, status: FulfillmentStatus.PENDING },
      }));

    // Reserve first: a failure here must abort before any allocation row is
    // written, so the reservation is always the source of truth.
    for (const allocation of plan.allocations) {
      await reserveStock(
        {
          warehouseId: allocation.warehouseId,
          productId: allocation.productId,
          productVariantId: allocation.productVariantId,
        },
        allocation.quantity,
        tx,
      );

      await tx.fulfillmentAllocation.create({
        data: {
          fulfillmentOrderId: fulfillment.id,
          warehouseId: allocation.warehouseId,
          productId: allocation.productId,
          productVariantId: allocation.productVariantId,
          requestedQuantity: allocation.quantity,
          allocatedQuantity: allocation.quantity,
        },
      });
    }

    for (const shortfall of plan.shortfalls) {
      await tx.backorder.create({
        data: {
          fulfillmentOrderId: fulfillment.id,
          productId: shortfall.productId,
          productVariantId: shortfall.productVariantId,
          quantity: shortfall.quantity,
          status: BackorderStatus.OPEN,
        },
      });
    }

    const updated = await tx.fulfillmentOrder.update({
      where: { id: fulfillment.id },
      data: {
        status: statusFor(plan.fullyAllocated, plan.allocations.length > 0),
        estimatedShipmentCount: plan.estimatedShipmentCount,
        estimatedShippingCost: plan.estimatedShippingCost,
      },
      include: fulfillmentInclude,
    });

    await refreshOrderStatus(orderId, tx);

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.FULFILLMENT_ORDER,
        entityId: fulfillment.id,
        action: 'ALLOCATE',
        newValues: {
          warehouses: plan.warehouseIds,
          allocations: plan.allocations,
          shortfalls: plan.shortfalls,
          estimatedShipmentCount: plan.estimatedShipmentCount,
          estimatedShippingCost: plan.estimatedShippingCost,
        },
        ipAddress: ip,
      },
      tx,
    );

    logger.info(
      {
        orderId,
        warehouses: plan.warehouseIds.length,
        allocated: plan.allocations.length,
        backordered: plan.shortfalls.length,
      },
      'order allocated',
    );

    return { fulfillment: updated, plan };
  });
}

export interface OverrideAllocationItem {
  warehouseId: string;
  productId: string;
  productVariantId?: string | null;
  quantity: number;
}

/**
 * Replaces a recommended allocation with an operator's own split.
 *
 * Existing reservations are released and the new split is reserved inside the
 * same transaction, so an override that cannot be satisfied leaves the
 * original allocation untouched rather than dropping the stock hold.
 */
export async function overrideAllocation(
  orderId: string,
  items: OverrideAllocationItem[],
  reason: string,
  actorId: string,
  ip: string | null,
) {
  return prisma.$transaction(async (tx) => {
    const fulfillment = await tx.fulfillmentOrder.findFirst({
      where: { orderId },
      include: { allocations: true, backorders: true },
    });
    if (!fulfillment) throw AppError.notFound('Fulfillment order for order', orderId);

    if (fulfillment.status === FulfillmentStatus.FULFILLED) {
      throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'A fulfilled order can no longer be re-allocated.');
    }

    if (fulfillment.allocations.some((a) => a.shippedQuantity > 0)) {
      throw AppError.conflict(
        ErrorCode.INVALID_STATE_TRANSITION,
        'This order has already shipped in part and cannot be re-allocated.',
      );
    }

    const demand = await buildDemand(orderId, tx);
    const demandByKey = new Map(demand.map((d) => [`${d.productId}::${d.productVariantId ?? 'BASE'}`, d.quantity]));

    // The override may not promise more than the order actually needs.
    const overrideByKey = new Map<string, number>();
    for (const item of items) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw AppError.validation('Each override quantity must be a whole number greater than 0.');
      }
      const key = `${item.productId}::${item.productVariantId ?? 'BASE'}`;
      overrideByKey.set(key, (overrideByKey.get(key) ?? 0) + item.quantity);
    }

    for (const [key, quantity] of overrideByKey) {
      const required = demandByKey.get(key);
      if (required === undefined) {
        throw AppError.validation('The override references a product that is not on this order.', { key });
      }
      if (quantity > required) {
        throw AppError.conflict(ErrorCode.OVER_ALLOCATION, 'The override allocates more units than the order requires.', {
          key,
          required,
          requested: quantity,
        });
      }
    }

    // Release the previous holds before taking new ones.
    for (const allocation of fulfillment.allocations) {
      await releaseStock(
        {
          warehouseId: allocation.warehouseId,
          productId: allocation.productId,
          productVariantId: allocation.productVariantId,
        },
        allocation.allocatedQuantity,
        tx,
      );
    }
    await tx.fulfillmentAllocation.deleteMany({ where: { fulfillmentOrderId: fulfillment.id } });
    await tx.backorder.deleteMany({ where: { fulfillmentOrderId: fulfillment.id, status: BackorderStatus.OPEN } });

    for (const item of items) {
      await reserveStock(
        { warehouseId: item.warehouseId, productId: item.productId, productVariantId: item.productVariantId ?? null },
        item.quantity,
        tx,
      );

      await tx.fulfillmentAllocation.create({
        data: {
          fulfillmentOrderId: fulfillment.id,
          warehouseId: item.warehouseId,
          productId: item.productId,
          productVariantId: item.productVariantId ?? null,
          requestedQuantity: item.quantity,
          allocatedQuantity: item.quantity,
        },
      });
    }

    // Anything the override left unallocated becomes a backorder.
    for (const [key, required] of demandByKey) {
      const allocated = overrideByKey.get(key) ?? 0;
      const outstanding = required - allocated;
      if (outstanding <= 0) continue;

      const [productId, variantPart] = key.split('::');
      await tx.backorder.create({
        data: {
          fulfillmentOrderId: fulfillment.id,
          productId: productId!,
          productVariantId: variantPart === 'BASE' ? null : variantPart!,
          quantity: outstanding,
          status: BackorderStatus.OPEN,
        },
      });
    }

    const weights = new Map(
      (await tx.warehouse.findMany({ select: { id: true, shippingCostWeight: true } })).map((w) => [
        w.id,
        w.shippingCostWeight,
      ]),
    );
    const summary = summariseAllocations(
      items.map((i) => ({ warehouseId: i.warehouseId, allocatedQuantity: i.quantity })),
      weights,
    );

    const openBackorders = await tx.backorder.count({
      where: { fulfillmentOrderId: fulfillment.id, status: BackorderStatus.OPEN },
    });

    const updated = await tx.fulfillmentOrder.update({
      where: { id: fulfillment.id },
      data: {
        status: statusFor(openBackorders === 0, items.length > 0),
        estimatedShipmentCount: summary.estimatedShipmentCount,
        estimatedShippingCost: summary.estimatedShippingCost,
      },
      include: fulfillmentInclude,
    });

    await refreshOrderStatus(orderId, tx);

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.FULFILLMENT_ORDER,
        entityId: fulfillment.id,
        action: 'ALLOCATION_OVERRIDE',
        oldValues: { allocations: fulfillment.allocations },
        newValues: { allocations: items, ...summary },
        reason,
        ipAddress: ip,
      },
      tx,
    );

    logger.info({ orderId, warehouses: summary.estimatedShipmentCount, actorId }, 'allocation manually overridden');

    return updated;
  });
}

/**
 * Attempts to fulfil open backorders now that stock has arrived.
 *
 * Consolidation reuses the same allocation algorithm, so a backorder that can
 * now be met from a single warehouse is not needlessly split.
 */
export async function consolidateBackorders(orderId: string, actorId: string, ip: string | null) {
  return prisma.$transaction(async (tx) => {
    const fulfillment = await tx.fulfillmentOrder.findFirst({
      where: { orderId },
      include: { backorders: { where: { status: BackorderStatus.OPEN } } },
    });
    if (!fulfillment) throw AppError.notFound('Fulfillment order for order', orderId);

    if (fulfillment.backorders.length === 0) {
      return { fulfillment: await loadFulfillment(orderId, tx), resolved: 0, stillOutstanding: 0 };
    }

    const demand: DemandItem[] = fulfillment.backorders.map((b) => ({
      key: `${b.productId}::${b.productVariantId ?? 'BASE'}`,
      productId: b.productId,
      productVariantId: b.productVariantId,
      quantity: b.quantity,
    }));

    const plan = planAllocation(demand, await stockSnapshot(demand, tx));

    for (const allocation of plan.allocations) {
      await reserveStock(
        {
          warehouseId: allocation.warehouseId,
          productId: allocation.productId,
          productVariantId: allocation.productVariantId,
        },
        allocation.quantity,
        tx,
      );

      // Merge into an existing allocation row for the same warehouse and
      // product rather than creating a duplicate line.
      const existing = await tx.fulfillmentAllocation.findFirst({
        where: {
          fulfillmentOrderId: fulfillment.id,
          warehouseId: allocation.warehouseId,
          productId: allocation.productId,
          productVariantId: allocation.productVariantId,
        },
      });

      if (existing) {
        await tx.fulfillmentAllocation.update({
          where: { id: existing.id },
          data: {
            requestedQuantity: existing.requestedQuantity + allocation.quantity,
            allocatedQuantity: existing.allocatedQuantity + allocation.quantity,
          },
        });
      } else {
        await tx.fulfillmentAllocation.create({
          data: {
            fulfillmentOrderId: fulfillment.id,
            warehouseId: allocation.warehouseId,
            productId: allocation.productId,
            productVariantId: allocation.productVariantId,
            requestedQuantity: allocation.quantity,
            allocatedQuantity: allocation.quantity,
          },
        });
      }
    }

    // Reduce or close each backorder by what was just satisfied.
    const satisfied = new Map<string, number>();
    for (const a of plan.allocations) {
      const key = `${a.productId}::${a.productVariantId ?? 'BASE'}`;
      satisfied.set(key, (satisfied.get(key) ?? 0) + a.quantity);
    }

    let resolved = 0;
    for (const backorder of fulfillment.backorders) {
      const key = `${backorder.productId}::${backorder.productVariantId ?? 'BASE'}`;
      const covered = Math.min(satisfied.get(key) ?? 0, backorder.quantity);
      if (covered <= 0) continue;

      satisfied.set(key, (satisfied.get(key) ?? 0) - covered);

      if (covered === backorder.quantity) {
        await tx.backorder.update({
          where: { id: backorder.id },
          data: { status: BackorderStatus.FULFILLED, fulfilledAt: new Date() },
        });
        resolved += 1;
      } else {
        // Partial: shrink the outstanding backorder rather than deleting the
        // history of what was owed.
        await tx.backorder.update({ where: { id: backorder.id }, data: { quantity: backorder.quantity - covered } });
      }
    }

    const allocations = await tx.fulfillmentAllocation.findMany({ where: { fulfillmentOrderId: fulfillment.id } });
    const weights = new Map(
      (await tx.warehouse.findMany({ select: { id: true, shippingCostWeight: true } })).map((w) => [w.id, w.shippingCostWeight]),
    );
    const summary = summariseAllocations(allocations, weights);

    const stillOutstanding = await tx.backorder.count({
      where: { fulfillmentOrderId: fulfillment.id, status: BackorderStatus.OPEN },
    });

    await tx.fulfillmentOrder.update({
      where: { id: fulfillment.id },
      data: {
        status: statusFor(stillOutstanding === 0, allocations.length > 0),
        estimatedShipmentCount: summary.estimatedShipmentCount,
        estimatedShippingCost: summary.estimatedShippingCost,
      },
    });

    await refreshOrderStatus(orderId, tx);

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.BACKORDER,
        entityId: fulfillment.id,
        action: 'BACKORDER_CONSOLIDATED',
        newValues: { resolved, stillOutstanding, allocations: plan.allocations },
        ipAddress: ip,
      },
      tx,
    );

    return { fulfillment: await loadFulfillment(orderId, tx), resolved, stillOutstanding };
  });
}

/** Ships everything currently allocated, converting reservations into movements. */
export async function shipAllocations(orderId: string, actorId: string, ip: string | null) {
  return prisma.$transaction(async (tx) => {
    const fulfillment = await tx.fulfillmentOrder.findFirst({ where: { orderId }, include: { allocations: true } });
    if (!fulfillment) throw AppError.notFound('Fulfillment order for order', orderId);

    for (const allocation of fulfillment.allocations) {
      const outstanding = allocation.allocatedQuantity - allocation.shippedQuantity;
      if (outstanding <= 0) continue;

      await consumeReservedStock(
        { warehouseId: allocation.warehouseId, productId: allocation.productId, productVariantId: allocation.productVariantId },
        outstanding,
        tx,
      );

      await tx.fulfillmentAllocation.update({
        where: { id: allocation.id },
        data: { shippedQuantity: allocation.allocatedQuantity },
      });
    }

    const openBackorders = await tx.backorder.count({
      where: { fulfillmentOrderId: fulfillment.id, status: BackorderStatus.OPEN },
    });

    await tx.fulfillmentOrder.update({
      where: { id: fulfillment.id },
      data: { status: openBackorders > 0 ? FulfillmentStatus.PARTIALLY_FULFILLED : FulfillmentStatus.FULFILLED },
    });

    await refreshOrderStatus(orderId, tx);

    await recordAudit(
      { userId: actorId, entityType: AuditEntity.FULFILLMENT_ORDER, entityId: fulfillment.id, action: 'SHIPPED', ipAddress: ip },
      tx,
    );

    return loadFulfillment(orderId, tx);
  });
}

/**
 * Keeps the ORDER's status in step with what has actually shipped.
 *
 * The fulfillment order carries its own status, but the order is what the rest
 * of the system reads — the invoice lifecycle, the fulfillment queue, deal
 * health. Leaving it at CONFIRMED after a shipment is why a fully shipped
 * order could still be reported as unshipped everywhere it appeared.
 *
 * Called after every operation that can move units: allocation, a manual
 * override, backorder consolidation, and shipping itself.
 */
async function refreshOrderStatus(orderId: string, tx: TxClient) {
  const fulfillments = await tx.fulfillmentOrder.findMany({
    where: { orderId },
    include: { allocations: true, backorders: true },
  });

  if (fulfillments.length === 0) return;

  const allShipped = fulfillments.every(
    (f) => f.allocations.length > 0 && f.allocations.every((a) => a.shippedQuantity >= a.allocatedQuantity),
  );
  const anyShipped = fulfillments.some((f) => f.allocations.some((a) => a.shippedQuantity > 0));
  const openBackorders = fulfillments.some((f) => f.backorders.some((b) => b.status === BackorderStatus.OPEN));

  const status =
    allShipped && !openBackorders
      ? OrderStatus.FULFILLED
      : anyShipped || openBackorders
        ? OrderStatus.PARTIALLY_FULFILLED
        : OrderStatus.CONFIRMED;

  await tx.order.update({ where: { id: orderId }, data: { status } });
}

async function loadFulfillment(orderId: string, tx: TxClient) {
  return tx.fulfillmentOrder.findFirst({ where: { orderId }, include: fulfillmentInclude });
}

export async function getFulfillment(orderId: string) {
  const fulfillment = await loadFulfillment(orderId, prisma);
  if (!fulfillment) throw AppError.notFound('Fulfillment order for order', orderId);

  // Shipping cost is per WAREHOUSE, not per allocation row: two lines picked
  // from the same warehouse still travel in one shipment.
  const distinctWarehouses = new Map(
    fulfillment.allocations.map((a) => [a.warehouseId, dec(a.warehouse.shippingCostWeight)]),
  );
  const totalCost = [...distinctWarehouses.values()].reduce((acc, w) => acc.plus(w), dec(0));

  return {
    ...fulfillment,
    summary: {
      warehousesUsed: distinctWarehouses.size,
      unitsAllocated: fulfillment.allocations.reduce((acc, a) => acc + a.allocatedQuantity, 0),
      unitsShipped: fulfillment.allocations.reduce((acc, a) => acc + a.shippedQuantity, 0),
      unitsBackordered: fulfillment.backorders
        .filter((b) => b.status === BackorderStatus.OPEN)
        .reduce((acc, b) => acc + b.quantity, 0),
      distinctWarehouseShippingCost: totalCost,
    },
  };
}
