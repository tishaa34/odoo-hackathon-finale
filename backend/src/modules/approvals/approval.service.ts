import {
  ApprovalActionType,
  ApprovalLevel,
  ApprovalRequestStatus,
  QuotationStatus,
  RoleName,
} from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import { levelForRole, resolveApprovalPlan, type ApprovalPlan } from './approval-routing.service';

/** Roles that may act on a request at a given level. */
function approversForLevel(level: ApprovalLevel): RoleName[] {
  if (level === ApprovalLevel.FINANCE) return [RoleName.FINANCE, RoleName.ADMIN];
  return [RoleName.SALES_MANAGER, RoleName.ADMIN];
}

function assertCanAct(auth: Express.AuthContext, level: ApprovalLevel) {
  if (!approversForLevel(level).includes(auth.role)) {
    throw AppError.forbidden('Your role cannot act on this approval level.', {
      requiredLevel: level,
      actualRole: auth.role,
    });
  }
}

/**
 * Opens (or re-opens) the approval workflow for a quotation.
 *
 * Any request still pending from an earlier revision is superseded first, so a
 * quotation never has two live approval requests — a partial unique index
 * enforces the same rule in the database.
 */
export async function startApprovalWorkflow(
  quotationId: string,
  plan: ApprovalPlan,
  requestedById: string,
  ip: string | null,
  tx: TxClient,
  reason?: string,
) {
  await supersedePendingRequests(quotationId, requestedById, tx, reason ?? 'Superseded by a new approval cycle.');

  const firstStep = plan.chain[0];
  if (!firstStep) {
    throw AppError.internal('The matched approval rule has no configured chain step.');
  }

  const request = await tx.approvalRequest.create({
    data: {
      quotationId,
      approvalLevel: firstStep.level,
      stepOrder: firstStep.stepOrder,
      requestedById,
      status: ApprovalRequestStatus.PENDING,
      reason: reason ?? null,
    },
  });

  await tx.quotation.update({
    where: { id: quotationId },
    data: {
      status: QuotationStatus.PENDING_APPROVAL,
      approvalRequired: true,
      currentApprovalLevel: firstStep.level,
    },
  });

  await recordAudit(
    {
      userId: requestedById,
      entityType: AuditEntity.APPROVAL_REQUEST,
      entityId: request.id,
      action: 'APPROVAL_REQUESTED',
      newValues: {
        quotationId,
        level: firstStep.level,
        stepOrder: firstStep.stepOrder,
        riskScore: plan.riskScore,
        rule: plan.ruleName,
      },
      reason: reason ?? null,
      ipAddress: ip,
    },
    tx,
  );

  logger.info(
    { quotationId, level: firstStep.level, riskScore: plan.riskScore.toFixed(2), rule: plan.ruleName },
    'approval workflow started',
  );

  return request;
}

export async function supersedePendingRequests(
  quotationId: string,
  actorId: string | null,
  tx: TxClient,
  reason: string,
) {
  const pending = await tx.approvalRequest.findMany({
    where: { quotationId, status: ApprovalRequestStatus.PENDING },
  });

  for (const request of pending) {
    await tx.approvalRequest.update({
      where: { id: request.id },
      data: { status: ApprovalRequestStatus.RETURNED, resolvedAt: new Date(), reason },
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.APPROVAL_REQUEST,
        entityId: request.id,
        action: 'APPROVAL_SUPERSEDED',
        oldValues: request,
        reason,
        ipAddress: null,
      },
      tx,
    );
  }

  return pending.length;
}

/**
 * Advances the chain after a step is approved. If a later step exists, its
 * request is created; otherwise the quotation becomes APPROVED.
 */
