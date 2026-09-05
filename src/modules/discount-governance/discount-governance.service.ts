import { prisma, type TxClient } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { dec, min as decMin, type Decimal } from '../../common/utils/money';
import { AuditEntity, recordAudit } from '../audit/audit.service';

/**
 * EFFECTIVE DISCOUNT CEILING
 * ==========================
 *
 * Two independent ceilings govern any quotation line:
 *
 *   - the CUSTOMER TIER ceiling — how much this customer may ever be given
 *   - the CATEGORY ceiling      — how much this kind of product may ever give away
 *
 * The effective ceiling is the STRICTER of the two:
 *
 *     effective = MIN(tier ceiling, category ceiling)
 *
 * Using the tier ceiling alone would be wrong. A Gold customer (15%) buying a
 * Services item capped at 10% is governed by 10%, not 15% — the category
 * protects the thinner margin regardless of who is buying.
 *
 * Resolution of each side:
 *   - tier:     tier_discount_ceilings row if present, otherwise the tier's
 *               default_discount_ceiling.
 *   - category: category_discount_ceilings row if present, otherwise no
 *               category restriction at all (the tier governs alone).
 *
 * Every value comes from the database. Nothing here is hardcoded, and none of
 * it is ever exposed to a customer.
 */
export interface EffectiveCeiling {
  effectiveCeiling: Decimal;
  tierCeiling: Decimal;
  categoryCeiling: Decimal | null;
  governedBy: 'CUSTOMER_TIER' | 'PRODUCT_CATEGORY';
}

export async function resolveEffectiveCeiling(
  customerTierId: string,
  categoryId: string,
  tx: TxClient = prisma,
): Promise<EffectiveCeiling> {
  const [tier, categoryCeilingRow] = await Promise.all([
    tx.customerTier.findUnique({ where: { id: customerTierId }, include: { ceiling: true } }),
    tx.categoryDiscountCeiling.findUnique({ where: { categoryId } }),
  ]);

  if (!tier) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The customer tier does not exist.');

  const tierCeiling = dec(tier.ceiling?.maxDiscountPercent ?? tier.defaultDiscountCeiling);
  const categoryCeiling = categoryCeilingRow ? dec(categoryCeilingRow.maxDiscountPercent) : null;

  if (categoryCeiling === null) {
    return { effectiveCeiling: tierCeiling, tierCeiling, categoryCeiling: null, governedBy: 'CUSTOMER_TIER' };
  }

  const effectiveCeiling = decMin(tierCeiling, categoryCeiling);

  return {
    effectiveCeiling,
    tierCeiling,
    categoryCeiling,
    governedBy: effectiveCeiling.equals(categoryCeiling) && categoryCeiling.lessThan(tierCeiling)
      ? 'PRODUCT_CATEGORY'
      : 'CUSTOMER_TIER',
  };
}

/**
 * Bulk variant used by the quotation calculator so a quotation with many lines
 * resolves its ceilings in two queries rather than two per line.
 */
export async function resolveEffectiveCeilings(
  customerTierId: string,
  categoryIds: string[],
  tx: TxClient = prisma,
): Promise<Map<string, EffectiveCeiling>> {
  const unique = [...new Set(categoryIds)];

  const [tier, categoryRows] = await Promise.all([
    tx.customerTier.findUnique({ where: { id: customerTierId }, include: { ceiling: true } }),
    tx.categoryDiscountCeiling.findMany({ where: { categoryId: { in: unique } } }),
  ]);

  if (!tier) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The customer tier does not exist.');

  const tierCeiling = dec(tier.ceiling?.maxDiscountPercent ?? tier.defaultDiscountCeiling);
  const byCategory = new Map(categoryRows.map((r) => [r.categoryId, dec(r.maxDiscountPercent)]));

  const out = new Map<string, EffectiveCeiling>();
  for (const categoryId of unique) {
    const categoryCeiling = byCategory.get(categoryId) ?? null;
    if (categoryCeiling === null) {
      out.set(categoryId, { effectiveCeiling: tierCeiling, tierCeiling, categoryCeiling: null, governedBy: 'CUSTOMER_TIER' });
      continue;
    }
    const effectiveCeiling = decMin(tierCeiling, categoryCeiling);
    out.set(categoryId, {
      effectiveCeiling,
      tierCeiling,
      categoryCeiling,
      governedBy: categoryCeiling.lessThan(tierCeiling) ? 'PRODUCT_CATEGORY' : 'CUSTOMER_TIER',
    });
  }

  return out;
}

// ------------------------------------------------------------------
// Governance configuration (ADMIN / SALES_MANAGER only)
// ------------------------------------------------------------------

export async function listTierCeilings() {
  return prisma.tierDiscountCeiling.findMany({
    include: { customerTier: { select: { id: true, name: true, code: true, defaultDiscountCeiling: true } } },
    orderBy: { maxDiscountPercent: 'asc' },
  });
}

export async function upsertTierCeiling(
  customerTierId: string,
  maxDiscountPercent: number,
  actorId: string,
  ip: string | null,
) {
  const tier = await prisma.customerTier.findUnique({ where: { id: customerTierId }, include: { ceiling: true } });
  if (!tier) throw AppError.notFound('Customer tier', customerTierId);

  return prisma.$transaction(async (tx) => {
    const saved = await tx.tierDiscountCeiling.upsert({
      where: { customerTierId },
      update: { maxDiscountPercent },
      create: { customerTierId, maxDiscountPercent },
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.TIER_DISCOUNT_CEILING,
        entityId: saved.id,
        action: tier.ceiling ? 'UPDATE' : 'CREATE',
        oldValues: tier.ceiling ?? undefined,
        newValues: saved,
        reason: 'Discount governance configuration change.',
        ipAddress: ip,
      },
      tx,
    );

    return saved;
  });
}

export async function listCategoryCeilings() {
  return prisma.categoryDiscountCeiling.findMany({
    include: { category: { select: { id: true, name: true } } },
    orderBy: { maxDiscountPercent: 'asc' },
  });
}

export async function upsertCategoryCeiling(
  categoryId: string,
  maxDiscountPercent: number,
  actorId: string,
  ip: string | null,
) {
  const category = await prisma.productCategory.findUnique({ where: { id: categoryId }, include: { ceiling: true } });
  if (!category) throw AppError.notFound('Product category', categoryId);

  return prisma.$transaction(async (tx) => {
    const saved = await tx.categoryDiscountCeiling.upsert({
      where: { categoryId },
      update: { maxDiscountPercent },
      create: { categoryId, maxDiscountPercent },
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.CATEGORY_DISCOUNT_CEILING,
        entityId: saved.id,
        action: category.ceiling ? 'UPDATE' : 'CREATE',
        oldValues: category.ceiling ?? undefined,
        newValues: saved,
        reason: 'Discount governance configuration change.',
        ipAddress: ip,
      },
      tx,
    );

    return saved;
  });
}
