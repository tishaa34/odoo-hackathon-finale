import { ApprovalLevel, QuotationStatus } from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { logger } from '../../config/logger';
import { dec } from '../../common/utils/money';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import { recalculateQuotation, type QuotationCalculation } from './quotation-calculator.service';
import { startApprovalWorkflow, supersedePendingRequests } from '../approvals/approval.service';

/**
 * RECALCULATION AND APPROVAL INVALIDATION
 * =======================================
 *
 * Recalculating is only half the job. When commercial terms move after a
 * quotation has already been approved or submitted, the approval that was
 * granted no longer describes the deal on the table.
 *
 * The rules applied here:
 *
 *  - DRAFT / RETURNED_FOR_REVISION — recalculate only. Nothing is approved
 *    yet, so there is nothing to invalidate.
 *
 *  - PENDING_APPROVAL — if the revision brings risk back inside policy, the
 *    pending request is withdrawn and the quotation returns to DRAFT. If risk
 *    now demands a HIGHER level than the pending request, the workflow is
 *    restarted from the beginning at the new level.
 *
 *  - APPROVED / SENT / UNDER_NEGOTIATION — a material change (risk increased,
 *    or approval is now required at all) invalidates the existing approval and
 *    re-enters the workflow. A change that leaves risk equal or lower keeps the
 *    approval: a rep lowering a discount should not need re-approval.
 *
 * "Material" is deliberately defined as an increase in the blended risk score
 * or a newly required approval, not as "any edit", so tightening terms never
 * penalises the seller.
 */
const LEVEL_RANK: Record<ApprovalLevel, number> = {
  [ApprovalLevel.NONE]: 0,
  [ApprovalLevel.SALES_MANAGER]: 1,
  [ApprovalLevel.FINANCE]: 2,
};

export interface RecalculationOutcome {
  calculation: QuotationCalculation;
  approvalInvalidated: boolean;
  statusChangedTo: QuotationStatus | null;
}

const LIVE_APPROVED_STATUSES: QuotationStatus[] = [
  QuotationStatus.APPROVED,
  QuotationStatus.SENT,
  QuotationStatus.UNDER_NEGOTIATION,
];

/**
 * Recalculates a quotation and reconciles its approval state.
 *
 * @param reason human-readable cause, recorded on the audit entry so the trail
 *               explains WHY an approval was invalidated.
 */
export async function applyRecalculation(
  quotationId: string,
  actorId: string,
  ip: string | null,
  reason: string,
  tx: TxClient,
): Promise<RecalculationOutcome> {
  const before = await tx.quotation.findUniqueOrThrow({
    where: { id: quotationId },
    select: { status: true, blendedRiskScore: true, currentApprovalLevel: true },
  });

  const calculation = await recalculateQuotation(quotationId, tx);

  const riskBefore = dec(before.blendedRiskScore);
  const riskAfter = calculation.risk.blendedRiskScore;
  const riskIncreased = riskAfter.greaterThan(riskBefore);
  const requiredLevel = calculation.approval.requiredLevel;

  let approvalInvalidated = false;
  let statusChangedTo: QuotationStatus | null = null;

  if (before.status === QuotationStatus.PENDING_APPROVAL) {
    if (!calculation.approval.approvalRequired) {
      // The revision brought the deal back inside policy.
      await supersedePendingRequests(quotationId, actorId, tx, 'Approval no longer required after revision.');
      await tx.quotation.update({
        where: { id: quotationId },
        data: { status: QuotationStatus.DRAFT, currentApprovalLevel: ApprovalLevel.NONE, approvalRequired: false },
      });
      statusChangedTo = QuotationStatus.DRAFT;

      await recordAudit(
        {
          userId: actorId,
          entityType: AuditEntity.QUOTATION,
          entityId: quotationId,
          action: 'APPROVAL_WITHDRAWN',
          oldValues: { riskScore: riskBefore, status: before.status },
          newValues: { riskScore: riskAfter, status: QuotationStatus.DRAFT },
          reason,
          ipAddress: ip,
        },
        tx,
      );
    } else if (LEVEL_RANK[requiredLevel] > LEVEL_RANK[before.currentApprovalLevel]) {
      // Risk grew past what the pending approver can authorise.
      await startApprovalWorkflow(
        quotationId,
        calculation.approval,
        actorId,
        ip,
        tx,
        `Approval level escalated after revision: ${reason}`,
      );
      approvalInvalidated = true;
      statusChangedTo = QuotationStatus.PENDING_APPROVAL;
    }
  } else if (LIVE_APPROVED_STATUSES.includes(before.status)) {
    const materialChange = calculation.approval.approvalRequired && riskIncreased;

    if (materialChange) {
      await startApprovalWorkflow(
        quotationId,
        calculation.approval,
        actorId,
        ip,
        tx,
        `Previous approval invalidated by a material change: ${reason}`,
      );
      approvalInvalidated = true;
      statusChangedTo = QuotationStatus.PENDING_APPROVAL;

      await recordAudit(
        {
          userId: actorId,
          entityType: AuditEntity.QUOTATION,
          entityId: quotationId,
          action: 'APPROVAL_INVALIDATED',
          oldValues: { riskScore: riskBefore, status: before.status },
          newValues: { riskScore: riskAfter, status: QuotationStatus.PENDING_APPROVAL, requiredLevel },
          reason,
          ipAddress: ip,
        },
        tx,
      );

      logger.info(
        { quotationId, riskBefore: riskBefore.toFixed(2), riskAfter: riskAfter.toFixed(2), requiredLevel },
        'approval invalidated by material change',
      );
    }
  }

  return { calculation, approvalInvalidated, statusChangedTo };
}

/**
 * Recalculates every open quotation for a customer.
 *
 * Called when a customer's tier changes: the tier drives the discount ceiling,
 * so every quotation still in flight for that customer must be re-governed
 * rather than left holding stale ceilings.
 */
export async function recalculateQuotationsForCustomer(customerId: string, actorId: string, ip: string | null) {
  const open = await prisma.quotation.findMany({
    where: {
      customerId,
      status: {
        in: [
          QuotationStatus.DRAFT,
          QuotationStatus.PENDING_APPROVAL,
          QuotationStatus.APPROVED,
          QuotationStatus.RETURNED_FOR_REVISION,
          QuotationStatus.SENT,
          QuotationStatus.UNDER_NEGOTIATION,
        ],
      },
    },
    select: { id: true },
  });

  const results = [];
  for (const q of open) {
    const outcome = await prisma.$transaction((tx) =>
      applyRecalculation(q.id, actorId, ip, 'Customer tier changed.', tx),
    );
    results.push({ quotationId: q.id, riskScore: outcome.calculation.risk.blendedRiskScore, approvalInvalidated: outcome.approvalInvalidated });
  }

  if (results.length > 0) {
    logger.info({ customerId, count: results.length }, 'recalculated open quotations after tier change');
  }

  return results;
}
