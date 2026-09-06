import { BillingType, ProductType, QuotationStatus, RoleName } from '@prisma/client';
import { prisma, type TxClient } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { logger } from '../../config/logger';
import { paginationArgs } from '../../common/validators/common.schema';
import { nextDocumentNumber } from '../../common/utils/document-number';
import { ConfigKey, getConfigNumber } from '../../config/system-config.service';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import { applyRecalculation } from './quotation-recalc.service';
import { startApprovalWorkflow } from '../approvals/approval.service';
import type {
  CreateQuotationInput,
  ListQuotationsInput,
  QuotationLineInput,
  UpdateQuotationInput,
  UpdateQuotationLineInput,
} from './quotation.schema';

/** Statuses in which commercial terms may still be edited. */
const EDITABLE_STATUSES: QuotationStatus[] = [
  QuotationStatus.DRAFT,
  QuotationStatus.RETURNED_FOR_REVISION,
  QuotationStatus.PENDING_APPROVAL,
  QuotationStatus.APPROVED,
  QuotationStatus.SENT,
  QuotationStatus.UNDER_NEGOTIATION,
];

/** Statuses that are terminal for editing purposes. */
const LOCKED_STATUSES: QuotationStatus[] = [
  QuotationStatus.CONFIRMED,
  QuotationStatus.CANCELLED,
  QuotationStatus.EXPIRED,
  QuotationStatus.REJECTED,
];

const quotationInclude = {
  customer: {
    select: {
      id: true,
      name: true,
      email: true,
      companyName: true,
      customerTier: { select: { id: true, name: true, code: true } },
    },
  },
  salesRep: { select: { id: true, name: true, email: true } },
  salesTeam: { select: { id: true, name: true } },
  lines: {
    orderBy: { createdAt: 'asc' as const },
    include: {
      product: {
        select: {
          id: true,
          name: true,
          sku: true,
          productType: true,
          unit: true,
          category: { select: { id: true, name: true } },
        },
      },
      productVariant: { select: { id: true, name: true, sku: true } },
      subscriptionPlan: { select: { id: true, name: true, code: true, billingInterval: true, billingIntervalCount: true } },
    },
  },
} as const;

function assertEditable(quotation: { status: QuotationStatus; quotationNumber: string }) {
  if (LOCKED_STATUSES.includes(quotation.status)) {
    throw AppError.conflict(
      ErrorCode.INVALID_STATE_TRANSITION,
      `Quotation ${quotation.quotationNumber} can no longer be edited in status ${quotation.status}.`,
      { status: quotation.status },
    );
  }
  if (!EDITABLE_STATUSES.includes(quotation.status)) {
    throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'This quotation cannot be edited in its current status.', {
      status: quotation.status,
    });
  }
}

/** A rep may only touch their own quotations; managers and above see all. */
function assertOwnership(quotation: { salesRepId: string }, auth: Express.AuthContext) {
  if (auth.role === RoleName.SALES_REP && quotation.salesRepId !== auth.userId) {
    throw AppError.forbidden('This quotation belongs to another sales representative.');
  }
}

/** A RECURRING or HYBRID product bills as a subscription line. */
function billingTypeForProduct(productType: ProductType): BillingType {
  return productType === ProductType.ONE_TIME ? BillingType.ONE_TIME : BillingType.RECURRING;
}

async function resolveLineMetadata(input: QuotationLineInput, tx: TxClient) {
  const product = await tx.product.findUnique({ where: { id: input.productId } });
  if (!product) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified product does not exist.');
  if (!product.isActive) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified product is inactive.');

  const billingType = billingTypeForProduct(product.productType);

  let subscriptionPlanId = input.subscriptionPlanId ?? null;

  if (billingType === BillingType.RECURRING) {
    const mappings = await tx.productSubscriptionPlan.findMany({
      where: { productId: product.id },
      include: { subscriptionPlan: true },
    });

    if (subscriptionPlanId) {
      if (!mappings.some((m) => m.subscriptionPlanId === subscriptionPlanId)) {
        throw AppError.validation('The selected subscription plan is not available for this product.');
      }
    } else {
      const active = mappings.filter((m) => m.subscriptionPlan.isActive);
      if (active.length === 0) {
        throw AppError.validation('This recurring product has no subscription plan configured.', {
          productSku: product.sku,
        });
      }
      // Default to the shortest billing cycle so a missing choice never
      // silently commits the customer to a longer term.
      subscriptionPlanId = active.sort((a, b) => a.subscriptionPlan.billingIntervalCount - b.subscriptionPlan.billingIntervalCount)[0]!.subscriptionPlanId;
    }
  } else {
    subscriptionPlanId = null;
  }

  return { product, billingType, subscriptionPlanId };
}

