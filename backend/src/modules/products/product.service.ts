import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { paginationArgs } from '../../common/validators/common.schema';
import { dec, marginPercent } from '../../common/utils/money';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import { applyRecurringPrices } from '../subscriptions/subscription-plan.service';
import type {
  CreateCategoryInput,
  CreateProductInput,
  CreateVariantInput,
  ListProductsInput,
  UpdateCategoryInput,
  UpdateProductInput,
  UpdateVariantInput,
} from './product.schema';

// ------------------------------------------------------------------
// Categories
// ------------------------------------------------------------------

export async function listCategories(query: { page: number; pageSize: number; isActive?: boolean }) {
  const where = query.isActive === undefined ? {} : { isActive: query.isActive };
  const [items, total] = await Promise.all([
    prisma.productCategory.findMany({
      where,
      orderBy: { name: 'asc' },
      include: { ceiling: true, _count: { select: { products: true } } },
      ...paginationArgs(query),
    }),
    prisma.productCategory.count({ where }),
  ]);
  return { items, total };
}

export async function createCategory(input: CreateCategoryInput, actorId: string, ip: string | null) {
  return prisma.$transaction(async (tx) => {
    const created = await tx.productCategory.create({ data: input });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRODUCT, entityId: created.id, action: 'CATEGORY_CREATE', newValues: created, ipAddress: ip },
      tx,
    );
    return created;
  });
}

export async function updateCategory(id: string, input: UpdateCategoryInput, actorId: string, ip: string | null) {
  const existing = await prisma.productCategory.findUnique({ where: { id } });
  if (!existing) throw AppError.notFound('Product category', id);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.productCategory.update({ where: { id }, data: input });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRODUCT, entityId: id, action: 'CATEGORY_UPDATE', oldValues: existing, newValues: updated, ipAddress: ip },
      tx,
    );
    return updated;
  });
}

// ------------------------------------------------------------------
// Products
// ------------------------------------------------------------------

const productInclude = {
  category: { select: { id: true, name: true } },
  variants: { where: { isActive: true }, orderBy: { name: 'asc' as const } },
  // The cadence prices are part of what a recurring product IS, so they travel
  // with it everywhere rather than being fetched separately by the form.
  subscriptionPlans: { include: { subscriptionPlan: true } },
} as const;

/** Adds derived, backend-computed values so the frontend never calculates margin. */
function withDerived<T extends { basePrice: unknown; costPrice: unknown }>(product: T) {
  const base = dec(product.basePrice as never);
  const cost = dec(product.costPrice as never);
  const margin = base.minus(cost);
  return {
    ...product,
    marginAmount: margin,
    marginPercent: marginPercent(margin, base),
  };
}

export async function listProducts(query: ListProductsInput) {
  const where = {
    ...(query.categoryId ? { categoryId: query.categoryId } : {}),
    ...(query.productType ? { productType: query.productType } : {}),
    ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
    ...(query.isPromoted === undefined ? {} : { isPromoted: query.isPromoted }),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' as const } },
            { sku: { contains: query.search, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.product.findMany({ where, orderBy: { name: 'asc' }, include: productInclude, ...paginationArgs(query) }),
    prisma.product.count({ where }),
  ]);

  return { items: items.map(withDerived), total };
}

export async function getProduct(id: string) {
  const product = await prisma.product.findUnique({
    where: { id },
    include: {
      category: { select: { id: true, name: true } },
      variants: { include: { values: { include: { attributeValue: { include: { attribute: true } } } } } },
      subscriptionPlans: { include: { subscriptionPlan: true } },
    },
  });
  if (!product) throw AppError.notFound('Product', id);
  return withDerived(product);
}

export async function createProduct(input: CreateProductInput, actorId: string, ip: string | null) {
  const category = await prisma.productCategory.findUnique({ where: { id: input.categoryId } });
  if (!category) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified category does not exist.');

  const { recurringPrices, recurringCurrency, ...fields } = input;

  return prisma.$transaction(async (tx) => {
    const created = await tx.product.create({ data: fields, include: productInclude });

    // A recurring product without a plan cannot be quoted at all, so the plans
    // are created in the same transaction as the product itself.
    if (recurringPrices) await applyRecurringPrices(created, recurringPrices, recurringCurrency, tx);

    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRODUCT, entityId: created.id, action: 'CREATE', newValues: created, ipAddress: ip },
      tx,
    );
    return withDerived(await tx.product.findUniqueOrThrow({ where: { id: created.id }, include: productInclude }));
  });
}

