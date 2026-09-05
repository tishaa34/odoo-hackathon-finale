import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import type {
  CreatePriceListInput,
  CreatePriceListItemInput,
  UpdatePriceListInput,
  UpdatePriceListItemInput,
} from './price-list.schema';

export async function listPriceLists(query: {
  page: number;
  pageSize: number;
  customerTierId?: string;
  currency?: string;
  isActive?: boolean;
}) {
  const where = {
    ...(query.customerTierId ? { customerTierId: query.customerTierId } : {}),
    ...(query.currency ? { currency: query.currency } : {}),
    ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
  };

  const [items, total] = await Promise.all([
    prisma.priceList.findMany({
      where,
      orderBy: [{ customerTierId: 'asc' }, { code: 'asc' }],
      include: {
        customerTier: { select: { id: true, name: true, code: true } },
        _count: { select: { items: true } },
      },
      ...paginationArgs(query),
    }),
    prisma.priceList.count({ where }),
  ]);

  return { items, total };
}

export async function getPriceList(id: string) {
  const priceList = await prisma.priceList.findUnique({
    where: { id },
    include: {
      customerTier: { select: { id: true, name: true, code: true } },
      items: {
        orderBy: [{ minimumQuantity: 'asc' }],
        include: {
          product: { select: { id: true, name: true, sku: true } },
          productVariant: { select: { id: true, name: true, sku: true } },
        },
      },
    },
  });
  if (!priceList) throw AppError.notFound('Price list', id);
  return priceList;
}

export async function createPriceList(input: CreatePriceListInput, actorId: string, ip: string | null) {
  if (input.customerTierId) {
    const tier = await prisma.customerTier.findUnique({ where: { id: input.customerTierId } });
    if (!tier) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified customer tier does not exist.');
  }

  return prisma.$transaction(async (tx) => {
    const created = await tx.priceList.create({ data: { ...input, customerTierId: input.customerTierId ?? null, validTo: input.validTo ?? null } });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRICE_LIST, entityId: created.id, action: 'CREATE', newValues: created, ipAddress: ip },
      tx,
    );
    return created;
  });
}

export async function updatePriceList(id: string, input: UpdatePriceListInput, actorId: string, ip: string | null) {
  const existing = await prisma.priceList.findUnique({ where: { id } });
  if (!existing) throw AppError.notFound('Price list', id);
  if (input.customerTierId) {
    const tier = await prisma.customerTier.findUnique({ where: { id: input.customerTierId } });
    if (!tier) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified customer tier does not exist.');
  }

  // The validity window must stay coherent when only one end is supplied.
  const validFrom = input.validFrom ?? existing.validFrom;
  const validTo = input.validTo === undefined ? existing.validTo : input.validTo;
  if (validTo && validFrom > validTo) {
    throw AppError.validation('validFrom must be on or before validTo.');
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.priceList.update({ where: { id }, data: input });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRICE_LIST, entityId: id, action: 'UPDATE', oldValues: existing, newValues: updated, ipAddress: ip },
      tx,
    );
    return updated;
  });
}

/**
 * Adds a row to a price list.
 *
 * Duplicate targets within the same list and quantity break are rejected here
 * with a clear error; the database additionally guards the same rule with
 * partial unique indexes, which also cover concurrent inserts.
 */
export async function addPriceListItem(
  priceListId: string,
  input: CreatePriceListItemInput,
  actorId: string,
  ip: string | null,
) {
  const priceList = await prisma.priceList.findUnique({ where: { id: priceListId } });
  if (!priceList) throw AppError.notFound('Price list', priceListId);

  if (input.productId) {
    const product = await prisma.product.findUnique({ where: { id: input.productId } });
    if (!product) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified product does not exist.');
  }

  if (input.productVariantId) {
    const variant = await prisma.productVariant.findUnique({ where: { id: input.productVariantId } });
    if (!variant) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified product variant does not exist.');
  }

  const duplicate = await prisma.priceListItem.findFirst({
    where: {
      priceListId,
      minimumQuantity: input.minimumQuantity,
      ...(input.productId ? { productId: input.productId } : { productVariantId: input.productVariantId }),
    },
  });
  if (duplicate) {
    throw AppError.conflict(
      ErrorCode.DUPLICATE_RESOURCE,
      'This product or variant already has a price in this list for the same quantity break.',
      { existingItemId: duplicate.id },
    );
  }

  return prisma.$transaction(async (tx) => {
    const created = await tx.priceListItem.create({
      data: {
        priceListId,
        productId: input.productId ?? null,
        productVariantId: input.productVariantId ?? null,
        price: input.price,
        discountPercent: input.discountPercent,
        minimumQuantity: input.minimumQuantity,
        maximumQuantity: input.maximumQuantity ?? null,
      },
    });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRICE_LIST_ITEM, entityId: created.id, action: 'CREATE', newValues: created, ipAddress: ip },
      tx,
    );
    return created;
  });
}

export async function updatePriceListItem(
  id: string,
  input: UpdatePriceListItemInput,
  actorId: string,
  ip: string | null,
) {
  const existing = await prisma.priceListItem.findUnique({ where: { id } });
  if (!existing) throw AppError.notFound('Price list item', id);

  const minimumQuantity = input.minimumQuantity ?? existing.minimumQuantity;
  const maximumQuantity = input.maximumQuantity === undefined ? existing.maximumQuantity : input.maximumQuantity;
  if (maximumQuantity !== null && maximumQuantity < minimumQuantity) {
    throw AppError.validation('maximumQuantity must be greater than or equal to minimumQuantity.');
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.priceListItem.update({
      where: { id },
      data: {
        ...input,
        ...(input.discountPercent !== undefined ? { price: 0 } : {}),
        ...(input.price !== undefined ? { discountPercent: null } : {}),
      },
    });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRICE_LIST_ITEM, entityId: id, action: 'UPDATE', oldValues: existing, newValues: updated, ipAddress: ip },
      tx,
    );
    return updated;
  });
}
