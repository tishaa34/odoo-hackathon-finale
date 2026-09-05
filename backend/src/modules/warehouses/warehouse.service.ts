import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import { adjustStock } from '../inventory/inventory.service';
import type {
  AdjustInventoryInput,
  CreateWarehouseInput,
  UpdateWarehouseInput,
  UpsertInventoryInput,
} from './warehouse.schema';

export async function listWarehouses(query: { page: number; pageSize: number; isActive?: boolean }) {
  const where = query.isActive === undefined ? {} : { isActive: query.isActive };
  const [items, total] = await Promise.all([
    prisma.warehouse.findMany({
      where,
      orderBy: [{ shippingCostWeight: 'asc' }, { code: 'asc' }],
      include: { _count: { select: { inventoryStock: true } } },
      ...paginationArgs(query),
    }),
    prisma.warehouse.count({ where }),
  ]);
  return { items, total };
}

export async function createWarehouse(input: CreateWarehouseInput, actorId: string, ip: string | null) {
  return prisma.$transaction(async (tx) => {
    const created = await tx.warehouse.create({ data: input });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.WAREHOUSE, entityId: created.id, action: 'CREATE', newValues: created, ipAddress: ip },
      tx,
    );
    return created;
  });
}

export async function updateWarehouse(id: string, input: UpdateWarehouseInput, actorId: string, ip: string | null) {
  const existing = await prisma.warehouse.findUnique({ where: { id } });
  if (!existing) throw AppError.notFound('Warehouse', id);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.warehouse.update({ where: { id }, data: input });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.WAREHOUSE, entityId: id, action: 'UPDATE', oldValues: existing, newValues: updated, ipAddress: ip },
      tx,
    );
    return updated;
  });
}

/** Warehouse stock with available quantity and reorder signals resolved server-side. */
export async function listInventory(warehouseId: string, query: { page: number; pageSize: number }) {
  const warehouse = await prisma.warehouse.findUnique({ where: { id: warehouseId } });
  if (!warehouse) throw AppError.notFound('Warehouse', warehouseId);

  const where = { warehouseId };
  const [rows, total] = await Promise.all([
    prisma.inventoryStock.findMany({
      where,
      include: {
        product: { select: { id: true, name: true, sku: true } },
        productVariant: { select: { id: true, name: true, sku: true } },
      },
      orderBy: { product: { name: 'asc' } },
      ...paginationArgs(query),
    }),
    prisma.inventoryStock.count({ where }),
  ]);

  const items = rows.map((r) => ({
    ...r,
    availableStock: r.quantityOnHand - r.quantityReserved,
    belowReorderLevel: r.quantityOnHand - r.quantityReserved <= r.reorderLevel,
  }));

  return { items, total, warehouse };
}

/**
 * Sets an absolute stock level. Rejected if it would leave less on hand than
 * is already reserved, which would break an existing commitment.
 */
export async function upsertInventory(
  warehouseId: string,
  input: UpsertInventoryInput,
  actorId: string,
  ip: string | null,
) {
  const warehouse = await prisma.warehouse.findUnique({ where: { id: warehouseId } });
  if (!warehouse) throw AppError.notFound('Warehouse', warehouseId);

  const product = await prisma.product.findUnique({ where: { id: input.productId } });
  if (!product) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified product does not exist.');

  if (input.productVariantId) {
    const variant = await prisma.productVariant.findUnique({ where: { id: input.productVariantId } });
    if (!variant) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified variant does not exist.');
    if (variant.productId !== input.productId) {
      throw AppError.validation('The specified variant does not belong to the specified product.');
    }
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.inventoryStock.findFirst({
      where: { warehouseId, productId: input.productId, productVariantId: input.productVariantId ?? null },
    });

    if (existing && input.quantityOnHand < existing.quantityReserved) {
      throw AppError.conflict(
        ErrorCode.INSUFFICIENT_STOCK,
        'Stock on hand cannot be set below the quantity already reserved.',
        { quantityReserved: existing.quantityReserved, requested: input.quantityOnHand },
      );
    }

    const saved = existing
      ? await tx.inventoryStock.update({
          where: { id: existing.id },
          data: {
            quantityOnHand: input.quantityOnHand,
            reorderLevel: input.reorderLevel,
            reorderQuantity: input.reorderQuantity,
          },
        })
      : await tx.inventoryStock.create({
          data: {
            warehouseId,
            productId: input.productId,
            productVariantId: input.productVariantId ?? null,
            quantityOnHand: input.quantityOnHand,
            reorderLevel: input.reorderLevel,
            reorderQuantity: input.reorderQuantity,
          },
        });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.INVENTORY_STOCK,
        entityId: saved.id,
        action: existing ? 'STOCK_SET' : 'STOCK_CREATE',
        oldValues: existing ?? undefined,
        newValues: saved,
        ipAddress: ip,
      },
      tx,
    );

    return { ...saved, availableStock: saved.quantityOnHand - saved.quantityReserved };
  });
}

export async function adjustInventory(
  warehouseId: string,
  input: AdjustInventoryInput,
  actorId: string,
  ip: string | null,
) {
  const warehouse = await prisma.warehouse.findUnique({ where: { id: warehouseId } });
  if (!warehouse) throw AppError.notFound('Warehouse', warehouseId);

  return prisma.$transaction(async (tx) => {
    const saved = await adjustStock(
      { warehouseId, productId: input.productId, productVariantId: input.productVariantId ?? null },
      input.delta,
      input.reason,
      actorId,
      ip,
      tx,
    );
    return { ...saved, availableStock: saved.quantityOnHand - saved.quantityReserved };
  });
}

/** Products at or below their reorder level, for the replenishment screen. */
export async function replenishmentSuggestions() {
  const rows = await prisma.inventoryStock.findMany({
    where: { warehouse: { isActive: true } },
    include: {
      warehouse: { select: { id: true, name: true, code: true } },
      product: { select: { id: true, name: true, sku: true } },
      productVariant: { select: { id: true, name: true, sku: true } },
    },
  });

  return rows
    .map((r) => ({ ...r, availableStock: r.quantityOnHand - r.quantityReserved }))
    .filter((r) => r.reorderLevel > 0 && r.availableStock <= r.reorderLevel)
    .map((r) => ({
      warehouse: r.warehouse,
      product: r.product,
      productVariant: r.productVariant,
      availableStock: r.availableStock,
      reorderLevel: r.reorderLevel,
      suggestedOrderQuantity: r.reorderQuantity > 0 ? r.reorderQuantity : r.reorderLevel * 2 - r.availableStock,
    }));
}
