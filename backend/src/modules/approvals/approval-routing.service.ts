import { ApprovalLevel, RoleName } from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { dec, type Decimal } from '../../common/utils/money';

/**
 * APPROVAL ROUTING
 * ================
 *
 * Routing is configuration, not code. approval_rules maps a blended risk band
 * to a required level, and approval_chain_steps defines who must sign off in
 * what order for that rule.
 *
 * A rule matches when:
 *     min_risk_score <= risk AND (max_risk_score IS NULL OR risk <= max_risk_score)
 *
 * When several rules match, the HIGHEST required level wins, as the problem
 * statement requires — overlapping bands can only ever tighten the outcome,
 * never loosen it. Ties at the same level are broken by rule priority (higher
 * first), so an administrator retains explicit control.
 *
 * Nothing about the routing decision is hardcoded here beyond the ordering of
 * the levels themselves.
 */
const LEVEL_RANK: Record<ApprovalLevel, number> = {
  [ApprovalLevel.NONE]: 0,
  [ApprovalLevel.SALES_MANAGER]: 1,
  [ApprovalLevel.FINANCE]: 2,
};

export interface ApprovalChainStepPlan {
  stepOrder: number;
  role: RoleName;
  isRequired: boolean;
  level: ApprovalLevel;
}

export interface ApprovalPlan {
  requiredLevel: ApprovalLevel;
  approvalRequired: boolean;
  ruleId: string | null;
  ruleName: string | null;
  chain: ApprovalChainStepPlan[];
  riskScore: Decimal;
}

/** Maps the approving role to the level that role satisfies. */
export function levelForRole(role: RoleName): ApprovalLevel {
  if (role === RoleName.FINANCE) return ApprovalLevel.FINANCE;
  return ApprovalLevel.SALES_MANAGER;
}

export async function resolveApprovalPlan(
  riskScore: Decimal | number | string,
  tx: TxClient = prisma,
): Promise<ApprovalPlan> {
  const risk = dec(riskScore);

  const rules = await tx.approvalRule.findMany({
    where: {
      isActive: true,
      minRiskScore: { lte: risk },
      OR: [{ maxRiskScore: null }, { maxRiskScore: { gte: risk } }],
    },
    include: { chainSteps: { include: { role: true }, orderBy: { stepOrder: 'asc' } } },
    orderBy: { priority: 'desc' },
  });

  if (rules.length === 0) {
    // No rule covers this score: treat as no approval required rather than
    // silently blocking the pipeline, but the absence is visible in the plan.
    return { requiredLevel: ApprovalLevel.NONE, approvalRequired: false, ruleId: null, ruleName: null, chain: [], riskScore: risk };
  }

  const winner = rules.reduce((best, current) => {
    const better = LEVEL_RANK[current.requiredLevel] - LEVEL_RANK[best.requiredLevel];
    if (better > 0) return current;
    if (better === 0 && current.priority > best.priority) return current;
    return best;
  });

  const chain: ApprovalChainStepPlan[] = winner.chainSteps.map((step) => ({
    stepOrder: step.stepOrder,
    role: step.role.name,
    isRequired: step.isRequired,
    level: levelForRole(step.role.name),
  }));

  const approvalRequired = winner.requiredLevel !== ApprovalLevel.NONE;

  return {
    requiredLevel: winner.requiredLevel,
    approvalRequired,
    ruleId: winner.id,
    ruleName: winner.name,
    // A rule that requires approval but has no configured chain still routes
    // to a single step derived from its level, so misconfiguration cannot
    // silently let a risky quotation through unapproved.
    chain:
      approvalRequired && chain.length === 0
        ? [
            {
              stepOrder: 1,
              role: winner.requiredLevel === ApprovalLevel.FINANCE ? RoleName.FINANCE : RoleName.SALES_MANAGER,
              isRequired: true,
              level: winner.requiredLevel,
            },
          ]
        : chain,
    riskScore: risk,
  };
}
