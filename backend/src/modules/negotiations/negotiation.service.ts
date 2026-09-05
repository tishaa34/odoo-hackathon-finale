import { NegotiationParty, NegotiationStatus, QuotationStatus } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import { applyRecalculation } from '../quotations/quotation-recalc.service';
import { confirmQuotation } from '../orders/order.service';
import type {
  CreateNegotiationInput,
  ResolveNegotiationInput,
  RespondToCounterInput,
} from './negotiation.schema';

/**
 * A thread is live while either side can still move on it. OPEN means the ball
 * is with us; COUNTERED means it is with the customer.
 */
const LIVE_STATUSES: NegotiationStatus[] = [NegotiationStatus.OPEN, NegotiationStatus.COUNTERED];

/** Statuses in which a customer may still negotiate. */
const NEGOTIABLE: QuotationStatus[] = [
  QuotationStatus.SENT,
  QuotationStatus.UNDER_NEGOTIATION,
  QuotationStatus.APPROVED,
];

/**
 * CUSTOMER-FACING STATUS
 * ======================
 *
 * Internal workflow states are not the customer's business, but hiding a
 * quotation entirely while it is being re-approved is worse: the customer
 * just negotiated on it and would watch it vanish.
 *
 * Internal states are therefore mapped to a neutral customer vocabulary.
 * PENDING_APPROVAL and RETURNED_FOR_REVISION both become UNDER_REVIEW, so the
 * customer knows their request is being considered without learning that an
 * approval chain exists, who is on it, or what triggered it.
 */
export const CustomerStatus = {
  OPEN: 'OPEN',
  UNDER_REVIEW: 'UNDER_REVIEW',
  UNDER_NEGOTIATION: 'UNDER_NEGOTIATION',
  CONFIRMED: 'CONFIRMED',
  EXPIRED: 'EXPIRED',
} as const;

export function customerFacingStatus(status: QuotationStatus): string {
  switch (status) {
    case QuotationStatus.SENT:
    case QuotationStatus.APPROVED:
      return CustomerStatus.OPEN;
    case QuotationStatus.PENDING_APPROVAL:
    case QuotationStatus.RETURNED_FOR_REVISION:
      return CustomerStatus.UNDER_REVIEW;
    case QuotationStatus.UNDER_NEGOTIATION:
      return CustomerStatus.UNDER_NEGOTIATION;
    case QuotationStatus.CONFIRMED:
      return CustomerStatus.CONFIRMED;
    default:
      return CustomerStatus.EXPIRED;
  }
}

/** Statuses a customer is entitled to see at all. */
const CUSTOMER_VISIBLE_STATUSES: QuotationStatus[] = [
  QuotationStatus.SENT,
  QuotationStatus.APPROVED,
  QuotationStatus.UNDER_NEGOTIATION,
  QuotationStatus.PENDING_APPROVAL,
  QuotationStatus.RETURNED_FOR_REVISION,
  QuotationStatus.CONFIRMED,
  QuotationStatus.EXPIRED,
];

/**
 * Loads a quotation on behalf of a customer, scoped to that customer.
 *
 * This is the isolation boundary: the query filters on customerId, so a
 * customer asking for someone else's quotation gets a 404 rather than a
 * permission error — the existence of other customers' data is not disclosed.
 */
export async function getQuotationForCustomer(quotationId: string, customerId: string) {
  const quotation = await prisma.quotation.findFirst({
    where: { id: quotationId, customerId, status: { in: CUSTOMER_VISIBLE_STATUSES } },
    include: {
      lines: {
        orderBy: { createdAt: 'asc' },
        include: {
          product: { select: { id: true, name: true, sku: true, unit: true } },
          productVariant: { select: { id: true, name: true, sku: true } },
        },
      },
      negotiationRequests: {
        orderBy: { createdAt: 'desc' },
        include: { comments: { orderBy: { createdAt: 'asc' } } },
      },
      customer: { select: { id: true, name: true, companyName: true, email: true } },
    },
  });

  if (!quotation) throw AppError.notFound('Quotation', quotationId);

  return toCustomerView(quotation);
}