export async function updateProduct(id: string, input: UpdateProductInput, actorId: string, ip: string | null) {
  const existing = await prisma.product.findUnique({ where: { id }, include: { variants: true } });
  if (!existing) throw AppError.notFound('Product', id);

  if (input.categoryId) {
    const category = await prisma.productCategory.findUnique({ where: { id: input.categoryId } });
    if (!category) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified category does not exist.');
  }

  // Lowering the base price must not drive an existing variant negative.
  if (input.basePrice !== undefined) {
    const newBase = dec(input.basePrice);
    const offending = existing.variants.find((v) => newBase.plus(dec(v.priceAdjustment)).lessThan(0));
    if (offending) {
      throw AppError.validation(
        'The new base price would make an existing variant price negative.',
        { variantSku: offending.sku, priceAdjustment: dec(offending.priceAdjustment).toFixed(2) },
      );
    }
  }

  const { recurringPrices, recurringCurrency, ...fields } = input;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.product.update({ where: { id }, data: fields, include: productInclude });

    if (recurringPrices) {
      await applyRecurringPrices(updated, recurringPrices, recurringCurrency ?? 'USD', tx);
    }

    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRODUCT, entityId: id, action: 'UPDATE', oldValues: existing, newValues: updated, ipAddress: ip },
      tx,
    );
    return withDerived(await tx.product.findUniqueOrThrow({ where: { id }, include: productInclude }));
  });
}

/**
 * Products are deactivated rather than deleted once they appear on a quotation
 * or order: destroying them would break the historical record. A product that
 * has never been used is removed outright.
 */
export async function deleteProduct(id: string, actorId: string, ip: string | null) {
  const existing = await prisma.product.findUnique({
    where: { id },
    include: { _count: { select: { quotationLines: true, orderLines: true, subscriptions: true } } },
  });
  if (!existing) throw AppError.notFound('Product', id);

  const referenced =
    existing._count.quotationLines > 0 || existing._count.orderLines > 0 || existing._count.subscriptions > 0;

  return prisma.$transaction(async (tx) => {
    if (referenced) {
      const updated = await tx.product.update({ where: { id }, data: { isActive: false } });
      await recordAudit(
        { userId: actorId, entityType: AuditEntity.PRODUCT, entityId: id, action: 'DEACTIVATE', oldValues: existing, newValues: updated, reason: 'Product is referenced by existing commercial records.', ipAddress: ip },
        tx,
      );
      return { deleted: false, deactivated: true, product: updated };
    }

    await tx.product.delete({ where: { id } });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRODUCT, entityId: id, action: 'DELETE', oldValues: existing, ipAddress: ip },
      tx,
    );
    return { deleted: true, deactivated: false, product: null };
  });
}

// ------------------------------------------------------------------
// Variants
// ------------------------------------------------------------------

export async function listVariants(productId: string) {
  const product = await prisma.product.findUnique({ where: { id: productId } });
  if (!product) throw AppError.notFound('Product', productId);

  const variants = await prisma.productVariant.findMany({
    where: { productId },
    include: { values: { include: { attributeValue: { include: { attribute: true } } } } },
    orderBy: { name: 'asc' },
  });

  // The effective price of a variant is base + adjustment; it is computed here
  // so the frontend never has to derive it.
  return variants.map((v) => ({
    ...v,
    effectivePrice: dec(product.basePrice).plus(dec(v.priceAdjustment)),
    effectiveCostPrice: dec(product.costPrice).plus(dec(v.costPriceAdjustment)),
  }));
}