async function advanceOrComplete(
  quotationId: string,
  resolvedStepOrder: number,
  actorId: string,
  ip: string | null,
  tx: TxClient,
) {
  const quotation = await tx.quotation.findUniqueOrThrow({ where: { id: quotationId } });
  const plan = await resolveApprovalPlan(quotation.blendedRiskScore, tx);

  const nextStep = plan.chain.find((s) => s.stepOrder > resolvedStepOrder && s.isRequired);

  if (nextStep) {
    const request = await tx.approvalRequest.create({
      data: {
        quotationId,
        approvalLevel: nextStep.level,
        stepOrder: nextStep.stepOrder,
        requestedById: actorId,
        status: ApprovalRequestStatus.PENDING,
      },
    });

    await tx.quotation.update({
      where: { id: quotationId },
      data: { status: QuotationStatus.PENDING_APPROVAL, currentApprovalLevel: nextStep.level },
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.APPROVAL_REQUEST,
        entityId: request.id,
        action: 'APPROVAL_ESCALATED',
        newValues: { quotationId, level: nextStep.level, stepOrder: nextStep.stepOrder },
        ipAddress: ip,
      },
      tx,
    );

    logger.info({ quotationId, level: nextStep.level }, 'approval escalated to next step');
    return { completed: false, nextLevel: nextStep.level };
  }

  await tx.quotation.update({
    where: { id: quotationId },
    data: { status: QuotationStatus.APPROVED, currentApprovalLevel: ApprovalLevel.NONE },
  });

  await recordAudit(
    { userId: actorId, entityType: AuditEntity.QUOTATION, entityId: quotationId, action: 'QUOTATION_APPROVED', ipAddress: ip },
    tx,
  );

  logger.info({ quotationId }, 'quotation fully approved');
  return { completed: true, nextLevel: null };
}

async function loadPendingRequest(id: string, tx: TxClient) {
  const request = await tx.approvalRequest.findUnique({ where: { id }, include: { quotation: true } });
  if (!request) throw AppError.notFound('Approval request', id);
  if (request.status !== ApprovalRequestStatus.PENDING) {
    throw AppError.conflict(ErrorCode.APPROVAL_ALREADY_RESOLVED, 'This approval request has already been resolved.', {
      status: request.status,
    });
  }
  return request;
}

export async function approve(id: string, auth: Express.AuthContext, reason: string | undefined, ip: string | null) {
  return prisma.$transaction(async (tx) => {
    const request = await loadPendingRequest(id, tx);
    assertCanAct(auth, request.approvalLevel);

    const updated = await tx.approvalRequest.update({
      where: { id },
      data: {
        status: ApprovalRequestStatus.APPROVED,
        resolvedAt: new Date(),
        resolvedById: auth.userId,
        reason: reason ?? null,
      },
    });

    await tx.approvalAction.create({
      data: { approvalRequestId: id, actorId: auth.userId, action: ApprovalActionType.APPROVE, reason: reason ?? null },
    });

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.APPROVAL_REQUEST,
        entityId: id,
        action: 'APPROVE',
        oldValues: request,
        newValues: updated,
        reason: reason ?? null,
        ipAddress: ip,
      },
      tx,
    );

    const outcome = await advanceOrComplete(request.quotationId, request.stepOrder, auth.userId, ip, tx);

    return { request: updated, ...outcome };
  });
}

export async function reject(id: string, auth: Express.AuthContext, reason: string, ip: string | null) {
  return prisma.$transaction(async (tx) => {
    const request = await loadPendingRequest(id, tx);
    assertCanAct(auth, request.approvalLevel);

    const updated = await tx.approvalRequest.update({
      where: { id },
      data: { status: ApprovalRequestStatus.REJECTED, resolvedAt: new Date(), resolvedById: auth.userId, reason },
    });

    await tx.approvalAction.create({
      data: { approvalRequestId: id, actorId: auth.userId, action: ApprovalActionType.REJECT, reason },
    });

    await tx.quotation.update({
      where: { id: request.quotationId },
      data: { status: QuotationStatus.REJECTED, currentApprovalLevel: ApprovalLevel.NONE },
    });

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.APPROVAL_REQUEST,
        entityId: id,
        action: 'REJECT',
        oldValues: request,
        newValues: updated,
        reason,
        ipAddress: ip,
      },
      tx,
    );

    logger.info({ quotationId: request.quotationId, approverId: auth.userId }, 'quotation rejected');
    return { request: updated, quotationStatus: QuotationStatus.REJECTED };
  });
}