/**
 * CUSTOMER-FACING PROJECTION
 * ==========================
 *
 * Internal discount governance is confidential. The customer sees prices,
 * discounts and totals — never the ceiling that governs them, the excess over
 * that ceiling, the blended risk score, the approval state, cost prices or
 * margin. Leaking any of those would hand the customer our negotiating
 * position and our cost base.
 *
 * The projection is a positive allow-list: fields are copied in explicitly, so
 * a column added to the model later cannot leak by default.
 */
function toCustomerView(quotation: {
  id: string;
  quotationNumber: string;
  status: QuotationStatus;
  currency: string;
  subtotal: unknown;
  totalDiscount: unknown;
  taxTotal: unknown;
  grandTotal: unknown;
  validUntil: Date | null;
  sentAt: Date | null;
  confirmedAt: Date | null;
  createdAt: Date;
  customer: { id: string; name: string; companyName: string | null; email: string };
  lines: Array<Record<string, unknown>>;
  negotiationRequests: Array<Record<string, unknown>>;
}) {
  return {
    id: quotation.id,
    quotationNumber: quotation.quotationNumber,
    status: customerFacingStatus(quotation.status),
    currency: quotation.currency,
    subtotal: quotation.subtotal,
    totalDiscount: quotation.totalDiscount,
    taxTotal: quotation.taxTotal,
    grandTotal: quotation.grandTotal,
    validUntil: quotation.validUntil,
    sentAt: quotation.sentAt,
    confirmedAt: quotation.confirmedAt,
    createdAt: quotation.createdAt,
    customer: quotation.customer,
    lines: quotation.lines.map((line) => ({
      id: line.id,
      product: line.product,
      productVariant: line.productVariant,
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discountPercent: line.discountPercent,
      discountAmount: line.discountAmount,
      netUnitPrice: line.netUnitPrice,
      lineSubtotal: line.lineSubtotal,
      taxRate: line.taxRate,
      taxAmount: line.taxAmount,
      lineTotal: line.lineTotal,
      // Deliberately omitted: costPrice, marginAmount, marginPercent,
      // effectiveDiscountCeiling, discountExcessPercent.
    })),
    negotiations: quotation.negotiationRequests.map((n) => ({
      id: n.id,
      quotationLineId: n.quotationLineId,
      requestedDiscountPercent: n.requestedDiscountPercent,
      requestedQuantity: n.requestedQuantity,
      message: n.message,
      status: n.status,
      createdAt: n.createdAt,
      resolvedAt: n.resolvedAt,
      // The counter-offer itself is customer-facing: it is the thing they are
      // being asked to accept. Who authored it internally is not.
      counterDiscountPercent: n.counterDiscountPercent,
      counterQuantity: n.counterQuantity,
      counterMessage: n.counterMessage,
      counteredAt: n.counteredAt,
      lastActor: n.lastActor,
      roundCount: n.roundCount,
      comments: n.comments,
    })),
    // Deliberately omitted: blendedRiskScore, approvalRequired,
    // currentApprovalLevel, marginAmount, marginPercent, salesRep internals.
  };
}

export async function listQuotationsForCustomer(customerId: string, query: { page: number; pageSize: number }) {
  // A customer never sees drafts, cancelled or internally rejected quotations.
  const where = { customerId, status: { in: CUSTOMER_VISIBLE_STATUSES } };

  const [items, total] = await Promise.all([
    prisma.quotation.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        quotationNumber: true,
        status: true,
        currency: true,
        grandTotal: true,
        validUntil: true,
        sentAt: true,
        createdAt: true,
      },
      ...paginationArgs(query),
    }),
    prisma.quotation.count({ where }),
  ]);

  return { items: items.map((q) => ({ ...q, status: customerFacingStatus(q.status) })), total };
}

/**
 * Records a customer's negotiation request.
 *
 * The request is a REQUEST: it records what the customer asked for and does
 * not change the quotation. Only an internal user accepting it applies the
 * terms, which is what re-triggers pricing, risk and approval.
 */
