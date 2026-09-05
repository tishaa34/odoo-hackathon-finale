import { RoleName } from '@prisma/client';
import { prisma } from '../../database/prisma';
import { AppError, ErrorCode } from '../../common/errors/app-error';
import { hashPassword, verifyPassword } from '../../common/utils/password';
import {
  generatePortalAccessToken,
  hashToken,
  signInternalToken,
  signPortalToken,
} from '../../common/utils/tokens';
import { env } from '../../config/env';
import { logger } from '../../config/logger';
import { AuditEntity, recordAudit } from '../audit/audit.service';
import type { LoginInput, SignupInput } from './auth.schema';

function publicUser(user: {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  salesTeamId: string | null;
  lastLoginAt: Date | null;
  role: { name: RoleName };
}) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role.name,
    salesTeamId: user.salesTeamId,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt,
  };
}

/**
 * Self-service signup always creates a SALES_REP.
 *
 * The role is deliberately NOT accepted from the request body: allowing it
 * would let anyone mint an ADMIN account. Elevated roles are created by an
 * administrator through the users module.
 */
export async function signup(input: SignupInput, ipAddress: string | null) {
  const role = await prisma.role.findUnique({ where: { name: RoleName.SALES_REP } });
  if (!role) throw AppError.internal('The default role is not configured. Run the database seed.');

  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw AppError.conflict(ErrorCode.DUPLICATE_RESOURCE, 'An account with this email already exists.');
  }

  if (input.salesTeamId) {
    const team = await prisma.salesTeam.findUnique({ where: { id: input.salesTeamId } });
    if (!team) throw AppError.badRequest(ErrorCode.INVALID_REFERENCE, 'The specified sales team does not exist.');
  }

  const user = await prisma.user.create({
    data: {
      name: input.name,
      email: input.email,
      passwordHash: await hashPassword(input.password),
      roleId: role.id,
      salesTeamId: input.salesTeamId ?? null,
    },
    include: { role: true },
  });

  await recordAudit({
    userId: user.id,
    entityType: AuditEntity.USER,
    entityId: user.id,
    action: 'SIGNUP',
    newValues: { email: user.email, role: RoleName.SALES_REP },
    ipAddress,
  });

  logger.info({ userId: user.id, email: user.email }, 'user signed up');

  return { user: publicUser(user), token: issueToken(user.id, user.email, user.role.name) };
}

function issueToken(userId: string, email: string, role: RoleName) {
  return {
    accessToken: signInternalToken({ sub: userId, email, role }),
    expiresIn: env.JWT_EXPIRES_IN,
    tokenType: 'Bearer' as const,
  };
}

/**
 * Authenticates an internal user.
 *
 * Failure always returns the same error whether the email is unknown or the
 * password is wrong, so the endpoint cannot be used to enumerate accounts.
 */
export async function login(input: LoginInput, ipAddress: string | null) {
  const invalid = new AppError(401, ErrorCode.INVALID_CREDENTIALS, 'Email or password is incorrect.');

  const user = await prisma.user.findUnique({ where: { email: input.email }, include: { role: true } });
  if (!user) {
    // Compare against a dummy hash so the response time does not reveal
    // whether the account exists.
    await verifyPassword(input.password, '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidin');
    logger.warn({ email: input.email, ipAddress }, 'login failed: unknown account');
    throw invalid;
  }

  if (!(await verifyPassword(input.password, user.passwordHash))) {
    logger.warn({ userId: user.id, ipAddress }, 'login failed: bad password');
    throw invalid;
  }

  if (!user.isActive) {
    logger.warn({ userId: user.id, ipAddress }, 'login failed: inactive account');
    throw AppError.forbidden('This account has been deactivated.');
  }

  if (user.role.name === RoleName.CUSTOMER) {
    logger.warn({ userId: user.id, ipAddress }, 'login rejected: customer role on internal endpoint');
    throw AppError.forbidden('Customer accounts must sign in through the customer portal.');
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
    include: { role: true },
  });

  await recordAudit({
    userId: user.id,
    entityType: AuditEntity.AUTH,
    entityId: user.id,
    action: 'LOGIN',
    ipAddress,
  });

  logger.info({ userId: user.id, role: user.role.name }, 'user logged in');

  return { user: publicUser(updated), token: issueToken(user.id, user.email, user.role.name) };
}

export async function logout(userId: string, ipAddress: string | null) {
  await recordAudit({
    userId,
    entityType: AuditEntity.AUTH,
    entityId: userId,
    action: 'LOGOUT',
    ipAddress,
  });
  logger.info({ userId }, 'user logged out');
}

export async function currentUser(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      role: { include: { rolePermissions: { include: { permission: true } } } },
      salesTeam: { select: { id: true, name: true } },
    },
  });
  if (!user) throw AppError.notFound('User', userId);

  return {
    ...publicUser(user),
    salesTeam: user.salesTeam,
    permissions: user.role.rolePermissions.map((rp) => rp.permission.name).sort(),
  };
}

/**
 * Issues a single-use customer portal access token.
 *
 * Only the SHA-256 hash is stored. The raw token is returned exactly once, to
 * the internal user who generated it, for delivery to the customer.
 */
export async function issuePortalAccessToken(customerId: string, actorId: string, ipAddress: string | null) {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw AppError.notFound('Customer', customerId);
  if (!customer.isActive) throw AppError.forbidden('This customer account is inactive.');

  const { raw, hash } = generatePortalAccessToken();
  const expiresAt = new Date(Date.now() + env.PORTAL_TOKEN_TTL_MINUTES * 60_000);

  const record = await prisma.portalAccessToken.create({
    data: { customerId, tokenHash: hash, expiresAt },
  });

  await recordAudit({
    userId: actorId,
    entityType: AuditEntity.CUSTOMER,
    entityId: customerId,
    action: 'PORTAL_TOKEN_ISSUED',
    newValues: { tokenId: record.id, expiresAt },
    ipAddress,
  });

  return { accessToken: raw, expiresAt, customerId };
}

/**
 * Exchanges a one-time portal access token for a short-lived portal session.
 * The token is consumed on use so it cannot be replayed.
 */
export async function portalLogin(email: string, rawToken: string, ipAddress: string | null) {
  const invalid = new AppError(401, ErrorCode.PORTAL_TOKEN_INVALID, 'The access token is invalid or has expired.');

  const record = await prisma.portalAccessToken.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    include: { customer: true },
  });

  if (!record || record.usedAt || record.revokedAt || record.expiresAt < new Date()) throw invalid;
  if (record.customer.email !== email || !record.customer.isActive) throw invalid;

  await prisma.portalAccessToken.update({
    where: { id: record.id },
    data: { usedAt: new Date() },
  });

  await recordAudit({
    entityType: AuditEntity.CUSTOMER,
    entityId: record.customerId,
    action: 'PORTAL_LOGIN',
    ipAddress,
  });

  logger.info({ customerId: record.customerId }, 'customer portal session opened');

  return {
    customer: {
      id: record.customer.id,
      name: record.customer.name,
      email: record.customer.email,
      companyName: record.customer.companyName,
    },
    token: {
      accessToken: signPortalToken({ sub: record.customerId, email: record.customer.email }),
      expiresIn: `${env.PORTAL_TOKEN_TTL_MINUTES}m`,
      tokenType: 'Bearer' as const,
    },
  };
}