export async function createVariant(productId: string, input: CreateVariantInput, actorId: string, ip: string | null) {
  const product = await prisma.product.findUnique({ where: { id: productId } });
  if (!product) throw AppError.notFound('Product', productId);

  const effectivePrice = dec(product.basePrice).plus(dec(input.priceAdjustment));
  if (effectivePrice.lessThan(0)) {
    throw AppError.validation('The variant price adjustment would produce a negative price.', {
      basePrice: dec(product.basePrice).toFixed(2),
      priceAdjustment: dec(input.priceAdjustment).toFixed(2),
    });
  }

  const effectiveCost = dec(product.costPrice).plus(dec(input.costPriceAdjustment));
  if (effectiveCost.lessThan(0)) {
    throw AppError.validation('The variant cost adjustment would produce a negative cost price.');
  }

  if (input.attributeValueIds.length > 0) {
    const found = await prisma.productAttributeValue.count({ where: { id: { in: input.attributeValueIds } } });
    if (found !== input.attributeValueIds.length) {
      throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'One or more attribute values do not exist.');
    }
  }

  return prisma.$transaction(async (tx) => {
    const created = await tx.productVariant.create({
      data: {
        productId,
        sku: input.sku,
        name: input.name,
        priceAdjustment: input.priceAdjustment,
        costPriceAdjustment: input.costPriceAdjustment,
        isActive: input.isActive,
        values: { create: input.attributeValueIds.map((attributeValueId) => ({ attributeValueId })) },
      },
      include: { values: { include: { attributeValue: true } } },
    });

    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRODUCT_VARIANT, entityId: created.id, action: 'CREATE', newValues: created, ipAddress: ip },
      tx,
    );

    return { ...created, effectivePrice, effectiveCostPrice: effectiveCost };
  });
}

export async function updateVariant(id: string, input: UpdateVariantInput, actorId: string, ip: string | null) {
  const existing = await prisma.productVariant.findUnique({ where: { id }, include: { product: true } });
  if (!existing) throw AppError.notFound('Product variant', id);

  const adjustment = input.priceAdjustment ?? dec(existing.priceAdjustment);
  if (dec(existing.product.basePrice).plus(dec(adjustment)).lessThan(0)) {
    throw AppError.validation('The variant price adjustment would produce a negative price.');
  }

  const { attributeValueIds, ...scalar } = input;

  return prisma.$transaction(async (tx) => {
    if (attributeValueIds) {
      await tx.productVariantValue.deleteMany({ where: { variantId: id } });
      await tx.productVariantValue.createMany({
        data: attributeValueIds.map((attributeValueId) => ({ variantId: id, attributeValueId })),
        skipDuplicates: true,
      });
    }

    const updated = await tx.productVariant.update({
      where: { id },
      data: scalar,
      include: { values: { include: { attributeValue: true } } },
    });

    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRODUCT_VARIANT, entityId: id, action: 'UPDATE', oldValues: existing, newValues: updated, ipAddress: ip },
      tx,
    );

    return updated;
  });
}

// ------------------------------------------------------------------
// Attributes
// ------------------------------------------------------------------

export async function listAttributes() {
  return prisma.productAttribute.findMany({ include: { values: true }, orderBy: { name: 'asc' } });
}

export async function createAttribute(
  input: { name: string; code: string; values: string[] },
  actorId: string,
  ip: string | null,
) {
  return prisma.$transaction(async (tx) => {
    const created = await tx.productAttribute.create({
      data: { name: input.name, code: input.code, values: { create: input.values.map((value) => ({ value })) } },
      include: { values: true },
    });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.PRODUCT, entityId: created.id, action: 'ATTRIBUTE_CREATE', newValues: created, ipAddress: ip },
      tx,
    );
    return created;
  });
}