// ------------------------------------------------------------------
// Reads
// ------------------------------------------------------------------

/**
 * QUOTATION VISIBILITY
 * ====================
 *
 * Two independent rules, applied together:
 *
 *   Ownership — a rep sees their own quotations. Everyone holding
 *   quotation:read_all (manager, finance, operations, admin) sees the book.
 *
 *   Drafts — a draft is unfinished work, not a commercial position. Only the
 *   author's own role and ADMIN see drafts; a manager reviewing the pipeline,
 *   finance forecasting revenue, or operations planning stock must not be
 *   reading half-built numbers that the rep has not committed to. Note this is
 *   a filter, not a permission: the manager still holds quotation:read_all and
 *   sees everything from PENDING_APPROVAL onwards.
 */
const DRAFT_VISIBLE_TO: RoleName[] = [RoleName.ADMIN, RoleName.SALES_REP];

export function canSeeDrafts(auth: Express.AuthContext) {
  return DRAFT_VISIBLE_TO.includes(auth.role);
}

function scopeForRole(auth: Express.AuthContext) {
  const draftScope = canSeeDrafts(auth) ? {} : { status: { not: QuotationStatus.DRAFT } };
  const ownership =
    auth.permissions.includes('quotation:read_all') || auth.role !== RoleName.SALES_REP
      ? {}
      : { salesRepId: auth.userId };
  return { ...draftScope, ...ownership };
}

export async function listQuotations(query: ListQuotationsInput, auth: Express.AuthContext) {
  const scope = scopeForRole(auth);

  // A caller asking explicitly for DRAFT gets nothing rather than everything:
  // the requested status is intersected with the scope, never substituted for
  // it, so `?status=DRAFT` cannot be used to step around the draft rule.
  const statusFilter =
    query.status && 'status' in scope
      ? { status: query.status === QuotationStatus.DRAFT ? { in: [] as QuotationStatus[] } : query.status }
      : query.status
        ? { status: query.status }
        : {};

  const where = {
    ...scope,
    ...statusFilter,
    ...(query.customerId ? { customerId: query.customerId } : {}),
    ...(query.salesRepId ? { salesRepId: query.salesRepId } : {}),
    ...(query.salesTeamId ? { salesTeamId: query.salesTeamId } : {}),
    ...(query.approvalRequired === undefined ? {} : { approvalRequired: query.approvalRequired }),
    ...(query.dateFrom || query.dateTo
      ? { createdAt: { ...(query.dateFrom ? { gte: query.dateFrom } : {}), ...(query.dateTo ? { lte: query.dateTo } : {}) } }
      : {}),
    ...(query.search
      ? {
          OR: [
            { quotationNumber: { contains: query.search, mode: 'insensitive' as const } },
            { customer: { name: { contains: query.search, mode: 'insensitive' as const } } },
            { customer: { companyName: { contains: query.search, mode: 'insensitive' as const } } },
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.quotation.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        customer: { select: { id: true, name: true, companyName: true } },
        salesRep: { select: { id: true, name: true } },
        _count: { select: { lines: true } },
        dealHealth: { select: { healthStatus: true, healthScore: true } },
      },
      ...paginationArgs(query),
    }),
    prisma.quotation.count({ where }),
  ]);

  return { items, total };
}