export async function createNegotiation(
  quotationId: string,
  customerId: string,
  input: CreateNegotiationInput,
  ip: string | null,
) {
  const quotation = await prisma.quotation.findFirst({ where: { id: quotationId, customerId }, include: { lines: true } });
  if (!quotation) throw AppError.notFound('Quotation', quotationId);

  if (!NEGOTIABLE.includes(quotation.status)) {
    throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'This quotation is not open for negotiation.', {
      status: quotation.status,
    });
  }

  if (input.quotationLineId && !quotation.lines.some((l) => l.id === input.quotationLineId)) {
    throw AppError.validation('The referenced line does not belong to this quotation.');
  }

  return prisma.$transaction(async (tx) => {
    // An earlier open request on the same line is superseded, so the thread
    // always has one live ask.
    if (input.quotationLineId) {
      await tx.negotiationRequest.updateMany({
        where: {
          quotationId,
          quotationLineId: input.quotationLineId,
          status: { in: LIVE_STATUSES },
        },
        data: { status: NegotiationStatus.SUPERSEDED, resolvedAt: new Date() },
      });
    }

    const request = await tx.negotiationRequest.create({
      data: {
        quotationId,
        customerId,
        quotationLineId: input.quotationLineId ?? null,
        requestedDiscountPercent: input.requestedDiscountPercent ?? null,
        requestedQuantity: input.requestedQuantity ?? null,
        message: input.message ?? null,
        status: NegotiationStatus.OPEN,
        lastActor: NegotiationParty.CUSTOMER,
      },
    });

    if (quotation.status !== QuotationStatus.UNDER_NEGOTIATION) {
      await tx.quotation.update({ where: { id: quotationId }, data: { status: QuotationStatus.UNDER_NEGOTIATION } });
    }

    await recordAudit(
      {
        // No internal user acts here; the actor is the customer, recorded on
        // the entity rather than as a staff user id.
        userId: null,
        entityType: AuditEntity.NEGOTIATION_REQUEST,
        entityId: request.id,
        action: 'CUSTOMER_NEGOTIATION_OPENED',
        newValues: {
          quotationId,
          customerId,
          requestedDiscountPercent: input.requestedDiscountPercent ?? null,
          requestedQuantity: input.requestedQuantity ?? null,
        },
        reason: input.message ?? null,
        ipAddress: ip,
      },
      tx,
    );

    logger.info({ quotationId, negotiationId: request.id, customerId }, 'customer opened a negotiation');
    return request;
  });
}

export async function addComment(
  negotiationId: string,
  message: string,
  author: { userId?: string; customerId?: string },
  ip: string | null,
) {
  const negotiation = await prisma.negotiationRequest.findUnique({ where: { id: negotiationId } });
  if (!negotiation) throw AppError.notFound('Negotiation request', negotiationId);

  // A customer may only comment on their own thread.
  if (author.customerId && negotiation.customerId !== author.customerId) {
    throw AppError.notFound('Negotiation request', negotiationId);
  }

  const comment = await prisma.negotiationComment.create({
    data: {
      negotiationRequestId: negotiationId,
      userId: author.userId ?? null,
      customerId: author.customerId ?? null,
      message,
    },
  });

  await recordAudit({
    userId: author.userId ?? null,
    entityType: AuditEntity.NEGOTIATION_REQUEST,
    entityId: negotiationId,
    action: author.customerId ? 'CUSTOMER_COMMENT' : 'INTERNAL_COMMENT',
    newValues: { commentId: comment.id },
    ipAddress: ip,
  });

  return comment;
}

/**
 * Resolves a negotiation.
 *
 * Accepting applies the requested (or countered) terms and recalculates the
 * quotation. That recalculation is what re-derives margin and blended risk and,
 * when the new terms push risk past policy, automatically re-enters the
 * approval workflow — a customer cannot negotiate their way past governance.
 */