export async function returnForRevision(
  id: string,
  auth: Express.AuthContext,
  reason: string,
  ip: string | null,
) {
  return prisma.$transaction(async (tx) => {
    const request = await loadPendingRequest(id, tx);
    assertCanAct(auth, request.approvalLevel);

    const updated = await tx.approvalRequest.update({
      where: { id },
      data: { status: ApprovalRequestStatus.RETURNED, resolvedAt: new Date(), resolvedById: auth.userId, reason },
    });

    await tx.approvalAction.create({
      data: { approvalRequestId: id, actorId: auth.userId, action: ApprovalActionType.RETURN_FOR_REVISION, reason },
    });

    await tx.quotation.update({
      where: { id: request.quotationId },
      data: { status: QuotationStatus.RETURNED_FOR_REVISION, currentApprovalLevel: ApprovalLevel.NONE },
    });

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.APPROVAL_REQUEST,
        entityId: id,
        action: 'RETURN_FOR_REVISION',
        oldValues: request,
        newValues: updated,
        reason,
        ipAddress: ip,
      },
      tx,
    );

    return { request: updated, quotationStatus: QuotationStatus.RETURNED_FOR_REVISION };
  });
}

// ------------------------------------------------------------------
// Reads
// ------------------------------------------------------------------

export interface ListApprovalsQuery {
  page: number;
  pageSize: number;
  status?: ApprovalRequestStatus;
  approvalLevel?: ApprovalLevel;
  quotationId?: string;
  mine?: boolean;
}

export async function listApprovals(query: ListApprovalsQuery, auth: Express.AuthContext) {
  // "mine" means requests this user's role is entitled to act on.
  const actionable =
    query.mine && auth.role !== RoleName.ADMIN
      ? { approvalLevel: levelForRole(auth.role), status: ApprovalRequestStatus.PENDING }
      : {};

  const where = {
    ...actionable,
    ...(query.status ? { status: query.status } : {}),
    ...(query.approvalLevel ? { approvalLevel: query.approvalLevel } : {}),
    ...(query.quotationId ? { quotationId: query.quotationId } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.approvalRequest.findMany({
      where,
      orderBy: { requestedAt: 'desc' },
      include: {
        quotation: {
          select: {
            id: true,
            quotationNumber: true,
            status: true,
            grandTotal: true,
            currency: true,
            blendedRiskScore: true,
            marginPercent: true,
            customer: { select: { id: true, name: true, companyName: true } },
            salesRep: { select: { id: true, name: true } },
          },
        },
        requestedBy: { select: { id: true, name: true } },
        resolvedBy: { select: { id: true, name: true } },
      },
      ...paginationArgs(query),
    }),
    prisma.approvalRequest.count({ where }),
  ]);

  return { items, total };
}

export async function getApproval(id: string) {
  const request = await prisma.approvalRequest.findUnique({
    where: { id },
    include: {
      quotation: {
        include: {
          customer: { select: { id: true, name: true, companyName: true, customerTier: { select: { name: true, code: true } } } },
          salesRep: { select: { id: true, name: true, email: true } },
          lines: {
            include: {
              product: { select: { id: true, name: true, sku: true, category: { select: { id: true, name: true } } } },
              productVariant: { select: { id: true, name: true, sku: true } },
            },
          },
        },
      },
      requestedBy: { select: { id: true, name: true, email: true } },
      resolvedBy: { select: { id: true, name: true, email: true } },
      actions: { include: { actor: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' } },
    },
  });
  if (!request) throw AppError.notFound('Approval request', id);
  return request;
}