export async function getQuotation(id: string, auth: Express.AuthContext) {
  const quotation = await prisma.quotation.findUnique({
    where: { id },
    include: {
      ...quotationInclude,
      approvalRequests: {
        orderBy: { requestedAt: 'desc' },
        include: {
          requestedBy: { select: { id: true, name: true } },
          resolvedBy: { select: { id: true, name: true } },
          actions: { include: { actor: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' } },
        },
      },
      negotiationRequests: {
        orderBy: { createdAt: 'desc' },
        include: { comments: { orderBy: { createdAt: 'asc' } } },
      },
      dealHealth: true,
      anomalyAlerts: { where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] } }, orderBy: { createdAt: 'desc' } },
      order: { select: { id: true, orderNumber: true, status: true } },
    },
  });

  if (!quotation) throw AppError.notFound('Quotation', id);
  if (!auth.permissions.includes('quotation:read_all')) assertOwnership(quotation, auth);

  // A draft the caller may not see reads as absent rather than forbidden; the
  // existence of another rep's unfinished work is not theirs to learn.
  if (quotation.status === QuotationStatus.DRAFT && !canSeeDrafts(auth)) {
    throw AppError.notFound('Quotation', id);
  }

  return quotation;
}

// ------------------------------------------------------------------
// Writes
// ------------------------------------------------------------------

export async function createQuotation(input: CreateQuotationInput, auth: Express.AuthContext, ip: string | null) {
  const customer = await prisma.customer.findUnique({ where: { id: input.customerId } });
  if (!customer) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified customer does not exist.');
  if (!customer.isActive) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified customer is inactive.');

  // A rep can only raise quotations in their own name.
  const salesRepId =
    auth.role === RoleName.SALES_REP ? auth.userId : input.salesRepId ?? auth.userId;

  const salesRep = await prisma.user.findUnique({ where: { id: salesRepId } });
  if (!salesRep) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified sales rep does not exist.');

  const validityDays = await getConfigNumber(ConfigKey.QUOTATION_VALIDITY_DAYS);
  const validUntil =
    input.validUntil ?? new Date(Date.now() + Number(validityDays.toFixed(0)) * 24 * 60 * 60 * 1000);

  return prisma.$transaction(async (tx) => {
    const quotationNumber = await nextDocumentNumber(tx, 'QUOTATION');

    const quotation = await tx.quotation.create({
      data: {
        quotationNumber,
        customerId: input.customerId,
        salesRepId,
        salesTeamId: salesRep.salesTeamId,
        currency: input.currency,
        validUntil,
        status: QuotationStatus.DRAFT,
      },
    });

    for (const line of input.lines) {
      const meta = await resolveLineMetadata(line, tx);
      await tx.quotationLine.create({
        data: {
          quotationId: quotation.id,
          productId: line.productId,
          productVariantId: line.productVariantId ?? null,
          description: line.description ?? meta.product.name,
          quantity: line.quantity,
          discountPercent: line.discountPercent,
          billingType: meta.billingType,
          subscriptionPlanId: meta.subscriptionPlanId,
          // Monetary fields are placeholders; the calculator sets the real
          // values before this transaction commits.
          unitPrice: 0,
        },
      });
    }

    await applyRecalculation(quotation.id, auth.userId, ip, 'Quotation created.', tx);

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.QUOTATION,
        entityId: quotation.id,
        action: 'CREATE',
        newValues: { quotationNumber, customerId: input.customerId, lineCount: input.lines.length },
        ipAddress: ip,
      },
      tx,
    );

    logger.info({ quotationId: quotation.id, quotationNumber }, 'quotation created');

    return tx.quotation.findUniqueOrThrow({ where: { id: quotation.id }, include: quotationInclude });
  });
}

export async function updateQuotation(
  id: string,
  input: UpdateQuotationInput,
  auth: Express.AuthContext,
  ip: string | null,
) {
  const existing = await prisma.quotation.findUnique({ where: { id } });
  if (!existing) throw AppError.notFound('Quotation', id);
  assertOwnership(existing, auth);
  assertEditable(existing);

  if (input.customerId) {
    const customer = await prisma.customer.findUnique({ where: { id: input.customerId } });
    if (!customer) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified customer does not exist.');
  }

  return prisma.$transaction(async (tx) => {
    await tx.quotation.update({ where: { id }, data: input });

    // A customer change can change the tier, and therefore every ceiling on
    // the quotation, so a full recalculation is mandatory.
    const outcome = await applyRecalculation(
      id,
      auth.userId,
      ip,
      input.customerId ? 'Quotation customer changed.' : 'Quotation header updated.',
      tx,
    );

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.QUOTATION,
        entityId: id,
        action: 'UPDATE',
        oldValues: existing,
        newValues: input,
        ipAddress: ip,
      },
      tx,
    );

    const quotation = await tx.quotation.findUniqueOrThrow({ where: { id }, include: quotationInclude });
    return { quotation, approvalInvalidated: outcome.approvalInvalidated };
  });
}