export async function resolveNegotiation(
  negotiationId: string,
  input: ResolveNegotiationInput,
  auth: Express.AuthContext,
  ip: string | null,
) {
  return prisma.$transaction(async (tx) => {
    const negotiation = await tx.negotiationRequest.findUnique({
      where: { id: negotiationId },
      include: { quotation: true },
    });
    if (!negotiation) throw AppError.notFound('Negotiation request', negotiationId);

    if (!LIVE_STATUSES.includes(negotiation.status)) {
      throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'This negotiation has already been resolved.', {
        status: negotiation.status,
      });
    }

    // --- COUNTER: put a different offer back to the customer ------------
    if (input.action === 'COUNTER') {
      const countered = await tx.negotiationRequest.update({
        where: { id: negotiationId },
        data: {
          status: NegotiationStatus.COUNTERED,
          counterDiscountPercent: input.counterDiscountPercent ?? null,
          counterQuantity: input.counterQuantity ?? null,
          counterMessage: input.counterMessage ?? input.reason ?? null,
          counteredAt: new Date(),
          counteredById: auth.userId,
          lastActor: NegotiationParty.INTERNAL,
          roundCount: negotiation.roundCount + 1,
        },
      });

      // Deliberately no recalculation: a counter changes nothing on the
      // quotation until the customer accepts it, so margin, blended risk and
      // the approval requirement stay exactly as they were.
      await recordAudit(
        {
          userId: auth.userId,
          entityType: AuditEntity.NEGOTIATION_REQUEST,
          entityId: negotiationId,
          action: 'NEGOTIATION_COUNTERED',
          oldValues: negotiation,
          newValues: {
            counterDiscountPercent: input.counterDiscountPercent ?? null,
            counterQuantity: input.counterQuantity ?? null,
            round: countered.roundCount,
          },
          reason: input.counterMessage ?? input.reason ?? null,
          ipAddress: ip,
        },
        tx,
      );

      logger.info(
        { negotiationId, quotationId: negotiation.quotationId, round: countered.roundCount },
        'internal counter-offer sent to customer',
      );

      return { negotiation: countered, applied: false, recalculation: null };
    }

    if (input.action === 'REJECT') {
      const updated = await tx.negotiationRequest.update({
        where: { id: negotiationId },
        data: { status: NegotiationStatus.REJECTED, resolvedAt: new Date() },
      });

      await recordAudit(
        {
          userId: auth.userId,
          entityType: AuditEntity.NEGOTIATION_REQUEST,
          entityId: negotiationId,
          action: 'NEGOTIATION_REJECTED',
          oldValues: negotiation,
          newValues: updated,
          reason: input.reason ?? null,
          ipAddress: ip,
        },
        tx,
      );

      return { negotiation: updated, applied: false, recalculation: null };
    }

    // ACCEPT: apply the agreed terms to the line. The discount named on this
    // call wins; failing that, whatever the standing counter-offer proposed;
    // failing that, what the customer originally asked for.
    const appliedDiscount =
      input.counterDiscountPercent ?? negotiation.counterDiscountPercent ?? negotiation.requestedDiscountPercent;
    const appliedQuantity = negotiation.counterQuantity ?? negotiation.requestedQuantity;

    if (negotiation.quotationLineId && (appliedDiscount != null || appliedQuantity != null)) {
      await tx.quotationLine.update({
        where: { id: negotiation.quotationLineId },
        data: {
          ...(appliedDiscount != null ? { discountPercent: appliedDiscount } : {}),
          ...(appliedQuantity != null ? { quantity: appliedQuantity } : {}),
        },
      });
    }

    const outcome = await applyRecalculation(
      negotiation.quotationId,
      auth.userId,
      ip,
      'Customer negotiation accepted.',
      tx,
    );

    const updated = await tx.negotiationRequest.update({
      where: { id: negotiationId },
      data: { status: NegotiationStatus.ACCEPTED, resolvedAt: new Date(), lastActor: NegotiationParty.INTERNAL },
    });

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.NEGOTIATION_REQUEST,
        entityId: negotiationId,
        action: 'NEGOTIATION_ACCEPTED',
        oldValues: negotiation,
        newValues: {
          appliedDiscountPercent: appliedDiscount,
          appliedQuantity,
          riskScore: outcome.calculation.risk.blendedRiskScore,
          approvalInvalidated: outcome.approvalInvalidated,
        },
        reason: input.reason ?? null,
        ipAddress: ip,
      },
      tx,
    );

    logger.info(
      {
        negotiationId,
        quotationId: negotiation.quotationId,
        riskScore: outcome.calculation.risk.blendedRiskScore.toFixed(2),
        approvalInvalidated: outcome.approvalInvalidated,
      },
      'negotiation accepted and quotation recalculated',
    );

    return {
      negotiation: updated,
      applied: true,
      recalculation: {
        risk: outcome.calculation.risk,
        approval: outcome.calculation.approval,
        totals: outcome.calculation.totals,
        approvalInvalidated: outcome.approvalInvalidated,
        statusChangedTo: outcome.statusChangedTo,
      },
    };
  });
}

