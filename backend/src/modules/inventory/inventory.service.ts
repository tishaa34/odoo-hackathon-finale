import { prisma, type TxClient } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { AuditEntity, recordAudit } from '../audit/audit.service';

/**
 * INVENTORY RESERVATION
 * =====================
 *
 * Available stock is quantity_on_hand − quantity_reserved.
 *
 * Reservation is the one place where a race condition would be genuinely
 * expensive: two orders confirming at the same moment must not both reserve
 * the last unit. Three mechanisms are layered:
 *
 *   1. The reservation is a CONDITIONAL UPDATE — it increments
 *      quantity_reserved only while the row still satisfies
 *      quantity_on_hand - quantity_reserved >= requested. If a concurrent
 *      transaction consumed the stock first, the update matches zero rows and
 *      this reservation fails cleanly instead of overselling.
 *   2. Every reservation runs inside the caller's transaction, so a failure
 *      anywhere in the allocation rolls back every partial reservation.
 *   3. A CHECK constraint (quantity_reserved <= quantity_on_hand) is the final
 *      backstop: even a bug or a manual SQL statement cannot oversell.
 */
export interface StockKey {
  warehouseId: string;
  productId: string;
  productVariantId?: string | null;
}

export async function getAvailability(
  productId: string,
  productVariantId: string | null,
  tx: TxClient = prisma,
) {
  const rows = await tx.inventoryStock.findMany({
    where: { productId, productVariantId: productVariantId ?? null, warehouse: { isActive: true } },
    include: { warehouse: { select: { id: true, name: true, code: true, shippingCostWeight: true } } },
  });

  return rows.map((r) => ({
    warehouseId: r.warehouseId,
    warehouse: r.warehouse,
    quantityOnHand: r.quantityOnHand,
    quantityReserved: r.quantityReserved,
    availableStock: r.quantityOnHand - r.quantityReserved,
    reorderLevel: r.reorderLevel,
    belowReorderLevel: r.quantityOnHand - r.quantityReserved <= r.reorderLevel,
  }));
}

/**
 * Atomically reserves stock. Returns nothing on success and throws
 * INSUFFICIENT_STOCK if the quantity is no longer available.
 */
export async function reserveStock(key: StockKey, quantity: number, tx: TxClient): Promise<void> {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw AppError.validation('Reservation quantity must be a whole number greater than 0.');
  }

  // Conditional update: the WHERE clause re-checks availability at write time,
  // which makes the read-modify-write atomic without an explicit lock.
  const result = await tx.$executeRaw`
    UPDATE inventory_stock
       SET quantity_reserved = quantity_reserved + ${quantity},
           updated_at = now()
     WHERE warehouse_id = ${key.warehouseId}::uuid
       AND product_id = ${key.productId}::uuid
       AND product_variant_id IS NOT DISTINCT FROM ${key.productVariantId ?? null}::uuid
       AND quantity_on_hand - quantity_reserved >= ${quantity}
  `;

  if (result === 0) {
    const available = await tx.inventoryStock.findFirst({
      where: { warehouseId: key.warehouseId, productId: key.productId, productVariantId: key.productVariantId ?? null },
    });

    throw AppError.conflict(
      ErrorCode.INSUFFICIENT_STOCK,
      'Insufficient available stock to reserve the requested quantity.',
      {
        warehouseId: key.warehouseId,
        productId: key.productId,
        requested: quantity,
        available: available ? available.quantityOnHand - available.quantityReserved : 0,
      },
    );
  }
}

/** Releases a reservation, for example when an allocation is overridden. */
export async function releaseStock(key: StockKey, quantity: number, tx: TxClient): Promise<void> {
  if (quantity <= 0) return;

  await tx.$executeRaw`
    UPDATE inventory_stock
       SET quantity_reserved = GREATEST(quantity_reserved - ${quantity}, 0),
           updated_at = now()
     WHERE warehouse_id = ${key.warehouseId}::uuid
       AND product_id = ${key.productId}::uuid
       AND product_variant_id IS NOT DISTINCT FROM ${key.productVariantId ?? null}::uuid
  `;
}

/**
 * Converts a reservation into a shipment: stock leaves the building, so both
 * on-hand and reserved fall by the same amount.
 */
export async function consumeReservedStock(key: StockKey, quantity: number, tx: TxClient): Promise<void> {
  if (quantity <= 0) return;

  const result = await tx.$executeRaw`
    UPDATE inventory_stock
       SET quantity_on_hand = quantity_on_hand - ${quantity},
           quantity_reserved = quantity_reserved - ${quantity},
           updated_at = now()
     WHERE warehouse_id = ${key.warehouseId}::uuid
       AND product_id = ${key.productId}::uuid
       AND product_variant_id IS NOT DISTINCT FROM ${key.productVariantId ?? null}::uuid
       AND quantity_reserved >= ${quantity}
       AND quantity_on_hand >= ${quantity}
  `;

  if (result === 0) {
    throw AppError.conflict(ErrorCode.INSUFFICIENT_STOCK, 'The reserved quantity is no longer available to ship.', {
      warehouseId: key.warehouseId,
      productId: key.productId,
      requested: quantity,
    });
  }
}

/** Receives stock into a warehouse, creating the row if this is the first receipt. */
export async function adjustStock(
  key: StockKey,
  delta: number,
  reason: string,
  actorId: string,
  ip: string | null,
  tx: TxClient,
) {
  const existing = await tx.inventoryStock.findFirst({
    where: { warehouseId: key.warehouseId, productId: key.productId, productVariantId: key.productVariantId ?? null },
  });

  if (!existing) {
    if (delta < 0) throw AppError.validation('Cannot reduce stock for a product that has no inventory record.');
    const created = await tx.inventoryStock.create({
      data: {
        warehouseId: key.warehouseId,
        productId: key.productId,
        productVariantId: key.productVariantId ?? null,
        quantityOnHand: delta,
      },
    });

    await recordAudit(
      { userId: actorId, entityType: AuditEntity.INVENTORY_STOCK, entityId: created.id, action: 'STOCK_RECEIVED', newValues: created, reason, ipAddress: ip },
      tx,
    );
    return created;
  }

  const newOnHand = existing.quantityOnHand + delta;
  if (newOnHand < 0) {
    throw AppError.validation('The adjustment would drive stock on hand below zero.', {
      quantityOnHand: existing.quantityOnHand,
      delta,
    });
  }
  if (newOnHand < existing.quantityReserved) {
    throw AppError.conflict(ErrorCode.INSUFFICIENT_STOCK, 'The adjustment would leave less stock on hand than is already reserved.', {
      quantityOnHand: existing.quantityOnHand,
      quantityReserved: existing.quantityReserved,
      delta,
    });
  }

  const updated = await tx.inventoryStock.update({
    where: { id: existing.id },
    data: { quantityOnHand: newOnHand },
  });

  await recordAudit(
    {
      userId: actorId,
      entityType: AuditEntity.INVENTORY_STOCK,
      entityId: existing.id,
      action: delta > 0 ? 'STOCK_RECEIVED' : 'STOCK_REDUCED',
      oldValues: existing,
      newValues: updated,
      reason,
      ipAddress: ip,
    },
    tx,
  );

  logger.info({ warehouseId: key.warehouseId, productId: key.productId, delta }, 'inventory adjusted');
  return updated;
}