export async function addQuotationLine(
  quotationId: string,
  input: QuotationLineInput,
  auth: Express.AuthContext,
  ip: string | null,
) {
  const quotation = await prisma.quotation.findUnique({ where: { id: quotationId } });
  if (!quotation) throw AppError.notFound('Quotation', quotationId);
  assertOwnership(quotation, auth);
  assertEditable(quotation);

  return prisma.$transaction(async (tx) => {
    const meta = await resolveLineMetadata(input, tx);

    const line = await tx.quotationLine.create({
      data: {
        quotationId,
        productId: input.productId,
        productVariantId: input.productVariantId ?? null,
        description: input.description ?? meta.product.name,
        quantity: input.quantity,
        discountPercent: input.discountPercent,
        billingType: meta.billingType,
        subscriptionPlanId: meta.subscriptionPlanId,
        unitPrice: 0,
      },
    });

    const outcome = await applyRecalculation(quotationId, auth.userId, ip, 'Quotation line added.', tx);

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.QUOTATION_LINE,
        entityId: line.id,
        action: 'CREATE',
        newValues: { quotationId, productId: input.productId, quantity: input.quantity, discountPercent: input.discountPercent },
        ipAddress: ip,
      },
      tx,
    );

    const quotationAfter = await tx.quotation.findUniqueOrThrow({ where: { id: quotationId }, include: quotationInclude });
    return { quotation: quotationAfter, approvalInvalidated: outcome.approvalInvalidated, risk: outcome.calculation.risk };
  });
}

export async function updateQuotationLine(
  lineId: string,
  input: UpdateQuotationLineInput,
  auth: Express.AuthContext,
  ip: string | null,
) {
  const existing = await prisma.quotationLine.findUnique({ where: { id: lineId }, include: { quotation: true } });
  if (!existing) throw AppError.notFound('Quotation line', lineId);
  assertOwnership(existing.quotation, auth);
  assertEditable(existing.quotation);

  // Switching a line to a variant of some OTHER product would price it off an
  // item the customer is not buying. The pricing service refuses that too, but
  // only after the line has been written and the whole quotation recalculated,
  // so the pairing is checked here where the message can name what is wrong.
  if (input.productVariantId) {
    const variant = await prisma.productVariant.findUnique({ where: { id: input.productVariantId } });
    if (!variant || variant.productId !== existing.productId) {
      throw AppError.badRequest(
        ErrorCode.INVALID_REFERENCE,
        'The selected variant does not belong to the product on this line.',
      );
    }
    if (!variant.isActive) {
      throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The selected variant is inactive.');
    }
  }

  return prisma.$transaction(async (tx) => {
    await tx.quotationLine.update({ where: { id: lineId }, data: input });

    const changedDiscount = input.discountPercent !== undefined;
    const outcome = await applyRecalculation(
      existing.quotationId,
      auth.userId,
      ip,
      changedDiscount ? 'Quotation line discount changed.' : 'Quotation line changed.',
      tx,
    );

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.QUOTATION_LINE,
        entityId: lineId,
        action: changedDiscount ? 'DISCOUNT_CHANGE' : 'UPDATE',
        oldValues: existing,
        newValues: input,
        ipAddress: ip,
      },
      tx,
    );

    const quotation = await tx.quotation.findUniqueOrThrow({
      where: { id: existing.quotationId },
      include: quotationInclude,
    });
    return { quotation, approvalInvalidated: outcome.approvalInvalidated, risk: outcome.calculation.risk };
  });
}