/**
 * The customer's answer to an internal counter-offer.
 *
 * Accepting applies the countered terms through the same recalculation path an
 * internal acceptance uses, so governance is identical whichever side says yes:
 * if the agreed discount now exceeds policy, the quotation goes back into
 * approval before it can be confirmed.
 *
 * Countering does NOT touch the quotation. It records a fresh ask and hands the
 * thread back to us, which is what allows the exchange to run for as many
 * rounds as the deal needs.
 */
export async function respondToCounter(
  negotiationId: string,
  customerId: string,
  input: RespondToCounterInput,
  ip: string | null,
) {
  return prisma.$transaction(async (tx) => {
    // Scoped by customerId: another customer's thread reads as absent.
    const negotiation = await tx.negotiationRequest.findFirst({
      where: { id: negotiationId, customerId },
      include: { quotation: true },
    });
    if (!negotiation) throw AppError.notFound('Negotiation request', negotiationId);

    if (negotiation.status !== NegotiationStatus.COUNTERED) {
      throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'There is no counter-offer awaiting your response.', {
        status: negotiation.status,
      });
    }

    if (input.action === 'COUNTER') {
      const updated = await tx.negotiationRequest.update({
        where: { id: negotiationId },
        data: {
          status: NegotiationStatus.OPEN,
          requestedDiscountPercent: input.requestedDiscountPercent ?? negotiation.requestedDiscountPercent,
          requestedQuantity: input.requestedQuantity ?? negotiation.requestedQuantity,
          message: input.message ?? negotiation.message,
          lastActor: NegotiationParty.CUSTOMER,
          roundCount: negotiation.roundCount + 1,
        },
      });

      if (negotiation.quotation.status !== QuotationStatus.UNDER_NEGOTIATION) {
        await tx.quotation.update({
          where: { id: negotiation.quotationId },
          data: { status: QuotationStatus.UNDER_NEGOTIATION },
        });
      }

      await recordAudit(
        {
          userId: null,
          entityType: AuditEntity.NEGOTIATION_REQUEST,
          entityId: negotiationId,
          action: 'CUSTOMER_COUNTERED',
          oldValues: negotiation,
          newValues: {
            requestedDiscountPercent: updated.requestedDiscountPercent,
            requestedQuantity: updated.requestedQuantity,
            round: updated.roundCount,
          },
          reason: input.message ?? null,
          ipAddress: ip,
        },
        tx,
      );

      return { negotiation: updated, applied: false, recalculation: null };
    }

    if (input.action === 'REJECT') {
      const updated = await tx.negotiationRequest.update({
        where: { id: negotiationId },
        data: { status: NegotiationStatus.REJECTED, resolvedAt: new Date(), lastActor: NegotiationParty.CUSTOMER },
      });

      await recordAudit(
        {
          userId: null,
          entityType: AuditEntity.NEGOTIATION_REQUEST,
          entityId: negotiationId,
          action: 'CUSTOMER_REJECTED_COUNTER',
          oldValues: negotiation,
          newValues: updated,
          reason: input.message ?? null,
          ipAddress: ip,
        },
        tx,
      );

      return { negotiation: updated, applied: false, recalculation: null };
    }

    // ACCEPT — the countered terms become the quotation's terms.
    if (negotiation.quotationLineId) {
      await tx.quotationLine.update({
        where: { id: negotiation.quotationLineId },
        data: {
          ...(negotiation.counterDiscountPercent != null
            ? { discountPercent: negotiation.counterDiscountPercent }
            : {}),
          ...(negotiation.counterQuantity != null ? { quantity: negotiation.counterQuantity } : {}),
        },
      });
    }

    // The quotation's own sales rep is recorded as the actor: the recalculation
    // is an internal event, and the audit entry above records that the customer
    // is what triggered it.
    const outcome = await applyRecalculation(
      negotiation.quotationId,
      negotiation.quotation.salesRepId,
      ip,
      'Customer accepted the counter-offer.',
      tx,
    );

    const updated = await tx.negotiationRequest.update({
      where: { id: negotiationId },
      data: { status: NegotiationStatus.ACCEPTED, resolvedAt: new Date(), lastActor: NegotiationParty.CUSTOMER },
    });

    await recordAudit(
      {
        userId: null,
        entityType: AuditEntity.NEGOTIATION_REQUEST,
        entityId: negotiationId,
        action: 'CUSTOMER_ACCEPTED_COUNTER',
        oldValues: negotiation,
        newValues: {
          appliedDiscountPercent: negotiation.counterDiscountPercent,
          appliedQuantity: negotiation.counterQuantity,
          riskScore: outcome.calculation.risk.blendedRiskScore,
          approvalInvalidated: outcome.approvalInvalidated,
        },
        reason: input.message ?? null,
        ipAddress: ip,
      },
      tx,
    );

    logger.info(
      { negotiationId, quotationId: negotiation.quotationId, approvalInvalidated: outcome.approvalInvalidated },
      'customer accepted the internal counter-offer',
    );

    return {
      negotiation: updated,
      applied: true,
      recalculation: {
        approvalInvalidated: outcome.approvalInvalidated,
        statusChangedTo: outcome.statusChangedTo,
      },
    };
  });
}

