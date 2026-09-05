import { UpsellRuleType, type Prisma } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import type { CreateRuleInput, ListRulesInput, UpdateRuleInput } from './upsell-rule.schema';

/**
 * UPSELL / CROSS-SELL RULE ADMINISTRATION
 * =======================================
 *
 * The rules that drive quotation recommendations. Each row says: when this
 * source product is on a quotation, consider suggesting that product, with an
 * affinity score for ranking and a margin floor below which the suggestion is
 * suppressed entirely.
 *
 * Two guards live here rather than in the database, because both need to
 * explain themselves:
 *
 *   - a product cannot suggest itself, which would be a no-op rule that still
 *     consumed a recommendation slot;
 *   - the (source, suggested, type) triple is unique, so the same pairing
 *     cannot be entered twice with conflicting scores. The database enforces
 *     it too; catching it here turns a constraint violation into an
 *     explanation.
 */

const ruleInclude = {
  sourceProduct: { select: { id: true, name: true, sku: true, isActive: true } },
  suggestedProduct: { select: { id: true, name: true, sku: true, isActive: true, basePrice: true, costPrice: true } },
} as const;

export async function listRules(query: ListRulesInput) {
  const where: Prisma.UpsellCrossSellRuleWhereInput = {
    ...(query.sourceProductId ? { sourceProductId: query.sourceProductId } : {}),
    ...(query.suggestedProductId ? { suggestedProductId: query.suggestedProductId } : {}),
    ...(query.ruleType ? { ruleType: query.ruleType } : {}),
    ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
  };

  const [items, total] = await Promise.all([
    prisma.upsellCrossSellRule.findMany({
      where,
      orderBy: [{ isActive: 'desc' }, { score: 'desc' }],
      include: ruleInclude,
      ...paginationArgs(query),
    }),
    prisma.upsellCrossSellRule.count({ where }),
  ]);

  return { items, total };
}

export async function getRule(id: string) {
  const rule = await prisma.upsellCrossSellRule.findUnique({ where: { id }, include: ruleInclude });
  if (!rule) throw AppError.notFound('Upsell rule', id);
  return rule;
}

export async function createRule(input: CreateRuleInput, actorId: string, ip: string | null) {
  await assertPairing(input.sourceProductId, input.suggestedProductId);

  const clash = await prisma.upsellCrossSellRule.findUnique({
    where: {
      sourceProductId_suggestedProductId_ruleType: {
        sourceProductId: input.sourceProductId,
        suggestedProductId: input.suggestedProductId,
        ruleType: input.ruleType,
      },
    },
  });
  if (clash) {
    throw AppError.conflict(
      ErrorCode.DUPLICATE_RESOURCE,
      'A rule already exists for this product pairing and type. Edit that rule instead.',
      { ruleId: clash.id },
    );
  }

  return prisma.$transaction(async (tx) => {
    const created = await tx.upsellCrossSellRule.create({ data: input, include: ruleInclude });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.UPSELL_RULE, entityId: created.id, action: 'CREATE', newValues: input, ipAddress: ip },
      tx,
    );
    logger.info({ ruleId: created.id, ruleType: created.ruleType }, 'upsell rule created');
    return created;
  });
}

export async function updateRule(id: string, input: UpdateRuleInput, actorId: string, ip: string | null) {
  const existing = await prisma.upsellCrossSellRule.findUnique({ where: { id } });
  if (!existing) throw AppError.notFound('Upsell rule', id);

  const sourceProductId = input.sourceProductId ?? existing.sourceProductId;
  const suggestedProductId = input.suggestedProductId ?? existing.suggestedProductId;
  const ruleType = input.ruleType ?? existing.ruleType;

  if (input.sourceProductId || input.suggestedProductId) {
    await assertPairing(sourceProductId, suggestedProductId);
  }

  const clash = await prisma.upsellCrossSellRule.findUnique({
    where: { sourceProductId_suggestedProductId_ruleType: { sourceProductId, suggestedProductId, ruleType } },
  });
  if (clash && clash.id !== id) {
    throw AppError.conflict(ErrorCode.DUPLICATE_RESOURCE, 'Another rule already covers this product pairing and type.', {
      ruleId: clash.id,
    });
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.upsellCrossSellRule.update({ where: { id }, data: input, include: ruleInclude });
    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.UPSELL_RULE,
        entityId: id,
        action: 'UPDATE',
        oldValues: existing,
        newValues: input,
        ipAddress: ip,
      },
      tx,
    );
    return updated;
  });
}

/**
 * Rules carry no commercial history of their own — an accepted suggestion is
 * recorded on quotation_suggestions, not here — so removing one is a genuine
 * delete rather than a deactivation.
 */
export async function deleteRule(id: string, actorId: string, ip: string | null) {
  const existing = await prisma.upsellCrossSellRule.findUnique({ where: { id } });
  if (!existing) throw AppError.notFound('Upsell rule', id);

  return prisma.$transaction(async (tx) => {
    await tx.upsellCrossSellRule.delete({ where: { id } });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.UPSELL_RULE, entityId: id, action: 'DELETE', oldValues: existing, ipAddress: ip },
      tx,
    );
    return { deleted: true };
  });
}

async function assertPairing(sourceProductId: string, suggestedProductId: string) {
  if (sourceProductId === suggestedProductId) {
    throw AppError.validation('A product cannot be suggested alongside itself.');
  }

  const found = await prisma.product.count({ where: { id: { in: [sourceProductId, suggestedProductId] } } });
  if (found !== 2) {
    throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'One or both of the specified products do not exist.');
  }
}

export const RULE_TYPES = Object.values(UpsellRuleType);
