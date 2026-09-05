import { RoleName } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import type { CreateCustomerInput, ListCustomersInput, UpdateCustomerInput } from './customer.schema';
import type { CreateCustomerTierInput, UpdateCustomerTierInput } from './customer-tier.schema';

const customerInclude = {
  customerTier: { select: { id: true, name: true, code: true, defaultDiscountCeiling: true } },
  assignedSalesRep: { select: { id: true, name: true, email: true } },
} as const;

// ------------------------------------------------------------------
// Customer tiers
// ------------------------------------------------------------------

export async function listCustomerTiers(query: { page: number; pageSize: number; isActive?: boolean; search?: string }) {
  const where = {
    ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' as const } },
            { code: { contains: query.search, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.customerTier.findMany({
      where,
      orderBy: { defaultDiscountCeiling: 'asc' },
      include: { ceiling: true, _count: { select: { customers: true } } },
      ...paginationArgs(query),
    }),
    prisma.customerTier.count({ where }),
  ]);

  return { items, total };
}

export async function createCustomerTier(input: CreateCustomerTierInput, actorId: string, ip: string | null) {
  const tier = await prisma.$transaction(async (tx) => {
    const created = await tx.customerTier.create({ data: input });

    // A tier's governing ceiling is created alongside it so the discount
    // governance layer always has an explicit row to resolve, rather than
    // silently falling back to the tier default.
    await tx.tierDiscountCeiling.create({
      data: { customerTierId: created.id, maxDiscountPercent: created.defaultDiscountCeiling },
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.CUSTOMER_TIER,
        entityId: created.id,
        action: 'CREATE',
        newValues: created,
        ipAddress: ip,
      },
      tx,
    );

    return created;
  });

  return tier;
}

export async function updateCustomerTier(
  id: string,
  input: UpdateCustomerTierInput,
  actorId: string,
  ip: string | null,
) {
  const existing = await prisma.customerTier.findUnique({ where: { id } });
  if (!existing) throw AppError.notFound('Customer tier', id);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.customerTier.update({ where: { id }, data: input });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.CUSTOMER_TIER,
        entityId: id,
        action: 'UPDATE',
        oldValues: existing,
        newValues: updated,
        ipAddress: ip,
      },
      tx,
    );

    return updated;
  });
}

// ------------------------------------------------------------------
// Customers
// ------------------------------------------------------------------

/**
 * Sales reps see only the customers assigned to them; managers, finance,
 * operations and admins see the whole book. The scope is applied in the query,
 * not filtered after the fact.
 */
function scopeForRole(auth: Express.AuthContext) {
  if (auth.role === RoleName.SALES_REP) return { assignedSalesRepId: auth.userId };
  return {};
}

export async function listCustomers(query: ListCustomersInput, auth: Express.AuthContext) {
  const where = {
    ...scopeForRole(auth),
    ...(query.customerTierId ? { customerTierId: query.customerTierId } : {}),
    ...(query.assignedSalesRepId ? { assignedSalesRepId: query.assignedSalesRepId } : {}),
    ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' as const } },
            { email: { contains: query.search, mode: 'insensitive' as const } },
            { companyName: { contains: query.search, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.customer.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: customerInclude,
      ...paginationArgs(query),
    }),
    prisma.customer.count({ where }),
  ]);

  return { items, total };
}

export async function getCustomer(id: string, auth: Express.AuthContext) {
  const customer = await prisma.customer.findUnique({
    where: { id },
    include: {
      ...customerInclude,
      _count: { select: { quotations: true, orders: true, invoices: true, subscriptions: true } },
    },
  });
  if (!customer) throw AppError.notFound('Customer', id);

  if (auth.role === RoleName.SALES_REP && customer.assignedSalesRepId !== auth.userId) {
    throw AppError.forbidden('This customer is not assigned to you.');
  }

  return customer;
}

async function assertReferences(input: { customerTierId?: string; assignedSalesRepId?: string }) {
  if (input.customerTierId) {
    const tier = await prisma.customerTier.findUnique({ where: { id: input.customerTierId } });
    if (!tier) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified customer tier does not exist.');
    if (!tier.isActive) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified customer tier is inactive.');
  }

  if (input.assignedSalesRepId) {
    const rep = await prisma.user.findUnique({ where: { id: input.assignedSalesRepId }, include: { role: true } });
    if (!rep) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified sales rep does not exist.');
    if (![RoleName.SALES_REP, RoleName.SALES_MANAGER].includes(rep.role.name as never)) {
      throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The assigned user is not a sales rep or manager.');
    }
  }
}

export async function createCustomer(input: CreateCustomerInput, auth: Express.AuthContext, ip: string | null) {
  await assertReferences(input);

  // A rep creating a customer owns it by default.
  const assignedSalesRepId =
    input.assignedSalesRepId ?? (auth.role === RoleName.SALES_REP ? auth.userId : null);

  return prisma.$transaction(async (tx) => {
    const created = await tx.customer.create({
      data: { ...input, assignedSalesRepId },
      include: customerInclude,
    });

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.CUSTOMER,
        entityId: created.id,
        action: 'CREATE',
        newValues: created,
        ipAddress: ip,
      },
      tx,
    );

    return created;
  });
}

export async function updateCustomer(
  id: string,
  input: UpdateCustomerInput,
  auth: Express.AuthContext,
  ip: string | null,
) {
  const existing = await prisma.customer.findUnique({ where: { id } });
  if (!existing) throw AppError.notFound('Customer', id);

  if (auth.role === RoleName.SALES_REP && existing.assignedSalesRepId !== auth.userId) {
    throw AppError.forbidden('This customer is not assigned to you.');
  }

  await assertReferences(input);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.customer.update({ where: { id }, data: input, include: customerInclude });

    await recordAudit(
      {
        userId: auth.userId,
        entityType: AuditEntity.CUSTOMER,
        entityId: id,
        action: 'UPDATE',
        oldValues: existing,
        newValues: updated,
        ipAddress: ip,
      },
      tx,
    );

    // A tier change alters every discount ceiling that applies to this
    // customer's open quotations, so they must be recalculated. The quotation
    // module performs the recalculation; it is triggered by the caller in
    // customer.controller to keep this service free of a circular import.
    return updated;
  });
}
