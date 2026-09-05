import { RoleName } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { AppError } from '../../common/errors/app-error';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import type { CreateApprovalRuleInput, UpdateApprovalRuleInput } from './approval.schema';

/**
 * Approval rule configuration.
 *
 * Restricted to users holding approval_rule:write (ADMIN and SALES_MANAGER).
 * A sales rep cannot alter the rules that decide whether their own quotations
 * need approval.
 */
export async function listApprovalRules() {
  return prisma.approvalRule.findMany({
    orderBy: [{ priority: 'desc' }, { minRiskScore: 'asc' }],
    include: { chainSteps: { include: { role: { select: { id: true, name: true } } }, orderBy: { stepOrder: 'asc' } } },
  });
}

async function roleIdsByName(names: RoleName[]) {
  const roles = await prisma.role.findMany({ where: { name: { in: names } } });
  return new Map(roles.map((r) => [r.name, r.id]));
}

export async function createApprovalRule(input: CreateApprovalRuleInput, actorId: string, ip: string | null) {
  const roleIds = await roleIdsByName(input.chain.map((c) => c.role as RoleName));

  return prisma.$transaction(async (tx) => {
    const rule = await tx.approvalRule.create({
      data: {
        name: input.name,
        minRiskScore: input.minRiskScore,
        maxRiskScore: input.maxRiskScore ?? null,
        requiredLevel: input.requiredLevel,
        priority: input.priority,
        isActive: input.isActive,
        chainSteps: {
          create: input.chain.map((step) => ({
            stepOrder: step.stepOrder,
            roleId: roleIds.get(step.role as RoleName)!,
            isRequired: step.isRequired,
          })),
        },
      },
      include: { chainSteps: true },
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.APPROVAL_RULE,
        entityId: rule.id,
        action: 'CREATE',
        newValues: rule,
        reason: 'Approval routing configuration change.',
        ipAddress: ip,
      },
      tx,
    );

    return rule;
  });
}

export async function updateApprovalRule(
  id: string,
  input: UpdateApprovalRuleInput,
  actorId: string,
  ip: string | null,
) {
  const existing = await prisma.approvalRule.findUnique({ where: { id }, include: { chainSteps: true } });
  if (!existing) throw AppError.notFound('Approval rule', id);

  const minRiskScore = input.minRiskScore ?? Number(existing.minRiskScore);
  const maxRiskScore = input.maxRiskScore === undefined ? existing.maxRiskScore : input.maxRiskScore;
  if (maxRiskScore !== null && Number(maxRiskScore) < Number(minRiskScore)) {
    throw AppError.validation('maxRiskScore must be greater than or equal to minRiskScore.');
  }

  const { chain, ...scalar } = input;

  return prisma.$transaction(async (tx) => {
    if (chain) {
      const roleIds = await roleIdsByName(chain.map((c) => c.role as RoleName));
      await tx.approvalChainStep.deleteMany({ where: { approvalRuleId: id } });
      for (const step of chain) {
        await tx.approvalChainStep.create({
          data: { approvalRuleId: id, stepOrder: step.stepOrder, roleId: roleIds.get(step.role as RoleName)!, isRequired: step.isRequired },
        });
      }
    }

    const updated = await tx.approvalRule.update({
      where: { id },
      data: scalar,
      include: { chainSteps: true },
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.APPROVAL_RULE,
        entityId: id,
        action: 'UPDATE',
        oldValues: existing,
        newValues: updated,
        reason: 'Approval routing configuration change.',
        ipAddress: ip,
      },
      tx,
    );

    return updated;
  });
}