export async function deleteQuotationLine(lineId: string, auth: Express.AuthContext, ip: string | null) {
  const existing = await prisma.quotationLine.findUnique({ where: { id: lineId }, include: { quotation: true } });
  if (!existing) throw AppError.notFound('Quotation line', lineId);
  assertOwnership(existing.quotation, auth);
  assertEditable(existing.quotation);

  return prisma.$transaction(async (tx) => {
    await tx.quotationLine.delete({ where: { id: lineId } });
    await applyRecalculation(existing.quotationId, auth.userId, ip, 'Quotation line removed.', tx);

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.QUOTATION_LINE,
        entityId: lineId,
        action: 'DELETE',
        oldValues: existing,
        ipAddress: ip,
      },
      tx,
    );

    return tx.quotation.findUniqueOrThrow({ where: { id: existing.quotationId }, include: quotationInclude });
  });
}

/**
 * Submits a quotation for approval.
 *
 * The risk score decides the outcome, not the caller: if configuration says no
 * approval is needed the quotation is approved outright and can proceed to
 * fulfillment; otherwise the configured chain is opened at its first step.
 */
export async function submitQuotation(id: string, auth: Express.AuthContext, reason: string | undefined, ip: string | null) {
  const quotation = await prisma.quotation.findUnique({ where: { id }, include: { _count: { select: { lines: true } } } });
  if (!quotation) throw AppError.notFound('Quotation', id);
  assertOwnership(quotation, auth);

  if (quotation._count.lines === 0) {
    throw AppError.badRequest(ErrorCode.EMPTY_QUOTATION, 'A quotation must contain at least one line before submission.');
  }

  const submittable: QuotationStatus[] = [
    QuotationStatus.DRAFT,
    QuotationStatus.RETURNED_FOR_REVISION,
    QuotationStatus.UNDER_NEGOTIATION,
  ];
  if (!submittable.includes(quotation.status)) {
    throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'This quotation cannot be submitted in its current status.', {
      status: quotation.status,
    });
  }

  return prisma.$transaction(async (tx) => {
    // Recalculate on submission so the decision is made against current data,
    // never against values that could have gone stale.
    const { calculation } = await applyRecalculation(id, auth.userId, ip, 'Quotation submitted for approval.', tx);

    if (!calculation.approval.approvalRequired) {
      await tx.quotation.update({
        where: { id },
        data: { status: QuotationStatus.APPROVED, approvalRequired: false, currentApprovalLevel: 'NONE' },
      });

      await recordAudit(
        {
          userId: auth.userId,
          entityType: AuditEntity.QUOTATION,
          entityId: id,
          action: 'AUTO_APPROVED',
          newValues: { riskScore: calculation.risk.blendedRiskScore, rule: calculation.approval.ruleName },
          reason: 'Blended discount risk is within policy; no approval required.',
          ipAddress: ip,
        },
        tx,
      );

      logger.info({ quotationId: id, riskScore: calculation.risk.blendedRiskScore.toFixed(2) }, 'quotation auto-approved');

      return {
        quotation: await tx.quotation.findUniqueOrThrow({ where: { id }, include: quotationInclude }),
        approvalRequired: false,
        risk: calculation.risk,
        approval: calculation.approval,
      };
    }

    await startApprovalWorkflow(id, calculation.approval, auth.userId, ip, tx, reason);

    return {
      quotation: await tx.quotation.findUniqueOrThrow({ where: { id }, include: quotationInclude }),
      approvalRequired: true,
      risk: calculation.risk,
      approval: calculation.approval,
    };
  });
}

/** Marks an approved quotation as sent to the customer. */
export async function sendQuotation(id: string, auth: Express.AuthContext, ip: string | null) {
  const quotation = await prisma.quotation.findUnique({ where: { id } });
  if (!quotation) throw AppError.notFound('Quotation', id);
  assertOwnership(quotation, auth);

  if (quotation.status !== QuotationStatus.APPROVED) {
    throw AppError.conflict(ErrorCode.INVALID_STATE_TRANSITION, 'Only an approved quotation can be sent to a customer.', {
      status: quotation.status,
    });
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.quotation.update({
      where: { id },
      data: { status: QuotationStatus.SENT, sentAt: new Date() },
      include: quotationInclude,
    });

    await recordAudit(
      { userId: auth.userId, entityType: AuditEntity.QUOTATION, entityId: id, action: 'SENT', ipAddress: ip },
      tx,
    );

    return updated;
  });
}
