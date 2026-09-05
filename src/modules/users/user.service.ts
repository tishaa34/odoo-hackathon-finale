import { RoleName } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { hashPassword } from '../../common/utils/password';
import { paginationArgs } from '../../common/validators/common.schema';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import type { CreateSalesTeamInput, CreateUserInput, ListUsersInput, UpdateUserInput } from './user.schema';

/** Field selection that can never accidentally include the password hash. */
const userSelect = {
  id: true,
  name: true,
  email: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  role: { select: { id: true, name: true, description: true } },
  salesTeam: { select: { id: true, name: true } },
} as const;

export async function listUsers(query: ListUsersInput) {
  const where = {
    ...(query.role ? { role: { name: query.role } } : {}),
    ...(query.salesTeamId ? { salesTeamId: query.salesTeamId } : {}),
    ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' as const } },
            { email: { contains: query.search, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.user.findMany({ where, orderBy: { name: 'asc' }, select: userSelect, ...paginationArgs(query) }),
    prisma.user.count({ where }),
  ]);

  return { items, total };
}

export async function createUser(input: CreateUserInput, actorId: string, ip: string | null) {
  const role = await prisma.role.findUnique({ where: { name: input.role as RoleName } });
  if (!role) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified role does not exist.');

  if (await prisma.user.findUnique({ where: { email: input.email } })) {
    throw AppError.conflict(ErrorCode.DUPLICATE_RESOURCE, 'An account with this email already exists.');
  }

  if (input.salesTeamId && !(await prisma.salesTeam.findUnique({ where: { id: input.salesTeamId } }))) {
    throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified sales team does not exist.');
  }

  return prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        name: input.name,
        email: input.email,
        passwordHash: await hashPassword(input.password),
        roleId: role.id,
        salesTeamId: input.salesTeamId ?? null,
        isActive: input.isActive,
      },
      select: userSelect,
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.USER,
        entityId: created.id,
        action: 'CREATE',
        // The password is never written to the audit trail.
        newValues: { email: created.email, role: input.role, salesTeamId: input.salesTeamId ?? null },
        ipAddress: ip,
      },
      tx,
    );

    return created;
  });
}

export async function updateUser(id: string, input: UpdateUserInput, actorId: string, ip: string | null) {
  const existing = await prisma.user.findUnique({ where: { id }, include: { role: true } });
  if (!existing) throw AppError.notFound('User', id);

  // An administrator must not be able to lock themselves out.
  if (id === actorId && input.isActive === false) {
    throw AppError.validation('You cannot deactivate your own account.');
  }

  let roleId: string | undefined;
  if (input.role) {
    const role = await prisma.role.findUnique({ where: { name: input.role as RoleName } });
    if (!role) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified role does not exist.');
    roleId = role.id;
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id },
      data: {
        ...(input.name ? { name: input.name } : {}),
        ...(roleId ? { roleId } : {}),
        ...(input.salesTeamId !== undefined ? { salesTeamId: input.salesTeamId } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
      select: userSelect,
    });

    await recordAudit(
      {
        userId: actorId,
        entityType: AuditEntity.USER,
        entityId: id,
        action: 'UPDATE',
        oldValues: { role: existing.role.name, isActive: existing.isActive, salesTeamId: existing.salesTeamId },
        newValues: input,
        ipAddress: ip,
      },
      tx,
    );

    return updated;
  });
}

export async function listRoles() {
  return prisma.role.findMany({
    orderBy: { name: 'asc' },
    include: { rolePermissions: { include: { permission: { select: { name: true, description: true } } } } },
  });
}

export async function listSalesTeams() {
  return prisma.salesTeam.findMany({
    orderBy: { name: 'asc' },
    include: {
      manager: { select: { id: true, name: true, email: true } },
      _count: { select: { members: true, quotations: true } },
    },
  });
}

export async function createSalesTeam(input: CreateSalesTeamInput, actorId: string, ip: string | null) {
  if (input.managerId && !(await prisma.user.findUnique({ where: { id: input.managerId } }))) {
    throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified manager does not exist.');
  }

  return prisma.$transaction(async (tx) => {
    const created = await tx.salesTeam.create({ data: { ...input, managerId: input.managerId ?? null } });
    await recordAudit(
      { userId: actorId, entityType: AuditEntity.USER, entityId: created.id, action: 'TEAM_CREATE', newValues: created, ipAddress: ip },
      tx,
    );
    return created;
  });
}