export async function listNegotiations(query: {
  page: number;
  pageSize: number;
  quotationId?: string;
  customerId?: string;
  status?: NegotiationStatus;
}) {
  const where = {
    ...(query.quotationId ? { quotationId: query.quotationId } : {}),
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.status ? { status: query.status } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.negotiationRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        quotation: { select: { id: true, quotationNumber: true, status: true, blendedRiskScore: true } },
        customer: { select: { id: true, name: true, companyName: true } },
        counteredBy: { select: { id: true, name: true } },
        quotationLine: { select: { id: true, product: { select: { id: true, name: true, sku: true } } } },
        comments: { orderBy: { createdAt: 'asc' } },
      },
      ...paginationArgs(query),
    }),
    prisma.negotiationRequest.count({ where }),
  ]);

  return { items, total };
}

/**
 * Customer confirmation of a quotation from the portal.
 *
 * This is the point the customer commits, so it produces a real order,
 * invoice, subscriptions and stock allocation — not a flag. Governance still
 * comes first: a quotation whose renegotiated terms pushed it back into
 * approval cannot be confirmed until that approval completes.
 *
 * The order is attributed to the quotation's own sales rep, with the audit
 * trail recording that the customer initiated it.
 */
export async function confirmByCustomer(quotationId: string, customerId: string, ip: string | null) {
  const quotation = await prisma.quotation.findFirst({
    where: { id: quotationId, customerId },
    include: { salesRep: { include: { role: true } } },
  });
  if (!quotation) throw AppError.notFound('Quotation', quotationId);

  if (quotation.status === QuotationStatus.PENDING_APPROVAL) {
    throw AppError.conflict(
      ErrorCode.APPROVAL_REQUIRED,
      'The revised terms are being reviewed internally. You will be notified once the quotation is ready to confirm.',
      { status: quotation.status },
    );
  }

  const confirmable: QuotationStatus[] = [QuotationStatus.APPROVED, QuotationStatus.SENT];
  if (!confirmable.includes(quotation.status)) {
    throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'This quotation cannot be confirmed at the moment.', {
      status: quotation.status,
    });
  }

  const open = await prisma.negotiationRequest.count({
    where: { quotationId, status: { in: LIVE_STATUSES } },
  });
  if (open > 0) {
    throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'There are still open negotiation requests on this quotation.', {
      openNegotiations: open,
    });
  }

  await recordAudit({
    userId: null,
    entityType: AuditEntity.QUOTATION,
    entityId: quotationId,
    action: 'CUSTOMER_CONFIRMED',
    newValues: { customerId },
    ipAddress: ip,
  });

  const result = await confirmQuotation(
    quotationId,
    { userId: quotation.salesRepId, role: quotation.salesRep.role.name },
    ip,
  );

  logger.info({ quotationId, customerId, orderId: result.order.id }, 'customer confirmed quotation from portal');

  // The customer sees their order reference and what they owe, not internal
  // fulfillment or margin detail.
  return {
    quotationId,
    confirmed: true,
    order: {
      id: result.order.id,
      orderNumber: result.order.orderNumber,
      total: result.order.total,
      currency: result.order.currency,
      confirmedAt: result.order.confirmedAt,
    },
    invoiceId: result.invoiceId,
  };
}
